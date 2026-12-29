import type { AgentAdapter } from "./contract.js";

export const codex: AgentAdapter = {
  id: "codex",
  name: "Codex",
  executable: "codex",
  prepare({ server, workspacePath, prompt }) {
    const args = server.args.map(tomlString).join(", ");
    return {
      files: [],
      directory: workspacePath,
      command: "codex",
      args: [
        "--config",
        `mcp_servers.agentmesh.command=${tomlString(server.command)}`,
        "--config",
        `mcp_servers.agentmesh.args=[${args}]`,
        prompt,
      ],
      notes: ["This follows Codex's documentation, but has not been tried with Codex itself."],
    };
  },
};

/** Prefers single quotes, because older PowerShell loses double quotes in arguments. */
function tomlString(value: string): string {
  return /['\p{Cc}]/u.test(value) ? JSON.stringify(value) : `'${value}'`;
}
