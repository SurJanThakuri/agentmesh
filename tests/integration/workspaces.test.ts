import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll, git, withCode, write } from "../support.js";
import { setup } from "../workspace-support.js";

describe("creating workspaces", () => {
  it("creates a worktree on its own branch, linked to a task and agent", async () => {
    const context = await setup();
    const { root, projectId, workspaces } = context;
    const task = await context.tasks.create({ projectId, title: "t" });
    const agent = await context.agents.register({ projectId, name: "a", provider: "p" });

    const workspace = await workspaces.create({
      projectId,
      name: "login-form",
      taskId: task.id,
      agentId: agent.id,
    });
    expect(workspace).toMatchObject({
      status: "active",
      branchName: "agentmesh/login-form",
      path: join(root, ".agentmesh", "workspaces", "login-form"),
      baseCommit: git(root, "rev-parse", "main"),
    });
    expect(git(workspace.path, "branch", "--show-current")).toBe("agentmesh/login-form");
    expect(await workspaces.get(workspace.id)).toEqual(workspace);
    expect(await workspaces.list(projectId)).toEqual([workspace]);

    const events = await context.storage.unitOfWork.read((repositories) =>
      repositories.events.readAfter(projectId, 0, 100),
    );
    expect(events.map(({ event }) => event.type).slice(-2)).toEqual([
      "workspace.created",
      "workspace.changed",
    ]);
    expect(events.at(-2)?.event.payload).not.toHaveProperty("workspace.path");
  });

  it("creates several workspaces at once", async () => {
    const { projectId, workspaces } = await setup();
    const names = ["one", "two", "three", "four"];
    const created = await Promise.all(names.map((name) => workspaces.create({ projectId, name })));
    expect(created.map(({ status }) => status)).toEqual(names.map(() => "active"));
  });

  it("changes nothing when the request cannot succeed", async () => {
    const { root, projectId, projects, tasks, workspaces } = await setup();
    const other = await projects.create({
      name: "other",
      rootPath: "/other",
      repositoryRoot: "/other",
      defaultBranch: "main",
    });
    const foreignTask = await tasks.create({ projectId: other.id, title: "t" });
    git(root, "branch", "agentmesh/taken");

    const create = (input: object) => workspaces.create({ projectId, name: "one", ...input });
    await expect(create({ name: "../up" })).rejects.toThrow(withCode("VALIDATION_FAILED"));
    await expect(create({ name: "con" })).rejects.toThrow(withCode("VALIDATION_FAILED"));
    await expect(create({ name: "taken" })).rejects.toThrow(withCode("ALREADY_EXISTS"));
    await expect(create({ baseRef: "missing" })).rejects.toThrow(withCode("GIT_REF_NOT_FOUND"));
    await expect(create({ taskId: foreignTask.id })).rejects.toThrow(withCode("VALIDATION_FAILED"));
    expect(await workspaces.list(projectId)).toEqual([]);
  });

  it("keeps a failed workspace so that it can be removed", async () => {
    const { projectId, workspaces } = await setup({
      addWorktree: () => Promise.reject(new Error("disk full")),
    });
    await expect(workspaces.create({ projectId, name: "one" })).rejects.toThrow("disk full");
    const [workspace] = await workspaces.list(projectId);
    expect(workspace?.status).toBe("failed");
    await workspaces.remove(workspace?.id ?? "");
    expect(await workspaces.list(projectId)).toEqual([]);
  });
});

describe("inspecting workspaces", () => {
  it("follows changes on disk", async () => {
    const { projectId, workspaces } = await setup();
    const { id, path } = await workspaces.create({ projectId, name: "one" });

    write(path, "new.txt", "x");
    expect((await workspaces.refresh(id)).status).toBe("dirty");
    commitAll(path, "Work");
    const refreshed = await workspaces.refresh(id);
    expect(refreshed.status).toBe("active");
    expect((await workspaces.refresh(id)).revision).toBe(refreshed.revision);
    expect((await workspaces.inspect(id)).worktree).toMatchObject({ commitsSinceBase: 1 });
  });

  it("archives without touching the worktree", async () => {
    const { projectId, workspaces, eventTypes } = await setup();
    const { id, path } = await workspaces.create({ projectId, name: "one" });
    write(path, "new.txt", "x");
    await workspaces.archive(id);
    expect((await workspaces.refresh(id)).status).toBe("archived");
    expect(existsSync(join(path, "new.txt"))).toBe(true);
    expect((await eventTypes()).at(-1)).toBe("workspace.archived");
  });
});

it("does not delete a task that still has a workspace", async () => {
  const { projectId, tasks, workspaces } = await setup();
  const task = await tasks.create({ projectId, title: "t" });
  const { id } = await workspaces.create({ projectId, name: "one", taskId: task.id });
  await expect(tasks.delete(task.id)).rejects.toThrow(withCode("IN_USE"));
  await workspaces.remove(id);
  await tasks.delete(task.id);
});
