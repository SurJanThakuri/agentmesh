import { describe, expect, it } from "vitest";
import { git, withCode, write } from "../support.js";
import { readme, setup, setupPair } from "../workspace-support.js";

describe("planning an integration", () => {
  it("merges several workspaces without changing a branch or file", async () => {
    const { root, projectId, integrations, one, two, commit, eventTypes } = await setupPair();
    const first = commit(one.path, "readme.txt", readme("ONE", "five"));
    const second = commit(two.path, "readme.txt", readme("one", "FIVE"));
    const before = git(root, "for-each-ref");

    const plan = await integrations.plan({ projectId, workspaceIds: [one.id, two.id] });
    expect(plan).toMatchObject({ status: "planned", issues: [], targetBranch: "main" });
    expect(plan.sources.map(({ commit: id }) => id)).toEqual([first, second]);
    expect(git(root, "show", `${plan.resultCommit ?? ""}:readme.txt`)).toBe(
      readme("ONE", "FIVE").trim(),
    );
    expect(git(root, "log", "--format=%s", "--first-parent", plan.resultCommit ?? "")).toBe(
      "Merge workspace two\nMerge workspace one\nInitial commit",
    );
    expect(git(root, "for-each-ref")).toBe(before);
    expect(git(root, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(await integrations.list(projectId)).toEqual([plan]);
    expect(await eventTypes()).toContain("integration.planned");
  });

  it("reports which workspace conflicts, and where", async () => {
    const { projectId, integrations, one, two, commit } = await setupPair();
    commit(one.path, "readme.txt", readme("ONE", "five"));
    commit(two.path, "readme.txt", readme("UNO", "five"));

    const plan = await integrations.plan({ projectId, workspaceIds: [one.id, two.id] });
    expect(plan).toMatchObject({
      status: "conflicted",
      issues: [{ type: "merge_conflict", workspaceId: two.id, files: ["readme.txt"] }],
    });
    expect(plan.resultCommit).toBeUndefined();
    await expect(integrations.validate(plan.id)).rejects.toThrow(withCode("INVALID_TRANSITION"));
  });

  it("refuses uncommitted changes and work that is already there", async () => {
    const { projectId, integrations, one, two } = await setupPair();
    write(one.path, "new file.txt", "not committed");
    const dirty = await integrations.plan({ projectId, workspaceIds: [one.id, two.id] });
    expect(dirty).toMatchObject({
      status: "failed",
      issues: [{ type: "uncommitted_changes", workspaceId: one.id, files: ["new file.txt"] }],
    });
    const empty = await integrations.plan({ projectId, workspaceIds: [two.id] });
    expect(empty).toMatchObject({ status: "failed", issues: [{ type: "nothing_to_integrate" }] });
  });

  it("rejects invalid input", async () => {
    const { projectId, integrations, one } = await setupPair();
    const plan = (workspaceIds: string[], targetBranch = "main") =>
      integrations.plan({ projectId, workspaceIds, targetBranch });
    await expect(plan([])).rejects.toThrow(withCode("VALIDATION_FAILED"));
    await expect(plan([one.id, one.id])).rejects.toThrow(withCode("VALIDATION_FAILED"));
    await expect(plan([projectId])).rejects.toThrow(withCode("NOT_FOUND"));
    await expect(plan([one.id], "missing")).rejects.toThrow(withCode("NOT_FOUND"));
  });

  it("needs finished tasks, and merges prerequisites first", async () => {
    const context = await setup();
    const { projectId, tasks, workspaces, integrations, storage } = context;
    const base = await tasks.create({ projectId, title: "Base" });
    const next = await tasks.create({ projectId, title: "Next" });
    await tasks.addDependency(next.id, base.id);
    const make = async (taskId: string, name: string) => {
      const workspace = await workspaces.create({ projectId, name, taskId });
      write(workspace.path, `${name}.txt`, name);
      git(workspace.path, "add", "--all");
      git(workspace.path, "commit", "--quiet", "-m", name);
      return workspace;
    };
    const baseWorkspace = await make(base.id, "base");
    const nextWorkspace = await make(next.id, "next");
    const finish = (id: string, status: "review" | "completed") =>
      storage.unitOfWork.write(async (repositories) => {
        const task = await repositories.tasks.get(id);
        if (task) await repositories.tasks.update({ ...task, status, revision: task.revision + 1 });
      });

    const issueTypes = async (...ids: string[]) =>
      (await integrations.plan({ projectId, workspaceIds: ids })).issues.map(({ type }) => type);
    expect(await issueTypes(nextWorkspace.id)).toEqual(["prerequisite_missing", "task_unfinished"]);
    await finish(next.id, "review");
    await finish(base.id, "completed");
    expect(await issueTypes(nextWorkspace.id)).toEqual(["prerequisite_missing"]);

    const plan = await integrations.plan({
      projectId,
      workspaceIds: [nextWorkspace.id, baseWorkspace.id],
    });
    expect(plan.issues).toEqual([]);
    expect(plan.sources.map(({ workspaceId }) => workspaceId)).toEqual([
      baseWorkspace.id,
      nextWorkspace.id,
    ]);
  });
});
