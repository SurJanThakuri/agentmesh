import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  touchedPaths,
  type ChangedFile,
  type GitIntegration,
  type SimulatedMerge,
  type TargetComparison,
  type Worktree,
  type WorktreeInspection,
} from "@agentmesh-dev/core";
import { GitError } from "./errors.js";
import { parseDiff, parseStatus, parseUnwatched, parseWorktreeList } from "./parse.js";
import {
  findGitDirectory,
  findObstacles,
  isInside,
  prepareWorktreePath,
  realPath,
  samePath,
} from "./paths.js";
import { runGit, type GitResult, type RunGitOptions } from "./run-git.js";

/** Checking out or deleting a large repository can be slow. */
const WORKTREE_TIMEOUT_MS = 10 * 60_000;

const PUBLIC_REFS = ["refs/heads", "refs/remotes", "refs/tags"];
/** Looking for changes inside a nested repository would run commands from its settings. */
const SKIP_NESTED = "--ignore-submodules=dirty";
const DIFF = ["diff", "--raw", "--numstat", "-z", "-M", "--no-ext-diff", SKIP_NESTED];

/** Holds the commits of integrations. Not a branch, and not pushed by default. */
const INTEGRATION_REFS = "refs/agentmesh/integrations";

/** Git writes this lock while it creates a worktree and removes it when finished. */
const INITIALIZING = "initializing";

/** Implements worktree operations with the installed Git, version 2.38 or newer. */
export class GitCli implements GitIntegration {
  /** The main working tree of the repository that contains `directory`, even from a worktree. */
  async findRepositoryRoot(directory: string): Promise<string> {
    const { stdout } = await runGit(directory, ["worktree", "list", "--porcelain", "-z"]).catch(
      (cause: unknown) => {
        if (cause instanceof GitError && cause.code !== "GIT_COMMAND_FAILED") throw cause;
        throw new GitError("NOT_A_REPOSITORY", `${directory} is not in a Git repository`, {
          cause,
        });
      },
    );
    const [main] = parseWorktreeList(stdout);
    if (!main || main.bare) {
      throw new GitError("NOT_A_REPOSITORY", `${directory} belongs to a repository without files`);
    }
    return realPath(main.path);
  }

  /** The remote's default branch, or else `main` or `master`, if it exists here. */
  async mainBranch(repositoryRoot: string): Promise<string | undefined> {
    const prefix = "refs/remotes/origin/";
    const { stdout } = await runGit(repositoryRoot, ["symbolic-ref", "--quiet", `${prefix}HEAD`], {
      expectedExitCodes: [0, 1],
    });
    const remote = stdout.trim();
    for (const name of [
      remote.startsWith(prefix) ? remote.slice(prefix.length) : "",
      "main",
      "master",
    ]) {
      if (name !== "" && (await this.branchExists(repositoryRoot, name))) return name;
    }
    return undefined;
  }

  /** The checked-out branch, or `undefined` if a commit is checked out directly. */
  async currentBranch(directory: string): Promise<string | undefined> {
    const { exitCode, stdout } = await runGit(
      directory,
      ["symbolic-ref", "--quiet", "--short", "HEAD"],
      { expectedExitCodes: [0, 1] },
    );
    return exitCode === 0 ? stdout.trim() : undefined;
  }

