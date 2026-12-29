import { z } from "zod";
import { pathPatternSchema } from "./path-pattern.js";
import { utcTimestampSchema, uuidSchema } from "./primitives.js";

const nameSchema = z.string().trim().min(1).max(200);
const descriptionSchema = z.string().max(20_000);
const pathSchema = z.string().min(1);
const revisionSchema = z.int().positive();
const commitSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "Must be a full Git commit ID");

export const projectModeSchema = z.enum(["local", "shared"]);
export type ProjectMode = z.infer<typeof projectModeSchema>;

const projectFields = {
  name: nameSchema,
  rootPath: pathSchema,
  repositoryRoot: pathSchema,
  defaultBranch: nameSchema,
  remoteProjectId: uuidSchema.optional(),
};

const remoteIdMatchesMode = (project: {
  mode: ProjectMode;
  remoteProjectId?: string | undefined;
}): boolean => (project.mode === "shared") === (project.remoteProjectId !== undefined);

const remoteIdMessage = {
  error: "A shared project needs a remoteProjectId, and a local project must not have one",
  path: ["remoteProjectId"],
};

export const projectSchema = z
  .strictObject({
    id: uuidSchema,
    ...projectFields,
    mode: projectModeSchema,
    revision: revisionSchema,
    createdAt: utcTimestampSchema,
    updatedAt: utcTimestampSchema,
  })
  .refine(remoteIdMatchesMode, remoteIdMessage);
export type Project = z.infer<typeof projectSchema>;

export const createProjectInputSchema = z
  .strictObject({ ...projectFields, mode: projectModeSchema.default("local") })
  .refine(remoteIdMatchesMode, remoteIdMessage);
export type CreateProjectInput = z.input<typeof createProjectInputSchema>;

const hasChange = (changes: object): boolean =>
  Object.values(changes).some((value) => value !== undefined);
const hasChangeMessage = { error: "Provide at least one field to change" };

export const updateProjectInputSchema = z
  .strictObject({ name: nameSchema.optional(), defaultBranch: nameSchema.optional() })
  .refine(hasChange, hasChangeMessage);
export type UpdateProjectInput = z.infer<typeof updateProjectInputSchema>;

export const agentCapabilitySchema = z.enum([
  "task:read",
  "task:update",
  "task:claim",
  "workspace:read",
  "workspace:create",
  "ownership:read",
  "ownership:write",
  "conflict:read",
  "integration:plan",
]);
export type AgentCapability = z.infer<typeof agentCapabilitySchema>;

const capabilitiesSchema = z
  .array(agentCapabilitySchema)
  .refine((values) => new Set(values).size === values.length, {
    error: "Capabilities must be unique",
  });

export const agentStatusSchema = z.enum(["idle", "working", "waiting", "offline"]);
export type AgentStatus = z.infer<typeof agentStatusSchema>;

export const agentSchema = z.strictObject({
  id: uuidSchema,
  projectId: uuidSchema,
  name: nameSchema,
  provider: nameSchema,
  adapter: nameSchema.optional(),
  status: agentStatusSchema,
  capabilities: capabilitiesSchema,
  workspaceId: uuidSchema.optional(),
  lastSeenAt: utcTimestampSchema.optional(),
  revision: revisionSchema,
  createdAt: utcTimestampSchema,
});
export type Agent = z.infer<typeof agentSchema>;

export const registerAgentInputSchema = z.strictObject({
  projectId: uuidSchema,
  name: nameSchema,
  provider: nameSchema,
  adapter: nameSchema.optional(),
  capabilities: capabilitiesSchema.default([]),
});
export type RegisterAgentInput = z.input<typeof registerAgentInputSchema>;

/** In update inputs, `null` clears an optional field and an absent field is left unchanged. */
export const updateAgentInputSchema = z
  .strictObject({
    name: nameSchema.optional(),
    provider: nameSchema.optional(),
    adapter: nameSchema.nullable().optional(),
    capabilities: capabilitiesSchema.optional(),
  })
  .refine(hasChange, hasChangeMessage);
export type UpdateAgentInput = z.infer<typeof updateAgentInputSchema>;

