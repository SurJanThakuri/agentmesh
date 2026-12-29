import {
  approverSchema,
  planIntegrationInputSchema,
  type CheckResult,
  type Integration,
  type IntegrationIssue,
  type IntegrationStatus,
  type PlanIntegrationInput,
  type Project,
  type Task,
  type TaskDependency,
  type Uuid,
  type Workspace,
} from "@agentmesh-dev/protocol";
import type { CheckRunner, CheckSandbox, OpenSandbox } from "../checks.js";
import { assertIntegrationTransition } from "../domain/integration.js";
import { planTasks } from "../domain/readiness.js";
import { DomainError } from "../errors.js";
import type { ChangedFile, GitIntegration } from "../git.js";
import type { Repositories } from "../repositories.js";
import {
  found,
  parse,
  record,
  revise,
  type EventBody,
  type OperationContext,
  type ServiceDependencies,
} from "./support.js";

export interface IntegrationSettings {
  /** Where validation worktrees are created, relative to the repository root. */
  directory: string;
  /**
   * Shell commands that must pass, run in order in a fresh checkout. Usually the first installs
   * dependencies. They must come from the user's own configuration, never from task content.
   */
  checks: readonly string[];
  checkTimeoutMs: number;
  /**
   * Checks do not receive environment variables whose names look like secrets, except those named
   * here. An example is the token for a private package registry.
   */
  allowedSecrets: readonly string[];
}

export interface IntegrationServiceDependencies extends ServiceDependencies {
  git: GitIntegration;
  checkRunner: CheckRunner;
  /** If given, checks run only there, and never on this computer. */
  sandbox?: CheckSandbox;
  settings?: Partial<IntegrationSettings>;
}

export interface ValidateOptions extends OperationContext {
  /** Stops the running check. The integration becomes `failed` and can be validated again. */
  signal?: AbortSignal;
}

export interface AppliedIntegration {
  integration: Integration;
  /** Source workspaces left as they were, because they have newer or uncommitted work. */
  workspacesWithNewWork: Workspace[];
}

type Source = Integration["sources"][number];
interface ProjectState {
  tasks: Task[];
  dependencies: TaskDependency[];
  workspaces: Workspace[];
}

/** Time for Git to create and remove the validation worktree. */
const VALIDATION_MARGIN_MS = 30 * 60_000;

/**
 * Combines finished workspaces into the target branch in separate steps: plan, validate, approve,
 * apply. The merged commit is built once, during planning, so what was validated and approved is
 * exactly what is applied. Only `apply` and `rollback` change a branch.
 */
export class IntegrationService {
  readonly #dependencies: IntegrationServiceDependencies;
  readonly #settings: IntegrationSettings;