  async version(): Promise<string> {
    const { stdout } = await runGit(process.cwd(), ["--version"]);
    return /\d+(?:\.\d+)+/.exec(stdout)?.[0] ?? stdout.trim();
  }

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
    return this.isAncestor(repositoryRoot, branchCommit, targetCommit);
  }

  async isAncestor(repositoryRoot: string, ancestor: string, descendant: string): Promise<boolean> {
    const { exitCode } = await runGit(
      repositoryRoot,
      ["merge-base", "--is-ancestor", ancestor, descendant],
      { expectedExitCodes: [0, 1] },
    );
    return exitCode === 0;
  }

  async compareWithTarget(
    repositoryRoot: string,
    head: string,
    target: string,
  ): Promise<TargetComparison> {
    const { stdout } = await runGit(repositoryRoot, ["merge-base", head, target], {
      expectedExitCodes: [0, 1],
    });
    const mergeBase = stdout.trim();
    if (mergeBase === "") {
      throw new GitError("GIT_NO_COMMON_HISTORY", `${head} and ${target} have no common history`);
    }
    const [diff, count] = await Promise.all([
      runGit(repositoryRoot, [...DIFF, mergeBase, target, "--"]),
      runGit(repositoryRoot, ["rev-list", "--count", `${head}..${target}`]),
    ]);
    return {
      mergeBase,
      commitsBehind: Number(count.stdout),
      targetChangedPaths: touchedPaths({ changedFiles: parseDiff(diff.stdout) }),
    };
  }

  async simulateMerge(
    repositoryRoot: string,
    ours: string,
    theirs: string,
  ): Promise<SimulatedMerge> {
    if (![ours, theirs].every((commit) => /^[0-9a-f]{40,64}$/.test(commit))) {
      throw new GitError("GIT_REF_NOT_FOUND", "Only full commit IDs can be merged");
    }
    const { exitCode, stdout } = await runGit(
      repositoryRoot,
      ["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages", ours, theirs],
      { expectedExitCodes: [0, 1] },
    );
    const [tree = "", ...files] = stdout.split("\0").filter((item) => item !== "");
    // Git also exits with 1 for a commit it does not know, which must not look like a conflict.
    if (!/^[0-9a-f]{40,64}$/.test(tree)) {
      throw new GitError("GIT_COMMAND_FAILED", `Git could not merge ${ours} and ${theirs}`);
    }
    // When a file collides with a directory, Git lists it as `path~commit`. Report the real path.
    const suffix = new RegExp(`~(?:${ours}|${theirs})(?:_\\d+)?$`);
    const paths = files.map((file) => file.replace(suffix, ""));
    // Git warns that a conflict need not name any file, so only the exit code is reliable.
    return { tree, conflicted: exitCode === 1, conflictingFiles: [...new Set(paths)].sort() };
  }

  async containsChanges(repositoryRoot: string, head: string, other: string): Promise<boolean> {
    if (await this.isAncestor(repositoryRoot, other, head)) return true;
    const [{ tree, conflicted }, current] = await Promise.all([
      this.simulateMerge(repositoryRoot, head, other),
      runGit(repositoryRoot, ["rev-parse", "--verify", `${head}^{tree}`]),
    ]);
    return !conflicted && current.stdout.trim() === tree;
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
      head: entry.head,
      primary: index === 0,
      missing: entry.prunable || !existsSync(entry.path),
      locked: entry.lockReason !== undefined,
      incomplete: entry.lockReason === INITIALIZING,
    };
  }

  async inspectWorktree(
    repositoryRoot: string,
    path: string,
    baseCommit: string,
  ): Promise<WorktreeInspection> {
    const base = await this.resolveCommit(repositoryRoot, baseCommit);
    const run = await gitIn(repositoryRoot, path);
    const [statusOutput, diffOutput, countOutput] = await Promise.all([
      run([
        "status",
        SKIP_NESTED,
        "--porcelain=v2",
        "-z",
        "--branch",
        "--untracked-files=all",
        "--ignored=matching",
      ]),
      run([...DIFF, base, "--"]),
      run(["rev-list", "--count", `${base}..HEAD`]),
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
      headUnreachable: branch === undefined && !(await isReachable(repositoryRoot, head)),
    };
  }

  async listChangedFiles(repositoryRoot: string, from: string, to: string): Promise<ChangedFile[]> {
    const { stdout } = await runGit(repositoryRoot, [...DIFF, from, to, "--"]);
    return parseDiff(stdout);
  }

  async createMergeCommit(
    repositoryRoot: string,
    { tree, parents, message }: { tree: string; parents: readonly string[]; message: string },
  ): Promise<string> {
    const { stdout } = await runGit(repositoryRoot, [
      "commit-tree",
      ...parents.flatMap((parent) => ["-p", parent]),
      "-m",
      message,
      tree,
    ]);
    return stdout.trim();
  }

  async keepCommit(repositoryRoot: string, name: string, commit: string): Promise<void> {
    await runGit(repositoryRoot, ["update-ref", `${INTEGRATION_REFS}/${name}`, commit]);
  }

  async addDetachedWorktree(
    repositoryRoot: string,
    { path, commit }: { path: string; commit: string },
  ): Promise<void> {
    await runGit(repositoryRoot, ["worktree", "add", "--quiet", "--detach", "--", path, commit], {
      timeoutMs: WORKTREE_TIMEOUT_MS,
    });
  }

  async listRefsContaining(repositoryRoot: string, commit: string): Promise<string[]> {
    const { stdout } = await runGit(repositoryRoot, [
      "for-each-ref",
      "--format=%(refname)",
      "--contains",
      commit,
      ...PUBLIC_REFS,
    ]);
    return stdout.split("\n").filter((ref) => ref !== "");
  }

  async fastForwardBranch(
    repositoryRoot: string,
    branch: string,
    { from, to }: { from: string; to: string },
  ): Promise<void> {
    await this.#moveBranch(repositoryRoot, branch, { from, to }, (run) =>
      run === undefined
        ? // Unlike `update-ref`, this also refuses a branch that is being rebased somewhere.
          runGit(repositoryRoot, [
            "fetch",
            "--quiet",
            "--no-write-fetch-head",
            "--no-prune",
            "--no-tags",
            "--no-recurse-submodules",
            ".",
            `${to}:refs/heads/${branch}`,
          ])
        : run(
            // Git would otherwise overwrite ignored files, such as `.env`.
            ["merge", "--quiet", "--ff-only", "--no-autostash", "--no-overwrite-ignore", to],
            { timeoutMs: WORKTREE_TIMEOUT_MS },
          ),
    );
  }

  async moveBranchBack(
    repositoryRoot: string,
    branch: string,
    { from, to }: { from: string; to: string },
  ): Promise<void> {
    await this.#moveBranch(repositoryRoot, branch, { from, to }, async (run, checkedOutAt) => {
      if (run === undefined) {
        await runGit(repositoryRoot, ["update-ref", `refs/heads/${branch}`, to, from]);
        return;
      }
      // `--keep` stops if a file with uncommitted changes would have to change, but overwrites
      // ignored files.
      const changes = await this.listChangedFiles(repositoryRoot, from, to);
      const obstacles = await findObstacles(
        checkedOutAt,
        changes
          .filter(({ change }) => change === "added" || change === "renamed")
          .map(({ path }) => path),
        changes.flatMap(({ path, previousPath, change }) =>
          change === "deleted" ? [path] : (previousPath ?? []),
        ),
      );
      if (obstacles.length > 0) {
        const shown = obstacles.slice(0, 5).join(", ");
        throw new Error(`These files would be overwritten: ${shown}`);
      }
      await run(["reset", "--quiet", "--keep", to], { timeoutMs: WORKTREE_TIMEOUT_MS });
    });
  }

  /** @param move receives a way to run Git where the branch is checked out, if it is */
  async #moveBranch(
    repositoryRoot: string,
    branch: string,
    { from, to }: { from: string; to: string },
    move: (run: Run | undefined, checkedOutAt: string) => Promise<unknown>,
  ): Promise<void> {
    const ref = `refs/heads/${branch}`;
    const { stdout } = await runGit(repositoryRoot, ["worktree", "list", "--porcelain", "-z"]);
    const checkedOutAt = parseWorktreeList(stdout).find((entry) => entry.branch === ref)?.path;
    if ((await this.resolveCommit(repositoryRoot, ref)) !== from) {
      throw new GitError("BRANCH_MOVED", `Branch ${branch} is no longer at ${from}`);
    }
    try {
      if (checkedOutAt === undefined) await move(undefined, "");
      else await move(await gitIn(repositoryRoot, checkedOutAt), checkedOutAt);
    } catch (cause) {
      const details = cause instanceof Error ? cause.message : String(cause);
      throw new GitError("BRANCH_UPDATE_REFUSED", `Git did not move ${branch}. ${details}`, {
        cause,
      });
    }
    if ((await this.resolveCommit(repositoryRoot, ref)) !== to) {
      throw new GitError("BRANCH_MOVED", `Branch ${branch} was changed by something else`);
    }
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
      if (!discardChanges) await assertClean(repositoryRoot, path);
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

type Run = (args: readonly string[], options?: RunGitOptions) => Promise<GitResult>;

/** Runs Git in the main working tree or a worktree, with the settings of this repository only. */
async function gitIn(repositoryRoot: string, path: string): Promise<Run> {
  const gitDirectory = samePath(repositoryRoot, path)
    ? undefined
    : await findGitDirectory(await commonDirectory(repositoryRoot), path);
  return (args, options) => runGit(path, args, { ...options, gitDirectory });
}

async function commonDirectory(repositoryRoot: string): Promise<string> {
  const { stdout } = await runGit(repositoryRoot, [
    ...["rev-parse", "--path-format=absolute", "--git-common-dir"],
  ]);
  return stdout.replace(/\r?\n$/, "");
}

async function assertClean(repositoryRoot: string, path: string): Promise<void> {
  const run = await gitIn(repositoryRoot, path);
  const [status, index, gitDirectory] = await Promise.all([
    run(["status", SKIP_NESTED, "--porcelain=v2", "-z", "--untracked-files=all"]),
    run(["ls-files", "-v", "--stage", "-z"]),
    findGitDirectory(await commonDirectory(repositoryRoot), path),
  ]);
  if (status.stdout !== "") {
    throw new GitError("WORKTREE_DIRTY", `${path} has uncommitted or untracked files`);
  }
  // A worktree's submodule repositories are deleted with it, including commits never pushed.
  if (existsSync(join(gitDirectory, "modules"))) {
    throw new GitError("WORKTREE_DIRTY", `${path} contains submodules`);
  }
  for (const file of parseUnwatched(index.stdout)) {
    const target = join(path, file);
    // An empty directory is a submodule that was never filled.
    const content = await readdir(target).catch(() => (existsSync(target) ? [file] : []));
    if (content.length > 0) {
      throw new GitError("WORKTREE_DIRTY", `Git does not show whether ${file} has changes`);
    }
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
  const { stdout } = await runGit(path, [
    "for-each-ref",
    "--count=1",
    "--contains",
    commit,
    ...PUBLIC_REFS,
  ]);
  return stdout !== "";
}
