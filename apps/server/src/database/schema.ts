import type {
  AgentCapability,
  AgentStatus,
  AssignmentStatus,
  OrganizationRole,
  ProjectRole,
  TaskStatus,
} from "@agentmesh-dev/protocol";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

// After changing this file, run `yarn workspace @agentmesh-dev/server db:generate`, then review the
// SQL. Drizzle cannot express triggers, so add those to the SQL by hand.

/** Read and written in the shape of `Date.prototype.toISOString()`, like everywhere else. */
const timestamp = customType<{ data: string; driverData: string | Date }>({
  dataType: () => "timestamp (3) with time zone",
  fromDriver: (value) => new Date(value).toISOString(),
});

const oneOf = (column: AnyPgColumn, values: readonly string[]) =>
  sql`${column} IN (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const users = pgTable("users", {
  id: uuid().primaryKey(),
  name: text().notNull(),
  createdAt: timestamp("created_at").notNull(),
});

/** The token itself is never stored. It is random enough that a plain hash is safe. */
export const accessTokens = pgTable(
  "access_tokens",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    name: text().notNull(),
    hash: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
  },
  (table) => [
    uniqueIndex("access_tokens_hash_unique").on(table.hash),
    index("access_tokens_user").on(table.userId),
  ],
);

export const organizations = pgTable("organizations", {
  id: uuid().primaryKey(),
  name: text().notNull(),
  createdAt: timestamp("created_at").notNull(),
});

export const organizationMembers = pgTable(
  "organization_members",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    role: text().$type<OrganizationRole>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.userId] }),
    index("organization_members_user").on(table.userId),
    check(
      "organization_members_role_valid",
      oneOf(table.role, ["owner", "member"] satisfies OrganizationRole[]),
    ),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: uuid().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    role: text().$type<OrganizationRole>().notNull(),
    hash: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    acceptedBy: uuid("accepted_by").references(() => users.id),
    /** Missing if it was created before this was recorded. */
    createdBy: uuid("created_by").references(() => users.id),
  },
  (table) => [
    uniqueIndex("invitations_hash_unique").on(table.hash),
    check(
      "invitations_role_valid",
      oneOf(table.role, ["owner", "member"] satisfies OrganizationRole[]),
    ),
  ],
);

export const projects = pgTable(
  "projects",
  {
    id: uuid().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text().notNull(),
    defaultBranch: text("default_branch").notNull(),
    revision: integer().notNull(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [uniqueIndex("projects_name_unique").on(table.organizationId, table.name)],
);

export const projectMembers = pgTable(
  "project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    role: text().$type<ProjectRole>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index("project_members_user").on(table.userId),
    check(
      "project_members_role_valid",
      oneOf(table.role, ["maintainer", "contributor", "viewer"] satisfies ProjectRole[]),
    ),
  ],
);

export const agents = pgTable(
  "agents",
  {
    id: uuid().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    /** Only this user can act as the agent. */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    name: text().notNull(),
    provider: text().notNull(),
    adapter: text(),
    status: text().$type<AgentStatus>().notNull(),
    capabilities: jsonb().$type<AgentCapability[]>().notNull(),
    lastSeenAt: timestamp("last_seen_at"),
    revision: integer().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("agents_name_unique").on(table.projectId, table.name),
    check(
      "agents_status_valid",
      oneOf(table.status, ["idle", "working", "waiting", "offline"] satisfies AgentStatus[]),
    ),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    title: text().notNull(),
    description: text(),
    status: text().$type<TaskStatus>().notNull(),
    priority: integer().notNull(),
    assignedAgentId: uuid("assigned_agent_id").references(() => agents.id),
    baseCommit: text("base_commit"),
    revision: integer().notNull(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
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

export const taskDependencies = pgTable(
  "task_dependencies",
  {
    id: uuid().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id),
    dependsOnTaskId: uuid("depends_on_task_id")
      .notNull()
      .references(() => tasks.id),
    type: text().$type<"blocks">().notNull(),
  },
  (table) => [
    uniqueIndex("task_dependencies_unique").on(table.taskId, table.dependsOnTaskId),
    index("task_dependencies_project").on(table.projectId),
    index("task_dependencies_depends_on").on(table.dependsOnTaskId),
    check("task_dependencies_type_valid", oneOf(table.type, ["blocks"])),
    check("task_dependencies_not_self", sql`${table.taskId} <> ${table.dependsOnTaskId}`),
  ],
);

export const assignments = pgTable(
  "assignments",
  {
    id: uuid().primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id),
    status: text().$type<AssignmentStatus>().notNull(),
    claimedAt: timestamp("claimed_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    endedAt: timestamp("ended_at"),
    revision: integer().notNull(),
  },
  (table) => [
    // The database itself guarantees that a task has one claim at a time.
    uniqueIndex("assignments_one_active_per_task")
      .on(table.taskId)
      .where(sql`status = 'active'`),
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

/** Append-only. A trigger rejects updates and deletes. */
export const events = pgTable(
  "events",
  {
    /** In commit order within a project, because writers hold the project's lock. */
    sequence: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    id: uuid().notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    type: text().notNull(),
    version: integer().notNull(),
    actorId: text("actor_id"),
    correlationId: text("correlation_id"),
    payload: jsonb().notNull(),
    occurredAt: timestamp("occurred_at").notNull(),
    recordedAt: timestamp("recorded_at").notNull(),
    origin: text().$type<"local" | "remote">().notNull(),
  },
  (table) => [
    uniqueIndex("events_id_unique").on(table.id),
    index("events_project_sequence").on(table.projectId, table.sequence),
    index("events_project_correlation").on(table.projectId, table.correlationId),
  ],
);

/** The answer to a request that succeeded, so that repeating it has no further effect. */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    key: text().notNull(),
    requestHash: text("request_hash").notNull(),
    status: integer(),
    response: jsonb(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.key] }),
    index("idempotency_keys_created").on(table.createdAt),
  ],
);

/** Changes to access, which are not project events. Append-only, like `events`. */
export const auditLog = pgTable(
  "audit_log",
  {
    sequence: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: uuid("organization_id").references(() => organizations.id),
    actorId: uuid("actor_id").references(() => users.id),
    action: text().notNull(),
    details: jsonb().$type<Record<string, unknown>>().notNull(),
    recordedAt: timestamp("recorded_at").notNull(),
  },
  (table) => [index("audit_log_organization").on(table.organizationId, table.sequence)],
);
