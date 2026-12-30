import {
  diagnoseProject,
  initProject,
  repairProject,
  type AgentMeshClient,
} from "@agentmesh-dev/sdk";
import type { App } from "../app.js";
import { EXIT } from "../errors.js";
import { fields, table } from "../output.js";

export function addProjectCommands(app: App): void {
  const { program } = app;

  program
    .command("init")
    .description("set up AgentMesh in this repository")
    .option("--name <name>", "project name (default: the directory's name)")
    .option(
      "--default-branch <branch>",
      "branch to integrate into (default: the remote's, main or master)",
    )
    .action(
      app.plain(async (options: { name?: string; defaultBranch?: string }) => {
        const client = await initProject({ directory: app.directory, ...options });
        const { project, configPath } = client;
        await client.close();
        return {
          data: { project, configPath },
          text:
            `AgentMesh is ready in ${project.repositoryRoot}\n` +
            `Default branch: ${project.defaultBranch}\n` +
            `Add your check commands to ${configPath}, and commit that file`,
        };
      }),
    );

  program
    .command("config")
    .description("show the settings in use, including defaults")
    .action(
      app.project(({ config, configPath }) =>
        Promise.resolve({
          data: { path: configPath, config },
          text: `${configPath}\n${JSON.stringify(config, null, 2)}`,
        }),
      ),
    );

  program
    .command("project")
    .description("show the project")
    .action(
      app.project(({ project }) =>
        Promise.resolve({
          data: project,
          text: fields([
            ["Name", project.name],
            ["ID", project.id],
            ["Repository", project.repositoryRoot],
            ["Default branch", project.defaultBranch],
            ["Mode", project.mode],
          ]),
        }),
      ),
    );

  program.command("status").description("summarize the project").action(app.project(showStatus));

  program
    .command("doctor")
    .description("look for interrupted or abandoned work")
    .option("--fix", "repair what can be repaired without losing work")
    .action(
      app.project(async (client, { fix }: { fix?: true }) => {
        const repairs = fix ? await repairProject(client) : [];
        const diagnoses = await diagnoseProject(client);
        const healthy = diagnoses.every(({ level }) => level === "ok" || level === "notice");
        const lines = diagnoses.map(
          ({ level, subject, message }) => `[${level}] ${subject}: ${message}`,
        );
        if (healthy) lines.push("No problems found");
        else if (!fix) lines.push("Run `agentmesh doctor --fix` to repair what is repairable");
        return {
          data: { healthy, repairs, diagnoses },
          text: [...repairs.map((repair) => `[repaired] ${repair}`), ...lines].join("\n"),
          exitCode: healthy ? EXIT.ok : EXIT.refused,
        };
      }),
    );
}

async function showStatus(client: AgentMeshClient) {
  const { project, tasks, agents, workspaces, conflicts, integrations } = client;
  const { id } = project;
  const open = await conflicts.list(id, { status: "open" });
  const { position, pending, rejected } = await client.sync.status();
  const data = {
    project: { id, name: project.name, defaultBranch: project.defaultBranch },
    tasks: countByStatus(await tasks.list(id)),
    agents: (await agents.list(id)).length,
    workspaces: countByStatus(await workspaces.list(id)),
    openConflicts: open.length,
    integrations: countByStatus(await integrations.list(id)),
    ...(position && { sync: { ...position, pending, rejected: rejected.length } }),
  };
  const describe = (counts: Record<string, number>) =>
    Object.entries(counts)
      .map(([status, count]) => `${String(count)} ${status.replaceAll("_", " ")}`)
      .join(", ") || "none";
  return {
    data,
    text: table(
      ["PROJECT", project.name],
      [
        ["Tasks", describe(data.tasks)],
        ["Agents", String(data.agents)],
        ["Workspaces", describe(data.workspaces)],
        ["Open conflicts", `${String(open.length)} when last detected`],
        ["Integrations", describe(data.integrations)],
        ...(position
          ? [
              ["Server", position.serverUrl],
              ["Last synchronized", position.lastSyncedAt ?? "never"],
              ["Changes", `${String(pending)} to send, ${String(rejected.length)} rejected`],
            ]
          : []),
      ],
    ),
  };
}

function countByStatus(items: readonly { status: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { status } of items) counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}
