import {
  AgentService,
  DomainError,
  TaskService,
  TaskWorkflowService,
  type Claim,
  type RemoteProject,
  type ServiceDependencies,
  type SyncService,
  type TaskWorkflowDependencies,
  type UpdateContext,
} from "@agentmesh-dev/core";
import {
  agentSchema,
  assignmentSchema,
  syncPageSchema,
  syncPushResultSchema,
  taskSchema,
  type Agent,
  type AgentMeshEvent,
  type Assignment,
  type RegisterAgentInput,
  type Task,
  type UpdateAgentInput,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { z } from "zod";
import type { RequestOptions, ServerConnection } from "./connection.js";
import { RemoteError } from "./errors.js";

/** A project has one ID on its server and another on each machine. */
export interface SharedProjectIds {
  local: Uuid;
  remote: Uuid;
}

/** Translates the project's ID in what the server sends, and in what is sent to it. */
function moveEvent(event: AgentMeshEvent, projectId: Uuid): AgentMeshEvent {
  const payload = Object.fromEntries(
    Object.entries(event.payload).map(([name, value]: [string, unknown]) => [
      name,
      typeof value === "object" && value !== null && "projectId" in value
        ? { ...value, projectId }
        : value,
    ]),
  );
  return { ...event, projectId, payload } as AgentMeshEvent;
}

/** What a server can know about. It must not write a machine's history of its own work. */
const SHARED_EVENT = /^(?:project|agent|task)\./;

export function createRemoteProject(
  connection: ServerConnection,
  { local, remote }: SharedProjectIds,
): RemoteProject {
  const here = <T extends { projectId: Uuid }>(entity: T): T => ({ ...entity, projectId: local });
  return {
    push: async (operations, signal) => {
      const body = {
        projectId: remote,
        operations: operations.map(({ key, event }) => ({ key, event: moveEvent(event, remote) })),
      };
      const { results } = await connection.request("POST", "/sync/push", syncPushResultSchema, {
        body,
        signal,
        timeoutMs: 60_000,
      });
      return results;
    },
    pull: async ({ cursor, complete }, signal) => {
      const query = `projectId=${remote}&cursor=${String(cursor)}&complete=${String(complete)}`;
      const { state, ...page } = await connection.request(
        "GET",
        `/sync/pull?limit=500&${query}`,
        syncPageSchema,
        { signal, timeoutMs: 60_000 },
      );
      if (page.hasMore && page.cursor <= cursor) {
        throw new RemoteError("RESPONSE_INVALID", "The server repeats the same page of events");
      }
      return {
        ...page,
        events: page.events
          .filter(({ event }) => SHARED_EVENT.test(event.type))
          .map(({ sequence, event }) => ({
            sequence,
            event: { ...moveEvent(event, local), origin: "remote" as const },
          })),
        ...(state && {
          state: {
            ...state,
            tasks: state.tasks.map(here),
            agents: state.agents.map(here),
            assignments: state.assignments.map(here),
          },
        }),
      };
    },
  };
}

/** Changes that only the server can decide. They fail when it cannot be reached. */
export class ServerActions {
  readonly #connection: ServerConnection;
  readonly #sync: SyncService;
  readonly ids: SharedProjectIds;

  constructor(connection: ServerConnection, sync: SyncService, ids: SharedProjectIds) {
    this.#connection = connection;
    this.#sync = sync;
    this.ids = ids;
  }

  async change<T>(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    schema: z.ZodType<T>,
    options: RequestOptions = {},
  ): Promise<T> {
    // The change may build on something that the server has not seen yet.
    await this.#sync.push(options.signal);
    try {
      return await this.#connection.request(method, path, schema, options);
    } finally {
      // Even a refusal means that the local copy may be out of date. The server has already
      // decided, so problems here must not hide its answer. The next run catches up.
      await this.#sync.run(options.signal).catch(() => undefined);
    }
  }
}

const nothing = z.unknown();

export class SharedTaskService extends TaskService {
  readonly #server: ServerActions;
  readonly #unitOfWork: ServiceDependencies["unitOfWork"];

  constructor(dependencies: ServiceDependencies, server: ServerActions) {
    super(dependencies);
    this.#server = server;
    this.#unitOfWork = dependencies.unitOfWork;
  }

  override async delete(id: Uuid): Promise<void> {
    const workspaces = await this.#unitOfWork.read(({ workspaces }) =>
      workspaces.list(this.#server.ids.local),
    );
    if (workspaces.some(({ taskId }) => taskId === id)) {
      throw new DomainError("IN_USE", `Task ${id} still has a workspace`);
    }
    await this.#server.change("DELETE", `/tasks/${id}`, nothing);
  }
}

export class SharedAgentService extends AgentService {
  readonly #server: ServerActions;

  constructor(dependencies: ServiceDependencies, server: ServerActions) {
    super(dependencies);
    this.#server = server;
  }

  override async register({ projectId, ...body }: RegisterAgentInput): Promise<Agent> {
    const { local, remote } = this.#server.ids;
    if (projectId !== local) {
      throw new DomainError("NOT_FOUND", `Project ${projectId} was not found`);
    }
    const path = `/projects/${remote}/agents`;
    const agent = await this.#server.change("POST", path, agentSchema, { body });
    return { ...agent, projectId: local };
  }

  override async update(
    id: Uuid,
    input: UpdateAgentInput,
    context?: UpdateContext,
  ): Promise<Agent> {
    const { expectedRevision } = context ?? {};
    const body = { ...input, ...(expectedRevision !== undefined && { expectedRevision }) };
    const agent = await this.#server.change("PATCH", `/agents/${id}`, agentSchema, { body });
    return { ...agent, projectId: this.#server.ids.local };
  }
}

export class SharedTaskWorkflowService extends TaskWorkflowService {
  readonly #server: ServerActions;

  constructor(dependencies: TaskWorkflowDependencies, server: ServerActions) {
    super(dependencies);
    this.#server = server;
  }

  override async claim(taskId: Uuid, agentId: Uuid): Promise<Claim> {
    const schema = z.object({ task: taskSchema, assignment: assignmentSchema });
    const path = `/tasks/${taskId}/claim`;
    const { task, assignment } = await this.#server.change("POST", path, schema, {
      body: { agentId },
    });
    return { task: this.#here(task), assignment: this.#here(assignment) };
  }

  override assign(taskId: Uuid, agentId: Uuid | null): Promise<Task> {
    return this.#changeTask(taskId, "assign", { agentId });
  }

  override release(taskId: Uuid, agentId: Uuid): Promise<Task> {
    return this.#changeTask(taskId, "release", { agentId });
  }

  override complete(taskId: Uuid): Promise<Task> {
    return this.#changeTask(taskId, "complete");
  }

  override cancel(taskId: Uuid): Promise<Task> {
    return this.#changeTask(taskId, "cancel");
  }

  override requestChanges(taskId: Uuid, reason: string): Promise<Task> {
    return this.#changeTask(taskId, "request-changes", { reason });
  }

  override async heartbeat(taskId: Uuid, agentId: Uuid): Promise<Assignment> {
    const path = `/tasks/${taskId}/heartbeat`;
    const options = { body: { agentId } };
    return this.#here(await this.#server.change("POST", path, assignmentSchema, options));
  }

  override async heartbeatAgent(agentId: Uuid): Promise<Assignment[]> {
    const schema = z.object({ claims: z.array(assignmentSchema) });
    const { claims } = await this.#server.change("POST", `/agents/${agentId}/heartbeat`, schema);
    return claims.map((claim) => this.#here(claim));
  }

  override async recoverExpiredClaims(): Promise<Task[]> {
    const path = `/projects/${this.#server.ids.remote}/recover-claims`;
    const schema = z.object({ tasks: z.array(taskSchema) });
    const { tasks } = await this.#server.change("POST", path, schema);
    return tasks.map((task) => this.#here(task));
  }

  async #changeTask(taskId: Uuid, action: string, body?: object): Promise<Task> {
    const path = `/tasks/${taskId}/${action}`;
    return this.#here(await this.#server.change("POST", path, taskSchema, body && { body }));
  }

  #here<T extends { projectId: Uuid }>(entity: T): T {
    return { ...entity, projectId: this.#server.ids.local };
  }
}
