import { AgentMeshError, DomainError, hasDependencyCycle } from "@agentmesh-dev/core";
import {
  agentMeshEventSchema,
  importInputSchema,
  syncPushInputSchema,
  uuidSchema,
  type AgentMeshEvent,
  type ImportInput,
  type SyncPage,
  type SyncResult,
  type SyncState,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { and, eq, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { events } from "../database/schema.js";
import {
  idFrom,
  parse,
  requireMaintainer,
  requireOwnAgent,
  type ProjectScope,
  type Requests,
} from "../requests.js";
import { statusOf } from "../status.js";

const pageQuery = z.object({
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
const pullQuery = z.object({
  projectId: uuidSchema,
  complete: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});

/** Lets clients keep a copy of a project, change it offline, and send the changes later. */
export function addSyncRoutes(app: FastifyInstance, requests: Requests): void {
  app.post("/sync/push", { bodyLimit: 2 * 1024 * 1024 }, async (request) => {
    const { projectId, operations } = parse(syncPushInputSchema, request.body);
    const results: SyncResult[] = [];
    // One after another, because later operations can build on earlier ones.
    for (const operation of operations) {
      const { key, event } = operation;
      try {
        await requests.writeOperation(request, projectId, operation, (scope) =>
          applyOperation(scope, event),
        );
        results.push({ key, status: "acknowledged" });
      } catch (error) {
        const reason = error instanceof OperationRejected ? error.reason : error;
        // Without access to the project, nothing is wrong with the operation itself.
        if (reason === error && !isInvalidOperation(error)) throw error;
        const { code, message } = reason as AgentMeshError;
        results.push({ key, status: "rejected", code, message });
      }
    }
    return { results };
  });

  app.get("/projects/:id/events", (request) =>
    requests.readProject(request, idFrom(request), (scope) => readEvents(scope, request.query)),
  );

  app.get("/sync/pull", (request) => {
    const { projectId, complete } = parse(pullQuery, request.query);
    return requests.readProject(request, projectId, async (scope): Promise<SyncPage> => {
      const page = await readEvents(scope, request.query);
      if (page.hasMore) return page;
      const changed = complete ? undefined : touchedTasks(page.events.map(({ event }) => event));
      return { ...page, state: await readState(scope, changed) };
    });
  });

  app.post("/projects/:id/import", { bodyLimit: 32 * 1024 * 1024 }, (request, reply) =>
    requests.writeProject(request, reply, idFrom(request), "maintainer", (scope) =>
      importWork(scope, parse(importInputSchema, request.body)),
    ),
  );
}

/** Problems that are only found when the operation is saved. */
const isInvalidOperation = (error: unknown): boolean =>
  error instanceof AgentMeshError &&
  ["ALREADY_EXISTS", "VALIDATION_FAILED", "IDEMPOTENCY_KEY_REUSED"].includes(
    (error as AgentMeshError).code,
  );

/** Marks a failure of the operation itself, which sending it again would not change. */
class OperationRejected extends Error {
  readonly reason: AgentMeshError;

  constructor(reason: AgentMeshError) {
    super(reason.message, { cause: reason });
    this.reason = reason;
  }
}

/** Repeats a change that a client made to its copy, under the server's own rules. */
async function applyOperation(scope: ProjectScope, event: AgentMeshEvent): Promise<void> {
  try {
    await requireNewEvent(scope, event.id);
    await applyEvent(scope, event);
  } catch (error) {
    if (error instanceof AgentMeshError && statusOf(error as AgentMeshError) < 500) {
      throw new OperationRejected(error as AgentMeshError);
    }
    throw error;
  }
}

/** Others recognize their own changes by this ID, so using one again would hide a change. */
async function requireNewEvent({ tx, project }: ProjectScope, id: Uuid): Promise<void> {
  const [known] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(eq(events.projectId, project.id), or(eq(events.id, id), eq(events.correlationId, id))),
    )
    .limit(1);
  if (known) throw new DomainError("ALREADY_EXISTS", `Event ${id} already exists`);
}

async function applyEvent(scope: ProjectScope, event: AgentMeshEvent): Promise<void> {
  const { tasks, workflow, project } = scope;
  // Tells the client that it already has the events that result from this one.
  const context = { ...scope.context, correlationId: event.id };
  switch (event.type) {
    case "task.created": {
      const { id, title, description, priority } = event.payload.task;
      const input = { projectId: project.id, title, description, priority };
      await tasks.create(input, context, id);
      return;
    }
    case "task.updated": {
      const { taskId, revision, changes } = event.payload;
      // Otherwise this could undo what someone else wrote meanwhile.
      await tasks.update(taskId, changes, { ...context, expectedRevision: revision - 1 });
      return;
    }
    case "task.dependency_added":
    case "task.dependency_removed": {
      const { taskId, dependsOnTaskId } = event.payload.dependency;
      const exists = (await tasks.listDependencies(project.id)).some(
        (other) => other.taskId === taskId && other.dependsOnTaskId === dependsOnTaskId,
      );
      // Someone else may have made the same change.
      if (event.type === "task.dependency_added") {
        if (!exists) await tasks.addDependency(taskId, dependsOnTaskId, context);
      } else if (exists) {
        await tasks.removeDependency(taskId, dependsOnTaskId, context);
      }
      return;
    }
    case "task.status_changed": {
      const { taskId, to, agentId } = event.payload;
      if (to === "review" && agentId !== undefined) {
        await workflow.submit(taskId, await requireOwnAgent(scope, agentId), context);
        return;
      }
      if (to !== "ready" && to !== "backlog") break;
      // Adding a prerequisite already returned the task to the backlog.
      if ((await tasks.get(taskId)).status === to) return;
      if (to === "ready") await workflow.markReady(taskId, context);
      else await workflow.returnToBacklog(taskId, context);
      return;
    }
    case "task.started": {
      const { taskId, agentId } = event.payload;
      await workflow.start(taskId, await requireOwnAgent(scope, agentId), context);
      return;
    }
    case "task.blocked": {
      const { taskId, reason, agentId } = event.payload;
      const claim = (await workflow.listClaims(project.id)).find(
        (candidate) => candidate.taskId === taskId,
      );
      if (agentId === undefined || claim?.agentId !== agentId) {
        throw new DomainError("CLAIM_NOT_HELD", `Task ${taskId} is not claimed by this agent`);
      }
      if (project.role !== "maintainer") await requireOwnAgent(scope, agentId);
      await workflow.block(taskId, reason, context);
      return;
    }
  }
  throw new DomainError("VALIDATION_FAILED", `${event.type} cannot be sent as a change`);
}

/** Events after a cursor, in the order they were committed, and the cursor for the next request. */
async function readEvents({ events, project }: ProjectScope, query: unknown) {
  const { cursor, limit } = parse(pageQuery, query);
  const page = await events.list(project.id, { after: cursor, limit });
  return {
    events: page.map(({ sequence, event }) => ({
      sequence,
      event: { ...event, origin: "remote" as const },
    })),
    cursor: page.at(-1)?.sequence ?? cursor,
    hasMore: page.length === limit,
  };
}

function touchedTasks(events: readonly AgentMeshEvent[]): Set<Uuid> {
  const touched = new Set<Uuid>();
  for (const { payload } of events) {
    if ("taskId" in payload) touched.add(payload.taskId);
    if ("task" in payload) touched.add(payload.task.id);
    if ("dependency" in payload) touched.add(payload.dependency.taskId);
  }
  return touched;
}

/** @param changed the tasks to describe, or all if missing */
async function readState(
  { tasks, agents, workflow, project }: ProjectScope,
  changed: Set<Uuid> | undefined,
): Promise<SyncState> {
  const described = (id: Uuid) => changed?.has(id) ?? true;
  const found = (await tasks.list(project.id)).filter(({ id }) => described(id));
  return {
    complete: changed === undefined,
    taskIds: changed ? [...changed] : found.map(({ id }) => id),
    tasks: found,
    dependencies: (await tasks.listDependencies(project.id)).filter(({ taskId }) =>
      described(taskId),
    ),
    agents: await agents.list(project.id),
    assignments: await workflow.listClaims(project.id),
  };
}

/** Fills an empty project with work from the machine where it started. */
async function importWork(scope: ProjectScope, input: ImportInput): Promise<object> {
  requireMaintainer(scope);
  const { repositories, project, context } = scope;
  const existingTasks = await repositories.tasks.list(project.id);
  const existingAgents = await repositories.agents.list(project.id);
  if (existingTasks.length > 0 || existingAgents.length > 0) {
    // The client may repeat this if it did not receive the answer.
    const version = ({ id, revision }: { id: string; revision: number }) =>
      `${id}:${String(revision)}`;
    const versions = (items: { id: string; revision: number }[]) =>
      items.map(version).sort().join();
    const same =
      versions(existingTasks) === versions(input.tasks) &&
      versions(existingAgents) === versions(input.agents);
    if (same) return { imported: false };
    throw new DomainError("IN_USE", "The shared project already has tasks or agents");
  }

  const taskIds = new Set(input.tasks.map(({ id }) => id));
  const agentIds = new Set(input.agents.map(({ id }) => id));
  for (const { assignedAgentId } of input.tasks) {
    if (assignedAgentId !== undefined && !agentIds.has(assignedAgentId)) {
      throw new DomainError("VALIDATION_FAILED", `Agent ${assignedAgentId} is missing`);
    }
  }
  for (const { taskId, dependsOnTaskId } of input.dependencies) {
    if (!taskIds.has(taskId) || !taskIds.has(dependsOnTaskId)) {
      throw new DomainError("VALIDATION_FAILED", "A dependency refers to a missing task");
    }
  }
  if (hasDependencyCycle(input.dependencies)) {
    throw new DomainError("DEPENDENCY_CYCLE", "The dependencies contain a cycle");
  }

  const now = new Date().toISOString();
  const record = (type: AgentMeshEvent["type"], payload: object) =>
    repositories.events.append(
      agentMeshEventSchema.parse({
        id: randomUUID(),
        projectId: project.id,
        type,
        version: 1,
        actorId: context.actorId,
        payload,
        occurredAt: now,
        recordedAt: now,
        origin: "local",
      }),
    );
  for (const fields of input.agents) {
    const agent = { ...fields, projectId: project.id };
    await repositories.agents.insert(agent);
    await record("agent.registered", { agent });
  }
  for (const fields of input.tasks) {
    const task = { ...fields, projectId: project.id };
    await repositories.tasks.insert(task);
    await record("task.created", { task });
  }
  for (const dependency of input.dependencies) {
    await repositories.dependencies.insert(dependency);
    await record("task.dependency_added", { dependency });
  }
  return { imported: true };
}
