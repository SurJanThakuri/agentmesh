import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { GitError } from "./errors.js";
import { cleanEnvironment, terminate } from "./process.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export interface RunGitOptions {
  /** Exit codes that are answers and not failures. Defaults to only 0. */
  expectedExitCodes?: readonly number[];
  timeoutMs?: number;
  maxOutputBytes?: number;
  /**
   * Git's records of the worktree in `directory`. Without this, Git reads the `.git` file there,
   * which an agent could point at a repository whose settings run commands.
   */
  gitDirectory?: string | undefined;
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
    gitDirectory,
  }: RunGitOptions = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const command = `git ${args[0] ?? ""}`;
    const location =
      gitDirectory === undefined
        ? []
        : // The file system monitor is a program too, and would keep the directory open.
          [
            ...["-c", "core.fsmonitor=false"],
            ...[`--git-dir=${gitDirectory}`, `--work-tree=${directory}`],
          ];
    const child = spawn(findGit(), ["-C", directory, ...location, ...args], {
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
  return {
    ...cleanEnvironment(),
    GIT_TERMINAL_PROMPT: "0",
    // Do not take locks that could make an agent's own Git commands fail.
    GIT_OPTIONAL_LOCKS: "0",
    // Replacements can make a commit look different from what it contains, and are not pushed.
    GIT_NO_REPLACE_OBJECTS: "1",
    LC_ALL: "C",
  };
}
