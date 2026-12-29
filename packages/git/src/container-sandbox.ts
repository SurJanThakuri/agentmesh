import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckSandbox, OpenSandbox, OpenSandboxOptions } from "@agentmesh-dev/core";
import { superviseCheck } from "./check-runner.js";
import { GitError } from "./errors.js";
import { cleanEnvironment, findProgram, terminate } from "./process.js";
import { runGit } from "./run-git.js";

export interface ContainerSettings {
  /** An image for Linux with `sh` and everything that the checks need. */
  image: string;
  /** Whether checks can use the network, which includes services on this computer. */
  network: boolean;
  memoryMb: number;
}

const DIRECTORY = "/agentmesh";
const PULL_TIMEOUT_MS = 10 * 60_000;
const COPY_TIMEOUT_MS = 10 * 60_000;
/** Agents write `.gitattributes`. It must not leave files out of the checks, or change them. */
const ATTRIBUTES =
  "* -export-ignore -export-subst -text -eol -filter -ident -working-tree-encoding\n";

/**
 * Runs checks in a new Docker container for each validation. It receives a copy of the committed
 * files and shares no directory with this computer, so nothing that a check does can reach back.
 */
export class ContainerSandbox implements CheckSandbox {
  readonly #settings: ContainerSettings;

  constructor(settings: ContainerSettings) {
    this.#settings = settings;
  }

  /** Fails if Docker cannot run Linux containers here. */
  async assertAvailable(signal?: AbortSignal): Promise<void> {
    const system = await runDocker(["info", "--format", "{{.OSType}}"], { signal });
    if (system !== "linux") {
      throw unavailable("Docker is not running, or is not set to run Linux containers");
    }
  }

  async open(options: OpenSandboxOptions): Promise<OpenSandbox> {
    const { lifetimeMs, allowedSecrets, signal } = options;
    const { image, network, memoryMb } = this.#settings;
    await this.assertAvailable(signal);
    await runDocker(["image", "inspect", "--format", "{{.Id}}", image], { signal }).catch(() => {
      signal?.throwIfAborted();
      return runDocker(["pull", "--quiet", image], { signal, timeoutMs: PULL_TIMEOUT_MS });
    });

    const name = `agentmesh-${randomUUID()}`;
    let removal: Promise<void> | undefined;
    // Docker refuses to remove a container twice at once, so everyone waits for the same removal.
    const close = () =>
      (removal ??= runDocker(["rm", "--force", "--volumes", name]).then(
        () => undefined,
        () => undefined,
      ));
    const memory = `${String(memoryMb)}m`;
    // Only the names are given here. Docker reads the values from its own environment.
    const secrets = allowedSecrets.filter((secret) => process.env[secret] !== undefined);
    try {
      // Not stopped by the signal: Docker could still create the container after it was removed.
      await runDocker([
        ...["create", "--name", name, "--label", "agentmesh=check", "--rm", "--init"],
        ...["--pull", "never", ...(network ? [] : ["--network", "none"])],
        ...["--user", "0:0", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"],
        ...["--pids-limit", "4096", "--memory", memory, "--memory-swap", memory],
        ...["--env", "CI=true", ...secrets.flatMap((secret) => ["--env", secret])],
        ...["--workdir", DIRECTORY, "--entrypoint", "sh", image],
        // It ends by itself if AgentMesh is stopped before it can remove it.
        ...["-c", `exec sleep ${String(Math.ceil(lifetimeMs / 1_000))}`],
      ]);
      signal?.throwIfAborted();
      await copyCommit(options, name);
      await runDocker(["start", name], { signal });
    } catch (error) {
      await close();
      throw error;
    }

    return {
      close,
      run: (command, { timeoutMs, signal: stopped }) => {
        stopped?.throwIfAborted();
        const child = spawn(findDocker(), ["exec", name, "sh", "-c", command], {
          env: cleanEnvironment(),
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        return superviseCheck(command, child, {
          timeoutMs,
          signal: stopped,
          stop: () => {
            // Ending `docker exec` alone would leave the command running.
            void close();
            terminate(child);
          },
        });
      },
    };
  }
}

/** Copies exactly the files of a commit, whatever the repository's settings and attributes say. */
async function copyCommit(
  { repositoryRoot, commit, signal }: OpenSandboxOptions,
  container: string,
): Promise<void> {
  const { stdout } = await runGit(repositoryRoot, [
    ...["rev-parse", "--path-format=absolute", "--git-path", "objects"],
  ]);
  const temporary = await mkdtemp(join(tmpdir(), "agentmesh-check-"));
  try {
    // A repository without settings of its own, which finds the commit in the real one.
    const repository = join(temporary, "repository");
    const format = commit.length === 64 ? "sha256" : "sha1";
    await runGit(temporary, [
      ...["init", "--quiet", "--bare", "--template=", `--object-format=${format}`, repository],
    ]);
    for (const name of ["info", "objects/info"]) {
      await mkdir(join(repository, name), { recursive: true });
    }
    await writeFile(join(repository, "info", "attributes"), ATTRIBUTES);
    await writeFile(join(repository, "objects", "info", "alternates"), stdout);
    const archive = join(temporary, "files.tar");
    await runGit(
      temporary,
      ["-c", "tar.umask=0022", "archive", "--format=tar", `--output=${archive}`, commit],
      { gitDirectory: repository, timeoutMs: COPY_TIMEOUT_MS },
    );
    signal?.throwIfAborted();
    const file = await open(archive);
    try {
      await runDocker(["cp", "-", `${container}:${DIRECTORY}`], {
        signal,
        timeoutMs: COPY_TIMEOUT_MS,
        input: file.fd,
      });
    } finally {
      await file.close();
    }
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
  }
}

interface RunDockerOptions {
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  /** An open file that Docker reads. */
  input?: number;
}

function runDocker(
  args: readonly string[],
  { signal, timeoutMs = 60_000, input }: RunDockerOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(findDocker(), args, {
      env: cleanEnvironment(),
      stdio: [input ?? "ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-4_000);
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4_000);
    });
    const fail = (error: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(error);
    };
    const abort = () => {
      terminate(child);
      fail(signal?.reason as Error);
    };
    const timer = setTimeout(() => {
      terminate(child);
      fail(unavailable(`docker ${args[0] ?? ""} did not finish in time`));
    }, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (cause) => {
      fail(unavailable(cause.message));
    });
    child.on("close", (exitCode) => {
      if (exitCode === 0) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve(stdout.trim());
      } else {
        fail(unavailable(`docker ${args[0] ?? ""} failed: ${stderr.trim()}`));
      }
    });
  });
}

function findDocker(): string {
  const docker = findProgram("docker");
  if (docker === undefined) {
    throw unavailable("Docker was not found. Install it, or remove integration.sandbox");
  }
  return docker;
}

const unavailable = (message: string) => new GitError("SANDBOX_UNAVAILABLE", message);
