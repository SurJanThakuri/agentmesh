import { systemClock } from "@agentmesh-dev/core";
import { openStorage } from "@agentmesh-dev/storage";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createServices,
  setup as createLocalServices,
  LEASE_MS,
  localProject,
  missingId,
  sharedProject,
  temporaryDatabase,
  withCode,
} from "./support.js";

async function setup() {
  const storage = openStorage(temporaryDatabase());
  onTestFinished(() => storage.close());
  let offsetMs = 0;
  const clock = {
    now: () => new Date(Date.parse(systemClock.now()) + offsetMs).toISOString(),
  };
  const services = createServices(storage.unitOfWork, clock);
  const { id: projectId } = await services.projects.create(localProject);
  const agent = await services.agents.register({ projectId, name: "one", provider: "p" });
  const other = await services.agents.register({ projectId, name: "two", provider: "p" });
  const createTask = async (title: string) =>
    (await services.tasks.create({ projectId, title })).id;

  return {
    ...services,
    storage,
    projectId,
    agentId: agent.id,
    otherId: other.id,
    createTask,
    createReadyTask: async (title: string) =>
      (await services.workflow.markReady(await createTask(title))).id,
    advanceClock: (ms: number) => {
      offsetMs += ms;
    },
    activeClaim: (taskId: string) =>
      storage.unitOfWork.read(({ assignments }) => assignments.getActive(taskId)),
    events: async () => {
      const recorded = await storage.unitOfWork.read((r) => r.events.readAfter(projectId, 0, 100));
      return recorded.map(({ event }) => event).filter(({ type }) => type !== "agent.registered");
    },
  };
}

describe("a claim that someone else interferes with", () => {
  it("is not ended by marking the task ready", async () => {
    const { workflow, agentId, createReadyTask, activeClaim } = await setup();
    const id = await createReadyTask("t");
    await workflow.claim(id, agentId);
    await expect(workflow.markReady(id)).rejects.toThrow(withCode("INVALID_TRANSITION"));
    expect(await activeClaim(id)).toBeDefined();
    await workflow.start(id, agentId);
  });

  it("does not stop the recovery of others if an earlier version left it behind", async () => {
    const { workflow, storage, projectId, agentId, otherId, createReadyTask, ...rest } =
      await setup();
    const broken = await createReadyTask("broken");
    const expired = await createReadyTask("expired");
    await workflow.claim(broken, agentId);
    await workflow.claim(expired, otherId);
    await storage.unitOfWork.write(async ({ tasks }) => {
      const task = await tasks.get(broken);
      if (!task) throw new Error("The task is missing");
      const { assignedAgentId, ...unassigned } = task;
      await tasks.update({ ...unassigned, status: "ready", revision: task.revision + 1 });
    });
    rest.advanceClock(LEASE_MS + 1);
    const recovered = await workflow.recoverExpiredClaims(projectId);
    expect(recovered.map(({ id }) => id)).toEqual([expired]);
    await workflow.claim(broken, otherId);
  });
});

describe("lifecycle", () => {
  it("takes a task from backlog to completed, through one round of changes", async () => {
    const { workflow, agentId, createTask, activeClaim, events } = await setup();
    const id = await createTask("t");

    expect((await workflow.markReady(id)).status).toBe("ready");
    const { task, assignment } = await workflow.claim(id, agentId);
    expect(task).toMatchObject({ status: "claimed", assignedAgentId: agentId });
    expect(await activeClaim(id)).toEqual(assignment);
    expect((await workflow.start(id, agentId)).status).toBe("in_progress");
    expect((await workflow.submit(id, agentId)).status).toBe("review");
    expect((await workflow.requestChanges(id, "Add tests")).status).toBe("in_progress");
    await workflow.submit(id, agentId);
    expect(await workflow.complete(id)).toMatchObject({
      status: "completed",
      assignedAgentId: agentId,
    });
    expect(await activeClaim(id)).toBeUndefined();

    expect((await events()).map(({ type }) => type).slice(2)).toEqual([
      "task.status_changed",
      "task.claimed",
      "task.started",
      "task.status_changed",
      "task.status_changed",
      "task.status_changed",
      "task.completed",
    ]);
  });

  it("rejects steps out of order", async () => {
    const { workflow, agentId, createTask, createReadyTask } = await setup();
    const backlog = await createTask("backlog");
    await expect(workflow.claim(backlog, agentId)).rejects.toThrow(withCode("INVALID_TRANSITION"));

    const id = await createReadyTask("t");
    await workflow.claim(id, agentId);
    const invalid = withCode("INVALID_TRANSITION");
    await expect(workflow.submit(id, agentId)).rejects.toThrow(invalid);
    await expect(workflow.complete(id)).rejects.toThrow(invalid);
    await expect(workflow.requestChanges(id, "x")).rejects.toThrow(invalid);
    await workflow.start(id, agentId);
    await expect(workflow.start(id, agentId)).rejects.toThrow(invalid);
    await expect(workflow.release(id, agentId)).rejects.toThrow(invalid);
    // A rejected step must not end the claim.
    expect((await workflow.heartbeat(id, agentId)).status).toBe("active");
  });

  it("requires a reason to block, and frees the task afterwards", async () => {
    const { workflow, agentId, otherId, createReadyTask, activeClaim, events } = await setup();
    const id = await createReadyTask("t");
    await workflow.claim(id, agentId);
    await expect(workflow.block(id, " ")).rejects.toThrow(withCode("VALIDATION_FAILED"));
    expect((await workflow.block(id, "Needs a decision")).status).toBe("blocked");
    expect(await activeClaim(id)).toBeUndefined();
    expect((await events()).at(-1)).toMatchObject({
      type: "task.blocked",
      payload: { reason: "Needs a decision" },
    });
    expect(await workflow.markReady(id)).not.toHaveProperty("assignedAgentId");
    await workflow.claim(id, otherId);
  });

  it("cancels claimed work and ends the claim", async () => {
    const { workflow, agentId, createReadyTask, activeClaim } = await setup();
    const id = await createReadyTask("t");
    await workflow.claim(id, agentId);
    expect((await workflow.cancel(id)).status).toBe("cancelled");
    expect(await activeClaim(id)).toBeUndefined();
  });
});

