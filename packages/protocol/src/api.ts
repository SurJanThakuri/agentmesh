import { z } from "zod";
import {
  agentSchema,
  assignmentSchema,
  taskDependencySchema,
  taskSchema,
  taskStatusSchema,
} from "./entities.js";
import { agentMeshEventSchema } from "./events.js";
import { uuidSchema, utcTimestampSchema } from "./primitives.js";

const nameSchema = z.string().trim().min(1).max(200);

/** An owner manages members and can do everything in every project of the organization. */
export const organizationRoleSchema = z.enum(["owner", "member"]);
export type OrganizationRole = z.infer<typeof organizationRoleSchema>;

/** Each role includes the ones after it. */
export const projectRoleSchema = z.enum(["maintainer", "contributor", "viewer"]);
export type ProjectRole = z.infer<typeof projectRoleSchema>;

export const createTokenInputSchema = z.strictObject({
  name: nameSchema,
  expiresInDays: z.int().min(1).max(366).default(90),
});

export const createOrganizationInputSchema = z.strictObject({ name: nameSchema });

export const createInvitationInputSchema = z.strictObject({
  role: organizationRoleSchema.default("member"),
  expiresInHours: z
    .int()
    .min(1)
    .max(30 * 24)
    .default(72),
});

export const acceptInvitationInputSchema = z.strictObject({
  code: z.string().min(1).max(200),
  /** The new user's name. Left out by someone who already has a token. */
  name: nameSchema.optional(),
});

export const createSharedProjectInputSchema = z.strictObject({
  organizationId: uuidSchema,
  name: nameSchema,
  defaultBranch: nameSchema,
});

/** A project as the server knows it. Paths exist only on each member's machine. */
export const sharedProjectSchema = z.strictObject({
  id: uuidSchema,
  organizationId: uuidSchema,
  name: nameSchema,
  defaultBranch: nameSchema,
  /** What the caller may do. */
  role: projectRoleSchema,
  revision: z.int().positive(),
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
});
export type SharedProject = z.infer<typeof sharedProjectSchema>;

/** At most this many operations fit in one push. */
export const MAX_SYNC_OPERATIONS = 100;

/** A change that a client already made to its own copy, described by the event it recorded. */
export const syncOperationSchema = z.strictObject({
  /** The same for every attempt, so that the server applies the operation once. */
  key: uuidSchema,
  event: agentMeshEventSchema,
});
export type SyncOperation = z.infer<typeof syncOperationSchema>;

export const syncPushInputSchema = z.strictObject({
  projectId: uuidSchema,
  operations: z.array(syncOperationSchema).min(1).max(MAX_SYNC_OPERATIONS),
});

export const syncResultSchema = z.discriminatedUnion("status", [
  z.object({ key: uuidSchema, status: z.literal("acknowledged") }),
  z.object({
    key: uuidSchema,
    status: z.literal("rejected"),
    code: z.string(),
    message: z.string(),
  }),
]);
export type SyncResult = z.infer<typeof syncResultSchema>;
export const syncPushResultSchema = z.object({ results: z.array(syncResultSchema) });

/** What the server has now, as opposed to the events that led to it. */
export const syncStateSchema = z.object({
  /** Whether this describes every task, or only those in `taskIds`. */
  complete: z.boolean(),
  /** Tasks described here. One that is missing from `tasks` was deleted. */
  taskIds: z.array(uuidSchema),
  tasks: z.array(taskSchema),
  /** What the described tasks wait for. */
  dependencies: z.array(taskDependencySchema),
  /** All agents and all active claims of the project. */
  agents: z.array(agentSchema),
  assignments: z.array(assignmentSchema),
});
export type SyncState = z.infer<typeof syncStateSchema>;

export const syncPageSchema = z.object({
  events: z.array(z.object({ sequence: z.int().positive(), event: agentMeshEventSchema })),
  cursor: z.int().min(0),
  hasMore: z.boolean(),
  /** Only on the last page. */
  state: syncStateSchema.optional(),
});
export type SyncPage = z.infer<typeof syncPageSchema>;

/** Work that existed before a project was shared. Claimed work must be finished first. */
export const importInputSchema = z.strictObject({
  agents: z.array(agentSchema.omit({ projectId: true, workspaceId: true })).max(500),
  tasks: z
    .array(
      taskSchema.omit({ projectId: true, workspaceId: true }).extend({
        status: taskStatusSchema.exclude(["claimed", "in_progress", "review"]),
      }),
    )
    .max(5_000),
  dependencies: z.array(taskDependencySchema).max(20_000),
});
export type ImportInput = z.infer<typeof importInputSchema>;
