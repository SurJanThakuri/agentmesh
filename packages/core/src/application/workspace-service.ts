import {
  createWorkspaceInputSchema,
  type CreateWorkspaceInput,
  type Project,
  type Uuid,
  type Workspace,
  type WorkspaceStatus,
} from "@agentmesh-dev/protocol";
import { observedWorkspaceStatus } from "../domain/workspace.js";
import { DomainError } from "../errors.js";
import type { GitWorktrees, WorktreeInspection } from "../git.js";
import type { ReadRepositories } from "../repositories.js";
import {
  found,
  parse,
  record,
  revise,
  type OperationContext,
  type ServiceDependencies,
} from "./support.js";

export interface WorkspaceSettings {
  /** Where worktrees are created, relative to the repository root. */
  directory: string;
  branchPrefix: string;
}

export interface WorkspaceServiceDependencies extends ServiceDependencies {
  git: GitWorktrees;
  settings?: Partial<WorkspaceSettings>;
}

export interface WorkspaceInspection {
  workspace: Workspace;
  /** Undefined when the worktree is missing or was never fully created. */
  worktree: WorktreeInspection | undefined;
}

export interface RemoveWorkspaceOptions {
  /**
   * What may be lost. By default nothing: removal fails if the worktree holds anything that is not
   * committed. `ignored` permits losing files that Git ignores, such as dependencies and build
   * output, but also `.env`. `everything` also permits losing uncommitted work.
   */
  discard?: "nothing" | "ignored" | "everything";
  /** Also delete the branch. Fails if it has commits that are not on the default branch. */
  deleteBranch?: boolean;
}

export interface ReconcileReport {
  /** Workspaces whose recorded status was corrected. */
  updated: Workspace[];
  /** Workspaces that could not be checked. The others were still processed. */
  failures: { workspaceId: Uuid; error: unknown }[];
}

/** Longer than Git is allowed to run, so a creation still in progress is not mistaken for a crash. */
const ABANDONED_AFTER_MS = 15 * 60_000;

/**
 * Manages Git worktrees for tasks and agents. Git and the database cannot change atomically
 * together, so the intent is saved first and `reconcile` repairs whatever an interruption leaves.
 */
export class WorkspaceService {
  readonly #dependencies: WorkspaceServiceDependencies;
  readonly #settings: WorkspaceSettings;

