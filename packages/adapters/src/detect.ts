import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { AgentAdapter } from "./contract.js";

export interface Detection {
  installed: boolean;
  path?: string;
  /** Missing if the program did not report one. */
  version?: string;
}

const VERSION_TIMEOUT_MS = 15_000;

/** Looks for an agent's program on PATH and asks for its version. */
export async function detectAgent({
  executable,
}: Pick<AgentAdapter, "executable">): Promise<Detection> {
  const path = findOnPath(executable);
  if (path === undefined) return { installed: false };
  const version = await readVersion(path);
  return { installed: true, path, ...(version !== undefined && { version }) };
}

/** Ignores relative entries, so that a repository cannot provide the program. */
function findOnPath(executable: string): string | undefined {
  const extensions = process.platform === "win32" ? [".exe", ".cmd"] : [""];
  for (const entry of (process.env["PATH"] ?? "").split(delimiter)) {
    const directory = entry.replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(directory)) continue;
    for (const extension of extensions) {
      const candidate = join(directory, executable + extension);
      const file = statSync(candidate, { throwIfNoEntry: false });
      if (!file?.isFile()) continue;
      if (process.platform === "win32" || (file.mode & 0o111) !== 0) return candidate;
    }
  }
  return undefined;
}

function readVersion(path: string): Promise<string | undefined> {
  // Windows can run a .cmd file only through a shell. The path is from PATH, not from a project.
  const script = path.endsWith(".cmd");
  return new Promise((resolve) => {
    execFile(
      script ? `"${path}" --version` : path,
      script ? [] : ["--version"],
      { cwd: homedir(), shell: script, timeout: VERSION_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        resolve(error ? undefined : /\d+(?:\.\d+)+[\w.+-]*/.exec(stdout)?.[0]);
      },
    );
  });
}
