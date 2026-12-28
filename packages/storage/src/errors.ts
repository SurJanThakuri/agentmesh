import { AgentMeshError } from "@agentmesh/core";

export type StorageErrorCode = "STORAGE_OPEN_FAILED";

export class StorageError extends AgentMeshError<StorageErrorCode> {}
