import { z } from "zod";
import {
  agentSchema,
  assignmentSchema,
  conflictSchema,
  fileOwnershipSchema,
  integrationSchema,
  projectModeSchema,
  reasonSchema,
  taskDependencySchema,
  taskSchema,
  taskStatusSchema,
  updateAgentInputSchema,
  updateProjectInputSchema,
  updateTaskInputSchema,
  workspaceSchema,
  workspaceStatusSchema,
} from "./entities.js";
import { utcTimestampSchema, uuidSchema } from "./primitives.js";

const event = <TType extends string, TPayload extends z.ZodType>(type: TType, payload: TPayload) =>
  z.strictObject({
    id: uuidSchema,
    projectId: uuidSchema,
    type: z.literal(type),
    version: z.literal(1),
    actorId: z.string().min(1).max(200).optional(),
    correlationId: z.string().min(1).max(200).optional(),
    payload,
    occurredAt: utcTimestampSchema,
    recordedAt: utcTimestampSchema,
    origin: z.enum(["local", "remote"]),
  });

const revision = z.int().positive();

/**
 * Every event that can be recorded. Unknown types, versions and payload fields are rejected.
 * Payloads must never contain secrets or machine-specific paths such as a project's `rootPath`.
 */
export const agentMeshEventSchema = z.discriminatedUnion("type", [
  event(
    "project.initialized",
    z.strictObject({ name: z.string(), defaultBranch: z.string(), mode: projectModeSchema }),
  ),
  event("project.updated", z.strictObject({ revision, changes: updateProjectInputSchema })),
  event("agent.registered", z.strictObject({ agent: agentSchema })),
  event(
    "agent.updated",
    z.strictObject({ agentId: uuidSchema, revision, changes: updateAgentInputSchema }),
  ),
  event("task.created", z.strictObject({ task: taskSchema })),
  event(
    "task.updated",
    z.strictObject({ taskId: uuidSchema, revision, changes: updateTaskInputSchema }),
  ),
  event("task.dependency_added", z.strictObject({ dependency: taskDependencySchema })),
  event("task.dependency_removed", z.strictObject({ dependency: taskDependencySchema })),
  event(
    "task.assigned",
    z.strictObject({ taskId: uuidSchema, revision, agentId: uuidSchema.nullable() }),
  ),
  event(
    "task.claimed",
    z.strictObject({ taskId: uuidSchema, revision, assignment: assignmentSchema }),
  ),
  event("task.started", z.strictObject({ taskId: uuidSchema, revision, agentId: uuidSchema })),
  event("task.completed", z.strictObject({ taskId: uuidSchema, revision })),
  event(
    "task.blocked",
    z.strictObject({
      taskId: uuidSchema,
      revision,
      reason: reasonSchema,
      /** Whose claim ended. */
      agentId: uuidSchema.optional(),
    }),
  ),
  // Transitions that have no event of their own.
  event(
    "task.status_changed",
    z.strictObject({
      taskId: uuidSchema,
      revision,
      from: taskStatusSchema,
      to: taskStatusSchema,
      reason: reasonSchema.optional(),
      /** Set when an agent submits its work. */
      agentId: uuidSchema.optional(),
    }),
  ),
  event("task.deleted", z.strictObject({ taskId: uuidSchema })),
  event("workspace.created", z.strictObject({ workspace: workspaceSchema.omit({ path: true }) })),
  event(
    "workspace.changed",
    z.strictObject({
      workspaceId: uuidSchema,
      revision,
      changes: z.strictObject({ status: workspaceStatusSchema }),
    }),
  ),
  event("workspace.archived", z.strictObject({ workspaceId: uuidSchema, revision })),
  event("workspace.removed", z.strictObject({ workspaceId: uuidSchema })),
  event("ownership.registered", z.strictObject({ ownership: fileOwnershipSchema })),
  event("ownership.removed", z.strictObject({ ownershipId: uuidSchema })),
  // Recorded again if the severity or the affected files change.
  event("conflict.detected", z.strictObject({ conflict: conflictSchema })),
  event("conflict.resolved", z.strictObject({ conflictId: uuidSchema, revision })),
  event("conflict.ignored", z.strictObject({ conflictId: uuidSchema, revision })),
  event(
    "integration.planned",
    z.strictObject({
      integrationId: uuidSchema,
      ...integrationSchema.pick({
        targetBranch: true,
        baseCommit: true,
        sources: true,
        status: true,
      }).shape,
    }),
  ),
  event("integration.validation_started", z.strictObject({ integrationId: uuidSchema, revision })),
  // Check output stays local, because it can contain anything.
  event(
    "integration.validated",
    z.strictObject({ integrationId: uuidSchema, revision, passed: z.boolean() }),
  ),
  event(
    "integration.approved",
    z.strictObject({ integrationId: uuidSchema, revision, approvedBy: z.string() }),
  ),
  event(
    "integration.completed",
    z.strictObject({ integrationId: uuidSchema, revision, resultCommit: z.string() }),
  ),
  event("integration.rolled_back", z.strictObject({ integrationId: uuidSchema, revision })),
  // Only in the local history.
  event("sync.connected", z.strictObject({ remoteProjectId: uuidSchema })),
  event("integration.cleaned_up", z.strictObject({ integrationId: uuidSchema, revision })),
]);
export type AgentMeshEvent = z.infer<typeof agentMeshEventSchema>;
