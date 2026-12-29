import {
  connectProject,
  logIn,
  logOut,
  type AgentMeshClient,
  type QueuedOperation,
  type SyncReport,
} from "@agentmesh-dev/sdk";
import type { App } from "../app.js";
import { CliError, EXIT } from "../errors.js";
import { fields, short, table } from "../output.js";

interface ConnectOptions {
  project?: string;
  create?: true;
  organization?: string;
  yes?: true;
}

export function addSyncCommands(app: App): void {
  app.program
    .command("login <server>")
    .description("store your access token for a server; reads it from the terminal or input")
    .action(
      app.plain(async (address: string) => {
        const token = (await app.readSecret(`Access token for ${address}`)).trim();
        const { server, user } = await logIn(address, token);
        return { data: { server, user }, text: `Logged in to ${server} as ${user.name}` };
      }),
    );
  app.program
    .command("logout <server>")
    .description("forget your access token for a server")
    .action(
      app.plain(async (server: string) => {
        await logOut(server);
        return {
          data: { server },
          text: "The token was removed here. It is still valid until you revoke it on the server",
        };
      }),
    );

  const sync = app.program
    .command("sync")
    .description("exchange changes with the server of a shared project")
    .action(
      app.project(async (client) => describeReport(await client.sync.run()), { send: false }),
    );

  sync
    .command("connect [server]")
    .description("share this project (default: the server and project in the configuration)")
    .option("--project <id>", "connect to an existing project on the server")
    .option("--create", "create the project on the server")
    .option("--organization <id>", "where to create it, if you belong to several")
    .option("--yes", "upload without asking")
    .action(
      app.plain(async (server: string | undefined, options: ConnectOptions) => {
        if (options.create && options.project !== undefined) {
          throw new CliError("VALIDATION_FAILED", "Use either --project or --create");
        }
        const { client, shared, report } = await connectProject({
          directory: app.directory,
          ...(server !== undefined && { server }),
          ...(options.project !== undefined && { project: options.project }),
          ...(options.create && {
            createIn: options.organization ? { organizationId: options.organization } : {},
          }),
          beforeUpload: ({ tasks, agents, server: address, projectId }) =>
            app.confirm(
              `This uploads ${String(tasks)} tasks with their descriptions and ` +
                `${String(agents)} agents to ${projectId === undefined ? "a new project" : `project ${projectId}`} ` +
                `on ${address}, where the project's members can read them. Continue?`,
              options.yes,
            ),
        });
        const { configPath } = client;
        await client.close();
        return {
          data: { project: shared, report },
          text:
            `Connected to ${shared.name} (${shared.id}) as ${shared.role}\n` +
            `Commit ${configPath}, so that others can connect with \`agentmesh sync connect\``,
        };
      }),
    );

  sync
    .command("status")
    .description("show what is waiting to be sent and what the server rejected")
    .action(app.project(showSyncStatus, { send: false }));
  sync
    .command("push")
    .description("only send changes")
    .action(
      app.project(async (client) => describeReport(await client.sync.push()), { send: false }),
    );
  sync
    .command("pull")
    .description("only receive changes")
    .action(
      app.project(
        async (client) => {
          const report = await client.sync.pull();
          return { data: report, text: `Received ${String(report.received)} events` };
        },
        { send: false },
      ),
    );
  sync
    .command("dismiss")
    .description("stop showing rejected changes")
    .action(
      app.project(
        async (client) => {
          const dismissed = await client.sync.dismissRejected();
          return { data: { dismissed }, text: `Dismissed ${String(dismissed)} changes` };
        },
        { send: false },
      ),
    );
}

function describeReport(
  report: { acknowledged: number; rejected: QueuedOperation[] } | SyncReport,
) {
  const lines = [`Sent ${String(report.acknowledged)} changes`];
  if ("received" in report) {
    lines.push(`Received ${String(report.received)} events`);
    if (!report.upToDate) lines.push("More changes arrived meanwhile. Run this again");
  }
  if (report.rejected.length > 0) {
    lines.push("", "The server rejected:", rejectedTable(report.rejected));
  }
  return {
    data: report,
    text: lines.join("\n"),
    exitCode: report.rejected.length > 0 ? EXIT.refused : EXIT.ok,
  };
}

async function showSyncStatus(client: AgentMeshClient) {
  const status = await client.sync.status();
  const { position, pending, lastError, rejected } = status;
  if (!position) return { data: status, text: "This project is not connected to a server" };
  const text = fields([
    ["Server", position.serverUrl],
    ["Last synchronized", position.lastSyncedAt ?? "never"],
    ["Waiting to be sent", pending],
    ["Last problem", lastError],
    ["Rejected", rejected.length],
  ]);
  return {
    data: status,
    text:
      rejected.length === 0
        ? text
        : `${text}\n\n${rejectedTable(rejected)}\n\n` +
          "These changes were undone here. Make them again if they are still needed, " +
          "then run `agentmesh sync dismiss`",
  };
}

const rejectedTable = (operations: QueuedOperation[]) =>
  table(
    ["CHANGE", "TASK", "MADE", "REASON"],
    operations.map(({ event, lastError = "" }) => [
      event.type,
      describeSubject(event),
      event.occurredAt,
      lastError,
    ]),
  );

function describeSubject({ payload }: QueuedOperation["event"]): string {
  if ("task" in payload) return `${short(payload.task.id)} ${payload.task.title}`;
  if ("taskId" in payload) return short(payload.taskId);
  return "dependency" in payload ? short(payload.dependency.taskId) : "";
}