export const taskStatusSchema = z.enum([
  "backlog",
  "ready",
  "claimed",
  "in_progress",
  "review",
  "completed",
  "blocked",
  "cancelled",
]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/** Higher is more urgent. */
const prioritySchema = z.int().min(0).max(100);

export const taskSchema = z.strictObject({
  id: uuidSchema,
  projectId: uuidSchema,
  title: nameSchema,
  description: descriptionSchema.optional(),
  status: taskStatusSchema,
  priority: prioritySchema,
  assignedAgentId: uuidSchema.optional(),
  workspaceId: uuidSchema.optional(),
  baseCommit: commitSchema.optional(),
  revision: revisionSchema,
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
});
export type Task = z.infer<typeof taskSchema>;

export const createTaskInputSchema = z.strictObject({
  projectId: uuidSchema,
  title: nameSchema,
  description: descriptionSchema.optional(),
  priority: prioritySchema.default(0),
});
export type CreateTaskInput = z.input<typeof createTaskInputSchema>;

export const updateTaskInputSchema = z
  .strictObject({
    title: nameSchema.optional(),
    description: descriptionSchema.nullable().optional(),
    priority: prioritySchema.optional(),
  })
  .refine(hasChange, hasChangeMessage);
export type UpdateTaskInput = z.infer<typeof updateTaskInputSchema>;

export const taskDependencySchema = z.strictObject({
  id: uuidSchema,
  taskId: uuidSchema,
  dependsOnTaskId: uuidSchema,
  type: z.literal("blocks"),
});
export type TaskDependency = z.infer<typeof taskDependencySchema>;

export const workspaceStatusSchema = z.enum([
  "creating",
  "active",
  "dirty",
  "ready_for_integration",
  "integrated",
  "failed",
  "archived",
]);
export type WorkspaceStatus = z.infer<typeof workspaceStatusSchema>;

/** Used as both a directory name and the end of a branch name, so it must be safe as either. */
const workspaceNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/, "Use lowercase letters and digits separated by - or _")
  .refine((name) => !/^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(name), {
    error: "This name is reserved on Windows",
  });

