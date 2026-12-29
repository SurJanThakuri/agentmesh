import { describe, expect, it } from "vitest";
import { addWorktree, cli, commitAll, createRepository, git, write } from "../support.js";

describe("inspectWorktree", () => {
  it("reports a new worktree as clean", async () => {
    const root = createRepository();
    const { path, commit } = await addWorktree(root);
    expect(await cli.inspectWorktree(root, path, commit)).toEqual({
      head: commit,
      branch: "agentmesh/one",
      commitsSinceBase: 0,
      changedFiles: [],
      uncommitted: [],
      ignored: [],
      headUnreachable: false,
    });
  });

  it("separates committed, uncommitted, untracked and ignored files", async () => {
    const root = createRepository();
    const { path, commit } = await addWorktree(root);
    git(path, "mv", "old name.txt", "new name.txt");
    write(path, "image.bin", "\0\0binary");
    commitAll(path, "Work");
    write(path, "readme.txt", "one\n2\nthree\nfour\nfive\nsix\n");
    write(path, "src/tab é.txt", "untracked");
    write(path, "ignored/deep/file.txt", "x");

    const result = await cli.inspectWorktree(root, path, commit);
    expect(result.commitsSinceBase).toBe(1);
    expect(result.changedFiles).toEqual([
      { path: "image.bin", change: "added" },
      {
        path: "new name.txt",
        previousPath: "old name.txt",
        change: "renamed",
        additions: 0,
        deletions: 0,
      },
      { path: "readme.txt", change: "modified", additions: 2, deletions: 1 },
      { path: "src/tab é.txt", change: "added" },
    ]);
    expect(result.uncommitted).toEqual(["readme.txt", "src/tab é.txt"]);
    expect(result.ignored).toEqual(["ignored/"]);
  });

  it("reports staged renames, deletions and merge conflicts as uncommitted", async () => {
    const root = createRepository();
    const { path, commit } = await addWorktree(root);
    write(root, "readme.txt", "theirs\n");
    commitAll(root, "Theirs");
    write(path, "readme.txt", "ours\n");
    commitAll(path, "Ours");
    expect(() => git(path, "merge", "main")).toThrow();
    git(path, "mv", "old name.txt", "new name.txt");
    git(path, "rm", "--quiet", "--force", ".gitignore");

    const result = await cli.inspectWorktree(root, path, commit);
    expect(result.uncommitted).toEqual([".gitignore", "new name.txt", "readme.txt"]);
    expect(result.changedFiles).toMatchObject([
      { path: ".gitignore", change: "deleted" },
      { path: "new name.txt", change: "renamed" },
      { path: "readme.txt", change: "modified" },
    ]);
  });

  it("detects commits that are on no branch", async () => {
    const root = createRepository();
    const { path, commit } = await addWorktree(root);
    git(path, "switch", "--quiet", "--detach");
    expect(await cli.inspectWorktree(root, path, commit)).toMatchObject({ headUnreachable: false });
    write(path, "lost.txt", "x");
    commitAll(path, "Detached work");
    const result = await cli.inspectWorktree(root, path, commit);
    expect(result).toMatchObject({ headUnreachable: true });
    expect(result).not.toHaveProperty("branch");
  });
});
