import type { WorkspaceStatus } from "@agentmesh-dev/protocol";

/**
 * The status a workspace should have, given what is actually on disk.
 * `clean` is undefined when there is no usable worktree.
 */
export function observedWorkspaceStatus(
  current: WorkspaceStatus,
  clean: boolean | undefined,
): WorkspaceStatus {
  if (current === "archived" || current === "integrated") return current;
  if (clean === undefined) return "failed";
  if (!clean) return "dirty";
  return current === "ready_for_integration" ? current : "active";
}
