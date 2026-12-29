import type { CheckResult } from "@agentmesh/protocol";

export interface RunCheckOptions {
  directory: string;
  timeoutMs: number;
  /** Names of secret-looking environment variables that the command may see. */
  allowedSecrets: readonly string[];
}

/** Runs one validation command. A failing command is a result, not an error. */
export interface CheckRunner {
  run(command: string, options: RunCheckOptions): Promise<CheckResult>;
}
