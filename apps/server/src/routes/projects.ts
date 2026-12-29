import { randomUUID } from "node:crypto";
import { DomainError } from "@agentmesh/core";
import {
  agentMeshEventSchema,
  createSharedProjectInputSchema,
  projectRoleSchema,
  registerAgentInputSchema,
  uuidSchema,
  type Uuid,
} from "@agentmesh/protocol";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { audit, includesRole, listProjects, requireOrganizationRole } from "../access.js";
import { createProjectRepositories } from "../database/repositories.js";
import {
  agents,
  organizationMembers,
  projectMembers,
  projects,
  users,
} from "../database/schema.js";
import {
  idFrom,
  parse,
  requireOwnAgent,
  splitRevision,
  userOf,
  type ProjectScope,
  type Requests,
  type Target,
} from "../requests.js";

/** An agent counts as present for this long after its last heartbeat. */
const PRESENT_FOR_MS = 5 * 60_000;

const roleInput = z.strictObject({ role: projectRoleSchema });
const pageQuery = z.object({
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/** Projects, their members, agents and history. */
export function addProjectRoutes(app: FastifyInstance, requests: Requests): void {
  app.post("/projects", (request, reply) => {
    const { id: userId } = userOf(request);
    const input = parse(createSharedProjectInputSchema, request.body);
    return requests.write(
      request,
      reply,
      (tx) => requireOrganizationRole(tx, userId, input.organizationId, "member"),
      async (_, tx) => {
        const now = new Date().toISOString();
        const project = { id: randomUUID(), ...input, revision: 1, createdAt: now, updatedAt: now };
        await tx.insert(projects).values(project);
        await tx
          .insert(projectMembers)
          .values({ projectId: project.id, userId, role: "maintainer" });
        const { events } = createProjectRepositories(tx, { projectId: project.id, userId });
        await events.append(
          agentMeshEventSchema.parse({
            id: randomUUID(),
            projectId: project.id,
            type: "project.initialized",
            version: 1,
            actorId: userId,
            payload: { name: input.name, defaultBranch: input.defaultBranch, mode: "shared" },
            occurredAt: now,
            recordedAt: now,
            origin: "local",
          }),
        );
        await audit(tx, {
          organizationId: input.organizationId,
          actorId: userId,
          action: "project.created",
          details: { projectId: project.id, name: input.name },
        });
        return { ...project, role: "maintainer" };
      },
      201,
    );
  });

  app.get("/projects", async (request) => {
    const { id } = userOf(request);
    return { projects: await requests.read((tx) => listProjects(tx, id)) };
  });

  app.get("/projects/:id", (request) =>
    requests.readProject(request, idFrom(request), ({ project }) => Promise.resolve(project)),
  );

  app.patch("/projects/:id", (request, reply) =>
    requests.writeProject(request, reply, idFrom(request), "maintainer", async (scope) => {
      const { expectedRevision, changes } = splitRevision(request.body);
      const { name, defaultBranch, revision, updatedAt } = await scope.projects.update(
        scope.project.id,
        changes,
        { ...scope.context, ...expectedRevision },
      );
      return { ...scope.project, name, defaultBranch, revision, updatedAt };
    }),
  );

  app.get("/projects/:id/members", (request) =>
    requests.readProject(request, idFrom(request), async ({ tx, project }) => ({
      members: await tx
        .select({ userId: users.id, name: users.name, role: projectMembers.role })
        .from(projectMembers)
        .innerJoin(users, eq(users.id, projectMembers.userId))
        .where(eq(projectMembers.projectId, project.id))
        .orderBy(asc(users.name), asc(users.id)),
    })),
  );

  app.put("/projects/:id/members/:userId", (request, reply) =>
    requests.writeProject(request, reply, idFrom(request), "maintainer", async (scope) => {
      const { tx, project, user } = scope;
      const userId = idFrom(request, "userId");
      const { role } = parse(roleInput, request.body);
      // Waits for a removal from the organization that is happening now.
      const [colleague] = await tx
        .select({ userId: organizationMembers.userId })
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, project.organizationId),
            eq(organizationMembers.userId, userId),
          ),
        )
        .for("key share");
      if (!colleague) {
        throw new DomainError("NOT_FOUND", `User ${userId} is not in this organization`);
      }
      await tx
        .insert(projectMembers)
        .values({ projectId: project.id, userId, role })
        .onConflictDoUpdate({
          target: [projectMembers.projectId, projectMembers.userId],
          set: { role },
        });
      await audit(tx, {
        organizationId: project.organizationId,
        actorId: user.id,
        action: "project_member.set",
        details: { projectId: project.id, userId, role },
      });
      return { userId, role };
    }),
  );

  app.delete("/projects/:id/members/:userId", (request, reply) =>
    requests.writeProject(request, reply, idFrom(request), "maintainer", async (scope) => {
      const { tx, project, user } = scope;
      const userId = idFrom(request, "userId");
      const [removed] = await tx
        .delete(projectMembers)
        .where(and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, userId)))
        .returning({ userId: projectMembers.userId });
      if (!removed) throw new DomainError("NOT_FOUND", `Member ${userId} was not found`);
      await audit(tx, {
        organizationId: project.organizationId,
        actorId: user.id,
        action: "project_member.removed",
        details: { projectId: project.id, userId },
      });
    }),
  );

  app.post("/projects/:id/agents", (request, reply) =>
    requests.writeProject(
      request,
      reply,
      idFrom(request),
      "contributor",
      (scope) => {
        const input = parse(registerAgentInputSchema.omit({ projectId: true }), request.body);
        return scope.agents.register({ ...input, projectId: scope.project.id }, scope.context);
      },
      201,
    ),
  );

  app.get("/projects/:id/agents", (request) =>
    requests.readProject(request, idFrom(request), async (scope) => ({
      agents: await scope.agents.list(scope.project.id),
    })),
  );

  const inAgentProject = (agentId: Uuid): Target => ({
    name: `Agent ${agentId}`,
    findProject: async (tx) => {
      const [agent] = await tx
        .select({ projectId: agents.projectId })
        .from(agents)
        .where(eq(agents.id, agentId));
      return agent?.projectId;
    },
  });

  app.get("/agents/:id", (request) => {
    const id = idFrom(request);
    return requests.readProject(request, inAgentProject(id), (scope) => scope.agents.get(id));
  });

  app.patch("/agents/:id", (request, reply) => {
    const id = idFrom(request);
    return requests.writeProject(
      request,
      reply,
      inAgentProject(id),
      "contributor",
      async (scope) => {
        if (!includesRole(scope.project.role, "maintainer")) await requireOwnAgent(scope, id);
        const { expectedRevision, changes } = splitRevision(request.body);
        return scope.agents.update(id, changes, { ...scope.context, ...expectedRevision });
      },
    );
  });

  app.post("/agents/:id/heartbeat", (request, reply) => {
    const id = idFrom(request);
    return requests.writeProject(
      request,
      reply,
      inAgentProject(id),
      "contributor",
      async (scope) => {
        await requireOwnAgent(scope, id);
        return { claims: await scope.workflow.heartbeatAgent(id) };
      },
    );
  });

  app.get("/projects/:id/presence", (request) =>
    requests.readProject(request, idFrom(request), async (scope) => {
      const since = new Date(Date.now() - PRESENT_FOR_MS).toISOString();
      const all = await scope.agents.list(scope.project.id);
      return {
        agents: all.map(({ id, name, lastSeenAt }) => ({
          id,
          name,
          present: lastSeenAt !== undefined && lastSeenAt >= since,
          ...(lastSeenAt !== undefined && { lastSeenAt }),
        })),
      };
    }),
  );

  app.get("/projects/:id/events", (request) =>
    requests.readProject(request, idFrom(request), (scope) => readEvents(scope, request.query)),
  );

  app.get("/sync/pull", (request) => {
    const { projectId } = parse(z.object({ projectId: uuidSchema }), request.query);
    return requests.readProject(request, projectId, (scope) => readEvents(scope, request.query));
  });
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
