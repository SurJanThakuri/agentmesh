import { AgentMeshError } from "@agentmesh-dev/core";

export type ClientErrorCode =
  | "NOT_INITIALIZED"
  | "ALREADY_INITIALIZED"
  | "CONFIG_INVALID"
  | "PROJECT_MOVED"
  | "UNSAFE_LOCATION"
  | "NOT_CONNECTED"
  | "ALREADY_CONNECTED"
  | "PROJECT_CHANGED"
  | "NOT_LOGGED_IN"
  | "CREDENTIALS_INVALID"
  | "SERVER_ADDRESS_INVALID";

export class ClientError extends AgentMeshError<ClientErrorCode> {}

/**
 * A request to the server failed. The code is the server's own, or `SERVER_UNREACHABLE`,
 * `SERVER_FAILED` or `RESPONSE_INVALID`.
 */
export class RemoteError extends AgentMeshError {
  /** Whether the same request may succeed later. */
  readonly temporary: boolean;

  constructor(
    code: string,
    message: string,
    { temporary = false, ...options }: ErrorOptions & { temporary?: boolean } = {},
  ) {
    super(code, message, options);
    this.temporary = temporary;
  }
}
