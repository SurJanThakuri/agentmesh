import {
  DomainError,
  type RecordedEvent,
  type Repositories,
  type SyncStore,
} from "@agentmesh-dev/core";
import type { AgentMeshEvent } from "@agentmesh-dev/protocol";
import { and, asc, desc, eq, getTableColumns, gt, ne, type InferSelectModel } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { translateError } from "./errors.js";
import { createSyncStore } from "./sync-store.js";
import {
  assignments,
  agents,
  events,
  outbox,
  projects,
  taskDependencies,
  tasks,
  workspaces,
  conflicts,
  fileOwnerships,
  integrations,
} from "./schema.js";

export type Connection = BetterSQLite3Database;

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

/** The reverse, so that an update clears columns whose property is missing. */
export function toRow<T extends object>(columns: Record<string, unknown>, entity: T): T {
  const empty = Object.fromEntries(Object.keys(columns).map((name) => [name, null]));
  return { ...empty, ...entity };
}

export type LocalRepositories = Repositories & { sync: SyncStore };

/**
 * @param connect returns the connection, or throws once the transaction has ended
 */
export function createRepositories(connect: () => Connection): LocalRepositories {
  /** Runs a synchronous query as a promise, translating SQLite errors. */
  const query = <T>(run: (db: Connection) => T): Promise<T> =>
    new Promise((resolve, reject) => {
      try {
        resolve(run(connect()));
      } catch (error) {
        reject(translateError(error));
      }
    });

  const save = (
    table:
      | typeof projects
      | typeof agents
      | typeof tasks
      | typeof workspaces
      | typeof assignments
      | typeof conflicts
      | typeof integrations,
    entity: { id: string; revision: number },
  ) =>
    query((db) => {
      const { changes } = db
        .update(table)
        .set(toRow(getTableColumns(table), entity))
        .where(and(eq(table.id, entity.id), eq(table.revision, entity.revision - 1)))
        .run();
      if (changes === 0) {
        throw new DomainError(
          "REVISION_CONFLICT",
          `Record ${entity.id} has changed or no longer exists`,
        );
      }
    });

  return {
    projects: {
      get: (id) =>
        query((db) => {
          const row = db.select().from(projects).where(eq(projects.id, id)).get();
          return row && fromRow(row);
        }),
      list: () =>
        query((db) =>
          db
            .select()
            .from(projects)
            .orderBy(asc(projects.name), asc(projects.id))
            .all()
            .map(fromRow),
        ),
      insert: (project) => query((db) => void db.insert(projects).values(project).run()),
      update: (project) => save(projects, project),
    },

    agents: {
      get: (id) =>
        query((db) => {
          const row = db.select().from(agents).where(eq(agents.id, id)).get();
          return row && fromRow(row);
        }),
      list: (projectId) =>
        query((db) =>
          db
            .select()
            .from(agents)
            .where(eq(agents.projectId, projectId))
            .orderBy(asc(agents.name))
            .all()
            .map(fromRow),
        ),
      insert: (agent) => query((db) => void db.insert(agents).values(agent).run()),
      update: (agent) => save(agents, agent),
    },

    tasks: {
      get: (id) =>
        query((db) => {
          const row = db.select().from(tasks).where(eq(tasks.id, id)).get();
          return row && fromRow(row);
        }),
      list: (projectId, filter = {}) =>
        query((db) =>
          db
            .select()
            .from(tasks)
            .where(
              and(
                eq(tasks.projectId, projectId),
                filter.status === undefined ? undefined : eq(tasks.status, filter.status),
              ),
            )
            .orderBy(desc(tasks.priority), asc(tasks.createdAt), asc(tasks.id))
            .all()
            .map(fromRow),
        ),
      listPrerequisites: (taskId) =>
        query((db) =>
          db
            .select(getTableColumns(tasks))
            .from(tasks)
            .innerJoin(taskDependencies, eq(taskDependencies.dependsOnTaskId, tasks.id))
            .where(eq(taskDependencies.taskId, taskId))
            .orderBy(asc(tasks.createdAt), asc(tasks.id))
            .all()
            .map(fromRow),
        ),
      insert: (task) => query((db) => void db.insert(tasks).values(task).run()),
      update: (task) => save(tasks, task),
      delete: (id) =>
        query((db) => {
          db.delete(taskDependencies).where(eq(taskDependencies.taskId, id)).run();
          db.delete(assignments).where(eq(assignments.taskId, id)).run();
          db.delete(fileOwnerships).where(eq(fileOwnerships.taskId, id)).run();
          db.delete(tasks).where(eq(tasks.id, id)).run();
        }),
    },

    assignments: {
      getActive: (taskId) =>
        query((db) => {
          const row = db
            .select()
            .from(assignments)
            .where(and(eq(assignments.taskId, taskId), eq(assignments.status, "active")))
            .get();
          return row && fromRow(row);
        }),
      listActive: (projectId) =>
        query((db) =>
          db
            .select()
            .from(assignments)
            .where(and(eq(assignments.projectId, projectId), eq(assignments.status, "active")))
            .orderBy(asc(assignments.claimedAt), asc(assignments.id))
            .all()
            .map(fromRow),
        ),
      insert: (assignment) => query((db) => void db.insert(assignments).values(assignment).run()),
      update: (assignment) => save(assignments, assignment),
    },

    dependencies: {
      list: (projectId) =>
        query((db) =>
          db
            .select(getTableColumns(taskDependencies))
            .from(taskDependencies)
            .innerJoin(tasks, eq(tasks.id, taskDependencies.taskId))
            .where(eq(tasks.projectId, projectId))
            .orderBy(asc(taskDependencies.id))
            .all(),
        ),
      insert: (dependency) =>
        query((db) => void db.insert(taskDependencies).values(dependency).run()),
      delete: (id) =>
        query((db) => void db.delete(taskDependencies).where(eq(taskDependencies.id, id)).run()),
    },

    workspaces: {
      get: (id) =>
        query((db) => {
          const row = db.select().from(workspaces).where(eq(workspaces.id, id)).get();
          return row && fromRow(row);
        }),
      list: (projectId) =>
        query((db) =>
          db
            .select()
            .from(workspaces)
            .where(eq(workspaces.projectId, projectId))
            .orderBy(asc(workspaces.name))
            .all()
            .map(fromRow),
        ),
      insert: (workspace) => query((db) => void db.insert(workspaces).values(workspace).run()),
      update: (workspace) => save(workspaces, workspace),
      delete: (id) => query((db) => void db.delete(workspaces).where(eq(workspaces.id, id)).run()),
    },

    ownerships: {
      get: (id) =>
        query((db) => {
          const row = db.select().from(fileOwnerships).where(eq(fileOwnerships.id, id)).get();
          return row && fromRow(row);
        }),
      list: (projectId) =>
        query((db) =>
          db
            .select()
            .from(fileOwnerships)
            .where(eq(fileOwnerships.projectId, projectId))
            .orderBy(asc(fileOwnerships.createdAt), asc(fileOwnerships.id))
            .all()
            .map(fromRow),
        ),
      insert: (ownership) => query((db) => void db.insert(fileOwnerships).values(ownership).run()),
      delete: (id) =>
        query((db) => void db.delete(fileOwnerships).where(eq(fileOwnerships.id, id)).run()),
    },

    conflicts: {
      get: (id) =>
        query((db) => {
          const row = db.select().from(conflicts).where(eq(conflicts.id, id)).get();
          return row && fromRow(row);
        }),
      list: (projectId, filter = {}) =>
        query((db) =>
          db
            .select()
            .from(conflicts)
            .where(
              and(
                eq(conflicts.projectId, projectId),
                filter.status === undefined ? undefined : eq(conflicts.status, filter.status),
              ),
            )
            .orderBy(desc(conflicts.createdAt), asc(conflicts.id))
            .all()
            .map(fromRow),
        ),
      listUnresolved: (projectId) =>
        query((db) =>
          db
            .select()
            .from(conflicts)
            .where(and(eq(conflicts.projectId, projectId), ne(conflicts.status, "resolved")))
            .all()
            .map(fromRow),
        ),
      insert: (conflict) => query((db) => void db.insert(conflicts).values(conflict).run()),
      update: (conflict) => save(conflicts, conflict),
    },

    integrations: {
      get: (id) =>
        query((db) => {
          const row = db.select().from(integrations).where(eq(integrations.id, id)).get();
          return row && fromRow(row);
        }),
      list: (projectId) =>
        query((db) =>
          db
            .select()
            .from(integrations)
            .where(eq(integrations.projectId, projectId))
            .orderBy(desc(integrations.createdAt), asc(integrations.id))
            .all()
            .map(fromRow),
        ),
      insert: (integration) =>
        query((db) => void db.insert(integrations).values(integration).run()),
      update: (integration) => save(integrations, integration),
    },

    events: {
      append: (event) => query((db) => void db.insert(events).values(event).run()),
      readAfter: (projectId, sequence, limit) =>
        query((db) =>
          db
            .select()
            .from(events)
            .where(and(eq(events.projectId, projectId), gt(events.sequence, sequence)))
            .orderBy(asc(events.sequence))
            .limit(limit)
            .all()
            .map(toRecordedEvent),
        ),
    },

    outbox: {
      enqueue: (item) => query((db) => void db.insert(outbox).values(item).run()),
      listPending: (limit) =>
        query((db) =>
          db
            .select({
              id: outbox.id,
              eventId: outbox.eventId,
              idempotencyKey: outbox.idempotencyKey,
              createdAt: outbox.createdAt,
            })
            .from(outbox)
            .where(eq(outbox.status, "pending"))
            .orderBy(asc(outbox.sequence))
            .limit(limit)
            .all(),
        ),
    },

    sync: createSyncStore(query),
  };
}

function toRecordedEvent({ sequence, ...row }: InferSelectModel<typeof events>): RecordedEvent {
  // Events are validated before they are appended and cannot change afterwards.
  return { sequence, event: fromRow(row) as unknown as AgentMeshEvent };
}
