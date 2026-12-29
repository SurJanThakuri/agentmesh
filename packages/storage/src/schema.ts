import type {
  AgentCapability,
  AgentMeshEvent,
  AgentStatus,
  AssignmentStatus,
  CheckResult,
  ConflictSeverity,
  ConflictStatus,
  ConflictType,
  Integration,
  IntegrationIssue,
  IntegrationStatus,
  OwnershipType,
  ProjectMode,
  TaskStatus,
  WorkspaceStatus,
} from "@agentmesh-dev/protocol";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

// After changing this file, run `yarn workspace @agentmesh-dev/storage db:generate`, then review the
// SQL. Drizzle cannot express STRICT tables or triggers, so add those to the SQL by hand.

const oneOf = (column: AnySQLiteColumn, values: readonly string[]) =>
  sql`${column} IN (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const projects = sqliteTable(
  "projects",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    rootPath: text("root_path").notNull(),
    repositoryRoot: text("repository_root").notNull(),
    defaultBranch: text("default_branch").notNull(),
    mode: text().$type<ProjectMode>().notNull(),
    remoteProjectId: text("remote_project_id"),
    revision: integer().notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("projects_repository_root_unique").on(table.repositoryRoot),
    check("projects_mode_valid", oneOf(table.mode, ["local", "shared"] satisfies ProjectMode[])),
    check(
      "projects_remote_id_matches_mode",
      sql`(${table.mode} = 'shared') = (${table.remoteProjectId} IS NOT NULL)`,
    ),
  ],
);

export const agents = sqliteTable(
  "agents",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    name: text().notNull(),
    provider: text().notNull(),
    adapter: text(),
    status: text().$type<AgentStatus>().notNull(),
    capabilities: text({ mode: "json" }).$type<AgentCapability[]>().notNull(),
    workspaceId: text("workspace_id"),
    lastSeenAt: text("last_seen_at"),
    revision: integer().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("agents_project_name_unique").on(table.projectId, table.name),
    check(
      "agents_status_valid",
      oneOf(table.status, ["idle", "working", "waiting", "offline"] satisfies AgentStatus[]),
    ),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    title: text().notNull(),
    description: text(),
    status: text().$type<TaskStatus>().notNull(),
    priority: integer().notNull(),
    assignedAgentId: text("assigned_agent_id").references(() => agents.id),
    workspaceId: text("workspace_id"),
    baseCommit: text("base_commit"),
    revision: integer().notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("tasks_project_status").on(table.projectId, table.status),
    check(
      "tasks_status_valid",
      oneOf(table.status, [
        "backlog",
        "ready",
        "claimed",
        "in_progress",
        "review",
        "completed",
        "blocked",
        "cancelled",
      ] satisfies TaskStatus[]),
    ),
    check(
      "tasks_active_has_agent",
      sql`${table.status} NOT IN ('claimed', 'in_progress') OR ${table.assignedAgentId} IS NOT NULL`,
    ),
  ],
);

export const taskDependencies = sqliteTable(
  "task_dependencies",
  {
    id: text().primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id),
    dependsOnTaskId: text("depends_on_task_id")
      .notNull()
      .references(() => tasks.id),
    type: text().$type<"blocks">().notNull(),
  },
  (table) => [
    uniqueIndex("task_dependencies_unique").on(table.taskId, table.dependsOnTaskId),
    index("task_dependencies_depends_on").on(table.dependsOnTaskId),
    check("task_dependencies_type_valid", oneOf(table.type, ["blocks"])),
    check("task_dependencies_not_self", sql`${table.taskId} <> ${table.dependsOnTaskId}`),
  ],
);

export const assignments = sqliteTable(
  "assignments",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    status: text().$type<AssignmentStatus>().notNull(),
    claimedAt: text("claimed_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    endedAt: text("ended_at"),
    revision: integer().notNull(),
  },
  (table) => [
    // The database itself guarantees that a task has one claim at a time.
    uniqueIndex("assignments_one_active_per_task")
      .on(table.taskId)
      .where(sql`status = 'active'`),
    index("assignments_task").on(table.taskId),
    index("assignments_project_status").on(table.projectId, table.status),
    check(
      "assignments_status_valid",
      oneOf(table.status, [
        "active",
        "completed",
        "released",
        "expired",
      ] satisfies AssignmentStatus[]),
    ),
    check(
      "assignments_ended_when_inactive",
      sql`(${table.status} = 'active') = (${table.endedAt} IS NULL)`,
    ),
  ],
);

export const workspaces = sqliteTable(
  "workspaces",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    taskId: text("task_id").references(() => tasks.id),
    agentId: text("agent_id").references(() => agents.id),
    name: text().notNull(),
    path: text().notNull(),
    branchName: text("branch_name").notNull(),
    baseCommit: text("base_commit").notNull(),
    status: text().$type<WorkspaceStatus>().notNull(),
    revision: integer().notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("workspaces_project_name_unique").on(table.projectId, table.name),
    uniqueIndex("workspaces_path_unique").on(table.path),
    check(
      "workspaces_status_valid",
      oneOf(table.status, [
        "creating",
        "active",
        "dirty",
        "ready_for_integration",
        "integrated",
        "failed",
        "archived",
      ] satisfies WorkspaceStatus[]),
    ),
  ],
);

export const fileOwnerships = sqliteTable(
  "file_ownerships",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id),
    agentId: text("agent_id").references(() => agents.id),
    pathPattern: text("path_pattern").notNull(),
    ownershipType: text("ownership_type").$type<OwnershipType>().notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at"),
  },
  (table) => [
    index("file_ownerships_project").on(table.projectId),
    index("file_ownerships_task").on(table.taskId),
    check(
      "file_ownerships_type_valid",
      oneOf(table.ownershipType, ["exclusive", "shared", "advisory"] satisfies OwnershipType[]),
    ),
  ],
);

export const conflicts = sqliteTable(
  "conflicts",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    key: text().notNull(),
    type: text().$type<ConflictType>().notNull(),
    severity: text().$type<ConflictSeverity>().notNull(),
    // History outlives tasks and workspaces, so these are not foreign keys.
    affectedTasks: text("affected_tasks", { mode: "json" }).$type<string[]>().notNull(),
    affectedWorkspaces: text("affected_workspaces", { mode: "json" }).$type<string[]>().notNull(),
    affectedFiles: text("affected_files", { mode: "json" }).$type<string[]>().notNull(),
    description: text().notNull(),
    status: text().$type<ConflictStatus>().notNull(),
    revision: integer().notNull(),
    createdAt: text("created_at").notNull(),
    resolvedAt: text("resolved_at"),
  },
  (table) => [
    uniqueIndex("conflicts_one_unresolved_per_key")
      .on(table.projectId, table.key)
      .where(sql`status <> 'resolved'`),
    index("conflicts_project_status").on(table.projectId, table.status),
    check(
      "conflicts_type_valid",
      oneOf(table.type, [
        "file_overlap",
        "merge_conflict",
        "ownership_overlap",
        "dependency_conflict",
        "stale_base",
      ] satisfies ConflictType[]),
    ),
    check(
      "conflicts_severity_valid",
      oneOf(table.severity, ["low", "medium", "high"] satisfies ConflictSeverity[]),
    ),
    check(
      "conflicts_status_valid",
      oneOf(table.status, ["open", "resolved", "ignored"] satisfies ConflictStatus[]),
    ),
    check(
      "conflicts_resolved_at_matches_status",
      sql`(${table.status} = 'resolved') = (${table.resolvedAt} IS NOT NULL)`,
    ),
  ],
);

export const integrations = sqliteTable(
  "integrations",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    targetBranch: text("target_branch").notNull(),
    baseCommit: text("base_commit").notNull(),
    // History outlives workspaces, so their IDs in here are not foreign keys.
    sources: text({ mode: "json" }).$type<Integration["sources"]>().notNull(),
    status: text().$type<IntegrationStatus>().notNull(),
    issues: text({ mode: "json" }).$type<IntegrationIssue[]>().notNull(),
    resultCommit: text("result_commit"),
    checks: text({ mode: "json" }).$type<CheckResult[]>().notNull(),
    worktreePath: text("worktree_path"),
    approvedBy: text("approved_by"),
    revision: integer().notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("integrations_project").on(table.projectId, table.createdAt),
    check(
      "integrations_status_valid",
      oneOf(table.status, [
        "planned",
        "validating",
        "ready",
        "conflicted",
        "approved",
        "completed",
        "failed",
        "rolled_back",
      ] satisfies IntegrationStatus[]),
    ),
    check(
      "integrations_approval_recorded",
      sql`${table.status} NOT IN ('approved', 'completed', 'rolled_back') OR (${table.approvedBy} IS NOT NULL AND ${table.resultCommit} IS NOT NULL)`,
    ),
  ],
);

export const events = sqliteTable(
  "events",
  {
    sequence: integer().primaryKey({ autoIncrement: true }),
    id: text().notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    type: text().$type<AgentMeshEvent["type"]>().notNull(),
    version: integer().notNull(),
    actorId: text("actor_id"),
    correlationId: text("correlation_id"),
    payload: text({ mode: "json" }).notNull(),
    occurredAt: text("occurred_at").notNull(),
    recordedAt: text("recorded_at").notNull(),
    origin: text().$type<AgentMeshEvent["origin"]>().notNull(),
  },
  (table) => [
    uniqueIndex("events_id_unique").on(table.id),
    index("events_project_sequence").on(table.projectId, table.sequence),
    check("events_origin_valid", oneOf(table.origin, ["local", "remote"])),
  ],
);

export const outbox = sqliteTable(
  "outbox",
  {
    sequence: integer().primaryKey({ autoIncrement: true }),
    id: text().notNull(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text().$type<"pending" | "acknowledged" | "rejected">().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    /** When someone read why it was rejected. */
    dismissedAt: text("dismissed_at"),
  },
  (table) => [
    uniqueIndex("outbox_id_unique").on(table.id),
    uniqueIndex("outbox_event_unique").on(table.eventId),
    uniqueIndex("outbox_idempotency_key_unique").on(table.idempotencyKey),
    index("outbox_pending")
      .on(table.sequence)
      .where(sql`status = 'pending'`),
    check("outbox_status_valid", oneOf(table.status, ["pending", "acknowledged", "rejected"])),
  ],
);

/** How far the local copy of a shared project has followed its server. */
export const syncPositions = sqliteTable(
  "sync_positions",
  {
    projectId: text("project_id")
      .primaryKey()
      .references(() => projects.id),
    serverUrl: text("server_url").notNull(),
    cursor: integer().notNull(),
    needsCompleteState: integer("needs_complete_state", { mode: "boolean" }).notNull(),
    lastSyncedAt: text("last_synced_at"),
  },
  (table) => [check("sync_positions_cursor_valid", sql`${table.cursor} >= 0`)],
);
