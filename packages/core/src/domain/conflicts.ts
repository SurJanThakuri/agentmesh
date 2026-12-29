import type {
  Conflict,
  ConflictType,
  FileOwnership,
  Task,
  TaskDependency,
  UtcTimestamp,
  Uuid,
  Workspace,
} from "@agentmesh-dev/protocol";
import type { WorktreeInspection } from "../git.js";
import { patternsOverlap } from "./path-pattern.js";

/** A problem found now, before it is matched with the ones already recorded. */
export type Finding = Pick<
  Conflict,
  | "key"
  | "type"
  | "severity"
  | "affectedTasks"
  | "affectedWorkspaces"
  | "affectedFiles"
  | "description"
>;

/** What was measured in one workspace. */
export interface WorkspaceEvidence {
  workspace: Workspace;
  head: string;
  /** Where the workspace's history left the target branch. */
  mergeBase: string;
  /** Commits on the target branch that the workspace does not have. */
  commitsBehind: number;
  commitsAhead: number;
  /** Paths the workspace changed since `mergeBase`, including uncommitted and untracked files. */
  changedPaths: string[];
  uncommitted: string[];
  /** Paths changed on the target branch since `mergeBase`. */
  targetChangedPaths: string[];
}

export const suggestions: Record<ConflictType, string> = {
  file_overlap: "Tell both agents about the shared files, and merge one workspace first.",
  merge_conflict: "Merge one side into the other and resolve the listed files by hand.",
  ownership_overlap: "Narrow one of the patterns, or do the tasks one after the other.",
  dependency_conflict: "Merge the prerequisite's work into the dependent workspace.",
  stale_base: "Merge or rebase onto the target branch.",
};

/** Paths that a workspace touched, counting both names of a renamed file. */
export function touchedPaths({ changedFiles }: Pick<WorktreeInspection, "changedFiles">): string[] {
  const paths = changedFiles.flatMap(({ path, previousPath }) =>
    previousPath === undefined ? [path] : [path, previousPath],
  );
  return [...new Set(paths)].sort();
}

const intersection = (a: readonly string[], b: readonly string[]) => {
  const other = new Set(b);
  return a.filter((value) => other.has(value));
};

function finding(
  type: ConflictType,
  workspaces: readonly Workspace[],
  target: string | undefined,
  rest: Pick<Finding, "severity" | "affectedFiles" | "description">,
): Finding {
  const ids = workspaces.map(({ id }) => id).sort();
  return {
    key: [type, ...(target === undefined ? [] : ["target"]), ...ids].join(":"),
    type,
    affectedTasks: [...new Set(workspaces.flatMap(({ taskId }) => taskId ?? []))].sort(),
    affectedWorkspaces: ids,
    ...rest,
  };
}

/** The workspace lacks commits from the target branch. */
export function findStaleBase(evidence: WorkspaceEvidence, target: string): Finding | undefined {
  const { workspace, commitsBehind, changedPaths, targetChangedPaths } = evidence;
  if (commitsBehind === 0) return undefined;
  const shared = intersection(changedPaths, targetChangedPaths);
  return finding("stale_base", [workspace], target, {
    severity: shared.length > 0 ? "medium" : "low",
    affectedFiles: shared,
    description:
      shared.length > 0
        ? `Workspace ${workspace.name} is behind ${target}, and both changed the same files`
        : `Workspace ${workspace.name} is behind ${target}`,
  });
}

/** Git cannot merge the workspace's commits into the target branch. */
export function mergeConflictWithTarget(
  { workspace }: WorkspaceEvidence,
  target: string,
  files: string[],
): Finding {
  return finding("merge_conflict", [workspace], target, {
    severity: "high",
    affectedFiles: files,
    description: `Git reports conflicts merging workspace ${workspace.name} into ${target}`,
  });
}

/** Git cannot merge the commits of two workspaces. */
export function mergeConflictBetween(
  a: WorkspaceEvidence,
  b: WorkspaceEvidence,
  files: string[],
): Finding {
  return finding("merge_conflict", [a.workspace, b.workspace], undefined, {
    severity: "high",
    affectedFiles: files,
    description: `Git reports conflicts merging workspaces ${a.workspace.name} and ${b.workspace.name}`,
  });
}

/**
 * Two workspaces changed the same files. This is only a warning: `conflicting` files, which Git
 * could not merge, are left out because they are reported as a merge conflict.
 *
 * @param mergeable Git could merge the commits of both
 * @param stacked one workspace already contains the other's commits, so only uncommitted changes
 *   to the same files are separate work
 */
