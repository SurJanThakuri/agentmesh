export {
  AgentMeshError,
  describeIntegration,
  DomainError,
  matchesPath,
  patternsOverlap,
} from "@agentmesh-dev/core";
export type {
  AgentService,
  AppliedIntegration,
  ChangedFile,
  Claim,
  ConflictReport,
  ConflictService,
  DomainErrorCode,
  EventService,
  IntegrationService,
  OperationContext,
  OwnershipService,
  PlannedTask,
  PushReport,
  QueuedOperation,
  ReconcileReport,
  RecordedEvent,
  RemoveWorkspaceOptions,
  SyncPosition,
  SyncReport,
  SyncService,
  SyncStatus,
  TaskService,
  TaskWorkflowService,
  UpdateContext,
  ValidateOptions,
  WorkspaceInspection,
  WorkspaceService,
} from "@agentmesh-dev/core";
export { GitError } from "@agentmesh-dev/git";
export type { GitErrorCode } from "@agentmesh-dev/git";
export type * from "@agentmesh-dev/protocol";
export { StorageError } from "@agentmesh-dev/storage";
export type { StorageErrorCode } from "@agentmesh-dev/storage";
export { createBrief } from "./brief.js";
export type { BriefOptions } from "./brief.js";
export { initProject, openProject } from "./client.js";
export type { AgentMeshClient, InitProjectOptions, OpenProjectOptions } from "./client.js";
export { configSchema } from "./config.js";
export type { Config } from "./config.js";
export { diagnoseProject, repairProject } from "./diagnostics.js";
export type { Diagnosis } from "./diagnostics.js";
export { connectProject } from "./connect.js";
export type { ConnectProjectOptions } from "./connect.js";
export { logIn, logOut } from "./credentials.js";
export { startSyncWorker } from "./sync-worker.js";
export type { SyncWorker, SyncWorkerOptions } from "./sync-worker.js";
export { ClientError, RemoteError } from "./errors.js";
export type { ClientErrorCode } from "./errors.js";
