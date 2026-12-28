import { z } from "zod";
import {
  agentSchema,
  projectModeSchema,
  taskDependencySchema,
  taskSchema,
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
]);
export type AgentMeshEvent = z.infer<typeof agentMeshEventSchema>;
