import { AgentMeshError } from "@agentmesh-dev/core";

export type ServerErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "RATE_LIMITED"
  | "IDEMPOTENCY_KEY_REUSED"
  | "INVITATION_INVALID"
  | "LAST_OWNER"
  | "UNAVAILABLE"
  | "CONFIG_INVALID"
  | "SCHEMA_OUTDATED"
  | "SCHEMA_TOO_NEW";

export class ServerError extends AgentMeshError<ServerErrorCode> {}
