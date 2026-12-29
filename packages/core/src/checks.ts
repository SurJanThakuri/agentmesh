import type { CheckResult } from "@agentmesh-dev/protocol";

export interface RunCheckOptions {
  directory: string;
  timeoutMs: number;
  /** Names of secret-looking environment variables that the command may see. */
  allowedSecrets: readonly string[];
  /** Stops the command. The returned promise is then rejected with the signal's reason. */
  signal?: AbortSignal | undefined;
}

export interface OpenSandboxOptions {
  repositoryRoot: string;
  /** Exactly the files of this commit are copied into the sandbox. */
  commit: string;
  /** Names of environment variables that commands may see. They see no others from here. */
  allowedSecrets: readonly string[];
  /** The sandbox may end by itself after this time, in case nobody closes it. */
  lifetimeMs: number;
  signal?: AbortSignal | undefined;
}

export interface OpenSandbox {
  /** Commands see what earlier ones changed. After one timed out, no other can be run. */
  run(
    command: string,
    options: Pick<RunCheckOptions, "timeoutMs" | "signal">,
  ): Promise<CheckResult>;
  /** Removes it with everything inside. Never fails. */
  close(): Promise<void>;
}

/** A place where commands cannot reach this computer. */
export interface CheckSandbox {
  open(options: OpenSandboxOptions): Promise<OpenSandbox>;
}

/** Runs one validation command. A failing command is a result, not an error. */
export interface CheckRunner {
  run(command: string, options: RunCheckOptions): Promise<CheckResult>;
}
