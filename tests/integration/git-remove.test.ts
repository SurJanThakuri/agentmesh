import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addWorktree,
  cli,
  createRepository,
  git,
  linkDirectory,
  temporaryDirectory,
  withCode,
  write,
} from "../support.js";

describe("removeWorktree", () => {
  it("refuses uncommitted and untracked files unless told to discard them", async () => {
    const root = createRepository();
    const { path } = await addWorktree(root);
    write(path, "untracked.txt", "x");
    await expect(cli.removeWorktree(root, path, { discardChanges: false })).rejects.toThrow(
      withCode("WORKTREE_DIRTY"),
    );
    expect(existsSync(join(path, "untracked.txt"))).toBe(true);
    await cli.removeWorktree(root, path, { discardChanges: true });
    expect(readdirSync(dirname(path))).toEqual([".gitignore"]);
    expect(await cli.findWorktree(root, path)).toBeUndefined();
    expect(await cli.branchExists(root, "agentmesh/one")).toBe(true);
  });

  it("refuses the main working tree, unknown paths and worktrees outside the repository", async () => {
    const root = createRepository();
    const outside = join(temporaryDirectory(), "outside");
    git(root, "worktree", "add", "--quiet", "-b", "outside", outside);
    mkdirSync(join(root, "plain"));
    for (const path of [root, join(root, "plain"), outside]) {
      await expect(cli.removeWorktree(root, path, { discardChanges: true })).rejects.toThrow(
        withCode("UNSAFE_PATH"),
      );
      expect(existsSync(path)).toBe(true);
    }
  });

  it("refuses a locked worktree, even when discarding changes", async () => {
    const root = createRepository();
    const { path } = await addWorktree(root);
    git(root, "worktree", "lock", "--reason", "in use", path);
    await expect(cli.removeWorktree(root, path, { discardChanges: true })).rejects.toThrow(
      withCode("WORKTREE_LOCKED"),
    );
    expect(existsSync(join(path, "readme.txt"))).toBe(true);
  });

  it("refuses a worktree with submodules, whose commits may exist nowhere else", async () => {
    const root = createRepository();
    const { path } = await addWorktree(root);
    mkdirSync(join(root, ".git", "worktrees", "one", "modules"));
    await expect(cli.removeWorktree(root, path, { discardChanges: false })).rejects.toThrow(
      withCode("WORKTREE_DIRTY"),
    );
  });

  it.runIf(process.platform === "win32")("deletes nothing while a program uses it", async () => {
    const root = createRepository();
    const { path } = await addWorktree(root);
    const program = spawn(process.execPath, ["-e", "console.log(1); setInterval(() => 0, 1000)"], {
      cwd: path,
    });
    await once(program.stdout, "data");
    await expect(cli.removeWorktree(root, path, { discardChanges: true })).rejects.toThrow(
      withCode("WORKTREE_IN_USE"),
    );
    expect(git(path, "status", "--porcelain")).toBe("");
    program.kill();
    await once(program, "exit");
    await cli.removeWorktree(root, path, { discardChanges: false });
    expect(existsSync(path)).toBe(false);
  });

  it("does not follow links out of the worktree", async () => {
    const root = createRepository();
    const { path } = await addWorktree(root);
    const outside = temporaryDirectory();
    write(outside, "precious.txt", "keep me");
    mkdirSync(join(path, "ignored"));
    linkDirectory(outside, join(path, "ignored", "link"));

    await cli.removeWorktree(root, path, { discardChanges: true });
    expect(readFileSync(join(outside, "precious.txt"), "utf8")).toBe("keep me");
    expect(existsSync(path)).toBe(false);
  });
});
