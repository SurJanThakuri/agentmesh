import {
  createTaskInputSchema,
  taskStatusSchema,
  uuidSchema,
  type ProjectRole,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { tasks } from "../database/schema.js";
import {
  idFrom,
  parse,
  requireMaintainer,
  requireOwnAgent,
  splitRevision,
  type ProjectScope,
  type Requests,
  type Target,
} from "../requests.js";

const agentInput = z.strictObject({ agentId: uuidSchema });
const reasonInput = z.strictObject({ reason: z.string() });

/** Shared tasks. The server is the only one that can grant a claim on them. */
export function addTaskRoutes(app: FastifyInstance, requests: Requests): void {
  const inTaskProject = (taskId: Uuid): Target => ({
    name: `Task ${taskId}`,
    findProject: async (tx) => {
      const [task] = await tx
        .select({ projectId: tasks.projectId })
        .from(tasks)
        .where(eq(tasks.id, taskId));
      return task?.projectId;
    },
  });

  app.post("/projects/:id/tasks", (request, reply) =>
    requests.writeProject(
      request,
      reply,
      idFrom(request),
      "contributor",
      async (scope) => {
        const { dependsOn, ...input } = parse(
          createTaskInputSchema
            .omit({ projectId: true })
            .extend({ dependsOn: z.array(uuidSchema).max(100).default([]) }),
          request.body,
        );
        const { id } = await scope.tasks.create(
          { ...input, projectId: scope.project.id },
          scope.context,
        );
        for (const prerequisite of new Set(dependsOn)) {
          await scope.tasks.addDependency(id, prerequisite, scope.context);
        }
        return scope.tasks.get(id);
      },
      201,
    ),
  );

  app.get("/projects/:id/tasks", (request) =>
    requests.readProject(request, idFrom(request), async ({ workflow, project }) => {
      const { status, limit, offset } = parse(
        z.object({
          status: taskStatusSchema.optional(),
          limit: z.coerce.number().int().min(1).max(500).default(100),
          offset: z.coerce.number().int().min(0).default(0),
        }),
        request.query,
      );
      const planned = (await workflow.plan(project.id)).filter(
        ({ task }) => status === undefined || task.status === status,
      );
      return {
        total: planned.length,
        tasks: planned
          .slice(offset, offset + limit)
          .map(({ task, waitingFor }) => ({ ...task, waitingFor: waitingFor.map(({ id }) => id) })),
      };
    }),
  );

  app.get("/projects/:id/assignments", (request) =>
    requests.readProject(request, idFrom(request), async ({ workflow, project }) => ({
      assignments: await workflow.listClaims(project.id),
    })),
  );

  app.post("/projects/:id/recover-claims", (request, reply) =>
    requests.writeProject(request, reply, idFrom(request), "contributor", async (scope) => ({
      tasks: await scope.workflow.recoverExpiredClaims(scope.project.id, scope.context),
    })),
  );

  app.get("/tasks/:id", (request) => {
    const id = idFrom(request);
    return requests.readProject(request, inTaskProject(id), async (scope) => {
      const dependencies = await scope.tasks.listDependencies(scope.project.id);
      return {
        ...(await scope.tasks.get(id)),
        dependsOn: dependencies
          .filter(({ taskId }) => taskId === id)
          .map(({ dependsOnTaskId }) => dependsOnTaskId),
      };
    });
  });

  /** A change to one task. */
  const change = (
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    role: ProjectRole,
    work: (scope: ProjectScope, taskId: Uuid, request: FastifyRequest) => Promise<unknown>,
  ) =>
    app.route({
      method,
      url: `/tasks/:id${path}`,
      handler: (request, reply) => {
        const id = idFrom(request);
        return requests.writeProject(request, reply, inTaskProject(id), role, (scope) =>
          work(scope, id, request),
        );
      },
    });

  change("PATCH", "", "contributor", (scope, id, request) => {
    const { expectedRevision, changes } = splitRevision(request.body);
    return scope.tasks.update(id, changes, { ...scope.context, ...expectedRevision });
  });
  change("DELETE", "", "maintainer", (scope, id) => scope.tasks.delete(id, scope.context));
  change("PUT", "/dependencies/:dependsOnId", "contributor", (scope, id, request) =>
    scope.tasks.addDependency(id, idFrom(request, "dependsOnId"), scope.context),
  );
  change("DELETE", "/dependencies/:dependsOnId", "contributor", (scope, id, request) =>
    scope.tasks.removeDependency(id, idFrom(request, "dependsOnId"), scope.context),
  );

  change("POST", "/ready", "contributor", ({ workflow, context }, id) =>
    workflow.markReady(id, context),
  );
  change("POST", "/backlog", "contributor", ({ workflow, context }, id) =>
    workflow.returnToBacklog(id, context),
  );
  change("POST", "/assign", "contributor", ({ workflow, context }, id, request) => {
    const { agentId } = parse(z.strictObject({ agentId: uuidSchema.nullable() }), request.body);
    return workflow.assign(id, agentId, context);
  });

  // Accepting work, and stopping other people's, is for maintainers.
  change("POST", "/complete", "maintainer", ({ workflow, context }, id) =>
    workflow.complete(id, context),
  );
  change("POST", "/cancel", "maintainer", ({ workflow, context }, id) =>
    workflow.cancel(id, context),
  );
  change("POST", "/request-changes", "maintainer", ({ workflow, context }, id, request) =>
    workflow.requestChanges(id, parse(reasonInput, request.body).reason, context),
  );
  change("POST", "/block", "contributor", async (scope, id, request) => {
    const { reason } = parse(reasonInput, request.body);
    const { assignedAgentId } = await scope.tasks.get(id);
    if (assignedAgentId === undefined) requireMaintainer(scope);
    else if (scope.project.role !== "maintainer") await requireOwnAgent(scope, assignedAgentId);
    return scope.workflow.block(id, reason, scope.context);
  });

  /** What the claiming agent does. The caller must be the user who registered it. */
  const act = (
    path: string,
    work: (scope: ProjectScope, taskId: Uuid, agentId: Uuid) => Promise<unknown>,
  ) =>
    change("POST", path, "contributor", async (scope, id, request) => {
      const { agentId } = parse(agentInput, request.body);
      return work(scope, id, await requireOwnAgent(scope, agentId));
    });
  act("/claim", ({ workflow, context }, id, agentId) => workflow.claim(id, agentId, context));
  act("/start", ({ workflow, context }, id, agentId) => workflow.start(id, agentId, context));
  act("/submit", ({ workflow, context }, id, agentId) => workflow.submit(id, agentId, context));
  act("/release", ({ workflow, context }, id, agentId) => workflow.release(id, agentId, context));
  act("/heartbeat", ({ workflow }, id, agentId) => workflow.heartbeat(id, agentId));
}
