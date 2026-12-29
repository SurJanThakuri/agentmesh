import { createHash } from "node:crypto";
import {
  AgentService,
  DomainError,
  EventService,
  ProjectService,
  randomIdGenerator,
  systemClock,
  TaskService,
  TaskWorkflowService,
  type Repositories,
  type UnitOfWork,
} from "@agentmesh-dev/core";
import {
  uuidSchema,
  type ProjectRole,
  type SharedProject,
  type SyncOperation,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { and, eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { includesRole, listProjects, type User } from "./access.js";
import type { Database, Transaction } from "./database/database.js";
import { createProjectRepositories } from "./database/repositories.js";
import { agents, idempotencyKeys, projects } from "./database/schema.js";
import { ServerError } from "./errors.js";

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
  interface FastifyContextConfig {
    /** `none` ignores tokens. `optional` accepts requests without one. */
    authentication?: "required" | "optional" | "none";
    /** Creates or uses secrets, so it can be called only a few times each minute. */
    usesSecrets?: true;
  }
}

/** A project, or something in it whose project must be looked up first. */
export type Target =
  Uuid | { name: string; findProject: (tx: Transaction) => Promise<Uuid | undefined> };

/** What a handler can use after the caller was authorized for one project. */
export interface ProjectScope {
  tx: Transaction;
  user: User;
  project: SharedProject;
  /** Recorded on events. The caller, even when an agent of theirs acts. */
  context: { actorId: Uuid };
  projects: ProjectService;
  tasks: TaskService;
  workflow: TaskWorkflowService;
  agents: AgentService;
  events: EventService;
  repositories: Repositories;
}

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const details = result.error.issues.map(({ path, message }) =>
    path.length > 0 ? `${path.map(String).join(".")}: ${message}` : message,
  );
  throw new DomainError("VALIDATION_FAILED", details.join("; "), { cause: result.error });
}

/** Reads an ID from the path. */
export const idFrom = (request: FastifyRequest, name = "id"): Uuid =>
  parse(uuidSchema, (request.params as Record<string, unknown>)[name]);

export function userOf(request: FastifyRequest): User {
  if (!request.user) throw new ServerError("UNAUTHENTICATED", "A valid access token is required");
  return request.user;
}

const idempotencyKeySchema = z
  .string()
  .regex(/^[\w-]{8,200}$/, "Idempotency-Key must have 8 to 200 letters, digits, - or _")
  .optional();

/** Runs each request in one transaction, after checking what the caller may do. */
export class Requests {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  read<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.#database.read(work);
  }

  /** For changes whose answer contains a secret, which must not be stored for repeating. */
  writeSecret<T>(request: FastifyRequest, work: (tx: Transaction) => Promise<T>): Promise<T> {
    if (request.headers["idempotency-key"] !== undefined) {
      throw new DomainError("VALIDATION_FAILED", "This request cannot use an Idempotency-Key");
    }
    return this.#database.write(work);
  }

  /**
   * @param authorize takes any locks and checks permissions. This also happens for a repeated
   * request, so that someone who lost access cannot read an old answer.
   */
  write<C>(
    request: FastifyRequest,
    reply: FastifyReply,
    authorize: (tx: Transaction) => Promise<C>,
    work: (context: C, tx: Transaction) => Promise<unknown>,
    status = 200,
  ): Promise<unknown> {
    const key = parse(idempotencyKeySchema, request.headers["idempotency-key"]);
    const user = userOf(request);
    return this.#database.write(async (tx) => {
      const context = await authorize(tx);
      const run = async () => (await work(context, tx)) ?? {};
      if (key === undefined) {
        const response = await run();
        void reply.status(status);
        return response;
      }
      const description = [request.method, request.url, request.body ?? null];
      const answer = await once(tx, { userId: user.id, key, description, status }, run);
      void reply.status(answer.status);
      if (answer.replayed) void reply.header("idempotency-replayed", "true");
      return answer.response;
    });
  }

  /** One of several changes in a request. Each is a transaction of its own. */
  writeOperation(
    request: FastifyRequest,
    projectId: Uuid,
    operation: SyncOperation,
    work: (scope: ProjectScope) => Promise<void>,
  ): Promise<void> {
    const user = userOf(request);
    return this.#database.write(async (tx) => {
      const scope = await lockProject(tx, user, projectId, "contributor");
      const { key } = operation;
      const description = ["sync", projectId, operation];
      await once(tx, { userId: user.id, key, description, status: 200 }, async () => {
        await work(scope);
        return {};
      });
    });
  }

  readProject<T>(
    request: FastifyRequest,
    target: Target,
    work: (scope: ProjectScope) => Promise<T>,
  ): Promise<T> {
    const user = userOf(request);
    return this.#database.read(async (tx) => {
      const projectId = await resolve(tx, target);
      return work(
        createScope(tx, user, await requireAccess(tx, user, projectId, target, "viewer")),
      );
    });
  }

  /** Changes to one project run one at a time. */
  writeProject(
    request: FastifyRequest,
    reply: FastifyReply,
    target: Target,
    required: ProjectRole,
    work: (scope: ProjectScope) => Promise<unknown>,
    status = 200,
  ): Promise<unknown> {
    const user = userOf(request);
    return this.write(
      request,
      reply,
      (tx) => lockProject(tx, user, target, required),
      work,
      status,
    );
  }
}