describe("readiness", () => {
  it("does not let a task start before its prerequisite completes", async () => {
    const { tasks, workflow, projectId, agentId, createTask, createReadyTask } = await setup();
    const first = await createReadyTask("first");
    const second = await createTask("second");
    await tasks.addDependency(second, first);

    await expect(workflow.markReady(second)).rejects.toThrow(withCode("NOT_READY"));
    const plan = await workflow.plan(projectId);
    expect(plan.map(({ task, waitingFor }) => [task.title, waitingFor.length])).toEqual([
      ["first", 0],
      ["second", 1],
    ]);

    await workflow.claim(first, agentId);
    await workflow.start(first, agentId);
    await workflow.submit(first, agentId);
    await expect(workflow.markReady(second)).rejects.toThrow(withCode("NOT_READY"));
    await workflow.complete(first);
    expect((await workflow.markReady(second)).status).toBe("ready");
  });

  it("stays blocked by a cancelled prerequisite until it is removed", async () => {
    const { tasks, workflow, createTask } = await setup();
    const first = await createTask("first");
    const second = await createTask("second");
    await tasks.addDependency(second, first);
    await workflow.cancel(first);
    await expect(workflow.markReady(second)).rejects.toThrow(withCode("NOT_READY"));
    await tasks.removeDependency(second, first);
    await workflow.markReady(second);
  });

  it("returns a ready task to the backlog when it gains a prerequisite", async () => {
    const { tasks, createTask, createReadyTask, events } = await setup();
    const ready = await createReadyTask("ready");
    await tasks.addDependency(ready, await createTask("new"));
    expect((await tasks.get(ready)).status).toBe("backlog");
    expect((await events()).slice(-2).map(({ type }) => type)).toEqual([
      "task.dependency_added",
      "task.status_changed",
    ]);
  });

  it("refuses a new prerequisite for claimed work, and saves nothing", async () => {
    const { tasks, workflow, projectId, agentId, createTask, createReadyTask } = await setup();
    const claimed = await createReadyTask("claimed");
    await workflow.claim(claimed, agentId);
    await expect(tasks.addDependency(claimed, await createTask("new"))).rejects.toThrow(
      withCode("INVALID_TRANSITION"),
    );
    expect(await tasks.listDependencies(projectId)).toEqual([]);
  });
});