export const workspaceSchema = z.strictObject({
  id: uuidSchema,
  projectId: uuidSchema,
  taskId: uuidSchema.optional(),
  agentId: uuidSchema.optional(),
  name: workspaceNameSchema,
  path: pathSchema,
  branchName: z.string().min(1),
  baseCommit: commitSchema,
  status: workspaceStatusSchema,
  revision: revisionSchema,
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const createWorkspaceInputSchema = z.strictObject({
  projectId: uuidSchema,
  name: workspaceNameSchema,
  taskId: uuidSchema.optional(),
  agentId: uuidSchema.optional(),
  /** Branch, tag or commit to start from. Defaults to the project's default branch. */
  baseRef: z.string().min(1).max(500).optional(),
});
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceInputSchema>;

/** How a claim ended, or `active` while the agent holds it. */
export const assignmentStatusSchema = z.enum(["active", "completed", "released", "expired"]);
export type AssignmentStatus = z.infer<typeof assignmentStatusSchema>;

/** One agent's claim on one task. A task has at most one active assignment. */
export const assignmentSchema = z.strictObject({
  id: uuidSchema,
  projectId: uuidSchema,
  taskId: uuidSchema,
  agentId: uuidSchema,
  status: assignmentStatusSchema,
  claimedAt: utcTimestampSchema,
  /** The claim can be recovered after this time unless the agent renews it. */
  expiresAt: utcTimestampSchema,
  endedAt: utcTimestampSchema.optional(),
  revision: revisionSchema,
});
export type Assignment = z.infer<typeof assignmentSchema>;

export const reasonSchema = z.string().trim().min(1).max(2_000);

export const ownershipTypeSchema = z.enum(["exclusive", "shared", "advisory"]);
export type OwnershipType = z.infer<typeof ownershipTypeSchema>;

/** A task's declared interest in some files. It informs; it never locks or blocks anything. */
export const fileOwnershipSchema = z.strictObject({
  id: uuidSchema,
  projectId: uuidSchema,
  taskId: uuidSchema,
  agentId: uuidSchema.optional(),
  pathPattern: pathPatternSchema,
  ownershipType: ownershipTypeSchema,
  createdAt: utcTimestampSchema,
  expiresAt: utcTimestampSchema.optional(),
});
export type FileOwnership = z.infer<typeof fileOwnershipSchema>;

export const registerOwnershipInputSchema = z.strictObject({
  taskId: uuidSchema,
  agentId: uuidSchema.optional(),
  /** Stricter than what is stored, because comparing long patterns is slow. */
  pathPattern: z
    .string()
    .max(300)
    .regex(/^\P{Cc}*$/u, "Must not contain control characters")
    .pipe(pathPatternSchema),
  ownershipType: ownershipTypeSchema,
  expiresAt: utcTimestampSchema.optional(),
});
export type RegisterOwnershipInput = z.input<typeof registerOwnershipInputSchema>;

export const conflictTypeSchema = z.enum([
  "file_overlap",
  "merge_conflict",
  "ownership_overlap",
  "dependency_conflict",
  "stale_base",
]);
export type ConflictType = z.infer<typeof conflictTypeSchema>;

export const conflictSeveritySchema = z.enum(["low", "medium", "high"]);
export type ConflictSeverity = z.infer<typeof conflictSeveritySchema>;

export const conflictStatusSchema = z.enum(["open", "resolved", "ignored"]);
export type ConflictStatus = z.infer<typeof conflictStatusSchema>;

export const conflictSchema = z.strictObject({
  id: uuidSchema,
  projectId: uuidSchema,
  /** Identifies the same problem in later detections. */
  key: z.string().min(1),
  type: conflictTypeSchema,
  severity: conflictSeveritySchema,
  affectedTasks: z.array(uuidSchema),
  affectedWorkspaces: z.array(uuidSchema),
  /** Paths, or for `ownership_overlap` the declared patterns. */
  affectedFiles: z.array(z.string()),
  description: z.string().min(1),
  status: conflictStatusSchema,
  revision: revisionSchema,
  createdAt: utcTimestampSchema,
  resolvedAt: utcTimestampSchema.optional(),
});
export type Conflict = z.infer<typeof conflictSchema>;

export const integrationStatusSchema = z.enum([
  "planned",
  "validating",
  "ready",
  "conflicted",
  "approved",
  "completed",
  "failed",
  "rolled_back",
]);
export type IntegrationStatus = z.infer<typeof integrationStatusSchema>;

export const integrationIssueSchema = z.strictObject({
  type: z.enum([
    "workspace_unavailable",
    "uncommitted_changes",
    "task_unfinished",
    "prerequisite_missing",
    "merge_conflict",
    "nothing_to_integrate",
    "interrupted",
  ]),
  workspaceId: uuidSchema.optional(),
  message: z.string().min(1),
  files: z.array(z.string()),
});
export type IntegrationIssue = z.infer<typeof integrationIssueSchema>;

export const checkResultSchema = z.strictObject({
  command: z.string().min(1),
  /** `skipped` means that an earlier check did not pass. */
  status: z.enum(["passed", "failed", "timed_out", "skipped"]),
  exitCode: z.int().optional(),
  durationMs: z.int().min(0),
  /** The end of the combined output. */
  output: z.string(),
});
export type CheckResult = z.infer<typeof checkResultSchema>;

export const integrationSchema = z.strictObject({
  id: uuidSchema,
  projectId: uuidSchema,
  targetBranch: z.string().min(1),
  /** The target branch's commit when this was planned. */
  baseCommit: commitSchema,
  /** In merge order. Later commits in these workspaces are not included. */
  sources: z.array(
    z.strictObject({ workspaceId: uuidSchema, branchName: z.string(), commit: commitSchema }),
  ),
  status: integrationStatusSchema,
  /** Reasons that this plan cannot be used. */
  issues: z.array(integrationIssueSchema),
  /** The merged commit. Missing when the plan has issues. */
  resultCommit: commitSchema.optional(),
  checks: z.array(checkResultSchema),
  /** The validation worktree, while it exists. */
  worktreePath: z.string().optional(),
  approvedBy: z.string().optional(),
  revision: revisionSchema,
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
});
export type Integration = z.infer<typeof integrationSchema>;

export const planIntegrationInputSchema = z.strictObject({
  projectId: uuidSchema,
  workspaceIds: z
    .array(uuidSchema)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, { error: "Workspaces must be unique" }),
  /** Defaults to the project's default branch. */
  targetBranch: nameSchema.optional(),
});
export type PlanIntegrationInput = z.infer<typeof planIntegrationInputSchema>;

export const approverSchema = nameSchema;
