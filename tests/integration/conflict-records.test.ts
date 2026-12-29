import { rmSync } from "node:fs";
import type { ConflictReport } from "@agentmesh-dev/core";
import { describe, expect, it } from "vitest";
import { commitAll, git, withCode, write } from "../support.js";
import { readme, setup, setupPair, summary } from "../workspace-support.js";

describe("dependencies and ownership", () => {
  it("reports a workspace without its prerequisite's work", async () => {
    const { projectId, tasks, workspaces, conflicts } = await setup();
    const first = await tasks.create({ projectId, title: "first" });
    const second = await tasks.create({ projectId, title: "second" });
    await tasks.addDependency(second.id, first.id);
    const a = await workspaces.create({ projectId, name: "a", taskId: first.id });
    const b = await workspaces.create({ projectId, name: "b", taskId: second.id });
    expect(summary(await conflicts.detect(projectId))).toEqual([]);

    write(a.path, "api.txt", "v1");
    commitAll(a.path, "API");
    const report = await conflicts.detect(projectId);
    expect(summary(report)).toEqual([["dependency_conflict", "medium", ["api.txt"]]]);
    expect(report.conflicts[0]?.conflict.affectedTasks).toEqual([first.id, second.id].sort());

    git(b.path, "merge", "--quiet", "--squash", a.branchName);
    commitAll(b.path, "Take the API");
    expect(summary(await conflicts.detect(projectId))).not.toContainEqual(
      expect.arrayContaining(["dependency_conflict"]),
    );
  });

  it("compares the declared patterns of active tasks only", async () => {
    const { projectId, tasks, agents, workflow, ownership, conflicts } = await setup();
    const agent = await agents.register({ projectId, name: "a", provider: "p" });
    const ids: string[] = [];
    for (const [title, pathPattern, ownershipType] of [
      ["one", "src/auth", "exclusive"],
      ["two", "src/**/*.ts", "shared"],
      ["three", "src", "advisory"],
      ["four", "docs", "exclusive"],
    ] as const) {
      const { id } = await tasks.create({ projectId, title });
      await ownership.register({ taskId: id, pathPattern, ownershipType });
      await workflow.markReady(id);
      ids.push(id);
    }
    expect(summary(await conflicts.detect(projectId))).toEqual([]);
    for (const id of ids) await workflow.claim(id, agent.id);
    expect(summary(await conflicts.detect(projectId))).toEqual([
      ["ownership_overlap", "low", ["src/**/*.ts", "src/auth"]],
    ]);
  });
});

describe("recording conflicts", () => {
  it("keeps one record per problem until it is gone", async () => {
    const { projectId, conflicts, one, two, commit, detect, eventTypes } = await setupPair();
    commit(one.path, "readme.txt", readme("1", "five"));
    commit(two.path, "readme.txt", readme("2", "five"));
    const [first] = (await detect()).conflicts;
    expect((await detect()).conflicts).toEqual([first]);
    expect(await conflicts.list(projectId, { status: "open" })).toEqual([first?.conflict]);

    git(two.path, "reset", "--quiet", "--hard", one.branchName);
    const report = await detect();
    expect(report.conflicts).toEqual([]);
    expect(report.resolved).toMatchObject([{ id: first?.conflict.id, status: "resolved" }]);
    expect((await eventTypes()).filter((type) => type.startsWith("conflict."))).toEqual([
      "conflict.detected",
      "conflict.resolved",
    ]);
  });

  it("stays quiet about an ignored conflict until it changes", async () => {
    const { root, conflicts, one, commit, detect } = await setupPair();
    commit(one.path, "readme.txt", readme("one", "FIVE"));
    commit(root, "other.txt", "x");
    const stale = (report: ConflictReport) =>
      report.conflicts.find(({ conflict }) => conflict.affectedWorkspaces.includes(one.id))
        ?.conflict;
    const found = stale(await detect());
    await conflicts.ignore(found?.id ?? "");
    commit(root, "another.txt", "x");
    expect(stale(await detect())).toMatchObject({ id: found?.id, status: "ignored" });
    commit(root, "readme.txt", readme("ONE", "five"));
    expect(stale(await detect())).toMatchObject({
      id: found?.id,
      status: "open",
      severity: "medium",
    });
  });

  it("reports a conflict again if it was marked resolved but still exists", async () => {
    const { conflicts, one, two, commit, detect } = await setupPair();
    commit(one.path, "readme.txt", readme("1", "five"));
    commit(two.path, "readme.txt", readme("2", "five"));
    const id = (await detect()).conflicts[0]?.conflict.id ?? "";
    await conflicts.resolve(id);
    await expect(conflicts.ignore(id)).rejects.toThrow(withCode("INVALID_TRANSITION"));
    const [again] = (await detect()).conflicts;
    expect(again?.conflict.status).toBe("open");
    expect(again?.conflict.id).not.toBe(id);
  });

  it("does not resolve a conflict because a workspace could not be checked", async () => {
    const { workspaces, one, two, commit, detect } = await setupPair();
    commit(one.path, "readme.txt", readme("1", "five"));
    commit(two.path, "readme.txt", readme("2", "five"));
    await detect();
    rmSync(two.path, { recursive: true });

    const report = await detect();
    expect(report.skipped).toMatchObject([{ workspace: { id: two.id } }]);
    expect(summary(report)).toEqual([["merge_conflict", "high", ["readme.txt"]]]);
    expect(report.resolved).toEqual([]);

    await workspaces.remove(two.id);
    expect((await detect()).resolved).toHaveLength(1);
  });
});
