import type { QueuedOperation, SyncStore } from "@agentmesh-dev/core";
import type { AgentMeshEvent } from "@agentmesh-dev/protocol";
import { and, asc, count, desc, eq, getTableColumns, inArray, isNull, or, sql } from "drizzle-orm";
import { fromRow, toRow, type Connection } from "./repositories.js";
import {
  agents,
  assignments,
  events,
  fileOwnerships,
  outbox,
  syncPositions,
  taskDependencies,
  tasks,
  workspaces,
} from "./schema.js";

export function createSyncStore(query: <T>(run: (db: Connection) => T) => Promise<T>): SyncStore {
  const listOperations = (db: Connection, status: "pending" | "rejected", limit: number) =>
    db
      .select({ item: outbox, event: events })
      .from(outbox)
      .innerJoin(events, eq(events.id, outbox.eventId))
      .where(and(eq(outbox.status, status), isNull(outbox.dismissedAt)))
      .orderBy(asc(outbox.sequence))
      .limit(limit)
      .all()
      .map(({ item, event: { sequence, ...event } }): QueuedOperation => ({
        key: item.idempotencyKey,
        event: fromRow(event) as unknown as AgentMeshEvent,
        attempts: item.attempts,
        ...(item.lastError !== null && { lastError: item.lastError }),
      }));
  /** Another process may have received the same answer already, so only pending items change. */
  const settle = (
    key: string,
    values: { status: "acknowledged" | "rejected"; lastError: string | null },
  ) =>
    query(
      (db) =>
        void db
          .update(outbox)
          .set(values)
          .where(and(eq(outbox.idempotencyKey, key), eq(outbox.status, "pending")))
          .run(),
    );

  return {
    getPosition: (projectId) =>
      query((db) => {
        const row = db
          .select()
          .from(syncPositions)
          .where(eq(syncPositions.projectId, projectId))
          .get();
        return row && fromRow(row);
      }),
    listPending: (limit) => query((db) => listOperations(db, "pending", limit)),
    countPending: () =>
      query(
        (db) =>
          db.select({ pending: count() }).from(outbox).where(eq(outbox.status, "pending")).get()
            ?.pending ?? 0,
      ),
    listRejected: () => query((db) => listOperations(db, "rejected", 1_000)),
    lastQueued: () =>
      query(
        (db) =>
          db
            .select({ sequence: outbox.sequence })
            .from(outbox)
            .orderBy(desc(outbox.sequence))
            .limit(1)
            .get()?.sequence ?? 0,
      ),
    hasEvent: (id) =>
      query(
        (db) =>
          db.select({ id: events.id }).from(events).where(eq(events.id, id)).get() !== undefined,
      ),
    hasQueued: (eventId) =>
      query(
        (db) =>
          db.select({ id: outbox.id }).from(outbox).where(eq(outbox.eventId, eventId)).get() !==
          undefined,
      ),

    savePosition: (position) =>
      query((db) => {
        const row = toRow(getTableColumns(syncPositions), position);
        db.insert(syncPositions)
          .values(row)
          .onConflictDoUpdate({ target: syncPositions.projectId, set: row })
          .run();
      }),
    acknowledge: (key) => settle(key, { status: "acknowledged", lastError: null }),
    reject: (key, reason) => settle(key, { status: "rejected", lastError: reason }),
    recordFailure: (keys, reason) =>
      query(
        (db) =>
          void db
            .update(outbox)
            .set({ attempts: sql`${outbox.attempts} + 1`, lastError: reason })
            .where(and(inArray(outbox.idempotencyKey, [...keys]), eq(outbox.status, "pending")))
            .run(),
      ),
    dismiss: (key, now) =>
      query(
        (db) =>
          void db
            .update(outbox)
            .set({ dismissedAt: now })
            .where(and(eq(outbox.idempotencyKey, key), eq(outbox.status, "rejected")))
            .run(),
      ),

    applyState: (projectId, state) =>
      query((db) => {
        // Agents can swap names. Every name is free after this, because the server has all agents.
        db.update(agents).set({ name: agents.id }).where(eq(agents.projectId, projectId)).run();
        for (const agent of state.agents) {
          const { workspaceId, ...row } = toRow(getTableColumns(agents), agent);
          db.insert(agents).values(row).onConflictDoUpdate({ target: agents.id, set: row }).run();
        }

        const kept = new Set(state.tasks.map(({ id }) => id));
        const described = new Set([...state.taskIds, ...kept]);
        if (state.complete) {
          const local = db
            .select({ id: tasks.id })
            .from(tasks)
            .where(eq(tasks.projectId, projectId))
            .all();
          for (const { id } of local) described.add(id);
        }

        db.delete(assignments)
          .where(and(eq(assignments.projectId, projectId), eq(assignments.status, "active")))
          .run();
        for (const id of described) {
          db.delete(taskDependencies).where(eq(taskDependencies.taskId, id)).run();
        }
        for (const task of state.tasks) {
          const { workspaceId, ...row } = toRow(getTableColumns(tasks), task);
          db.insert(tasks).values(row).onConflictDoUpdate({ target: tasks.id, set: row }).run();
        }
        for (const dependency of state.dependencies) {
          db.insert(taskDependencies).values(dependency).run();
        }
        for (const assignment of state.assignments) {
          const row = toRow(getTableColumns(assignments), assignment);
          db.insert(assignments)
            .values(row)
            .onConflictDoUpdate({ target: assignments.id, set: row })
            .run();
        }

        for (const id of described) {
          if (kept.has(id)) continue;
          db.delete(taskDependencies)
            .where(or(eq(taskDependencies.taskId, id), eq(taskDependencies.dependsOnTaskId, id)))
            .run();
          const workspace = db
            .select({ id: workspaces.id })
            .from(workspaces)
            .where(eq(workspaces.taskId, id))
            .get();
          if (workspace) {
            db.update(tasks).set({ status: "cancelled" }).where(eq(tasks.id, id)).run();
            continue;
          }
          db.delete(assignments).where(eq(assignments.taskId, id)).run();
          db.delete(fileOwnerships).where(eq(fileOwnerships.taskId, id)).run();
          db.delete(tasks).where(eq(tasks.id, id)).run();
        }
      }),
  };
}
