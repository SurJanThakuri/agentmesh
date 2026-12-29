import { DomainError, type Repositories } from "@agentmesh-dev/core";
import type { AgentMeshEvent, Project, Uuid } from "@agentmesh-dev/protocol";
import { and, asc, desc, eq, getTableColumns, gt, type InferSelectModel } from "drizzle-orm";
import type { Transaction } from "./database.js";
import { agents, assignments, events, projects, taskDependencies, tasks } from "./schema.js";

type NullableKeys<T> = { [K in keyof T]: null extends T[K] ? K : never }[keyof T];
type WithoutNulls<T> = Omit<T, NullableKeys<T>> & {
  [K in NullableKeys<T>]?: NonNullable<T[K]>;
};

/** SQL uses NULL for a missing value; entities leave the property out. */
export function fromRow<T extends object>(row: T): WithoutNulls<T> {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null),
  ) as WithoutNulls<T>;
}

/** The server never knows where a project is on its members' machines. */
const NO_PATH = "(on each member's machine)";

/**
 * Repositories for one project. Every query is limited to it, so that an ID from another project
 * behaves as if it did not exist.
 *
 * Projects appear as `local`: from the server's view it is itself the authority, so it can grant
 * claims and has nowhere to forward events to.
 */
export function createProjectRepositories(
  tx: Transaction,
  { projectId, userId }: { projectId: Uuid; userId: Uuid },
): Repositories {
  const inProject = <T>(requested: Uuid, rows: () => Promise<T[]>): Promise<T[]> =>
    requested === projectId ? rows() : Promise.resolve([]);

  const toProject = (row: InferSelectModel<typeof projects>): Project => {
    const { organizationId, ...fields } = row;
    return { ...fields, rootPath: NO_PATH, repositoryRoot: NO_PATH, mode: "local" };
  };
  const toAgent = (row: InferSelectModel<typeof agents>) => {
    const { userId: owner, ...fields } = row;
    return fromRow(fields);
  };
  const loadProject = async () => {
    const [row] = await tx.select().from(projects).where(eq(projects.id, projectId));
    return row && toProject(row);
  };

  return {
    projects: {
      get: (id) => (id === projectId ? loadProject() : Promise.resolve(undefined)),
      list: async () => {
        const project = await loadProject();
        return project ? [project] : [];
      },
      insert: () => unsupported("Creating a project here"),
      update: async ({ id, revision, name, defaultBranch, updatedAt }) => {
        const changed = await tx
          .update(projects)
          .set({ revision, name, defaultBranch, updatedAt })
          .where(
            and(
              eq(projects.id, projectId),
              eq(projects.id, id),
              eq(projects.revision, revision - 1),
            ),
          )
          .returning({ id: projects.id });
        assertChanged(changed, id);
      },
    },

    agents: {
      get: async (id) => {
        const [row] = await tx
          .select()
          .from(agents)
          .where(and(eq(agents.id, id), eq(agents.projectId, projectId)));
        return row && toAgent(row);
      },
      list: (requested) =>
        inProject(requested, async () => {
          const rows = await tx
            .select()
            .from(agents)
            .where(eq(agents.projectId, projectId))
            .orderBy(asc(agents.name));
          return rows.map(toAgent);
        }),
      insert: async (agent) => {
        await tx.insert(agents).values({ ...agent, projectId, userId });
      },
      update: async ({ id, revision, name, provider, status, capabilities, ...optional }) => {
        const { adapter = null, lastSeenAt = null } = optional;
        const changed = await tx
          .update(agents)
          .set({ revision, name, provider, status, capabilities, adapter, lastSeenAt })
          .where(
            and(
              eq(agents.id, id),
              eq(agents.projectId, projectId),
              eq(agents.revision, revision - 1),
            ),
          )
          .returning({ id: agents.id });
        assertChanged(changed, id);
      },
    },

    tasks: {
      get: async (id) => {
        const [row] = await tx
          .select()
          .from(tasks)
          .where(and(eq(tasks.id, id), eq(tasks.projectId, projectId)));
        return row && fromRow(row);
      },
      list: (requested, filter = {}) =>
        inProject(requested, async () => {
          const rows = await tx
            .select()
            .from(tasks)
            .where(
              and(
                eq(tasks.projectId, projectId),
                filter.status === undefined ? undefined : eq(tasks.status, filter.status),
              ),
            )
            .orderBy(desc(tasks.priority), asc(tasks.createdAt), asc(tasks.id));
          return rows.map(fromRow);
        }),
      listPrerequisites: async (taskId) => {
        const rows = await tx
          .select(getTableColumns(tasks))
          .from(tasks)
          .innerJoin(taskDependencies, eq(taskDependencies.dependsOnTaskId, tasks.id))
          .where(and(eq(taskDependencies.taskId, taskId), eq(tasks.projectId, projectId)))
          .orderBy(asc(tasks.createdAt), asc(tasks.id));
        return rows.map(fromRow);
      },
      insert: async (task) => {
        await tx.insert(tasks).values({ ...task, projectId });
      },
      update: async ({ id, revision, title, status, priority, updatedAt, ...optional }) => {
        const { description = null, assignedAgentId = null, baseCommit = null } = optional;
        const changed = await tx
          .update(tasks)
          .set({
            revision,
            title,
            status,
            priority,
            updatedAt,
            description,
            assignedAgentId,
            baseCommit,
          })
          .where(
            and(eq(tasks.id, id), eq(tasks.projectId, projectId), eq(tasks.revision, revision - 1)),
          )
          .returning({ id: tasks.id });
        assertChanged(changed, id);
      },
      delete: async (id) => {
        const own = eq(tasks.projectId, projectId);
        await tx
          .delete(taskDependencies)
          .where(and(eq(taskDependencies.taskId, id), eq(taskDependencies.projectId, projectId)));
        await tx
          .delete(assignments)
          .where(and(eq(assignments.taskId, id), eq(assignments.projectId, projectId)));
        await tx.delete(tasks).where(and(eq(tasks.id, id), own));
      },
    },

    assignments: {
      getActive: async (taskId) => {
        const [row] = await tx
          .select()
          .from(assignments)
          .where(
            and(
              eq(assignments.taskId, taskId),
              eq(assignments.projectId, projectId),
              eq(assignments.status, "active"),
            ),
          );
        return row && fromRow(row);
      },
      listActive: (requested) =>
        inProject(requested, async () => {
          const rows = await tx
            .select()
            .from(assignments)
            .where(and(eq(assignments.projectId, projectId), eq(assignments.status, "active")))
            .orderBy(asc(assignments.claimedAt), asc(assignments.id));
          return rows.map(fromRow);
        }),
      insert: async (assignment) => {
        await tx.insert(assignments).values({ ...assignment, projectId });
      },
      update: async ({ id, revision, status, expiresAt, endedAt = null }) => {
        const changed = await tx
          .update(assignments)
          .set({ revision, status, expiresAt, endedAt })
          .where(
            and(
              eq(assignments.id, id),
              eq(assignments.projectId, projectId),
              eq(assignments.revision, revision - 1),
            ),
          )
          .returning({ id: assignments.id });
        assertChanged(changed, id);
      },
    },

    dependencies: {
      list: (requested) =>
        inProject(requested, async () => {
          const rows = await tx
            .select()
            .from(taskDependencies)
            .where(eq(taskDependencies.projectId, projectId))
            .orderBy(asc(taskDependencies.id));
          return rows.map(({ projectId: owner, ...dependency }) => dependency);
        }),
      insert: async (dependency) => {
        await tx.insert(taskDependencies).values({ ...dependency, projectId });
      },
      delete: async (id) => {
        await tx
          .delete(taskDependencies)
          .where(and(eq(taskDependencies.id, id), eq(taskDependencies.projectId, projectId)));
      },
    },

    events: {
      append: async (event) => {
        await tx.insert(events).values({ ...event, projectId });
      },
      readAfter: (requested, sequence, limit) =>
        inProject(requested, async () => {
          const rows = await tx
            .select()
            .from(events)
            .where(and(eq(events.projectId, projectId), gt(events.sequence, sequence)))
            .orderBy(asc(events.sequence))
            .limit(limit);
          return rows.map(({ sequence: position, ...row }) => ({
            sequence: position,
            // Events are validated before they are appended and cannot change afterwards.
            event: fromRow(row) as unknown as AgentMeshEvent,
          }));
        }),
    },

    // Everything about files stays on the members' machines.
    workspaces: { ...localOnly("Workspaces"), delete: () => unsupported("Workspaces") },
    ownerships: { ...localOnly("File ownership"), delete: () => unsupported("File ownership") },
    conflicts: { ...localOnly("Conflicts"), listUnresolved: () => Promise.resolve([]) },
    integrations: localOnly("Integrations"),
    outbox: {
      enqueue: () => unsupported("The outbox"),
      listPending: () => Promise.resolve([]),
    },
  };
}

function assertChanged(rows: readonly unknown[], id: Uuid): void {
  if (rows.length === 0) {
    throw new DomainError("REVISION_CONFLICT", `Record ${id} has changed or no longer exists`);
  }
}

const localOnly = (what: string) => ({
  get: () => Promise.resolve(undefined),
  list: () => Promise.resolve([]),
  insert: () => unsupported(what),
  update: () => unsupported(what),
});

function unsupported(what: string): Promise<never> {
  return Promise.reject(new Error(`${what} is not available on the server`));
}
