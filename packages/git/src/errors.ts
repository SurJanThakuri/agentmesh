import { AgentMeshError } from "@agentmesh-dev/core";

export type GitErrorCode =
  | "GIT_NOT_FOUND"
  | "NOT_A_REPOSITORY"
  | "GIT_COMMAND_FAILED"
  | "GIT_TIMEOUT"
  | "GIT_OUTPUT_TOO_LARGE"
  | "GIT_REF_NOT_FOUND"
  | "GIT_NO_COMMON_HISTORY"
  | "GIT_INVALID_BRANCH_NAME"
  | "BRANCH_MOVED"
  | "BRANCH_UPDATE_REFUSED"
  | "UNSAFE_PATH"
  | "PATH_EXISTS"
  | "WORKTREE_DIRTY"
  | "WORKTREE_IN_USE"
  | "WORKTREE_LOCKED"
  | "SANDBOX_UNAVAILABLE";

export class GitError extends AgentMeshError<GitErrorCode> {}
