import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cli, git, withCode, write } from "../support.js";
import { readme, setupPair } from "../workspace-support.js";

/** An approved integration of workspace "one", which changed the readme and added a file. */
async function setupApproved(...options: Parameters<typeof setupPair>) {
  const context = await setupPair(...options);
  const { root, projectId, integrations, workspaces, one, commit } = context;
  write(one.path, "feature.txt", "feature");
  commit(one.path, "readme.txt", readme("ONE", "five"));
  const plan = await integrations.plan({ projectId, workspaceIds: [one.id] });
  await integrations.validate(plan.id);
  await integrations.approve(plan.id, "Ada");
  return {
    ...context,
    id: plan.id,
    base: plan.baseCommit,
    result: plan.resultCommit ?? "",
    main: () => git(root, "rev-parse", "main"),
    read: (file: string) => readFileSync(join(root, file), "utf8"),
    statusOf: async (id: string) => (await workspaces.inspect(id)).workspace.status,
  };
}

describe("applying an integration", () => {
  it("needs approval by a named person", async () => {
    const { projectId, integrations, one, commit, root } = await setupPair();
    commit(one.path, "feature.txt", "feature");
    const main = git(root, "rev-parse", "main");
    const { id } = await integrations.plan({ projectId, workspaceIds: [one.id] });
    await expect(integrations.apply(id)).rejects.toThrow(withCode("INVALID_TRANSITION"));
    await expect(integrations.approve(id, "Ada")).rejects.toThrow(withCode("INVALID_TRANSITION"));
    await integrations.validate(id);
    await expect(integrations.apply(id)).rejects.toThrow(withCode("INVALID_TRANSITION"));
    await expect(integrations.approve(id, " ")).rejects.toThrow(withCode("VALIDATION_FAILED"));
    expect(git(root, "rev-parse", "main")).toBe(main);
  });

  it("updates the branch and its files, keeps unrelated edits and the workspaces", async () => {
    const context = await setupApproved();
    const { root, integrations, id, result, main, read, one, statusOf } = context;
    write(root, "old name.txt", "my local edit\n");
    const { integration, workspacesWithNewWork } = await integrations.apply(id);
    expect(integration).toMatchObject({ status: "completed", approvedBy: "Ada" });
    expect(workspacesWithNewWork).toEqual([]);
    expect(main()).toBe(result);
    expect(read("readme.txt")).toBe(readme("ONE", "five"));
    expect(read("old name.txt")).toBe("my local edit\n");
    expect(await statusOf(one.id)).toBe("integrated");
    expect(existsSync(one.path)).toBe(true);
    expect(git(root, "branch", "--list", one.branchName)).not.toBe("");
    expect(await context.eventTypes()).toEqual(
      expect.arrayContaining(["integration.approved", "integration.completed"]),
    );
  });

  it.each([
    ["an uncommitted edit", "readme.txt"],
    ["an untracked file", "feature.txt"],
  ])("changes nothing if %s would be overwritten", async (_, file) => {
    const { root, integrations, id, base, main, read } = await setupApproved();
    write(root, file, "mine\n");
    await expect(integrations.apply(id)).rejects.toThrow(withCode("BRANCH_UPDATE_REFUSED"));
    expect(main()).toBe(base);
    expect(read(file)).toBe("mine\n");
    expect((await integrations.get(id)).status).toBe("approved");
  });

  it("refuses a target branch that has moved", async () => {
    const { root, integrations, id, commit, main } = await setupApproved();
    const moved = commit(root, "other.txt", "other");
    await expect(integrations.apply(id)).rejects.toThrow(withCode("PLAN_OUTDATED"));
    expect(main()).toBe(moved);
  });

  it("does not overwrite a branch that moves at the last moment", async () => {
    let interfere: () => void = () => undefined;
    const { root, integrations, id, commit, main } = await setupApproved({
      fastForwardBranch: (...args) => {
        interfere();
        return cli.fastForwardBranch(...args);
      },
    });
    let moved = "";
    interfere = () => (moved = commit(root, "other.txt", "other"));
    await expect(integrations.apply(id)).rejects.toThrow(withCode("BRANCH_MOVED"));
    expect(main()).toBe(moved);
  });

  it("works when the target branch is not checked out", async () => {
    const { root, integrations, id, base, result, main, read } = await setupApproved();
    git(root, "config", "fetch.prune", "true");
    git(root, "switch", "--quiet", "--create", "elsewhere");
    await integrations.apply(id);
    expect(main()).toBe(result);
    expect(read("readme.txt")).toBe(readme("one", "five"));
    await integrations.rollback(id);
    expect(main()).toBe(base);
  });

  it("reports a workspace that has newer work, and leaves it active", async () => {
    const { integrations, id, one, commit, statusOf } = await setupApproved();
    commit(one.path, "later.txt", "later");
    const { workspacesWithNewWork } = await integrations.apply(id);
    expect(workspacesWithNewWork.map((workspace) => workspace.id)).toEqual([one.id]);
    expect(await statusOf(one.id)).toBe("active");
  });

  it("recovers from a crash after the branch moved", async () => {
    const context = await setupApproved();
    const { root, projectId, integrations, id, base, result, one, statusOf } = context;
    expect(await integrations.recover(projectId)).toEqual([]);
    await cli.fastForwardBranch(root, "main", { from: base, to: result });
    expect(await integrations.recover(projectId)).toMatchObject([{ id, status: "completed" }]);
    expect(await statusOf(one.id)).toBe("integrated");
  });
});