describe("assignment and claims", () => {
  it("reserves a task for one agent", async () => {
    const { workflow, agentId, otherId, createTask } = await setup();
    const id = await createTask("t");
    expect(await workflow.assign(id, agentId)).toMatchObject({ assignedAgentId: agentId });
    await workflow.markReady(id);
    await expect(workflow.claim(id, otherId)).rejects.toThrow(withCode("NOT_ASSIGNED"));
    expect(await workflow.assign(id, null)).not.toHaveProperty("assignedAgentId");
    await workflow.claim(id, otherId);
    await expect(workflow.assign(id, agentId)).rejects.toThrow(withCode("INVALID_TRANSITION"));
  });

  it("gives a task to exactly one of several agents", async () => {
    const { workflow, agentId, otherId, createReadyTask } = await setup();
    const id = await createReadyTask("t");
    const results = await Promise.allSettled([
      workflow.claim(id, agentId),
      workflow.claim(id, otherId),
    ]);
    expect(results.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect(results[1]).toMatchObject({ reason: { code: "ALREADY_CLAIMED" } });
  });

  it("allows only the claiming agent to act on a claim", async () => {
    const { workflow, agentId, otherId, createReadyTask } = await setup();
    const id = await createReadyTask("t");
    await workflow.claim(id, agentId);
    for (const act of [
      () => workflow.heartbeat(id, otherId),
      () => workflow.start(id, otherId),
      () => workflow.release(id, otherId),
    ]) {
      await expect(act()).rejects.toThrow(withCode("CLAIM_NOT_HELD"));
    }
    expect(await workflow.release(id, agentId)).not.toHaveProperty("assignedAgentId");
    await expect(workflow.heartbeat(id, agentId)).rejects.toThrow(withCode("CLAIM_NOT_HELD"));
    await workflow.claim(id, otherId);
  });

  it("rejects unknown agents and agents from other projects", async () => {
    const { projects, agents, workflow, createReadyTask } = await setup();
    const elsewhere = await projects.create({ ...localProject, repositoryRoot: "/elsewhere" });
    const foreign = await agents.register({ projectId: elsewhere.id, name: "x", provider: "p" });
    const id = await createReadyTask("t");
    await expect(workflow.claim(id, missingId)).rejects.toThrow(withCode("NOT_FOUND"));
    await expect(workflow.claim(id, foreign.id)).rejects.toThrow(withCode("VALIDATION_FAILED"));
  });

  it("leaves every decision about a shared task to the server", async () => {
    const { projects, tasks, workflow, agents } = createLocalServices();
    const { id: projectId } = await projects.create(sharedProject);
    const { id } = await tasks.create({ projectId, title: "t" });
    await workflow.markReady(id);
    const decisions = [
      () => workflow.claim(id, missingId),
      () => workflow.assign(id, missingId),
      () => workflow.release(id, missingId),
      () => workflow.heartbeat(id, missingId),
      () => workflow.requestChanges(id, "More"),
      () => workflow.complete(id),
      () => workflow.cancel(id),
      () => workflow.recoverExpiredClaims(projectId),
      () => tasks.delete(id),
      () => agents.register({ projectId, name: "ada", provider: "test" }),
    ];
    for (const decide of decisions) {
      await expect(decide(), decide.toString()).rejects.toThrow(withCode("SERVER_REQUIRED"));
    }
    expect((await tasks.get(id)).status).toBe("ready");
  });
});

describe("leases", () => {
  it("recovers only expired claims, by how far the work had got", async () => {
    const context = await setup();
    const { workflow, projectId, agentId, advanceClock, createReadyTask } = context;
    const [claimed, started, reviewed, renewed] = (await Promise.all(
      ["claimed", "started", "reviewed", "renewed"].map(createReadyTask),
    )) as [string, string, string, string];
    for (const id of [claimed, started, reviewed, renewed]) await workflow.claim(id, agentId);
    for (const id of [started, reviewed]) await workflow.start(id, agentId);
    await workflow.submit(reviewed, agentId);

    advanceClock(LEASE_MS - 5_000);
    expect(await workflow.recoverExpiredClaims(projectId)).toEqual([]);
    await workflow.heartbeat(renewed, agentId);
    advanceClock(10_000);

    const recovered = await workflow.recoverExpiredClaims(projectId);
    expect(new Map(recovered.map(({ id, status }) => [id, status]))).toEqual(
      new Map([
        [claimed, "ready"],
        [started, "blocked"],
      ]),
    );
    await expect(workflow.heartbeat(claimed, agentId)).rejects.toThrow(withCode("CLAIM_NOT_HELD"));
    await workflow.claim(claimed, context.otherId);

    // Review has no time limit, and returned work gets a full new lease.
    await workflow.requestChanges(reviewed, "Fix");
    expect(await workflow.recoverExpiredClaims(projectId)).toEqual([]);
  });

  it("accepts a late heartbeat if nobody has recovered the claim", async () => {
    const { workflow, projectId, agentId, advanceClock, createReadyTask } = await setup();
    const id = await createReadyTask("t");
    await workflow.claim(id, agentId);
    advanceClock(LEASE_MS * 2);
    await workflow.heartbeat(id, agentId);
    expect(await workflow.recoverExpiredClaims(projectId)).toEqual([]);
  });
});

describe("deleting tasks", () => {
  it("deletes unused tasks with their own dependencies and claim history", async () => {
    const { tasks, workflow, projectId, agentId, createTask, createReadyTask, events } =
      await setup();
    const id = await createReadyTask("t");
    await workflow.claim(id, agentId);
    await expect(tasks.delete(id)).rejects.toThrow(withCode("INVALID_TRANSITION"));
    await workflow.cancel(id);

    const dependent = await createTask("dependent");
    await tasks.addDependency(dependent, id);
    await expect(tasks.delete(id)).rejects.toThrow(withCode("IN_USE"));
    await tasks.delete(dependent);
    await tasks.delete(id);
    expect(await tasks.list(projectId)).toEqual([]);
    expect((await events()).at(-1)?.type).toBe("task.deleted");
  });
});
