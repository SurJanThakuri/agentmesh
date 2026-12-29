import { describe, expect, it } from "vitest";
import { localProject, missingId, setup, withCode } from "./support.js";

async function setupTask() {
  const context = setup();
  const { id: projectId } = await context.projects.create(localProject);
  const { id: taskId } = await context.tasks.create({ projectId, title: "t" });
  return { ...context, projectId, taskId };
}
const exclusive = { ownershipType: "exclusive" } as const;

describe("file ownership", () => {
  it("records, finds and removes declarations", async () => {
    const { storage, ownership, projectId, taskId } = await setupTask();
    const auth = await ownership.register({ taskId, pathPattern: "src\\auth\\", ...exclusive });
    const docs = await ownership.register({ taskId, pathPattern: "docs", ownershipType: "shared" });
    expect(auth.pathPattern).toBe("src/auth");
    expect(await ownership.list(projectId)).toHaveLength(2);
    expect(await ownership.listForPath(projectId, "src/auth/login.ts")).toEqual([auth]);

    await ownership.remove(auth.id);
    await expect(ownership.remove(auth.id)).rejects.toThrow(withCode("NOT_FOUND"));
    expect(await ownership.list(projectId)).toEqual([docs]);
    const events = await storage.unitOfWork.read((r) => r.events.readAfter(projectId, 2, 10));
    expect(events.map(({ event }) => event.type)).toEqual([
      "ownership.registered",
      "ownership.registered",
      "ownership.removed",
    ]);
  });

  it("rejects bad patterns, past expiry, unknown agents and finished tasks", async () => {
    const { ownership, workflow, taskId } = await setupTask();
    const register = (input: object) =>
      ownership.register({ taskId, pathPattern: "src", ...exclusive, ...input });
    await expect(register({ pathPattern: "../up" })).rejects.toThrow(withCode("VALIDATION_FAILED"));
    await expect(register({ expiresAt: "2020-01-01T00:00:00.000Z" })).rejects.toThrow(
      withCode("VALIDATION_FAILED"),
    );
    await expect(register({ agentId: missingId })).rejects.toThrow(withCode("NOT_FOUND"));
    await workflow.cancel(taskId);
    await expect(register({})).rejects.toThrow(withCode("INVALID_TRANSITION"));
  });

  it("is deleted with its task", async () => {
    const { ownership, tasks, projectId, taskId } = await setupTask();
    await ownership.register({ taskId, pathPattern: "src", ...exclusive });
    await tasks.delete(taskId);
    expect(await ownership.list(projectId)).toEqual([]);
  });
});
