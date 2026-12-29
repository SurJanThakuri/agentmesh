import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inject, onTestFinished } from "vitest";
import { commitAll, createRepository, temporaryDirectory, write } from "../support.js";

export const installed = inject("installed");
const packageFile = (name: string, path: string) =>
  join(installed, "node_modules", "@agentmesh-dev", name, path);
export const COMMAND = packageFile("cli", "dist/bin.js");
const SERVER = packageFile("server", "dist/main.js");

export interface Outcome {
  code: number;
  stdout: string;
  stderr: string;
}

function runNode(
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; input?: string },
): Promise<Outcome> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      args,
      { cwd: options.cwd, env: { ...process.env, ...options.env } },
      (error, stdout, stderr) => {
        resolve({ code: error ? Number(error.code ?? -1) : 0, stdout, stderr });
      },
    );
    child.stdin?.end(options.input ?? "");
  });
}

/** Runs the installed command in one repository, always as a separate program. */
export class Repository {
  readonly root: string;
  /** Holds the access token, so every repository is a separate user's computer. */
  readonly env = { AGENTMESH_HOME: temporaryDirectory() };

  constructor(root = createRepository()) {
    this.root = root;
  }

  run(args: string[], input?: string): Promise<Outcome> {
    return runNode([COMMAND, ...args], {
      cwd: this.root,
      env: this.env,
      ...(input !== undefined && { input }),
    });
  }

  async json<T = { id: string }>(...args: string[]): Promise<T> {
    const { code, stdout, stderr } = await this.run([...args, "--json"]);
    if (code !== 0) throw new Error(`${args.join(" ")} exited with ${String(code)}: ${stderr}`);
    return JSON.parse(stdout) as T;
  }

  /** The error code of a command that must fail. */
  async failure(...args: string[]): Promise<string> {
    const { code, stdout, stderr } = await this.run([...args, "--json"]);
    if (code === 0) throw new Error(`${args.join(" ")} unexpectedly succeeded: ${stdout}`);
    return (JSON.parse(stderr) as { error: { code: string } }).error.code;
  }

  /** Takes a new task to review, with one committed file in its own workspace. */
  async finishTask(name: string, agent: string, path: string, content: string) {
    const task = await this.json("task", "create", `Add ${name}`, "--ready");
    await this.json("task", "claim", task.id, "--agent", agent);
    const workspace = await this.json<{ id: string; path: string }>(
      ...["workspace", "create", name, "--task", task.id],
    );
    await this.json("task", "start", task.id, "--agent", agent);
    write(workspace.path, path, content);
    commitAll(workspace.path, `Add ${name}`);
    await this.json("task", "submit", task.id, "--agent", agent);
    return { task, workspace };
  }

  /** Runs a program that uses the installed SDK, with the open project as `mesh`. */
  async script(body: string, ...args: string[]): Promise<void> {
    const code = `import { openProject } from "@agentmesh-dev/sdk";
      const [directory, ...args] = process.argv.slice(1);
      const mesh = await openProject({ directory });
      ${body}
      await mesh.close();`;
    const result = await runNode(["--input-type=module", "-e", code, this.root, ...args], {
      cwd: installed,
      env: this.env,
    });
    if (result.code !== 0) throw new Error(result.stderr);
  }
}

/** A repository that uses AgentMesh, with the agents ada and bob. */
export async function createProject({ checks = [] as string[] } = {}) {
  const repository = new Repository();
  await repository.json("init", "--name", "demo");
  if (checks.length > 0) {
    const path = join(repository.root, ".agentmesh", "config.json");
    const config = JSON.parse(readFileSync(path, "utf8")) as object;
    write(
      repository.root,
      ".agentmesh/config.json",
      JSON.stringify({ ...config, integration: { checks } }),
    );
  }
  commitAll(repository.root, "Set up AgentMesh");
  for (const name of ["ada", "bob"]) {
    await repository.json("agent", "register", name, "--provider", "test");
  }
  return repository;
}

/** The installed server as a separate program. It can be killed and started again. */
export class Server {
  readonly #env: NodeJS.ProcessEnv;
  #stop: (() => Promise<void>) | undefined;
  url = "";

  constructor(database: string) {
    this.#env = { AGENTMESH_DATABASE_URL: database, AGENTMESH_PORT: "0" };
    onTestFinished(() => this.kill());
  }

  async admin(...args: string[]): Promise<string> {
    const result = await runNode([SERVER, ...args], { cwd: installed, env: this.#env });
    if (result.code !== 0) throw new Error(result.stderr);
    return result.stdout;
  }

  async addUser(name: string): Promise<string> {
    const token = /amt_[\w-]{43}/.exec(await this.admin("create-user", name))?.[0];
    if (token === undefined) throw new Error("No token was printed");
    return token;
  }

  /** Starts on a free port, and on the same one after that. */
  async start(): Promise<void> {
    const child = spawn(process.execPath, [SERVER, "serve"], {
      cwd: installed,
      env: { ...process.env, ...this.#env },
      stdio: ["ignore", "pipe", "inherit"],
    });
    this.#stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    };
    const port = await new Promise<string>((resolve, reject) => {
      let log = "";
      child.stdout.on("data", (chunk: Buffer) => {
        log += chunk.toString();
        const found = /listening at http:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1];
        if (found !== undefined) resolve(found);
      });
      child.once("exit", () => {
        reject(new Error(`The server stopped: ${log}`));
      });
    });
    this.#env["AGENTMESH_PORT"] = port;
    this.url = `http://127.0.0.1:${port}`;
  }

  /** Ends the program at once, as a crash would. */
  async kill(): Promise<void> {
    await this.#stop?.();
  }

  async request<T>(token: string, method: string, path: string, body?: object): Promise<T> {
    const response = await fetch(`${this.url}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: ${text}`);
    return (text === "" ? undefined : JSON.parse(text)) as T;
  }
}
