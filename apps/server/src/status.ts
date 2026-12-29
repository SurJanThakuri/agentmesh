import type { AgentMeshError, DomainErrorCode } from "@agentmesh-dev/core";
import type { ServerErrorCode } from "./errors.js";

const STATUS: Partial<Record<DomainErrorCode | ServerErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  DEPENDENCY_CYCLE: 400,
  INVITATION_INVALID: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_KEY_REUSED: 422,
  RATE_LIMITED: 429,
  UNAVAILABLE: 503,
};
/** Any other expected failure means that the request does not fit the current state. */
const CONFLICT = 409;

/** The HTTP status for an expected failure. */
export const statusOf = ({ code }: AgentMeshError): number =>
  STATUS[code as DomainErrorCode | ServerErrorCode] ?? CONFLICT;
