import { spawn, type ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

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

/** This process's environment, without influence from a repository it was started from. */
export function cleanEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const name of REPOSITORY_VARIABLES) Reflect.deleteProperty(environment, name);
  return environment;
}

/** Finds an installed program. Windows would otherwise also look in the current directory. */
export function findProgram(name: string): string | undefined {
  if (process.platform !== "win32") return name;
  for (const entry of (process.env["PATH"] ?? "").split(delimiter)) {
    const directory = entry.replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, `${name}.exe`);
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
  }
  return undefined;
}

/** Stops a process and the ones it started. On POSIX, `group` needs a `detached` child. */
export function terminate(child: ChildProcess, { group = false } = {}): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    // Programs are often started through a launcher, so stop the whole tree.
    const taskkill = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "taskkill.exe");
    spawn(taskkill, ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    }).on("error", () => child.kill());
  } else if (group) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Every process in the group has already ended.
    }
  } else {
    child.kill();
  }
}
