import { serveAgent } from "@agentmesh/mcp";
import { pickAgent, type App } from "../app.js";
import { agentOption } from "./options.js";

export function addMcpCommands(app: App): void {
  app.program
    .command("mcp")
    .description("connect agents through the Model Context Protocol")
    .command("start")
    .description("serve one agent over standard input and output")
    .addOption(agentOption())
    .action(
      app.project(async (client, { agent }: { agent: string }) => {
        const controller = new AbortController();
        const stop = () => {
          controller.abort();
        };
        process.once("SIGINT", stop).once("SIGTERM", stop);
        try {
          await serveAgent({
            client,
            agent: await pickAgent(client, agent),
            signal: controller.signal,
            // Standard output belongs to the protocol.
            onError: (error) => {
              app.notice(`agentmesh: ${error.stack ?? error.message}`);
            },
          });
        } finally {
          process.off("SIGINT", stop).off("SIGTERM", stop);
        }
        return undefined;
      }),
    );
}
