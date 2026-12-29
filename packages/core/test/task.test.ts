import { describe, expect, it } from "vitest";
import { canTransitionTask, transitionTask, type TaskTransition } from "@agentmesh-dev/core";
import { taskStatusSchema, type Task, type TaskStatus } from "@agentmesh-dev/protocol";

const allowed = new Set([
  "backlog>ready",
  "backlog>cancelled",
  "ready>claimed",
  "ready>backlog",
  "ready>cancelled",
  "claimed>in_progress",
  "claimed>ready",
  "claimed>blocked",
  "claimed>cancelled",
  "in_progress>review",
  "in_progress>blocked",
  "in_progress>cancelled",
  "review>completed",
  "review>in_progress",
  "review>cancelled",
  "blocked>ready",
  "blocked>cancelled",
]);

const agentId = "9b2f6a1e-52c4-4f0f-8a57-6f2b7a3c1d90";
const now = "2026-01-02T00:00:00.000Z";
const taskIn = (status: TaskStatus): Task => ({
  id: "3f0c8a52-7b1e-4c8e-9d55-0a6c1f1b2e34",
  projectId: "0d6c3a77-1f0b-4f7e-b1a5-2f5e8c9d4b12",
  title: "t",
  status,
  priority: 0,
  assignedAgentId: agentId,
  revision: 4,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});
const withoutAgent = (task: Task): Task => {
  const copy = { ...task };
  delete copy.assignedAgentId;
  return copy;
};
const transitionTo = (to: TaskStatus): TaskTransition =>
  to === "claimed" ? { to, agentId } : { to };

const statuses = taskStatusSchema.options;
const pairs = statuses.flatMap((from) => statuses.map((to) => ({ from, to })));

describe("transitionTask", () => {
  it.each(pairs)("$from to $to follows the transition table", ({ from, to }) => {
    const expected = allowed.has(`${from}>${to}`);
    const change = () => transitionTask(taskIn(from), transitionTo(to), now);

    expect(canTransitionTask(from, to)).toBe(expected);
    if (expected) expect(change()).toMatchObject({ status: to, revision: 5, updatedAt: now });
    else expect(change).toThrow(expect.objectContaining({ code: "INVALID_TRANSITION" }));
  });

  it("records the claiming agent", () => {
    const unassigned = withoutAgent(taskIn("ready"));
    expect(transitionTask(unassigned, { to: "claimed", agentId }, now).assignedAgentId).toBe(
      agentId,
    );
  });

  it("clears the assignment when a claim is released", () => {
    expect(transitionTask(taskIn("claimed"), { to: "ready" }, now)).not.toHaveProperty(
      "assignedAgentId",
    );
  });

  it("keeps a reservation made before the task was claimable", () => {
    expect(transitionTask(taskIn("backlog"), { to: "ready" }, now).assignedAgentId).toBe(agentId);
  });

  it("requires an agent to return reviewed work to progress", () => {
    const unassigned = withoutAgent(taskIn("review"));
    expect(() => transitionTask(unassigned, { to: "in_progress" }, now)).toThrow(
      expect.objectContaining({ code: "INVALID_TRANSITION" }),
    );
  });
});
