import type { UnitOfWork } from "@agentmesh-dev/core";
import { transitionTask } from "@agentmesh-dev/core";
import { describe, expect, it } from "vitest";
import {
  createServices,
  localProject,
  missingId,
  setup,
  sharedProject,
  withCode,
} from "./support.js";

type Context = ReturnType<typeof setup>;

const eventsOf = ({ storage }: Context, projectId: string) =>
  storage.unitOfWork.read(({ events }) => events.readAfter(projectId, 0, 100));
const pendingOf = ({ storage }: Context) =>
  storage.unitOfWork.read(({ outbox }) => outbox.listPending(100));

describe("projects", () => {
  it("round-trips local and shared projects", async () => {
    const { projects } = setup();
    const local = await projects.create(localProject);
    const shared = await projects.create({ ...sharedProject, repositoryRoot: "/work/other" });

    expect(await projects.get(local.id)).toEqual(local);
    expect(await projects.get(local.id)).not.toHaveProperty("remoteProjectId");
    expect(await projects.get(shared.id)).toEqual(shared);
    expect(await projects.list()).toHaveLength(2);
  });

  it("allows one project per repository", async () => {
    const { projects } = setup();
    await projects.create(localProject);
    await expect(projects.create(localProject)).rejects.toThrow(withCode("ALREADY_EXISTS"));
  });

  it("rejects invalid input, a missing project and a stale revision", async () => {
    const { projects } = setup();
    const { id } = await projects.create(localProject);
    await expect(projects.create({ ...localProject, name: "" })).rejects.toThrow(
      withCode("VALIDATION_FAILED"),
    );
    await expect(projects.get(missingId)).rejects.toThrow(withCode("NOT_FOUND"));

    expect(await projects.update(id, { name: "new" }, { expectedRevision: 1 })).toMatchObject({
      name: "new",
      revision: 2,
    });
    await expect(projects.update(id, { name: "old" }, { expectedRevision: 1 })).rejects.toThrow(
      withCode("REVISION_CONFLICT"),
    );
  });
});

describe("agents", () => {
  it("round-trips an agent, and clears a field set to null", async () => {
    const { projects, agents } = setup();
    const { id: projectId } = await projects.create(localProject);
    const agent = await agents.register({
      projectId,
      name: "builder",
      provider: "example",
      adapter: "generic",
      capabilities: ["task:read", "task:claim"],
    });
    expect(await agents.get(agent.id)).toEqual(agent);

    const updated = await agents.update(agent.id, { adapter: null });
    expect(updated).not.toHaveProperty("adapter");
    expect(await agents.list(projectId)).toEqual([updated]);
  });

  it("requires an existing project and a unique name within it", async () => {
    const { projects, agents } = setup();
    const { id: projectId } = await projects.create(localProject);
    const agent = { projectId, name: "builder", provider: "example" };
    await agents.register(agent);
    await expect(agents.register(agent)).rejects.toThrow(withCode("ALREADY_EXISTS"));
    await expect(agents.register({ ...agent, projectId: missingId })).rejects.toThrow(
      withCode("NOT_FOUND"),
    );
  });
});

describe("tasks", () => {
  it("round-trips, updates, filters and orders tasks", async () => {
    const { projects, tasks } = setup();
    const { id: projectId } = await projects.create(localProject);
    const low = await tasks.create({ projectId, title: "low", description: "details" });
    const high = await tasks.create({ projectId, title: "high", priority: 90 });

    expect(await tasks.get(low.id)).toEqual(low);
    expect(await tasks.list(projectId)).toEqual([high, low]);
    expect(await tasks.list(projectId, { status: "ready" })).toEqual([]);

    const updated = await tasks.update(low.id, { description: null, priority: 100 });
    expect(updated).not.toHaveProperty("description");
    expect(await tasks.list(projectId)).toEqual([updated, high]);
  });

  it("saves status changes, including a cleared assignment", async () => {
    const { storage, projects, agents, tasks } = setup();
    const { id: projectId } = await projects.create(localProject);
    const agent = await agents.register({ projectId, name: "a", provider: "p" });
    const task = await tasks.create({ projectId, title: "t" });
    const now = task.createdAt;

    const ready = transitionTask(task, { to: "ready" }, now);
    const claimed = transitionTask(ready, { to: "claimed", agentId: agent.id }, now);
    const released = transitionTask(claimed, { to: "ready" }, now);
    for (const next of [ready, claimed, released]) {
      await storage.unitOfWork.write((repositories) => repositories.tasks.update(next));
      expect(await tasks.get(task.id)).toEqual(next);
    }
  });

  it("rejects an invalid record at the database, and a write based on a stale read", async () => {
    const { storage, projects, tasks } = setup();
    const { id: projectId } = await projects.create(localProject);
    const task = await tasks.create({ projectId, title: "t" });
    const save = (changes: object) =>
      storage.unitOfWork.write((repositories) =>
        repositories.tasks.update({ ...task, ...changes }),
      );

    await expect(save({ status: "claimed", revision: 2 })).rejects.toThrow(
      withCode("STORAGE_CONSTRAINT_FAILED"),
    );
    await expect(save({ revision: 5 })).rejects.toThrow(withCode("REVISION_CONFLICT"));
  });
});