export function findFileOverlap(
  a: WorkspaceEvidence,
  b: WorkspaceEvidence,
  {
    conflicting,
    stacked,
    mergeable,
  }: { conflicting: readonly string[]; stacked: boolean; mergeable: boolean },
): Finding | undefined {
  const uncommitted = new Set([
    ...intersection(a.uncommitted, b.changedPaths),
    ...intersection(b.uncommitted, a.changedPaths),
  ]);
  const files = intersection(a.changedPaths, b.changedPaths).filter(
    (path) => !conflicting.includes(path) && (!stacked || uncommitted.has(path)),
  );
  if (files.length === 0) return undefined;

  const unchecked = files.some((path) => uncommitted.has(path));
  const names = `Workspaces ${a.workspace.name} and ${b.workspace.name}`;
  return finding("file_overlap", [a.workspace, b.workspace], undefined, {
    severity: unchecked ? "medium" : "low",
    affectedFiles: files,
    description: unchecked
      ? `${names} changed the same files. Some changes are uncommitted, so Git could not check whether they merge`
      : `${names} changed the same files${mergeable ? ", and Git can merge them" : ""}`,
  });
}

/** A workspace does not contain the work of a task that it depends on. */
export function missingPrerequisite(
  dependent: WorkspaceEvidence,
  prerequisite: WorkspaceEvidence,
): Finding {
  const { workspace } = dependent;
  const base = finding("dependency_conflict", [workspace, prerequisite.workspace], undefined, {
    severity: "medium",
    affectedFiles: prerequisite.changedPaths,
    description: `Workspace ${workspace.name} does not contain the latest commits of its prerequisite, workspace ${prerequisite.workspace.name}`,
  });
  // Unlike the others, this has a direction.
  return { ...base, key: `${base.type}:${workspace.id}:${prerequisite.workspace.id}` };
}

/** Workspaces of tasks that depend on each other directly, as [dependent, prerequisite]. */
export function dependentPairs(
  evidence: readonly WorkspaceEvidence[],
  dependencies: readonly TaskDependency[],
): [WorkspaceEvidence, WorkspaceEvidence][] {
  const ofTask = (id: Uuid) => evidence.filter(({ workspace }) => workspace.taskId === id);
  return dependencies.flatMap(({ taskId, dependsOnTaskId }) =>
    ofTask(taskId).flatMap((dependent) =>
      // A prerequisite without commits of its own has nothing to pass on.
      ofTask(dependsOnTaskId)
        .filter(({ commitsAhead }) => commitsAhead > 0)
        .map((prerequisite): [WorkspaceEvidence, WorkspaceEvidence] => [dependent, prerequisite]),
    ),
  );
}

const ACTIVE_STATUSES: readonly Task["status"][] = ["claimed", "in_progress", "review", "blocked"];

/**
 * Active tasks that declared incompatible patterns. Two `shared` declarations are compatible, and
 * `advisory` ones are compatible with everything.
 */
export function findOwnershipOverlaps(
  tasks: readonly Task[],
  ownerships: readonly FileOwnership[],
  now: UtcTimestamp,
): Finding[] {
  const active = tasks
    .filter(({ status }) => ACTIVE_STATUSES.includes(status))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const declared = new Map(
    active.map(({ id }) => [
      id,
      ownerships.filter(
        ({ taskId, ownershipType, expiresAt }) =>
          taskId === id &&
          ownershipType !== "advisory" &&
          (expiresAt === undefined || expiresAt > now),
      ),
    ]),
  );

  return pairs(active).flatMap(([a, b]) => {
    const overlaps = (declared.get(a.id) ?? []).flatMap((left) =>
      (declared.get(b.id) ?? [])
        .filter(
          (right) =>
            (left.ownershipType === "exclusive" || right.ownershipType === "exclusive") &&
            patternsOverlap(left.pathPattern, right.pathPattern),
        )
        .map((right) => ({ left, right })),
    );
    if (overlaps.length === 0) return [];
    const bothExclusive = overlaps.some(
      ({ left, right }) => left.ownershipType === right.ownershipType,
    );
    const patterns = overlaps.flatMap(({ left, right }) => [left.pathPattern, right.pathPattern]);
    return [
      {
        key: `ownership_overlap:${a.id}:${b.id}`,
        type: "ownership_overlap" as const,
        severity: bothExclusive ? ("medium" as const) : ("low" as const),
        affectedTasks: [a.id, b.id],
        affectedWorkspaces: [],
        affectedFiles: [...new Set(patterns)].sort(),
        description: `Tasks "${a.title}" and "${b.title}" declared ownership of overlapping files`,
      },
    ];
  });
}

export function pairs<T>(items: readonly T[]): [T, T][] {
  return items.flatMap((a, index) => items.slice(index + 1).map((b): [T, T] => [a, b]));
}
