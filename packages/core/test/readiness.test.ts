import { planTasks } from "@agentmesh-dev/core";
import type { Task, TaskStatus } from "@agentmesh-dev/protocol";
import { describe, expect, it } from "vitest";

const task = (id: string, status: TaskStatus = "backlog"): Task => ({
  id,
  projectId: "p",
  title: id,
  status,
  priority: 0,
  revision: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

/** "a>b" means that a depends on b. */
const edges = (...texts: string[]) =>
  texts.map((text) => {
    const [taskId = "", dependsOnTaskId = ""] = text.split(">");
    return { taskId, dependsOnTaskId };
  });

const order = (ids: string, ...dependencies: string[]) =>
  planTasks(
    ids.split(" ").map((id) => task(id)),
    edges(...dependencies),
  )
    .map((planned) => planned.task.id)
    .join(" ");

describe("planTasks", () => {
  it.each([
    ["keeps the given order without dependencies", "c a b", [], "c a b"],
    ["puts prerequisites first", "a b c", ["a>c"], "c a b"],
    ["orders a diamond", "a b c d", ["a>b", "a>c", "b>d", "c>d"], "d b c a"],
    [
      "does not depend on the order of dependencies",
      "a b c d",
      ["c>d", "a>c", "b>d", "a>b"],
      "d b c a",
    ],
  ])("%s", (_label, ids, dependencies, expected) => {
    expect(order(ids, ...dependencies)).toBe(expected);
  });

  it("reports only unfinished prerequisites, including cancelled ones", () => {
    const tasks = [task("a"), task("b", "completed"), task("c", "cancelled"), task("d", "review")];
    const planned = planTasks(tasks, edges("a>b", "a>c", "a>d")).find((p) => p.task.id === "a");
    expect(planned?.waitingFor.map(({ id }) => id)).toEqual(["c", "d"]);
  });

  it("handles a chain too deep for recursion", () => {
    const tasks = Array.from({ length: 50_000 }, (_, i) => task(String(i)));
    const chain = tasks.slice(1).map(({ id }, i) => ({ taskId: String(i), dependsOnTaskId: id }));
    expect(planTasks(tasks, chain)[0]?.task.id).toBe("49999");
  });
});