describe("task dependencies", () => {
  it("adds and removes dependencies, rejecting duplicates and cycles", async () => {
    const { projects, tasks } = setup();
    const { id: projectId } = await projects.create(localProject);
    const a = await tasks.create({ projectId, title: "a" });
    const b = await tasks.create({ projectId, title: "b" });

    const dependency = await tasks.addDependency(a.id, b.id);
    await expect(tasks.addDependency(a.id, b.id)).rejects.toThrow(withCode("ALREADY_EXISTS"));
    await expect(tasks.addDependency(b.id, a.id)).rejects.toThrow(withCode("DEPENDENCY_CYCLE"));
    await expect(tasks.addDependency(a.id, a.id)).rejects.toThrow(withCode("DEPENDENCY_CYCLE"));
    expect(await tasks.listDependencies(projectId)).toEqual([dependency]);

    await tasks.removeDependency(a.id, b.id);
    await expect(tasks.removeDependency(a.id, b.id)).rejects.toThrow(withCode("NOT_FOUND"));
    await tasks.addDependency(b.id, a.id);
  });

  it("rejects tasks from different projects", async () => {
    const { projects, tasks } = setup();
    const one = await projects.create(localProject);
    const two = await projects.create({ ...localProject, repositoryRoot: "/work/two" });
    const a = await tasks.create({ projectId: one.id, title: "a" });
    const b = await tasks.create({ projectId: two.id, title: "b" });
    await expect(tasks.addDependency(a.id, b.id)).rejects.toThrow(withCode("VALIDATION_FAILED"));
  });
});

/** Performs every M1 operation that records an event. */
async function doEverything({ projects, agents, tasks }: Context, project: typeof localProject) {
  const { id: projectId } = await projects.create(project, { actorId: "me", correlationId: "c1" });
  await projects.update(projectId, { name: "renamed" });
  const agent = await agents.register({ projectId, name: "a", provider: "p" });
  await agents.update(agent.id, { provider: "q" });
  const a = await tasks.create({ projectId, title: "a" });
  const b = await tasks.create({ projectId, title: "b" });
  await tasks.update(a.id, { title: "c" });
  await tasks.addDependency(a.id, b.id);
  await tasks.removeDependency(a.id, b.id);
  return projectId;
}

describe("events and outbox", () => {
  it("records one ordered event per change, without local paths", async () => {
    const context = setup();
    const projectId = await doEverything(context, localProject);
    const recorded = await eventsOf(context, projectId);

    expect(recorded.map(({ event }) => event.type)).toEqual([
      "project.initialized",
      "project.updated",
      "agent.registered",
      "agent.updated",
      "task.created",
      "task.created",
      "task.updated",
      "task.dependency_added",
      "task.dependency_removed",
    ]);
    expect(recorded.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(recorded[0]?.event).toMatchObject({ actorId: "me", correlationId: "c1" });
    expect(JSON.stringify(recorded)).not.toContain("/work/demo");

    const page = await context.storage.unitOfWork.read(({ events }) =>
      events.readAfter(projectId, 3, 2),
    );
    expect(page).toEqual(recorded.slice(3, 5));
  });

  it("queues exactly the changes that a shared project's server must check", async () => {
    const context = setup();
    await doEverything(context, localProject);
    expect(await pendingOf(context)).toEqual([]);

    const { projects, tasks, workflow, ownership } = context;
    const { id: projectId } = await projects.create({
      ...sharedProject,
      repositoryRoot: "/work/shared",
    });
    const first = await tasks.create({ projectId, title: "First" });
    const second = await tasks.create({ projectId, title: "Second" });
    await tasks.update(first.id, { title: "Changed" });
    await tasks.addDependency(second.id, first.id);
    await tasks.removeDependency(second.id, first.id);
    await workflow.markReady(first.id);
    await workflow.returnToBacklog(first.id);
    // These concern only this machine.
    await ownership.register({ taskId: first.id, pathPattern: "src/**", ownershipType: "shared" });
    await projects.update(projectId, { name: "renamed" });

    const recorded = await eventsOf(context, projectId);
    const pending = await pendingOf(context);
    const queued = recorded.filter(({ event }) => event.type.startsWith("task."));
    expect(queued).toHaveLength(7);
    expect(recorded).toHaveLength(10);
    expect(pending.map((item) => item.eventId)).toEqual(queued.map(({ event }) => event.id));
  });

  it.each([
    ["saving state", "tasks", "insert"],
    ["appending the event", "events", "append"],
    ["queueing for the server", "outbox", "enqueue"],
  ] as const)(
    "rolls everything back when it fails after %s",
    async (_label, repository, method) => {
      const context = setup();
      const project = await context.projects.create(sharedProject);
      const before = [await eventsOf(context, project.id), await pendingOf(context)];

      const { unitOfWork } = context.storage;
      const failing: UnitOfWork = {
        read: (work) => unitOfWork.read(work),
        write: (work) =>
          unitOfWork.write((repositories) => {
            const target = repositories[repository] as unknown as Record<
              string,
              (value: unknown) => Promise<void>
            >;
            const original = target[method];
            const broken = async (value: unknown) => {
              await original?.(value);
              throw new Error("simulated crash");
            };
            return work({
              ...repositories,
              [repository]: { ...target, [method]: broken },
            });
          }),
      };

      await expect(
        createServices(failing).tasks.create({ projectId: project.id, title: "t" }),
      ).rejects.toThrow("simulated crash");
      expect(await context.tasks.list(project.id)).toEqual([]);
      expect([await eventsOf(context, project.id), await pendingOf(context)]).toEqual(before);
    },
  );
});