  constructor(dependencies: WorkspaceServiceDependencies) {
    this.#dependencies = dependencies;
    this.#settings = {
      directory: ".agentmesh/workspaces",
      branchPrefix: "agentmesh/",
      ...dependencies.settings,
    };
  }

  /**
   * Creates a branch and a worktree for it. If Git fails, the workspace is kept with status
   * `failed`, so that anything left behind can be found and removed.
   */
  async create(input: CreateWorkspaceInput, context?: OperationContext): Promise<Workspace> {
    const { unitOfWork, clock, ids, git } = this.#dependencies;
    const { baseRef, ...fields } = parse(createWorkspaceInputSchema, input);
    const project = await unitOfWork.read((repositories) => checkReferences(repositories, fields));
    const root = project.repositoryRoot;

    const branchName = this.#settings.branchPrefix + fields.name;
    if (await git.branchExists(root, branchName)) {
      throw new DomainError("ALREADY_EXISTS", `Branch ${branchName} already exists`);
    }
    const baseCommit = await git.resolveCommit(
      root,
      // A tag with the same name would otherwise be used instead.
      baseRef ?? `refs/heads/${project.defaultBranch}`,
    );
    const path = await git.prepareWorktreePath(root, this.#settings.directory, fields.name);

    const now = clock.now();
    const workspace: Workspace = {
      id: ids.next(),
      ...fields,
      path,
      branchName,
      baseCommit,
      status: "creating",
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    await unitOfWork.write(async (repositories) => {
      await repositories.workspaces.insert(workspace);
      const { path: localPath, ...shareable } = workspace;
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "workspace.created", payload: { workspace: shareable } },
        context,
      );
    });

    try {
      await git.addWorktree(root, { path, branch: branchName, commit: baseCommit });
    } catch (error) {
      // If this also fails, the workspace stays `creating` until it is reconciled.
      await this.#setStatus(workspace, "failed", context).catch(() => undefined);
      throw error;
    }
    return this.#setStatus(workspace, "active", context);
  }

  get(id: Uuid): Promise<Workspace> {
    return this.#dependencies.unitOfWork.read(async ({ workspaces }) =>
      found(await workspaces.get(id), "Workspace", id),
    );
  }

  list(projectId: Uuid): Promise<Workspace[]> {
    return this.#dependencies.unitOfWork.read(({ workspaces }) => workspaces.list(projectId));
  }

  /** Reports what is on disk without changing anything. */
  async inspect(id: Uuid): Promise<WorkspaceInspection> {
    const { workspace, project } = await this.#load(id);
    return { workspace, worktree: await this.#inspectWorktree(project, workspace) };
  }

  /** Updates the recorded status to match what is on disk. */
  async refresh(id: Uuid, context?: OperationContext): Promise<Workspace> {
    const { workspace, project } = await this.#load(id);
    if (this.#mayBeInProgress(workspace)) return workspace;
    return this.#refresh(project, workspace, context);
  }

  /** Marks a workspace as no longer in use. Its worktree and branch stay on disk. */
  async archive(id: Uuid, context?: OperationContext): Promise<Workspace> {
    const { workspace } = await this.#load(id);
    if (workspace.status === "archived") return workspace;
    if (workspace.status === "creating") throw stillCreating(workspace);
    return this.#setStatus(workspace, "archived", context);
  }

  /** Deletes a workspace and its worktree. By default this fails if any work would be lost. */
  async remove(
    id: Uuid,
    { discard = "nothing", deleteBranch = false }: RemoveWorkspaceOptions = {},
    context?: OperationContext,
  ): Promise<void> {
    const { unitOfWork, git } = this.#dependencies;
    const { workspace, project } = await this.#load(id);
    const { path, branchName } = workspace;
    const root = project.repositoryRoot;
    if (workspace.status === "creating") throw stillCreating(workspace);

    // Check everything before deleting anything.
    const removeBranch = deleteBranch && (await git.branchExists(root, branchName));
    const target = `refs/heads/${project.defaultBranch}`;
    if (removeBranch && !(await git.isMerged(root, branchName, target))) {
      throw new DomainError(
        "UNMERGED_BRANCH",
        `Branch ${branchName} has commits that are not on ${project.defaultBranch}`,
      );
    }
    const worktree = await git.findWorktree(root, path);
    if (worktree && !worktree.missing && discard !== "everything") {
      assertNothingLost(await git.inspectWorktree(root, path, workspace.baseCommit), discard);
    }

    // If this is interrupted, removing the workspace again finishes the job.
    if (worktree) {
      await git.removeWorktree(root, path, { discardChanges: discard === "everything" });
    }
    if (removeBranch) await git.deleteBranch(root, branchName);
    await unitOfWork.write(async (repositories) => {
      await repositories.workspaces.delete(id);
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "workspace.removed", payload: { workspaceId: id } },
        context,
      );
    });
  }

  /**
   * Corrects every workspace whose recorded status no longer matches the disk, for example after a
   * crash or a manually deleted worktree. It never deletes anything.
   */
  async reconcile(projectId: Uuid, context?: OperationContext): Promise<ReconcileReport> {
    const { project, workspaces } = await this.#dependencies.unitOfWork.read(
      async (repositories) => ({
        project: found(await repositories.projects.get(projectId), "Project", projectId),
        workspaces: await repositories.workspaces.list(projectId),
      }),
    );

    const report: ReconcileReport = { updated: [], failures: [] };
    for (const workspace of workspaces) {
      if (this.#mayBeInProgress(workspace)) continue;
      try {
        const current = await this.#refresh(project, workspace, context);
        if (current.revision !== workspace.revision) report.updated.push(current);
      } catch (error) {
        report.failures.push({ workspaceId: workspace.id, error });
      }
    }
    return report;
  }

  #load(id: Uuid): Promise<{ workspace: Workspace; project: Project }> {
    return this.#dependencies.unitOfWork.read(async ({ workspaces, projects }) => {
      const workspace = found(await workspaces.get(id), "Workspace", id);
      const { projectId } = workspace;
      return { workspace, project: found(await projects.get(projectId), "Project", projectId) };
    });
  }

  #mayBeInProgress({ status, updatedAt }: Workspace): boolean {
    const age = Date.parse(this.#dependencies.clock.now()) - Date.parse(updatedAt);
    return status === "creating" && age < ABANDONED_AFTER_MS;
  }

  async #inspectWorktree(
    project: Project,
    { path, baseCommit }: Workspace,
  ): Promise<WorktreeInspection | undefined> {
    const { git } = this.#dependencies;
    const worktree = await git.findWorktree(project.repositoryRoot, path);
    if (!worktree) return undefined;
    if (worktree.missing || worktree.incomplete) return undefined;
    return git.inspectWorktree(project.repositoryRoot, path, baseCommit);
  }

  async #refresh(
    project: Project,
    workspace: Workspace,
    context: OperationContext | undefined,
  ): Promise<Workspace> {
    const worktree = await this.#inspectWorktree(project, workspace);
    const status = observedWorkspaceStatus(
      workspace.status,
      worktree ? worktree.uncommitted.length === 0 : undefined,
    );
    return status === workspace.status ? workspace : this.#setStatus(workspace, status, context);
  }

  /** Fails with `REVISION_CONFLICT` if the workspace has changed since it was loaded. */
  #setStatus(
    { id, revision }: Workspace,
    status: WorkspaceStatus,
    context: OperationContext | undefined,
  ): Promise<Workspace> {
    const { unitOfWork, clock } = this.#dependencies;
    return unitOfWork.write(async (repositories) => {
      const current = found(await repositories.workspaces.get(id), "Workspace", id);
      const project = found(
        await repositories.projects.get(current.projectId),
        "Project",
        current.projectId,
      );
      const workspace = revise(current, { status, updatedAt: clock.now() }, revision);
      await repositories.workspaces.update(workspace);
      const change = { workspaceId: id, revision: workspace.revision };
      await record(
        repositories,
        this.#dependencies,
        project,
        status === "archived"
          ? { type: "workspace.archived", payload: change }
          : { type: "workspace.changed", payload: { ...change, changes: { status } } },
        context,
      );
      return workspace;
    });
  }
}