  constructor(dependencies: IntegrationServiceDependencies) {
    this.#dependencies = dependencies;
    this.#settings = {
      directory: ".agentmesh/integrations",
      checks: [],
      checkTimeoutMs: 15 * 60_000,
      allowedSecrets: [],
      ...dependencies.settings,
    };
  }

  /**
   * Merges the workspaces' commits in dependency order, without changing any branch or file.
   * Problems are returned as `issues`, and a plan with issues cannot be validated.
   */
  async plan(input: PlanIntegrationInput, context?: OperationContext): Promise<Integration> {
    const { unitOfWork, git, clock, ids } = this.#dependencies;
    const { projectId, workspaceIds, targetBranch } = parse(planIntegrationInputSchema, input);
    const { project, ...state } = await unitOfWork.read(async (repositories) => ({
      project: found(await repositories.projects.get(projectId), "Project", projectId),
      tasks: await repositories.tasks.list(projectId),
      dependencies: await repositories.dependencies.list(projectId),
      workspaces: await repositories.workspaces.list(projectId),
    }));
    const root = project.repositoryRoot;
    const branch = targetBranch ?? project.defaultBranch;
    if (!(await git.branchExists(root, branch))) {
      throw new DomainError("NOT_FOUND", `Branch ${branch} was not found`);
    }
    const baseCommit = await git.resolveCommit(root, `refs/heads/${branch}`);

    const selected = inMergeOrder(
      workspaceIds.map((id) =>
        found(
          state.workspaces.find((workspace) => workspace.id === id),
          "Workspace",
          id,
        ),
      ),
      state,
    );
    const issues = await this.#findMissingPrerequisites(project, selected, state, baseCommit);
    const sources: Source[] = [];
    for (const workspace of selected) {
      const { source, issue } = await this.#pinSource(project, workspace, state.tasks);
      if (source) sources.push(source);
      if (issue) issues.push(issue);
    }

    let resultCommit: string | undefined;
    if (issues.length === 0) {
      const merged = await this.#merge(project, baseCommit, sources, selected, branch);
      if (typeof merged === "string") resultCommit = merged;
      else issues.push(merged);
    }

    const now = clock.now();
    const integration: Integration = {
      id: ids.next(),
      projectId,
      targetBranch: branch,
      baseCommit,
      sources,
      status:
        resultCommit !== undefined
          ? "planned"
          : issues.some(({ type }) => type === "merge_conflict")
            ? "conflicted"
            : "failed",
      issues,
      ...(resultCommit !== undefined && { resultCommit }),
      checks: [],
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    await unitOfWork.write(async (repositories) => {
      await repositories.integrations.insert(integration);
      await record(
        repositories,
        this.#dependencies,
        project,
        {
          type: "integration.planned",
          payload: {
            integrationId: integration.id,
            targetBranch: branch,
            baseCommit,
            sources,
            status: integration.status,
          },
        },
        context,
      );
    });
    return integration;
  }

  get(id: Uuid): Promise<Integration> {
    return this.#dependencies.unitOfWork.read(async ({ integrations }) =>
      found(await integrations.get(id), "Integration", id),
    );
  }

  /** Newest first. */
  list(projectId: Uuid): Promise<Integration[]> {
    return this.#dependencies.unitOfWork.read(({ integrations }) => integrations.list(projectId));
  }

  /** The files that applying this integration would change on the target branch. */
  async listChanges(id: Uuid): Promise<ChangedFile[]> {
    const { integration, project } = await this.#load(id);
    if (integration.resultCommit === undefined) return [];
    const { baseCommit, resultCommit } = integration;
    return this.#dependencies.git.listChangedFiles(
      project.repositoryRoot,
      baseCommit,
      resultCommit,
    );
  }

  /** The commands that `validate` will run. */
  get checks(): readonly string[] {
    return this.#settings.checks;
  }

  /**
   * Checks out the merged commit in a temporary worktree and runs the configured checks there,
   * stopping at the first that does not pass. These commands run code written by agents,
   * before anyone has approved it, and are not sandboxed.
   */
  async validate(id: Uuid, { signal, ...context }: ValidateOptions = {}): Promise<Integration> {
    signal?.throwIfAborted();
    const { git } = this.#dependencies;
    const { integration, project } = await this.#load(id);
    assertIntegrationTransition(integration, "validating");
    await this.#assertCurrent(project, integration);
    const root = project.repositoryRoot;
    const commit = resultOf(integration);

    if (integration.worktreePath !== undefined) {
      await this.#removeWorktree(project, integration.worktreePath);
    }
    const { sandbox } = this.#dependencies;
    const path = sandbox
      ? undefined
      : await git.prepareWorktreePath(root, this.#settings.directory, id);
    const started = await this.#change(
      integration,
      { status: "validating", checks: [], issues: [], worktreePath: path ?? null },
      { type: "integration.validation_started" },
      context,
    );

    let checks: CheckResult[];
    try {
      // Git would eventually delete a commit that nothing refers to.
      await git.keepCommit(root, id, commit);
      if (path === undefined) {
        checks = await this.#runInSandbox(root, commit, signal);
      } else {
        await git.addDetachedWorktree(root, { path, commit });
        const { checkRunner } = this.#dependencies;
        const { allowedSecrets } = this.#settings;
        checks = await this.#runChecks(
          (command, options) =>
            checkRunner.run(command, { ...options, directory: path, allowedSecrets }),
          signal,
        );
      }
    } catch (error) {
      const removed = path === undefined || (await this.#removeWorktree(project, path));
      const message = error instanceof Error ? error.message : String(error);
      await this.#finishValidation(started, [], interrupted(message), context, removed);
      throw error;
    }
    const removed = path === undefined || (await this.#removeWorktree(project, path));
    return this.#finishValidation(started, checks, undefined, context, removed);
  }

  /** Records that a person accepts this exact result. Interfaces must not let agents do this. */
  async approve(id: Uuid, approvedBy: string, context?: OperationContext): Promise<Integration> {
    const approver = parse(approverSchema, approvedBy);
    const { integration } = await this.#load(id);
    assertIntegrationTransition(integration, "approved");
    return this.#change(
      integration,
      { status: "approved", approvedBy: approver },
      { type: "integration.approved", approvedBy: approver },
      context,
    );
  }

  /**
   * Moves the target branch forward to the approved commit. Fails without changing anything if the
   * branch has moved, or if local files would be overwritten. If this is interrupted, applying
   * again finishes the job. Source workspaces and their branches are kept.
   */
  async apply(id: Uuid, context?: OperationContext): Promise<AppliedIntegration> {
    const { git } = this.#dependencies;
    const { integration, project } = await this.#load(id);
    assertIntegrationTransition(integration, "completed");
    const root = project.repositoryRoot;
    const { targetBranch: branch, baseCommit } = integration;
    const commit = resultOf(integration);

    const current = await git.resolveCommit(root, `refs/heads/${branch}`);
    if (current === baseCommit) {
      await git.fastForwardBranch(root, branch, { from: baseCommit, to: commit });
    } else if (!(await git.isAncestor(root, commit, current))) {
      throw outdated(`Branch ${branch} has changed since this was planned`);
    }

    // Recorded before the integration is completed, so that applying again repeats what is missing.
    const workspacesWithNewWork = await this.#markIntegrated(project, integration, context);
    const completed = await this.#change(
      integration,
      { status: "completed" },
      { type: "integration.completed", resultCommit: commit },
      context,
    );
    return { integration: completed, workspacesWithNewWork };
  }

  /**
   * Moves the target branch back to where it was before `apply`. This is refused once anything
   * else contains the merged commit, such as a push, a newer commit or another branch. Then use
   * `git revert`.
   */
  async rollback(id: Uuid, context?: OperationContext): Promise<Integration> {
    const { git, unitOfWork } = this.#dependencies;
    const { integration, project } = await this.#load(id);
    assertIntegrationTransition(integration, "rolled_back");
    const root = project.repositoryRoot;
    const { targetBranch: branch, baseCommit } = integration;
    const commit = resultOf(integration);

    const current = await git.resolveCommit(root, `refs/heads/${branch}`);
    // If the branch is already back, an earlier rollback was interrupted after moving it.
    if (current !== baseCommit) {
      if (current !== commit) {
        throw new DomainError("ROLLBACK_UNSAFE", `Branch ${branch} has newer commits`);
      }
      const others = (await git.listRefsContaining(root, commit)).filter(
        (ref) => ref !== `refs/heads/${branch}`,
      );
      if (others.length > 0) {
        throw new DomainError(
          "ROLLBACK_UNSAFE",
          `The merged commit is also in ${others.slice(0, 5).join(", ")}`,
        );
      }
      await git.moveBranchBack(root, branch, { from: commit, to: baseCommit });
    }

    for (const { workspaceId, commit: source } of integration.sources) {
      // Work that was already on the target branch before this integration is still there.
      if (await git.isAncestor(root, source, baseCommit)) continue;
      await unitOfWork.write(async (repositories) => {
        const workspace = await repositories.workspaces.get(workspaceId);
        if (workspace?.status === "integrated") {
          await this.#setWorkspaceStatus(repositories, project, workspace, "active", context);
        }
      });
    }
    return this.#change(
      integration,
      { status: "rolled_back" },
      { type: "integration.rolled_back" },
      context,
    );
  }

  /**
   * Repairs what an interruption left behind: validations that stopped, applied integrations that
   * were not recorded, and leftover validation worktrees. Returns the integrations it changed.
   */
  async recover(projectId: Uuid, context?: OperationContext): Promise<Integration[]> {
    const { git, clock } = this.#dependencies;
    const recovered: Integration[] = [];
    for (const { id } of await this.list(projectId)) {
      const { integration, project } = await this.#load(id);
      const { status, worktreePath, updatedAt, resultCommit, targetBranch } = integration;
      const root = project.repositoryRoot;

      if (status === "validating") {
        const age = Date.parse(clock.now()) - Date.parse(updatedAt);
        const longest = this.#settings.checks.length * this.#settings.checkTimeoutMs;
        if (age < longest + VALIDATION_MARGIN_MS) continue;
        const removed =
          worktreePath === undefined || (await this.#removeWorktree(project, worktreePath));
        const issue = interrupted("Validation was interrupted");
        recovered.push(await this.#finishValidation(integration, [], issue, context, removed));
      } else if (status === "approved" && resultCommit !== undefined) {
        const current = await git.resolveCommit(root, `refs/heads/${targetBranch}`);
        if (await git.isAncestor(root, resultCommit, current)) {
          recovered.push((await this.apply(id, context)).integration);
        }
      } else if (
        worktreePath !== undefined &&
        (await this.#removeWorktree(project, worktreePath))
      ) {
        recovered.push(
          await this.#change(
            integration,
            { worktreePath: null },
            { type: "integration.cleaned_up" },
            context,
          ),
        );
      }
    }
    return recovered;
  }

  #load(id: Uuid): Promise<{ integration: Integration; project: Project }> {
    return this.#dependencies.unitOfWork.read(async ({ integrations, projects }) => {
      const integration = found(await integrations.get(id), "Integration", id);
      const { projectId } = integration;
      return { integration, project: found(await projects.get(projectId), "Project", projectId) };
    });
  }

  /** Pins the commit to merge, or explains why the workspace is not finished. */
  async #pinSource(
    project: Project,
    workspace: Workspace,
    tasks: readonly Task[],
  ): Promise<{ source?: Source; issue?: IntegrationIssue }> {
    const { git } = this.#dependencies;
    const { id: workspaceId, name, path, branchName } = workspace;
    const problem = (type: IntegrationIssue["type"], message: string, files: string[] = []) => ({
      issue: { type, workspaceId, message: `Workspace ${name} ${message}`, files },
    });

    if (workspace.status === "creating" || workspace.status === "archived") {
      return problem("workspace_unavailable", `is ${workspace.status}`);
    }
    const task = tasks.find(({ id }) => id === workspace.taskId);
    if (task && task.status !== "review" && task.status !== "completed") {
      return problem("task_unfinished", `belongs to a task that is ${task.status}`);
    }
    const worktree = await git.findWorktree(project.repositoryRoot, path);
    if (!worktree || worktree.missing || worktree.incomplete) {
      return problem("workspace_unavailable", "has no usable worktree");
    }
    const { head, branch, uncommitted } = await git.inspectWorktree(
      project.repositoryRoot,
      path,
      workspace.baseCommit,
    );
    if (branch !== branchName) {
      return problem("workspace_unavailable", `does not have its branch ${branchName} checked out`);
    }
    if (uncommitted.length > 0) {
      return problem("uncommitted_changes", "has uncommitted changes", uncommitted);
    }
    return { source: { workspaceId, branchName, commit: head } };
  }

  /** Finds prerequisites whose work is neither on the target branch nor part of this plan. */
  async #findMissingPrerequisites(
    project: Project,
    selected: readonly Workspace[],
    { tasks, dependencies, workspaces }: ProjectState,
    targetCommit: string,
  ): Promise<IntegrationIssue[]> {
    const { git } = this.#dependencies;
    const root = project.repositoryRoot;
    const issues: IntegrationIssue[] = [];
    for (const { id: workspaceId, name, taskId } of selected) {
      for (const { dependsOnTaskId } of dependencies.filter((edge) => edge.taskId === taskId)) {
        const prerequisite = tasks.find(({ id }) => id === dependsOnTaskId);
        const report = (reason: string) =>
          issues.push({
            type: "prerequisite_missing",
            workspaceId,
            message: `Workspace ${name} depends on "${prerequisite?.title ?? dependsOnTaskId}", ${reason}`,
            files: [],
          });
        const work = workspaces.filter((workspace) => workspace.taskId === dependsOnTaskId);
        if (work.some(({ id }) => selected.some((workspace) => workspace.id === id))) continue;
        if (prerequisite?.status !== "completed") {
          report("which is not completed");
          continue;
        }
        for (const { branchName } of work) {
          if (!(await git.branchExists(root, branchName))) continue;
          const commit = await git.resolveCommit(root, `refs/heads/${branchName}`);
          if (!(await git.containsChanges(root, targetCommit, commit))) {
            report("whose work has not been integrated");
          }
        }
      }
    }
    return issues;
  }

  /** Returns the merged commit, or the first problem. */
  async #merge(
    project: Project,
    baseCommit: string,
    sources: readonly Source[],
    workspaces: readonly Workspace[],
    branch: string,
  ): Promise<string | IntegrationIssue> {
    const { git } = this.#dependencies;
    const root = project.repositoryRoot;
    let current = baseCommit;
    for (const { workspaceId, commit } of sources) {
      if (await git.isAncestor(root, commit, current)) continue;
      const name = workspaces.find(({ id }) => id === workspaceId)?.name ?? workspaceId;
      const merge = await git.simulateMerge(root, current, commit);
      const { tree, conflicted, conflictingFiles } = merge;
      if (conflicted) {
        const earlier = current === baseCommit ? "" : " after the workspaces before it";
        return {
          type: "merge_conflict",
          workspaceId,
          message: `Workspace ${name} cannot be merged into ${branch}${earlier}`,
          files: conflictingFiles,
        };
      }
      current = await git.createMergeCommit(root, {
        tree,
        parents: [current, commit],
        message: `Merge workspace ${name}`,
      });
    }
    if (current !== baseCommit) return current;
    const message = `${branch} already contains all of this work`;
    return { type: "nothing_to_integrate", message, files: [] };
  }

  /** The plan is only valid for the commits it was made from. */
  async #assertCurrent(
    project: Project,
    { targetBranch, baseCommit, sources }: Integration,
  ): Promise<void> {
    const { git } = this.#dependencies;
    const root = project.repositoryRoot;
    if ((await git.resolveCommit(root, `refs/heads/${targetBranch}`)) !== baseCommit) {
      throw outdated(`Branch ${targetBranch} has changed since this was planned`);
    }
    for (const { branchName, commit } of sources) {
      const exists = await git.branchExists(root, branchName);
      if (!exists || (await git.resolveCommit(root, `refs/heads/${branchName}`)) !== commit) {
        throw outdated(`Branch ${branchName} has changed since this was planned`);
      }
    }
  }

  /** Fails without running anything if there is no sandbox. */
  async #runInSandbox(
    repositoryRoot: string,
    commit: string,
    signal: AbortSignal | undefined,
  ): Promise<CheckResult[]> {
    const { sandbox } = this.#dependencies;
    const { checks, checkTimeoutMs, allowedSecrets } = this.#settings;
    if (!sandbox || checks.length === 0) return [];
    const opened = await sandbox.open({
      repositoryRoot,
      commit,
      allowedSecrets,
      lifetimeMs: checks.length * checkTimeoutMs + VALIDATION_MARGIN_MS,
      signal,
    });
    try {
      return await this.#runChecks((command, options) => opened.run(command, options), signal);
    } finally {
      await opened.close();
    }
  }

  async #runChecks(run: OpenSandbox["run"], signal?: AbortSignal): Promise<CheckResult[]> {
    const { checks, checkTimeoutMs: timeoutMs } = this.#settings;
    const results: CheckResult[] = [];
    for (const command of checks) {
      const passing = results.every(({ status }) => status === "passed");
      results.push(
        passing
          ? await run(command, { timeoutMs, signal })
          : { command, status: "skipped", durationMs: 0, output: "" },
      );
    }
    return results;
  }

  #finishValidation(
    integration: Integration,
    checks: CheckResult[],
    issue: IntegrationIssue | undefined,
    context: OperationContext | undefined,
    worktreeRemoved = true,
  ): Promise<Integration> {
    const passed = !issue && checks.every(({ status }) => status === "passed");
    return this.#change(
      integration,
      {
        status: passed ? "ready" : "failed",
        checks,
        issues: issue ? [issue] : [],
        ...(worktreeRemoved && { worktreePath: null }),
      },
      { type: "integration.validated", passed },
      context,
    );
  }

  /** The worktree holds only generated files. If it cannot be removed now, `recover` retries. */
  async #removeWorktree({ repositoryRoot }: Project, path: string): Promise<boolean> {
    const { git } = this.#dependencies;
    try {
      if (await git.findWorktree(repositoryRoot, path)) {
        await git.removeWorktree(repositoryRoot, path, { discardChanges: true });
      }
      return true;
    } catch {
      return false;
    }
  }

  async #markIntegrated(
    project: Project,
    { sources }: Integration,
    context: OperationContext | undefined,
  ): Promise<Workspace[]> {
    const { git, unitOfWork } = this.#dependencies;
    const withNewWork: Workspace[] = [];
    for (const { workspaceId, commit } of sources) {
      const workspace = await unitOfWork.read(({ workspaces }) => workspaces.get(workspaceId));
      if (!workspace || workspace.status === "integrated") continue;
      const worktree = await git.findWorktree(project.repositoryRoot, workspace.path);
      if (!worktree || worktree.missing) continue;
      const { head, uncommitted } = await git.inspectWorktree(
        project.repositoryRoot,
        workspace.path,
        commit,
      );
      if (head !== commit || uncommitted.length > 0) {
        withNewWork.push(workspace);
        continue;
      }
      await unitOfWork.write((repositories) =>
        this.#setWorkspaceStatus(repositories, project, workspace, "integrated", context),
      );
    }
    return withNewWork;
  }

  async #setWorkspaceStatus(
    repositories: Repositories,
    project: Project,
    workspace: Workspace,
    status: "integrated" | "active",
    context: OperationContext | undefined,
  ): Promise<void> {
    const updatedAt = this.#dependencies.clock.now();
    const changed = revise(workspace, { status, updatedAt }, undefined);
    await repositories.workspaces.update(changed);
    const { id: workspaceId, revision } = changed;
    await record(
      repositories,
      this.#dependencies,
      project,
      { type: "workspace.changed", payload: { workspaceId, revision, changes: { status } } },
      context,
    );
  }

  /** Fails with `REVISION_CONFLICT` if the integration has changed since it was loaded. */
  #change(
    { id, revision }: Integration,
    changes: {
      status?: IntegrationStatus;
      checks?: CheckResult[];
      issues?: IntegrationIssue[];
      worktreePath?: string | null;
      approvedBy?: string;
    },
    event: IntegrationChange,
    context: OperationContext | undefined,
  ): Promise<Integration> {
    const { unitOfWork, clock } = this.#dependencies;
    return unitOfWork.write(async (repositories) => {
      const current = found(await repositories.integrations.get(id), "Integration", id);
      const { projectId } = current;
      const project = found(await repositories.projects.get(projectId), "Project", projectId);
      const integration = revise(current, { ...changes, updatedAt: clock.now() }, revision);
      await repositories.integrations.update(integration);
      const { type, ...details } = event;
      const payload = { integrationId: id, revision: integration.revision, ...details };
      await record(
        repositories,
        this.#dependencies,
        project,
        { type, payload } as EventBody,
        context,
      );
      return integration;
    });
  }
}

type IntegrationChange =
  | {
      type: "integration.validation_started" | "integration.rolled_back" | "integration.cleaned_up";
    }
  | { type: "integration.validated"; passed: boolean }
  | { type: "integration.approved"; approvedBy: string }
  | { type: "integration.completed"; resultCommit: string };

/** Prerequisites first, then as given. */
function inMergeOrder(
  workspaces: readonly Workspace[],
  { tasks, dependencies }: ProjectState,
): Workspace[] {
  const position = new Map(
    planTasks(tasks, dependencies).map(({ task }, index) => [task.id, index]),
  );
  const positionOf = ({ taskId }: Workspace) =>
    taskId === undefined ? -1 : (position.get(taskId) ?? -1);
  return [...workspaces].sort((a, b) => positionOf(a) - positionOf(b));
}

function resultOf({ id, resultCommit }: Integration): string {
  if (resultCommit === undefined) throw new Error(`Integration ${id} has no merged commit`);
  return resultCommit;
}

function interrupted(message: string): IntegrationIssue {
  return { type: "interrupted", message, files: [] };
}

function outdated(message: string): DomainError {
  return new DomainError("PLAN_OUTDATED", `${message}. Plan the integration again`);
}
