import { realpath } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import { serveAgent } from "@agentmesh-dev/mcp";
import { startSyncWorker, type Agent, type AgentMeshClient } from "@agentmesh-dev/sdk";
import { pickAgent, type App } from "../app.js";
import { CliError } from "../errors.js";
import { agentOption } from "./options.js";

export function addMcpCommands(app: App): void {
  app.program
    .command("mcp")
    .description("connect agents through the Model Context Protocol")
    .command("start")
    .description("serve one agent over standard input and output")
    .addOption(agentOption(false).default(undefined, "the agent of the current workspace"))
    .action(
      app.project(async (client, { agent }: { agent?: string }) => {
        const controller = new AbortController();
        const stop = () => {
          controller.abort();
        };
        process.once("SIGINT", stop).once("SIGTERM", stop);
        const report = (message: string) => {
          app.notice(`agentmesh: ${message}`);
        };
        const worker =
          client.project.mode === "shared"
            ? startSyncWorker({
                sync: client.sync,
                intervalMs: (client.config.sync?.intervalSeconds ?? 30) * 1_000,
                onError: ({ message }) => {
                  report(`Not synchronized, will try again: ${message}`);
                },
                onRejected: (operations) => {
                  for (const { event, lastError = "" } of operations) {
                    report(`The server rejected ${event.type}: ${lastError}`);
                  }
                },
              })
            : undefined;
        try {
          await serveAgent({
            client,
            agent:
              agent === undefined
                ? await agentOfDirectory(client, app.directory)
                : await pickAgent(client, agent),
            signal: controller.signal,
            onChange: () => {
              worker?.wake();
            },
            // Standard output belongs to the protocol.
            onError: (error) => {
              report(error.stack ?? error.message);
            },
          });
        } finally {
          process.off("SIGINT", stop).off("SIGTERM", stop);
          await worker?.stop();
        }
        return undefined;
      }),
    );
}

/** The agent whose workspace contains a directory. */
async function agentOfDirectory(client: AgentMeshClient, directory: string): Promise<Agent> {
  const current = await realpath(directory);
  for (const { path, agentId } of await client.workspaces.list(client.project.id)) {
    const inside = relative(path, current);
    if (agentId === undefined || isAbsolute(inside) || /^\.\.(?:[\\/]|$)/.test(inside)) continue;
    return client.agents.get(agentId);
  }
  throw new CliError(
    "VALIDATION_FAILED",
    "Name the agent with --agent, or start this in a workspace that has an agent",
  );
}
