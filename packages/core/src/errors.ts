/**
 * Base class for every expected AgentMesh failure.
 *
 * `code` is the stable, machine-readable contract; `message` is for people and may change.
 * Each package narrows `TCode` to its own union of codes.
 */
export class AgentMeshError<TCode extends string = string> extends Error {
  readonly code: TCode;

  constructor(code: TCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export type DomainErrorCode =
  | "VALIDATION_FAILED"
  | "NOT_FOUND"
  | "ALREADY_EXISTS"
  | "INVALID_TRANSITION"
  | "DEPENDENCY_CYCLE"
  | "REVISION_CONFLICT"
  | "NOT_READY"
  | "ALREADY_CLAIMED"
  | "NOT_ASSIGNED"
  | "CLAIM_NOT_HELD"
  | "SERVER_REQUIRED"
  | "NOT_SHARED"
  | "CHANGES_PENDING"
  | "IN_USE"
  | "PLAN_OUTDATED"
  | "ROLLBACK_UNSAFE"
  | "UNSAVED_CHANGES"
  | "UNMERGED_BRANCH";

export class DomainError extends AgentMeshError<DomainErrorCode> {}
