import { AgentMeshError } from "@agentmesh/core";

export type ClientErrorCode =
  | "NOT_INITIALIZED"
  | "ALREADY_INITIALIZED"
  | "CONFIG_INVALID"
  | "PROJECT_MOVED"
  | "UNSAFE_LOCATION";

export class ClientError extends AgentMeshError<ClientErrorCode> {}
