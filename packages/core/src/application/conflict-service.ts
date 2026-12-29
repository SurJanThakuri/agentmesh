import type { Conflict, ConflictStatus, Project, Uuid, Workspace } from "@agentmesh/protocol";
import {
  dependentPairs,
  findFileOverlap,
  findOwnershipOverlaps,
  findStaleBase,
  mergeConflictBetween,
  mergeConflictWithTarget,
  missingPrerequisite,
  pairs,
  suggestions,
  touchedPaths,
  type Finding,
  type WorkspaceEvidence,
} from "../domain/conflicts.js";
import { DomainError } from "../errors.js";
import type { GitWorktrees } from "../git.js";
import type { Repositories } from "../repositories.js";
import {
  found,
  record,
  revise,
  type OperationContext,
  type ServiceDependencies,
} from "./support.js";

export interface ConflictServiceDependencies extends ServiceDependencies {
  git: GitWorktrees;
}

export interface ConflictReport {
  /** The branch that workspaces were compared with, and its commit at the time. */
  target: { branch: string; commit: string };
  /** Problems that exist now, most severe first. Includes ones the user chose to ignore. */
  conflicts: { conflict: Conflict; suggestion: string }[];
  /** Conflicts from earlier detections that no longer exist. */
  resolved: Conflict[];
  /** What was measured in each workspace. */
  evidence: WorkspaceEvidence[];
  /** Workspaces that could not be checked, so problems involving them may be missing. */
  skipped: { workspace: Workspace; reason: string }[];
}

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };

/**
 * Finds problems between parallel work. It reports only what Git and the records show: overlapping
 * paths are a warning, a merge conflict is what Git itself reports, and nothing here can tell
 * whether changes that merge cleanly also work together.
 */
export class ConflictService {
  readonly #dependencies: ConflictServiceDependencies;

  constructor(dependencies: ConflictServiceDependencies) {
    this.#dependencies = dependencies;
  }

  /**
   * Checks the project now and records what changed since the last detection. Working files and
   * branches are not touched. Merges are simulated from commits, so uncommitted work is compared
   * only by path.
   */
  async detect(projectId: Uuid, context?: OperationContext): Promise<ConflictReport> {
    const { unitOfWork, git, clock } = this.#dependencies;
    const { project, workspaces, tasks, dependencies, ownerships } = await unitOfWork.read(
      async (repositories) => ({
        project: found(await repositories.projects.get(projectId), "Project", projectId),
        workspaces: await repositories.workspaces.list(projectId),
        tasks: await repositories.tasks.list(projectId),
        dependencies: await repositories.dependencies.list(projectId),
        ownerships: await repositories.ownerships.list(projectId),
      }),
    );
    const branch = project.defaultBranch;
    const target = { branch, commit: await git.resolveCommit(project.repositoryRoot, branch) };

    const { evidence, skipped } = await this.#measure(project, workspaces, target.commit);
    const findings = [
      ...findOwnershipOverlaps(tasks, ownerships, clock.now()),
      ...(await this.#compareWithTarget(project, evidence, target)),
      ...(await this.#compareWithEachOther(project, evidence)),
    ];
    for (const [dependent, prerequisite] of dependentPairs(evidence, dependencies)) {
      const contained = await git.containsChanges(
        project.repositoryRoot,
        dependent.head,
        prerequisite.head,
      );
      if (!contained) findings.push(missingPrerequisite(dependent, prerequisite));
    }

    const unchecked = new Set(skipped.map(({ workspace }) => workspace.id));
    const { current, resolved } = await unitOfWork.write((repositories) =>
      this.#save(repositories, project, findings, unchecked, context),
    );
    return {
      target,
      conflicts: current
        .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
        .map((conflict) => ({ conflict, suggestion: suggestions[conflict.type] })),
      resolved,
      evidence,
      skipped,
    };
  }

  /** Recorded conflicts, newest first, as of the last detection. */
  list(projectId: Uuid, filter?: { status?: ConflictStatus }): Promise<Conflict[]> {
    return this.#dependencies.unitOfWork.read(({ conflicts }) => conflicts.list(projectId, filter));
  }

  /** Marks a conflict as dealt with. If it still exists, the next detection reports it again. */
  resolve(id: Uuid, context?: OperationContext): Promise<Conflict> {
    return this.#close(id, "resolved", context);
  }

  /** Accepts a conflict. It is reported again only if its severity or files change. */
  ignore(id: Uuid, context?: OperationContext): Promise<Conflict> {
    return this.#close(id, "ignored", context);
  }

  async #measure(
    project: Project,
    workspaces: readonly Workspace[],
    targetCommit: string,
  ): Promise<Pick<ConflictReport, "evidence" | "skipped">> {
    const { git } = this.#dependencies;
    const root = project.repositoryRoot;
    const evidence: WorkspaceEvidence[] = [];
    const skipped: ConflictReport["skipped"] = [];

    for (const workspace of workspaces) {
      if (workspace.status === "archived" || workspace.status === "integrated") continue;
      const skip = (reason: string) => skipped.push({ workspace, reason });
      if (workspace.status === "creating") {
        skip("It is still being created");
        continue;
      }
      try {
        const worktree = await git.findWorktree(root, workspace.path);
        if (!worktree || worktree.missing || worktree.incomplete) {
          skip("Its worktree is missing or incomplete");
          continue;
        }
        const head = await git.resolveCommit(workspace.path, "HEAD");
        const fork = await git.compareWithTarget(root, head, targetCommit);
        // Compare with the fork point, not the original base, so that commits merged in from the
        // target branch do not count as this workspace's changes.
        const inspection = await git.inspectWorktree(workspace.path, fork.mergeBase);
        evidence.push({
          workspace,
          ...fork,
          head: inspection.head,
          commitsAhead: inspection.commitsSinceBase,
          changedPaths: touchedPaths(inspection),
          uncommitted: inspection.uncommitted,
        });
      } catch (error) {
        skip(error instanceof Error ? error.message : String(error));
      }
    }
    return { evidence, skipped };
  }

  async #compareWithTarget(
    project: Project,
    evidence: readonly WorkspaceEvidence[],
    target: ConflictReport["target"],
  ): Promise<Finding[]> {
    const findings: Finding[] = [];
    for (const item of evidence) {
      const stale = findStaleBase(item, target.branch);
      if (!stale) continue;
      findings.push(stale);
      if (item.commitsAhead === 0) continue;
      const files = await this.#conflictingFiles(project, item.head, target.commit);
      if (files.length > 0) findings.push(mergeConflictWithTarget(item, target.branch, files));
    }
    return findings;
  }

