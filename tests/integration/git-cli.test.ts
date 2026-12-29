import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  addWorktree,
  cli,
  commitAll,
  createRepository,
  DIRECTORY,
  git,
  linkDirectory,
  temporaryDirectory,
  withCode,
  write,
} from "../support.js";

describe("commits and branches", () => {
  it("resolves refs, and does not treat them as options", async () => {
    const root = createRepository();
    const head = git(root, "rev-parse", "HEAD");
    expect(await cli.resolveCommit(root, "main")).toBe(head);
    for (const ref of ["missing", "--all", "--output=x"]) {
      await expect(cli.resolveCommit(root, ref)).rejects.toThrow(withCode("GIT_REF_NOT_FOUND"));
    }
  });

  it("reports whether branches exist and are merged", async () => {
    const root = createRepository();
    git(root, "switch", "--quiet", "--create", "feature");
    expect(await cli.isMerged(root, "feature", "main")).toBe(true);
    write(root, "new.txt", "x");
    commitAll(root, "Feature");
    expect(await cli.isMerged(root, "feature", "main")).toBe(false);
    expect(await cli.branchExists(root, "feature")).toBe(true);
    expect(await cli.branchExists(root, "other")).toBe(false);
    await expect(cli.branchExists(root, "bad..name")).rejects.toThrow(
      withCode("GIT_INVALID_BRANCH_NAME"),
    );
  });

  it("reports a directory that is not a repository", async () => {
    await expect(cli.findWorktree(temporaryDirectory(), "/x")).rejects.toThrow(
      withCode("GIT_COMMAND_FAILED"),
    );
  });
});

describe("process safety", () => {
  it.runIf(process.platform === "win32")("never runs a git.exe from the repository", async () => {
    const root = createRepository();
    copyFileSync(process.execPath, join(root, "git.exe"));
    const guard = process.env["NoDefaultCurrentDirectoryInExePath"];
    const directory = process.cwd();
    delete process.env["NoDefaultCurrentDirectoryInExePath"];
    process.chdir(root);
    onTestFinished(() => {
      process.chdir(directory);
      if (guard !== undefined) process.env["NoDefaultCurrentDirectoryInExePath"] = guard;
    });
    expect(await cli.branchExists(root, "main")).toBe(true);
  });

  it("ignores variables that point Git at another repository", async () => {
    const root = createRepository();
    process.env["GIT_DIR"] = join(temporaryDirectory(), "elsewhere");
    onTestFinished(() => {
      delete process.env["GIT_DIR"];
    });
    expect(await cli.branchExists(root, "main")).toBe(true);
  });
});

describe("worktree paths", () => {
  it.each(["../outside", ".", ".git/worktrees", ".git"])(
    "refuses directory %j",
    async (directory) => {
      const root = createRepository();
      await expect(cli.prepareWorktreePath(root, directory, "one")).rejects.toThrow(
        withCode("UNSAFE_PATH"),
      );
    },
  );

  it.each(["../one", "a/b", ".."])("refuses name %j", async (name) => {
    await expect(cli.prepareWorktreePath(createRepository(), DIRECTORY, name)).rejects.toThrow(
      withCode("UNSAFE_PATH"),
    );
  });

  it("refuses a link that leads outside, without creating anything there", async () => {
    const root = createRepository();
    const outside = temporaryDirectory();
    linkDirectory(outside, join(root, ".agentmesh"));
    await expect(cli.prepareWorktreePath(root, DIRECTORY, "one")).rejects.toThrow(
      withCode("UNSAFE_PATH"),
    );
    expect(readdirSync(outside)).toEqual([]);
  });

  it("refuses an existing path, and hides worktrees from the main working tree", async () => {
    const root = createRepository();
    await addWorktree(root);
    await expect(cli.prepareWorktreePath(root, DIRECTORY, "one")).rejects.toThrow(
      withCode("PATH_EXISTS"),
    );
    expect(git(root, "status", "--porcelain")).toBe("");
  });
});
