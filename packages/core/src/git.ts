export interface Worktree {
  path: string;
  /** The checked-out commit. */
  head: string;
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

export interface TargetComparison {
  /** The commit where the two histories split. */
  mergeBase: string;
  /** Commits on the target that `head` does not have. */
  commitsBehind: number;
  /** Paths changed on the target since `mergeBase`, counting both names of a renamed file. */
  targetChangedPaths: string[];
}

export interface SimulatedMerge {
  /** Whether Git could not merge everything. */
  conflicted: boolean;
  /** Can be empty even in a conflict, for example about the name of a directory. */
  conflictingFiles: string[];
  /** The tree that the merge would produce. */
  tree: string;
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

  isAncestor(repositoryRoot: string, ancestor: string, descendant: string): Promise<boolean>;
  /** Compares a commit with the target branch's commit. */
  compareWithTarget(
    repositoryRoot: string,
    head: string,
    target: string,
  ): Promise<TargetComparison>;
  /**
   * Merges two commits, given by full ID, without touching any branch, index or working file. Git may store
   * unreferenced objects, which it later cleans up itself.
   */
  simulateMerge(repositoryRoot: string, ours: string, theirs: string): Promise<SimulatedMerge>;
  /**
   * Whether merging `other` into `head` would change nothing. Unlike `isAncestor`, this is also
   * true when the same changes arrived by a squash merge or a rebase.
   */
  containsChanges(repositoryRoot: string, head: string, other: string): Promise<boolean>;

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
  /** Changes inside submodules are not seen. */
  inspectWorktree(
    repositoryRoot: string,
    path: string,
    baseCommit: string,
  ): Promise<WorktreeInspection>;
  /**
   * Deletes a worktree's directory, including ignored files. Its branch is kept. Unless
   * `discardChanges` is set, this fails if there are uncommitted or untracked files, or files
   * whose changes Git does not show.
   */
  removeWorktree(
    repositoryRoot: string,
    path: string,
    options: { discardChanges: boolean },
  ): Promise<void>;
}

/** Git operations that combine workspaces. Only the last two change a branch. */
export interface GitIntegration extends GitWorktrees {
  /** Stores a merge commit that no branch refers to. */
  createMergeCommit(
    repositoryRoot: string,
    commit: { tree: string; parents: readonly [string, string]; message: string },
  ): Promise<string>;
  /** What changed from one commit to another. */
  listChangedFiles(repositoryRoot: string, from: string, to: string): Promise<ChangedFile[]>;
  /** Protects a commit from Git's cleanup, under a private name that is not a branch. */
  keepCommit(repositoryRoot: string, name: string, commit: string): Promise<void>;
  /** Checks out a commit without a branch. */
  addDetachedWorktree(
    repositoryRoot: string,
    worktree: { path: string; commit: string },
  ): Promise<void>;
  /** Branches, remote branches and tags that contain a commit. */
  listRefsContaining(repositoryRoot: string, commit: string): Promise<string[]>;

  /**
   * Moves a branch from one commit to a later one, and updates the files wherever it is checked
   * out. Fails without changing anything if the branch is no longer at `from`, or if uncommitted,
   * untracked or ignored files would be overwritten.
   */
  fastForwardBranch(
    repositoryRoot: string,
    branch: string,
    move: { from: string; to: string },
  ): Promise<void>;
  /** Moves a branch from one commit to an earlier one, with the same protection. */
  moveBranchBack(
    repositoryRoot: string,
    branch: string,
    move: { from: string; to: string },
  ): Promise<void>;
}
