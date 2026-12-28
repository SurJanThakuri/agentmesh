import { spawn, type ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { GitError } from "./errors.js";

/** Variables that point Git at a particular repository, for example when run from a Git hook. */
const REPOSITORY_VARIABLES = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_INTERNAL_SUPER_PREFIX",
  "GIT_NAMESPACE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
];

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export interface RunGitOptions {
  /** Exit codes that are answers and not failures. Defaults to only 0. */
  expectedExitCodes?: readonly number[];
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface GitResult {
  exitCode: number;
  stdout: string;
}

/**
 * Runs Git in `directory` without a shell, prompts, or influence from the caller's repository.
 * Callers must place `--` or `--end-of-options` before any untrusted argument.
 */
export function runGit(
  directory: string,
  args: readonly string[],
  {
    expectedExitCodes = [0],
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  }: RunGitOptions = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const command = `git ${args[0] ?? ""}`;
    const child = spawn(findGit(), ["-C", directory, ...args], {
      env: gitEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;

    const stop = (error: GitError) => {
      clearTimeout(timer);
      terminate(child);
      reject(error);
    };
    const timer = setTimeout(() => {
      stop(new GitError("GIT_TIMEOUT", `${command} did not finish in ${String(timeoutMs)} ms`));
    }, timeoutMs);
    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxOutputBytes) {
        stop(new GitError("GIT_OUTPUT_TOO_LARGE", `${command} produced too much output`));
      } else {
        chunks.push(chunk);
      }
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));

    child.on("error", (cause) => {
      clearTimeout(timer);
      reject(new GitError("GIT_NOT_FOUND", "Git could not be started", { cause }));
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      if (exitCode !== null && expectedExitCodes.includes(exitCode)) {
        resolve({ exitCode, stdout: Buffer.concat(stdout).toString("utf8") });
        return;
      }
      const details = Buffer.concat(stderr).toString("utf8").trim().slice(0, 2_000);
      reject(
        new GitError("GIT_COMMAND_FAILED", `${command} failed (${String(exitCode)}): ${details}`),
      );
    });
  });
}

/**
 * On Windows, starting a program by bare name searches the current directory before PATH, so a
 * repository containing `git.exe` could run its own program. Search PATH explicitly instead.
 */
function findGit(): string {
  if (process.platform !== "win32") return "git";
  for (const entry of (process.env["PATH"] ?? "").split(delimiter)) {
    const directory = entry.replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, "git.exe");
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
  }
  throw new GitError("GIT_NOT_FOUND", "Git was not found. Install it and add it to PATH");
}

function gitEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const name of REPOSITORY_VARIABLES) Reflect.deleteProperty(environment, name);
  return {
    ...environment,
    GIT_TERMINAL_PROMPT: "0",
    // Do not take locks that could make an agent's own Git commands fail.
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
  };
}

function terminate(child: ChildProcess): void {
  if (process.platform === "win32" && child.pid !== undefined) {
    // `git.exe` is often a launcher, so the real Git process must be stopped with it.
    const taskkill = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "taskkill.exe");
    spawn(taskkill, ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    }).on("error", () => child.kill());
  } else {
    child.kill();
  }
}
