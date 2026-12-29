import {
  AgentMeshError,
  type ClientErrorCode,
  type DomainErrorCode,
  type GitErrorCode,
  type StorageErrorCode,
} from "@agentmesh-dev/sdk";

export type CliErrorCode =
  | "CONFIRMATION_REQUIRED"
  | "DECLINED"
  | "AMBIGUOUS"
  | "CHANGE_REJECTED"
  | Extract<
      DomainErrorCode,
      "NOT_FOUND" | "VALIDATION_FAILED" | "INVALID_TRANSITION" | "ALREADY_EXISTS"
    >;

export class CliError extends AgentMeshError<CliErrorCode> {}

/** These numbers are a stable contract for scripts. */
export const EXIT = {
  ok: 0,
  unexpected: 1,
  /** The command or its input is wrong. */
  usage: 2,
  notFound: 3,
  /** Refused in the current state, or a check or plan did not pass. */
  refused: 4,
  /** AgentMesh, its configuration, Git or the database needs attention. */
  setup: 5,
  interrupted: 130,
} as const;

const usage: ReadonlySet<string> = new Set<
  DomainErrorCode | GitErrorCode | ClientErrorCode | CliErrorCode
>([
  "VALIDATION_FAILED",
  "DEPENDENCY_CYCLE",
  "GIT_INVALID_BRANCH_NAME",
  "SERVER_ADDRESS_INVALID",
  "AMBIGUOUS",
]);
const notFound: ReadonlySet<string> = new Set<DomainErrorCode | GitErrorCode>([
  "NOT_FOUND",
  "GIT_REF_NOT_FOUND",
]);
const setup: ReadonlySet<string> = new Set<ClientErrorCode | GitErrorCode | StorageErrorCode>([
  "NOT_INITIALIZED",
  "CONFIG_INVALID",
  "PROJECT_MOVED",
  "UNSAFE_LOCATION",
  "NOT_CONNECTED",
  "NOT_LOGGED_IN",
  "CREDENTIALS_INVALID",
  "GIT_NOT_FOUND",
  "SANDBOX_UNAVAILABLE",
  "NOT_A_REPOSITORY",
  "GIT_COMMAND_FAILED",
  "GIT_TIMEOUT",
  "GIT_OUTPUT_TOO_LARGE",
  "STORAGE_OPEN_FAILED",
  "STORAGE_CLOSED",
  "STORAGE_BUSY",
  "STORAGE_CONSTRAINT_FAILED",
  "STORAGE_MIGRATION_FAILED",
  "STORAGE_SCHEMA_TOO_NEW",
]);

/** The connection to a server does not work. These come from the server or the SDK. */
const connection: ReadonlySet<string> = new Set([
  "SERVER_UNREACHABLE",
  "SERVER_FAILED",
  "RESPONSE_INVALID",
  "UNAUTHENTICATED",
  "UNAVAILABLE",
  "INTERNAL_ERROR",
]);

export function describeError(error: unknown): { code: string; message: string; exit: number } {
  if (error instanceof AgentMeshError) {
    const { code, message } = error as AgentMeshError;
    if (usage.has(code)) return { code, message, exit: EXIT.usage };
    if (notFound.has(code)) return { code, message, exit: EXIT.notFound };
    if (setup.has(code) || connection.has(code)) return { code, message, exit: EXIT.setup };
    return { code, message, exit: EXIT.refused };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && error.name === "AbortError") {
    return { code: "INTERRUPTED", message, exit: EXIT.interrupted };
  }
  return { code: "UNEXPECTED", message, exit: EXIT.unexpected };
}
