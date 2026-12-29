import { describe, expect, it } from "vitest";
import { cli, commitAll, createRepository, git, withCode, write } from "../support.js";

/** Creates a branch from `main` with the given files, and returns its commit. */
function branch(root: string, name: string, files: Record<string, string>): string {
  git(root, "switch", "--quiet", "--create", name, "main");
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  const commit = commitAll(root, name);
  git(root, "switch", "--quiet", "main");
  return commit;
}

const readme = (changes: Record<number, string>) =>
  ["one", "two", "three", "four", "five"].map((line, i) => `${changes[i] ?? line}\n`).join("");

describe("simulateMerge", () => {
  it("separates files that merge cleanly from real conflicts", async () => {
    const root = createRepository();
    const top = branch(root, "top", { "readme.txt": readme({ 0: "ONE" }) });
    const bottom = branch(root, "bottom", { "readme.txt": readme({ 4: "FIVE" }) });
    const clash = branch(root, "clash", { "readme.txt": readme({ 0: "1" }), "é b.txt": "x" });

    expect((await cli.simulateMerge(root, top, bottom)).conflictingFiles).toEqual([]);
    expect((await cli.simulateMerge(root, top, clash)).conflictingFiles).toEqual(["readme.txt"]);
  });

  it("changes no branch, index or file", async () => {
    const root = createRepository();
    const a = branch(root, "a", { "readme.txt": "a\n" });
    const b = branch(root, "b", { "readme.txt": "b\n" });
    const snapshot = () => [git(root, "for-each-ref"), git(root, "status", "--porcelain=v2", "-b")];
    const before = snapshot();
    await cli.simulateMerge(root, a, b);
    expect(snapshot()).toEqual(before);
  });

  it("does not mistake an unknown commit for a conflict", async () => {
    const root = createRepository();
    await expect(
      cli.simulateMerge(root, git(root, "rev-parse", "main"), "0".repeat(40)),
    ).rejects.toThrow(withCode("GIT_COMMAND_FAILED"));
  });
});

describe("containsChanges", () => {
  it("recognizes merged, squashed and missing work", async () => {
    const root = createRepository();
    const merged = branch(root, "merged", { "a.txt": "a" });
    const squashed = branch(root, "squashed", { "b.txt": "b" });
    const missing = branch(root, "missing", { "c.txt": "c" });
    git(root, "merge", "--quiet", "--no-edit", merged);
    git(root, "merge", "--quiet", "--squash", squashed);
    const main = commitAll(root, "Squashed");

    expect(await cli.isAncestor(root, squashed, main)).toBe(false);
    expect(await cli.containsChanges(root, main, merged)).toBe(true);
    expect(await cli.containsChanges(root, main, squashed)).toBe(true);
    expect(await cli.containsChanges(root, main, missing)).toBe(false);
  });
});

describe("compareWithTarget", () => {
  it("reports what changed on the target since the histories split", async () => {
    const root = createRepository();
    const base = git(root, "rev-parse", "main");
    const work = branch(root, "work", { "mine.txt": "x" });
    git(root, "mv", "old name.txt", "new name.txt");
    commitAll(root, "Rename");
    expect(await cli.compareWithTarget(root, work, "main")).toEqual({
      mergeBase: base,
      commitsBehind: 1,
      targetChangedPaths: ["new name.txt", "old name.txt"],
    });
  });

  it("reports unrelated histories", async () => {
    const root = createRepository();
    git(root, "switch", "--quiet", "--orphan", "unrelated");
    write(root, "x.txt", "x");
    const unrelated = commitAll(root, "Unrelated");
    await expect(cli.compareWithTarget(root, unrelated, "main")).rejects.toThrow(
      withCode("GIT_NO_COMMON_HISTORY"),
    );
  });
});