async function lockProject(
  tx: Transaction,
  user: User,
  target: Target,
  required: ProjectRole,
): Promise<ProjectScope> {
  const projectId = await resolve(tx, target);
  // Someone without access must not hold up the project. The lock is what makes the answer final.
  await requireAccess(tx, user, projectId, target, required);
  await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for("no key update");
  return createScope(tx, user, await requireAccess(tx, user, projectId, target, required));
}

/** Runs a change unless the same user already made it with the same key. */
async function once(
  tx: Transaction,
  request: { userId: Uuid; key: string; description: unknown; status: number },
  run: () => Promise<unknown>,
): Promise<{ status: number; response: unknown; replayed: boolean }> {
  const { userId, key, status } = request;
  const requestHash = createHash("sha256")
    .update(JSON.stringify(request.description))
    .digest("hex");
  // If the same request is running right now, this waits until it has finished.
  const [added] = await tx
    .insert(idempotencyKeys)
    .values({ userId, key, requestHash, createdAt: new Date().toISOString() })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });
  const row = and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key));
  if (!added) {
    const [earlier] = await tx.select().from(idempotencyKeys).where(row);
    if (earlier?.requestHash !== requestHash) {
      throw new ServerError(
        "IDEMPOTENCY_KEY_REUSED",
        "This Idempotency-Key was used for a different request",
      );
    }
    return { status: earlier.status ?? status, response: earlier.response, replayed: true };
  }
  const response = await run();
  await tx.update(idempotencyKeys).set({ status, response }).where(row);
  return { status, response, replayed: false };
}

async function resolve(tx: Transaction, target: Target): Promise<Uuid> {
  if (typeof target === "string") return target;
  const projectId = await target.findProject(tx);
  if (projectId === undefined) throw notFound(target);
  return projectId;
}

/** Without access, something in a project looks exactly like something that does not exist. */
async function requireAccess(
  tx: Transaction,
  user: User,
  projectId: Uuid,
  target: Target,
  required: ProjectRole,
): Promise<SharedProject> {
  const [project] = await listProjects(tx, user.id, projectId);
  if (!project) throw notFound(target);
  if (!includesRole(project.role, required)) {
    throw new ServerError("FORBIDDEN", `This needs the role ${required}`);
  }
  return project;
}

const notFound = (target: Target) =>
  new DomainError(
    "NOT_FOUND",
    `${typeof target === "string" ? `Project ${target}` : target.name} was not found`,
  );

function createScope(tx: Transaction, user: User, project: SharedProject): ProjectScope {
  const repositories = createProjectRepositories(tx, { projectId: project.id, userId: user.id });
  // The request is already one transaction, which the services join.
  const unitOfWork: UnitOfWork = {
    read: (work) => work(repositories),
    write: (work) => work(repositories),
  };
  const dependencies = { unitOfWork, clock: systemClock, ids: randomIdGenerator };
  return {
    tx,
    user,
    project,
    context: { actorId: user.id },
    projects: new ProjectService(dependencies),
    tasks: new TaskService(dependencies),
    workflow: new TaskWorkflowService(dependencies),
    agents: new AgentService(dependencies),
    events: new EventService(dependencies),
    repositories,
  };
}

/** Agents belong to the user who registered them. Nobody else can act as them. */
export async function requireOwnAgent(
  { tx, user, project }: ProjectScope,
  agentId: Uuid,
): Promise<Uuid> {
  const [agent] = await tx
    .select({ userId: agents.userId })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.projectId, project.id)));
  if (!agent) throw new DomainError("NOT_FOUND", `Agent ${agentId} was not found`);
  if (agent.userId !== user.id) {
    throw new ServerError("FORBIDDEN", "This agent belongs to another user");
  }
  return agentId;
}

/** Separates the revision that the caller expects from the fields to change. */
export function splitRevision(body: unknown) {
  const { expectedRevision, ...changes } = parse(
    z.looseObject({ expectedRevision: z.int().positive().optional() }),
    body,
  );
  return {
    expectedRevision: expectedRevision === undefined ? {} : { expectedRevision },
    // The services validate this.
    changes: changes as Record<string, never>,
  };
}

export function requireMaintainer({ project }: ProjectScope): void {
  if (!includesRole(project.role, "maintainer")) {
    throw new ServerError("FORBIDDEN", "This needs the role maintainer");
  }
}
