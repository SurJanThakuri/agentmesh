import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ChangedFile, GitWorktrees, Worktree, WorktreeInspection } from "@agentmesh/core";
import { GitError } from "./errors.js";
import { parseDiff, parseStatus, parseWorktreeList } from "./parse.js";
import { isInside, prepareWorktreePath, realPath, samePath } from "./paths.js";
import { runGit } from "./run-git.js";

/** Checking out or deleting a large repository can be slow. */
const WORKTREE_TIMEOUT_MS = 10 * 60_000;

/** Git writes this lock while it creates a worktree and removes it when finished. */
const INITIALIZING = "initializing";

/** Implements worktree operations with the installed Git, version 2.36 or newer. */
export class GitCli implements GitWorktrees {
  async resolveCommit(repositoryRoot: string, ref: string): Promise<string> {
    const { exitCode, stdout } = await runGit(
      repositoryRoot,
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`],
      { expectedExitCodes: [0, 1] },
    );
    if (exitCode !== 0) throw new GitError("GIT_REF_NOT_FOUND", `${ref} is not a known commit`);
    return stdout.trim();
  }

  async branchExists(repositoryRoot: string, branch: string): Promise<boolean> {
    await assertBranchName(repositoryRoot, branch);
    const { exitCode } = await runGit(
      repositoryRoot,
      ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
      { expectedExitCodes: [0, 1] },
    );
    return exitCode === 0;
  }

  async isMerged(repositoryRoot: string, branch: string, target: string): Promise<boolean> {
    const [branchCommit, targetCommit] = await Promise.all([
      this.resolveCommit(repositoryRoot, `refs/heads/${branch}`),
      this.resolveCommit(repositoryRoot, target),
    ]);
    const { exitCode } = await runGit(
      repositoryRoot,
      ["merge-base", "--is-ancestor", branchCommit, targetCommit],
      { expectedExitCodes: [0, 1] },
    );
    return exitCode === 0;
  }

  async deleteBranch(repositoryRoot: string, branch: string): Promise<void> {
    await assertBranchName(repositoryRoot, branch);
    await runGit(repositoryRoot, ["branch", "--delete", "--force", "--", branch]);
  }

  prepareWorktreePath(repositoryRoot: string, directory: string, name: string): Promise<string> {
    return prepareWorktreePath(repositoryRoot, directory, name);
  }

  async addWorktree(
    repositoryRoot: string,
    { path, branch, commit }: { path: string; branch: string; commit: string },
  ): Promise<void> {
    await assertBranchName(repositoryRoot, branch);
    await runGit(
      repositoryRoot,
      ["worktree", "add", "--quiet", "--no-track", "-b", branch, "--", path, commit],
      { timeoutMs: WORKTREE_TIMEOUT_MS },
    );
  }

  async findWorktree(repositoryRoot: string, path: string): Promise<Worktree | undefined> {
    const { stdout } = await runGit(repositoryRoot, ["worktree", "list", "--porcelain", "-z"]);
    const entries = parseWorktreeList(stdout);
    const index = entries.findIndex((entry) => samePath(entry.path, path));
    const entry = entries[index];
    if (!entry) return undefined;
    return {
      path: resolve(entry.path),
      primary: index === 0,
      missing: entry.prunable || !existsSync(entry.path),
      locked: entry.lockReason !== undefined,
      incomplete: entry.lockReason === INITIALIZING,
    };
  }

  async inspectWorktree(path: string, baseCommit: string): Promise<WorktreeInspection> {
    const base = await this.resolveCommit(path, baseCommit);
    const [statusOutput, diffOutput, countOutput] = await Promise.all([
      runGit(path, [
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--untracked-files=all",
        "--ignored=matching",
      ]),
      runGit(path, ["diff", "--raw", "--numstat", "-z", "-M", "--no-ext-diff", base, "--"]),
      runGit(path, ["rev-list", "--count", `${base}..HEAD`]),
    ]);
    const { head, branch, changed, untracked, ignored } = parseStatus(statusOutput.stdout);
    const untrackedFiles = untracked.map((file): ChangedFile => ({ path: file, change: "added" }));

    return {
      head,
      ...(branch !== undefined && { branch }),
      commitsSinceBase: Number(countOutput.stdout),
      changedFiles: [...parseDiff(diffOutput.stdout), ...untrackedFiles].sort((a, b) =>
        a.path < b.path ? -1 : 1,
      ),
      uncommitted: [...changed, ...untracked].sort(),
      ignored,
      headUnreachable: branch === undefined && !(await isReachable(path, head)),
    };
  }

  /**
   * Git for Windows follows directory junctions when it removes a worktree, and so deletes files
   * outside it. Package managers create such links, so this deletes the directory without Git.
   */
  async removeWorktree(
    repositoryRoot: string,
    path: string,
    { discardChanges }: { discardChanges: boolean },
  ): Promise<void> {
    // Trust Git's own records, not the caller, about what this path is.
    const worktree = await this.findWorktree(repositoryRoot, path);
    if (!worktree || worktree.primary) {
      throw new GitError("UNSAFE_PATH", `${path} is not a removable worktree of this repository`);
    }
    if (worktree.locked && !(worktree.incomplete && discardChanges)) {
      throw new GitError("WORKTREE_LOCKED", `${path} is locked by Git`);
    }

    let discarded: string | undefined;
    if (!worktree.missing) {
      const [root, target] = await Promise.all([realPath(repositoryRoot), realPath(path)]);
      if (!isInside(root, target)) {
        throw new GitError("UNSAFE_PATH", `${path} is outside the repository`);
      }
      if (!discardChanges) await assertClean(path);
      discarded = await moveAside(worktree.path);
    }

    // The directory is gone, so this only clears Git's records. The second --force overrides
    // Git's lock on a half-created worktree.
    const force = worktree.incomplete ? ["--force", "--force"] : [];
    await runGit(repositoryRoot, ["worktree", "remove", ...force, "--", worktree.path]);
    if (discarded !== undefined) {
      await rm(discarded, { recursive: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}

async function assertClean(path: string): Promise<void> {
  const [status, gitDirectory] = await Promise.all([
    runGit(path, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]),
    runGit(path, ["rev-parse", "--absolute-git-dir"]),
  ]);
  if (status.stdout !== "") {
    throw new GitError("WORKTREE_DIRTY", `${path} has uncommitted or untracked files`);
  }
  // A worktree's submodule repositories are deleted with it, including commits never pushed.
  if (existsSync(join(gitDirectory.stdout.trim(), "modules"))) {
    throw new GitError("WORKTREE_DIRTY", `${path} contains submodules`);
  }
}

/** Renaming either fully succeeds or, if a program is using the directory, changes nothing. */
async function moveAside(path: string): Promise<string> {
  const destination = `${path}.removed-${randomUUID()}`;
  try {
    await rename(path, destination);
  } catch (cause) {
    throw new GitError(
      "WORKTREE_IN_USE",
      `${path} could not be removed. Close any program that is using it`,
      { cause },
    );
  }
  return destination;
}

async function assertBranchName(repositoryRoot: string, branch: string): Promise<void> {
  const { exitCode } = await runGit(repositoryRoot, ["check-ref-format", `refs/heads/${branch}`], {
    expectedExitCodes: [0, 1],
  });
  if (exitCode !== 0 || branch.startsWith("-")) {
    throw new GitError("GIT_INVALID_BRANCH_NAME", `${branch} is not a valid branch name`);
  }
}

async function isReachable(path: string, commit: string): Promise<boolean> {
  const refs = ["refs/heads", "refs/remotes", "refs/tags"];
  const { stdout } = await runGit(path, [
    "for-each-ref",
    "--count=1",
    "--contains",
    commit,
    ...refs,
  ]);
  return stdout !== "";
}