async function checkReferences(
  { projects, tasks, agents }: ReadRepositories,
  {
    projectId,
    taskId,
    agentId,
  }: { projectId: Uuid; taskId?: Uuid | undefined; agentId?: Uuid | undefined },
): Promise<Project> {
  const project = found(await projects.get(projectId), "Project", projectId);
  const referenced = [
    taskId !== undefined && found(await tasks.get(taskId), "Task", taskId),
    agentId !== undefined && found(await agents.get(agentId), "Agent", agentId),
  ];
  if (referenced.some((entity) => entity && entity.projectId !== projectId)) {
    throw new DomainError(
      "VALIDATION_FAILED",
      "The task and agent must belong to the workspace's project",
    );
  }
  return project;
}

function assertNothingLost(
  { uncommitted, ignored, headUnreachable }: WorktreeInspection,
  discard: "nothing" | "ignored",
): void {
  if (uncommitted.length > 0) {
    throw new DomainError("UNSAVED_CHANGES", `Uncommitted changes in ${summarize(uncommitted)}`);
  }
  if (headUnreachable) {
    throw new DomainError("UNSAVED_CHANGES", "The checked-out commits are not on any branch");
  }
  if (discard === "nothing" && ignored.length > 0) {
    throw new DomainError(
      "UNSAVED_CHANGES",
      `Files ignored by Git would be deleted: ${summarize(ignored)}`,
    );
  }
}

function summarize(paths: readonly string[]): string {
  const shown = paths.slice(0, 5).join(", ");
  return paths.length > 5 ? `${shown} and ${String(paths.length - 5)} more` : shown;
}

function stillCreating({ name }: Workspace): DomainError {
  return new DomainError(
    "INVALID_TRANSITION",
    `Workspace ${name} is still being created. If that was interrupted, reconcile first`,
  );
}
