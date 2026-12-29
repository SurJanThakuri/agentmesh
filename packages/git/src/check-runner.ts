import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import type { CheckRunner, RunCheckOptions } from "@agentmesh-dev/core";
import type { CheckResult } from "@agentmesh-dev/protocol";
import { cleanEnvironment, terminate } from "./process.js";

const MAX_OUTPUT_CHARACTERS = 16_000;
/** How long to wait for remaining output from background processes once a command has ended. */
const OUTPUT_GRACE_MS = 1_000;

/**
 * Runs validation commands on this computer, without a sandbox. It uses the system shell, because
 * tools such as `yarn` are shell scripts on Windows. The command must therefore be the user's own
 * configuration, used exactly as written.
 */
export class ShellCheckRunner implements CheckRunner {
  run(
    command: string,
    { directory, timeoutMs, allowedSecrets, signal }: RunCheckOptions,
  ): Promise<CheckResult> {
    signal?.throwIfAborted();
    const environment = {
      // Many tools avoid prompts and watch modes when this is set.
      CI: "true",
      ...withoutSecrets(cleanEnvironment(), allowedSecrets),
      // Stops Windows from preferring a `yarn.cmd` in the checkout over the installed one.
      NoDefaultCurrentDirectoryInExePath: "1",
    };
    const child = spawn(command, {
      shell: true,
      cwd: directory,
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      // Gives the command its own process group, so that all of it can be stopped.
      detached: process.platform !== "win32",
    });
    return superviseCheck(command, child, {
      timeoutMs,
      signal,
      stop: () => {
        terminate(child, { group: true });
      },
      ended: () => {
        if (process.platform !== "win32") terminate(child, { group: true });
      },
    });
  }
}

interface SuperviseOptions {
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  /** Stops the command and everything it started. */
  stop: () => void;
  /** Called once the command has ended, to stop what it left running. */
  ended?: () => void;
}

/** Waits for a command that was just started, and turns whatever happens into a result. */
export function superviseCheck(
  command: string,
  child: ChildProcessByStdio<null, Readable, Readable>,
  { timeoutMs, signal, stop: stopCommand, ended }: SuperviseOptions,
): Promise<CheckResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let output = "";
    let timedOut = false;
    let finished = false;
    const collect = (chunk: string) => {
      // Keep twice the limit, so that a secret cut at the edge is still recognized below.
      output = (output + chunk).slice(-2 * MAX_OUTPUT_CHARACTERS);
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);

    const finish = (status: CheckResult["status"], exitCode: number | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      ended?.();
      child.stdout.destroy();
      child.stderr.destroy();
      if (signal?.aborted) {
        reject(signal.reason as Error);
        return;
      }
      resolve({
        command,
        status,
        ...(exitCode !== null && { exitCode }),
        durationMs: Date.now() - started,
        output: redact(output).slice(-MAX_OUTPUT_CHARACTERS),
      });
    };
    const finishFor = (exitCode: number | null) => {
      if (timedOut) finish("timed_out", null);
      else finish(exitCode === 0 ? "passed" : "failed", exitCode);
    };
    const stop = () => {
      stopCommand();
      setTimeout(finishFor, 5_000, null).unref();
    };
    signal?.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);

    child.on("error", (error) => {
      collect(error.message);
      finish("failed", null);
    });
    child.on("exit", (exitCode) => {
      setTimeout(finishFor, OUTPUT_GRACE_MS, exitCode).unref();
    });
    child.on("close", finishFor);
  });
}

const SECRET_NAME =
  /TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY/i;

function withoutSecrets(
  environment: NodeJS.ProcessEnv,
  allowed: readonly string[],
): NodeJS.ProcessEnv {
  // Windows ignores letter case in these names.
  const normalize = (name: string) => (process.platform === "win32" ? name.toUpperCase() : name);
  const allowedNames = new Set(allowed.map(normalize));
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !SECRET_NAME.test(name) || allowedNames.has(normalize(name)),
    ),
  );
}

/** Hides the values of environment variables that look like secrets, allowed or not. */
function redact(output: string): string {
  let redacted = output;
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || value.length < 8 || !SECRET_NAME.test(name)) continue;
    redacted = redacted.replaceAll(value, `[${name}]`);
  }
  return redacted;
}
