export interface Worktree {
  path: string;
  /** True for the repository's main working tree, which must never be removed. */
  primary: boolean;
  /** Git still lists this worktree, but its directory is gone. */
  missing: boolean;
  /** Git refuses to remove it. Users can lock worktrees, for example on a removable drive. */
  locked: boolean;
  /** Git was interrupted while creating this worktree. */
  incomplete: boolean;
}

export interface ChangedFile {
  /** Relative to the repository root, with forward slashes on every platform. */
  path: string;
  /** Set when the file was renamed. */
  previousPath?: string;
  change: "added" | "modified" | "deleted" | "renamed";
  /** Line counts, missing for binary and untracked files. */
  additions?: number;
  deletions?: number;
}

export interface WorktreeInspection {
  head: string;
  /** Missing when HEAD is detached. */
  branch?: string;
  commitsSinceBase: number;
  /** All differences from the base commit: committed, uncommitted and untracked. */
  changedFiles: ChangedFile[];
  /** Files with changes that are not committed, including untracked files. */
  uncommitted: string[];
  /** Files and directories that Git ignores. Deleting the worktree deletes these too. */
  ignored: string[];
  /** HEAD is on no branch or tag, so deleting the worktree could lose its commits. */
  headUnreachable: boolean;
}

/**
 * Git operations that workspaces need. `repositoryRoot` is the project's main working tree.
 * Every operation runs outside database transactions.
 */
export interface GitWorktrees {
  /** Resolves a branch, tag or commit to a full commit ID. */
  resolveCommit(repositoryRoot: string, ref: string): Promise<string>;
  branchExists(repositoryRoot: string, branch: string): Promise<boolean>;
  /** Whether every commit on `branch` is also on `target`. */
  isMerged(repositoryRoot: string, branch: string, target: string): Promise<boolean>;
  deleteBranch(repositoryRoot: string, branch: string): Promise<void>;

  /**
   * Prepares `directory` inside the repository and returns the absolute path for a new worktree
   * in it. Fails if that path already exists or would be outside the repository.
   */
  prepareWorktreePath(repositoryRoot: string, directory: string, name: string): Promise<string>;
  addWorktree(
    repositoryRoot: string,
    worktree: { path: string; branch: string; commit: string },
  ): Promise<void>;
  findWorktree(repositoryRoot: string, path: string): Promise<Worktree | undefined>;
  inspectWorktree(path: string, baseCommit: string): Promise<WorktreeInspection>;
  /**
   * Deletes a worktree's directory, including ignored files. Its branch is kept.
   * Fails if there are uncommitted or untracked files, unless `discardChanges` is set.
   */
  removeWorktree(
    repositoryRoot: string,
    path: string,
    options: { discardChanges: boolean },
  ): Promise<void>;
}
