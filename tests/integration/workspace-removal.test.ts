import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll, git, withCode, write } from "../support.js";
import { setup } from "../workspace-support.js";

describe("removing workspaces", () => {
  it.each([
    ["uncommitted changes", "readme.txt", "nothing"],
    ["untracked files", "new.txt", "nothing"],
    ["untracked files, even when ignored files may go", "new.txt", "ignored"],
    ["ignored files", ".env", "nothing"],
  ] as const)("refuses to lose %s", async (_label, file, discard) => {
    const { projectId, workspaces } = await setup();
    const { id, path } = await workspaces.create({ projectId, name: "one" });
    write(path, file, "precious");

    await expect(workspaces.remove(id, { discard })).rejects.toThrow(withCode("UNSAVED_CHANGES"));
    expect(existsSync(join(path, file))).toBe(true);
    expect((await workspaces.get(id)).status).toBe("active");

    await workspaces.remove(id, { discard: file === ".env" ? "ignored" : "everything" });
    expect(existsSync(path)).toBe(false);
  });

  it("refuses to lose commits that are on no branch", async () => {
    const { projectId, workspaces } = await setup();
    const { id, path } = await workspaces.create({ projectId, name: "one" });
    git(path, "switch", "--quiet", "--detach");
    write(path, "new.txt", "x");
    commitAll(path, "Detached work");
    await expect(workspaces.remove(id, { discard: "ignored" })).rejects.toThrow(
      withCode("UNSAVED_CHANGES"),
    );
  });

  it("keeps the branch by default, and never deletes an unmerged one", async () => {
    const { root, projectId, workspaces, eventTypes } = await setup();
    const { id, path, branchName } = await workspaces.create({ projectId, name: "one" });
    write(path, "new.txt", "x");
    commitAll(path, "Work");

    await expect(workspaces.remove(id, { deleteBranch: true })).rejects.toThrow(
      withCode("UNMERGED_BRANCH"),
    );
    expect(existsSync(path)).toBe(true);
    git(root, "merge", "--quiet", branchName);
    await workspaces.remove(id, { deleteBranch: true });
    expect(git(root, "branch", "--list", branchName)).toBe("");
    expect((await eventTypes()).at(-1)).toBe("workspace.removed");

    const second = await workspaces.create({ projectId, name: "two" });
    await workspaces.remove(second.id);
    expect(git(root, "branch", "--list", second.branchName)).not.toBe("");
  });

  it("finishes a removal that was interrupted", async () => {
    const { root, projectId, workspaces } = await setup();
    const { id, path } = await workspaces.create({ projectId, name: "one" });
    git(root, "worktree", "remove", path);
    await workspaces.remove(id, { deleteBranch: true });
    expect(await workspaces.list(projectId)).toEqual([]);
  });
});
