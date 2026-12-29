import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import {
  adapters,
  detectAgent,
  GENERATED_MARKER,
  type AgentAdapter,
  type GeneratedFile,
  type Launch,
} from "@agentmesh-dev/adapters";
import { createBrief, type AgentMeshClient, type Workspace } from "@agentmesh-dev/sdk";
import type { Command } from "commander";
import { Option } from "commander";
import { pickAgent, pickTask, pickWorkspace, type App } from "../app.js";
import { CliError } from "../errors.js";
import { table, type Result } from "../output.js";
import { thisProgram } from "../server-program.js";
import { agentOption } from "./options.js";

export const adapterIds = adapters.map(({ id }) => id);

export function addPrepareCommands(app: App, agent: Command, task: Command): void {
  agent
    .command("detect")
    .description("show which coding agents are installed")
    .action(
      app.plain(async () => {
        const found = await Promise.all(
          adapters.map(async (adapter) => ({
            adapter: adapter.id,
            name: adapter.name,
            ...(await detectAgent(adapter)),
          })),
        );
        return {
          data: found,
          text: table(
            ["ADAPTER", "NAME", "INSTALLED", "VERSION"],
            found.map(({ adapter, name, installed, version }) => [
              adapter,
              name,
              installed ? "yes" : "no",
              version ?? "",
            ]),
          ),
        };
      }),
    );

  agent
    .command("prepare <workspace>")
    .description("write what a workspace's agent needs, and show how to start it")
    .addOption(
      new Option("--adapter <adapter>", "default: the one the agent is registered with").choices(
        adapterIds,
      ),
    )
    .action(
      app.project(async (client, reference: string, { adapter }: { adapter?: string }) =>
        prepare(client, await pickWorkspace(client, reference), adapter),
      ),
    );

  task
    .command("brief <task>")
    .description("print instructions for an agent that has no AgentMesh tools")
    .addOption(agentOption())
    .action(
      app.project(async (client, reference: string, { agent: name }: { agent: string }) => {
        const { id: taskId } = await pickTask(client, reference);
        const { id: agentId } = await pickAgent(client, name);
        const brief = await createBrief(client, { taskId, agentId, through: "command" });
        return { data: { taskId, agentId, brief }, text: brief };
      }),
    );
}

async function prepare(
  client: AgentMeshClient,
  workspace: Workspace,
  requested: string | undefined,
): Promise<Result> {
  const { taskId, agentId, name, path } = workspace;
  if (taskId === undefined || agentId === undefined) {
    throw new CliError(
      "VALIDATION_FAILED",
      `Workspace ${name} needs a task and an agent. Create one with --task and --agent`,
    );
  }
  const adapter = await chooseAdapter(client, agentId, requested);
  if (!(await client.workspaces.inspect(workspace.id)).worktree) {
    throw new CliError("INVALID_TRANSITION", `Workspace ${name} has no usable directory`);
  }
  // Fails if the task has moved to another agent.
  await createBrief(client, { taskId, agentId, through: "mcp" });

  const launch = adapter.prepare({
    server: thisProgram("--cwd", path, "mcp", "start", "--agent", agentId),
    sharedServer: thisProgram("mcp", "start"),
    workspacePath: path,
    workspaceName: name,
    sessionDirectory: join(dirname(client.configPath), "sessions"),
    workspacesDirectory: dirname(path),
    prompt: `Work on AgentMesh task ${taskId}. First call the agentmesh tool get_brief with this task ID, then follow the brief.`,
  });
  for (const file of launch.files) await writeGenerated(file);
  return { data: { adapter: adapter.id, ...launch }, text: describeLaunch(adapter, launch) };
}

async function chooseAdapter(
  { agents }: AgentMeshClient,
  agentId: string,
  requested: string | undefined,
): Promise<AgentAdapter> {
  const agent = await agents.get(agentId);
  const id = requested ?? agent.adapter;
  const adapter = adapters.find((candidate) => candidate.id === id);
  if (adapter) return adapter;
  const problem = id === undefined ? "has no adapter" : `uses the unknown adapter ${id}`;
  throw new CliError(
    "VALIDATION_FAILED",
    `Agent ${agent.name} ${problem}. Pass --adapter with ${adapterIds.join(", ")}, or use \`agentmesh task brief\` for any other agent`,
  );
}

/** Replaces only files that AgentMesh generated. */
async function writeGenerated({ path, content }: GeneratedFile): Promise<void> {
  if (content.startsWith(GENERATED_MARKER)) {
    const existing = await readFile(path, "utf8").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    if (existing !== undefined && !existing.startsWith(GENERATED_MARKER)) {
      throw new CliError("ALREADY_EXISTS", `${path} was not generated by AgentMesh. Move it away`);
    }
  }
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  // An agent could have put a link here that leads somewhere else.
  const existing = await lstat(path).catch(() => undefined);
  if (relative(await realpath(directory), directory) !== "" || existing?.isSymbolicLink()) {
    throw new CliError("VALIDATION_FAILED", `${path} must not be, or be below, a link`);
  }
  await writeFile(path, content);
}

function describeLaunch(adapter: AgentAdapter, launch: Launch): string {
  const { directory, command, args, files, notes } = launch;
  return [
    ...files.map((file) => `Wrote ${file.path}`),
    `To start ${adapter.name}:`,
    "",
    `  cd ${quote(directory)}`,
    `  ${[command, ...args].map(quote).join(" ")}`,
    "",
    ...notes,
    "An agent that can run commands could also apply approved work with `agentmesh integrate`, or",
    "change branches with `git`. In its permission settings, have it ask before running either.",
  ].join("\n");
}

/** Quotes for PowerShell on Windows, and for POSIX shells elsewhere. */
function quote(argument: string): string {
  if (/^[\w./:=-]+$/.test(argument)) return argument;
  const escaped = process.platform === "win32" ? "''" : `'\\''`;
  return `'${argument.replaceAll("'", escaped)}'`;
}