describe("rolling back an integration", () => {
  it("restores the branch and files, and keeps unrelated edits", async () => {
    const context = await setupApproved();
    const { root, integrations, id, base, result, main, read, one, statusOf } = context;
    await integrations.apply(id);
    write(root, "old name.txt", "my local edit\n");
    expect((await integrations.rollback(id)).status).toBe("rolled_back");
    expect(main()).toBe(base);
    expect(read("readme.txt")).toBe(readme("one", "five"));
    expect(existsSync(join(root, "feature.txt"))).toBe(false);
    expect(read("old name.txt")).toBe("my local edit\n");
    expect(await statusOf(one.id)).toBe("active");
    expect(git(root, "rev-parse", `refs/agentmesh/integrations/${id}`)).toBe(result);
  });

  it("changes nothing if an uncommitted edit would be lost", async () => {
    const { root, integrations, id, result, main, read } = await setupApproved();
    await integrations.apply(id);
    write(root, "readme.txt", "mine\n");
    await expect(integrations.rollback(id)).rejects.toThrow(withCode("BRANCH_UPDATE_REFUSED"));
    expect(main()).toBe(result);
    expect(read("readme.txt")).toBe("mine\n");
  });

  it("refuses once anything else contains the result", async () => {
    const { root, integrations, id, result, main, commit } = await setupApproved();
    await integrations.apply(id);
    git(root, "update-ref", "refs/remotes/origin/main", "main");
    await expect(integrations.rollback(id)).rejects.toThrow("refs/remotes/origin/main");
    git(root, "update-ref", "-d", "refs/remotes/origin/main");
    expect(main()).toBe(result);
    commit(root, "later.txt", "later");
    await expect(integrations.rollback(id)).rejects.toThrow(withCode("ROLLBACK_UNSAFE"));
  });

  it("keeps the status of work that an earlier integration added", async () => {
    const context = await setupApproved();
    const { projectId, integrations, id, one, two, commit, statusOf } = context;
    await integrations.apply(id);
    commit(two.path, "two.txt", "two");
    const both = await integrations.plan({ projectId, workspaceIds: [one.id, two.id] });
    await integrations.validate(both.id);
    await integrations.approve(both.id, "Ada");
    await integrations.apply(both.id);
    await integrations.rollback(both.id);
    expect([await statusOf(one.id), await statusOf(two.id)]).toEqual(["integrated", "active"]);
  });

  it("finishes an interrupted rollback", async () => {
    const { root, integrations, id, base, result } = await setupApproved();
    await integrations.apply(id);
    await cli.moveBranchBack(root, "main", { from: result, to: base });
    expect((await integrations.rollback(id)).status).toBe("rolled_back");
  });
});
