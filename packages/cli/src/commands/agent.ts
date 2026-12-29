import type { AgentCapability } from "@agentmesh-dev/sdk";
import { agentCapabilitySchema } from "@agentmesh-dev/protocol";
import { Option, type Command } from "commander";
import { pickAgent, type App } from "../app.js";
import { fields, list, short } from "../output.js";
import { adapterIds } from "./prepare.js";

export function addAgentCommands(app: App): Command {
  const agent = app.program.command("agent").description("manage the agents that do the work");

  agent
    .command("register <name>")
    .description("add an agent")
    .requiredOption("--provider <provider>", "what runs it, such as claude-code")
    .addOption(
      new Option("--adapter <adapter>", "how `agent prepare` starts it").choices(adapterIds),
    )
    .option(
      "--capabilities <list>",
      `what it may do through MCP, separated by commas (default: ${agentCapabilitySchema.options.join(",")})`,
    )
    .action(
      app.project(
        async (
          { project, agents },
          name: string,
          options: { provider: string; adapter?: string; capabilities?: string },
        ) => {
          const { provider, adapter, capabilities } = options;
          const registered = await agents.register({
            projectId: project.id,
            name,
            provider,
            ...(adapter !== undefined && { adapter }),
            // None of these can approve, apply or delete anything. The service rejects others.
            capabilities:
              capabilities === undefined
                ? agentCapabilitySchema.options
                : (capabilities
                    .split(",")
                    .map((item) => item.trim())
                    .filter((item) => item !== "") as AgentCapability[]),
          });
          return {
            data: registered,
            text: `Registered agent ${registered.name} (${registered.id})`,
          };
        },
      ),
    );

  agent
    .command("list")
    .description("list agents")
    .action(
      app.project(async ({ project, agents }) =>
        list(
          await agents.list(project.id),
          "No agents",
          ["ID", "NAME", "PROVIDER", "LAST SEEN"],
          ({ id, name, provider, lastSeenAt }) => [
            short(id),
            name,
            provider,
            lastSeenAt ?? "never",
          ],
        ),
      ),
    );

  agent
    .command("show <agent>")
    .description("show one agent")
    .action(
      app.project(async (client, reference: string) => {
        const shown = await pickAgent(client, reference);
        return {
          data: shown,
          text: fields([
            ["Name", shown.name],
            ["ID", shown.id],
            ["Provider", shown.provider],
            ["Adapter", shown.adapter],
            ["Capabilities", shown.capabilities.join(", ") || "none"],
            ["Last seen", shown.lastSeenAt ?? "never"],
          ]),
        };
      }),
    );

  agent
    .command("heartbeat <agent>")
    .description("report that an agent is alive, and extend its claims")
    .action(
      app.project(async (client, reference: string) => {
        const { id, name } = await pickAgent(client, reference);
        const claims = await client.workflow.heartbeatAgent(id);
        return {
          data: { agentId: id, claims },
          text: `Extended ${String(claims.length)} claims of ${name}`,
        };
      }),
    );

  return agent;
}
