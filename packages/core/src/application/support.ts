import {
  agentMeshEventSchema,
  type Agent,
  type AgentMeshEvent,
  type Project,
  type Task,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { DomainError } from "../errors.js";
import type { ReadRepositories, Repositories, UnitOfWork } from "../repositories.js";
import type { Clock, IdGenerator } from "../runtime.js";

export interface ServiceDependencies {
  unitOfWork: UnitOfWork;
  clock: Clock;
  ids: IdGenerator;
}

export interface OperationContext {
  /** Who performed the operation, recorded on its event. */
  actorId?: string;
  /** Groups events that belong to one larger operation. */
  correlationId?: string;
}

export interface UpdateContext extends OperationContext {
  /** Reject the update if the entity has changed since the caller read this revision. */
  expectedRevision?: number;
}

/** The part of a Zod schema used here, so that core does not depend on Zod directly. */
interface Schema<T> {
  safeParse(input: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: Error & { issues: readonly { path: readonly PropertyKey[]; message: string }[] };
      };
}

export function parse<T>(schema: Schema<T>, input: unknown): T {
  if (hasBrokenText(input)) {
    throw new DomainError(
      "VALIDATION_FAILED",
      "Text contains half of a character, such as an emoji",
    );
  }
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const details = result.error.issues.map(({ path, message }) =>
    path.length > 0 ? `${path.map(String).join(".")}: ${message}` : message,
  );
  throw new DomainError("VALIDATION_FAILED", details.join("; "), { cause: result.error });
}

/** Text cut in the middle of a character. Not every database can store it. */
function hasBrokenText(value: unknown): boolean {
  if (typeof value === "string") return /\p{Surrogate}/u.test(value);
  return typeof value === "object" && value !== null && Object.values(value).some(hasBrokenText);
}

export function found<T>(entity: T | undefined, kind: string, id: Uuid): T {
  if (entity === undefined) throw new DomainError("NOT_FOUND", `${kind} ${id} was not found`);
  return entity;
}

type Changes<T> = { [K in keyof T]?: T[K] | null | undefined };

/** Applies validated changes and raises the revision. `null` clears a field. */
export function revise<T extends { revision: number }>(
  entity: T,
  changes: Changes<Omit<T, "revision">>,
  expectedRevision: number | undefined,
): T {
  if (expectedRevision !== undefined && expectedRevision !== entity.revision) {
    throw new DomainError(
      "REVISION_CONFLICT",
      `Expected revision ${String(expectedRevision)} but found ${String(entity.revision)}`,
    );
  }
  const provided = Object.entries(changes).filter(([, value]) => value !== undefined);
  const merged: Record<string, unknown> = {
    ...entity,
    ...Object.fromEntries(provided),
    revision: entity.revision + 1,
  };
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null)) as T;
}

export type EventBody = AgentMeshEvent extends infer E
  ? E extends AgentMeshEvent
    ? Pick<E, "type" | "payload">
    : never
  : never;

/**
 * Changes to a shared project that can be made offline. The server checks them later. Anything
 * else either needs the server at once, or concerns only this machine.
 */
const QUEUED: ReadonlySet<AgentMeshEvent["type"]> = new Set([
  "task.created",
  "task.updated",
  "task.dependency_added",
  "task.dependency_removed",
  "task.status_changed",
  "task.started",
  "task.blocked",
] satisfies AgentMeshEvent["type"][]);

/** Refuses a change that only the server can decide. */
export function requireLocalAuthority(project: Project): void {
  if (project.mode === "shared") {
    throw new DomainError("SERVER_REQUIRED", "Only the server can do this in a shared project");
  }
}

/** Appends an event and, if a shared project's server must know, queues it. */
export async function record(
  repositories: Repositories,
  { clock, ids }: ServiceDependencies,
  project: Project,
  body: EventBody,
  context: OperationContext = {},
): Promise<void> {
  const now = clock.now();
  const event = parse(agentMeshEventSchema, {
    ...body,
    id: ids.next(),
    projectId: project.id,
    version: 1,
    actorId: context.actorId,
    correlationId: context.correlationId,
    occurredAt: now,
    recordedAt: now,
    origin: "local",
  });
  await repositories.events.append(event);
  if (project.mode === "shared" && QUEUED.has(event.type)) {
    await repositories.outbox.enqueue({
      id: ids.next(),
      eventId: event.id,
      idempotencyKey: ids.next(),
      createdAt: now,
    });
  }
}

export async function loadTask(
  { tasks, projects }: ReadRepositories,
  id: Uuid,
): Promise<{ task: Task; project: Project }> {
  const task = found(await tasks.get(id), "Task", id);
  return { task, project: found(await projects.get(task.projectId), "Project", task.projectId) };
}

export async function loadAgent(
  { agents }: ReadRepositories,
  project: Project,
  agentId: Uuid,
): Promise<Agent> {
  const agent = found(await agents.get(agentId), "Agent", agentId);
  if (agent.projectId !== project.id) {
    throw new DomainError("VALIDATION_FAILED", "The agent must belong to the same project");
  }
  return agent;
}