  async #compareWithEachOther(
    project: Project,
    evidence: readonly WorkspaceEvidence[],
  ): Promise<Finding[]> {
    const { git } = this.#dependencies;
    const root = project.repositoryRoot;
    const findings: Finding[] = [];
    // Merge every pair, not only those sharing a path: a file in one workspace can collide with a
    // directory of the same name in another.
    for (const [a, b] of pairs(evidence)) {
      const bothHaveCommits = a.commitsAhead > 0 && b.commitsAhead > 0;
      const stacked =
        !bothHaveCommits ||
        (await git.isAncestor(root, a.head, b.head)) ||
        (await git.isAncestor(root, b.head, a.head));
      const conflicting = stacked ? [] : await this.#conflictingFiles(project, a.head, b.head);
      if (conflicting.length > 0) findings.push(mergeConflictBetween(a, b, conflicting));
      const overlap = findFileOverlap(a, b, { conflicting, stacked });
      if (overlap) findings.push(overlap);
    }
    return findings;
  }

  async #conflictingFiles(project: Project, ours: string, theirs: string): Promise<string[]> {
    const { conflictingFiles } = await this.#dependencies.git.simulateMerge(
      project.repositoryRoot,
      ours,
      theirs,
    );
    return conflictingFiles;
  }

  async #save(
    repositories: Repositories,
    project: Project,
    findings: readonly Finding[],
    unchecked: ReadonlySet<Uuid>,
    context: OperationContext | undefined,
  ): Promise<{ current: Conflict[]; resolved: Conflict[] }> {
    const { clock, ids } = this.#dependencies;
    const known = new Map(
      (await repositories.conflicts.listUnresolved(project.id)).map((item) => [item.key, item]),
    );
    const current: Conflict[] = [];
    const resolved: Conflict[] = [];

    for (const finding of findings) {
      const previous = known.get(finding.key);
      known.delete(finding.key);
      if (previous && isSameProblem(previous, finding)) {
        current.push(previous);
        continue;
      }
      let conflict: Conflict;
      if (previous) {
        conflict = revise(previous, { ...finding, status: "open", resolvedAt: null }, undefined);
        await repositories.conflicts.update(conflict);
      } else {
        conflict = {
          id: ids.next(),
          projectId: project.id,
          ...finding,
          status: "open",
          revision: 1,
          createdAt: clock.now(),
        };
        await repositories.conflicts.insert(conflict);
      }
      await record(
        repositories,
        this.#dependencies,
        project,
        { type: "conflict.detected", payload: { conflict } },
        context,
      );
      current.push(conflict);
    }

    for (const conflict of known.values()) {
      // Not finding a problem proves nothing if a workspace it involves could not be checked.
      if (conflict.affectedWorkspaces.some((id) => unchecked.has(id))) current.push(conflict);
      else
        resolved.push(await this.#setStatus(repositories, project, conflict, "resolved", context));
    }
    return { current, resolved };
  }

  #close(
    id: Uuid,
    status: "resolved" | "ignored",
    context: OperationContext | undefined,
  ): Promise<Conflict> {
    return this.#dependencies.unitOfWork.write(async (repositories) => {
      const conflict = found(await repositories.conflicts.get(id), "Conflict", id);
      if (conflict.status === status) return conflict;
      if (conflict.status === "resolved") {
        throw new DomainError("INVALID_TRANSITION", "The conflict has already been resolved");
      }
      const { projectId } = conflict;
      const project = found(await repositories.projects.get(projectId), "Project", projectId);
      return this.#setStatus(repositories, project, conflict, status, context);
    });
  }

  async #setStatus(
    repositories: Repositories,
    project: Project,
    conflict: Conflict,
    status: "resolved" | "ignored",
    context: OperationContext | undefined,
  ): Promise<Conflict> {
    const resolvedAt = status === "resolved" ? this.#dependencies.clock.now() : null;
    const changed = revise(conflict, { status, resolvedAt }, undefined);
    await repositories.conflicts.update(changed);
    const change = { conflictId: conflict.id, revision: changed.revision };
    await record(
      repositories,
      this.#dependencies,
      project,
      { type: status === "resolved" ? "conflict.resolved" : "conflict.ignored", payload: change },
      context,
    );
    return changed;
  }
}

/** Descriptions are left out, because they add nothing that the other fields do not show. */
function isSameProblem(previous: Conflict, finding: Finding): boolean {
  return (
    previous.severity === finding.severity &&
    previous.affectedFiles.join("\0") === finding.affectedFiles.join("\0")
  );
}
