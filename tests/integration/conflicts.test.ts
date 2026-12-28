import { describe, expect, it } from "vitest";
import { git, write } from "../support.js";
import { readme, setupPair, summary } from "../workspace-support.js";

describe("comparing workspaces", () => {
  it("finds nothing between independent changes", async () => {
    const { one, two, commit, detect } = await setupPair();
    commit(one.path, "one.txt", "1");
    commit(two.path, "two.txt", "2");
    const report = await detect();
    expect(report).toMatchObject({ conflicts: [], resolved: [], skipped: [] });
    expect(report.evidence.map(({ changedPaths }) => changedPaths)).toEqual([
      ["one.txt"],
      ["two.txt"],
    ]);
  });

  it("reports the same file as an overlap, not a conflict, when Git can merge it", async () => {
    const { one, two, commit, detect } = await setupPair();
    commit(one.path, "readme.txt", readme("ONE", "five"));
    commit(two.path, "readme.txt", readme("one", "FIVE"));
    expect(summary(await detect())).toEqual([["file_overlap", "low", ["readme.txt"]]]);
  });

  it("reports a real merge conflict once, apart from files that merge", async () => {
    const { one, two, commit, detect } = await setupPair();
    for (const [path, text] of [
      [one.path, "1"],
      [two.path, "2"],
    ] as const) {
      commit(path, "readme.txt", readme(text, "five"));
      commit(path, "same.txt", "identical");
    }
    const report = await detect();
    expect(summary(report)).toEqual([
      ["merge_conflict", "high", ["readme.txt"]],
      ["file_overlap", "low", ["same.txt"]],
    ]);
    expect(report.conflicts[0]?.suggestion).toContain("resolve");
  });

  it("finds a file that collides with a directory, though no path is shared", async () => {
    const { one, two, commit, detect } = await setupPair();
    commit(one.path, "thing", "a file");
    commit(two.path, "thing/inside.txt", "in a directory");
    expect(summary(await detect())).toEqual([["merge_conflict", "high", ["thing"]]]);
  });

  it("warns that uncommitted changes could not be checked", async () => {
    const { one, two, commit, detect } = await setupPair();
    commit(one.path, "readme.txt", readme("1", "five"));
    write(two.path, "readme.txt", readme("2", "five"));
    const report = await detect();
    expect(summary(report)).toEqual([["file_overlap", "medium", ["readme.txt"]]]);
    expect(report.conflicts[0]?.conflict.description).toContain("uncommitted");
  });

  it("does not count work that one workspace took from the other", async () => {
    const { one, two, commit, detect } = await setupPair();
    commit(one.path, "readme.txt", readme("1", "five"));
    git(two.path, "merge", "--quiet", one.branchName);
    commit(two.path, "two.txt", "2");
    expect(summary(await detect())).toEqual([]);
  });
});

describe("comparing with the target branch", () => {
  it("reports a stale base by how much it matters", async () => {
    const { root, one, two, commit, detect } = await setupPair();
    commit(one.path, "readme.txt", readme("one", "FIVE"));
    commit(two.path, "two.txt", "2");
    commit(root, "readme.txt", readme("ONE", "five"));
    expect(summary(await detect())).toEqual([
      ["stale_base", "medium", ["readme.txt"]],
      ["stale_base", "low", []],
    ]);

    // Changes that arrive from the target are not the workspace's own.
    git(two.path, "merge", "--quiet", "--no-edit", "main");
    const report = await detect();
    expect(summary(report)).toEqual([["stale_base", "medium", ["readme.txt"]]]);
    expect(report.evidence[1]?.changedPaths).toEqual(["two.txt"]);
    expect(report.resolved).toHaveLength(1);
  });

  it("reports a conflict with the target", async () => {
    const { root, one, commit, detect } = await setupPair();
    commit(one.path, "readme.txt", readme("1", "five"));
    commit(root, "readme.txt", readme("2", "five"));
    expect(summary(await detect())).toEqual([
      ["merge_conflict", "high", ["readme.txt"]],
      ["stale_base", "medium", ["readme.txt"]],
      ["stale_base", "low", []],
    ]);
  });
});
