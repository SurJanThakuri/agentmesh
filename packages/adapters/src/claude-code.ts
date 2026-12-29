import { join } from "node:path";
import type { AgentAdapter } from "./contract.js";

export const claudeCode: AgentAdapter = {
  id: "claude-code",
  name: "Claude Code",
  executable: "claude",
  prepare({ server, sessionDirectory, workspaceName, workspacePath, prompt }) {
    const path = join(sessionDirectory, `${workspaceName}.claude-code.json`);
    const content = {
      mcpServers: { agentmesh: { command: server.command, args: server.args } },
    };
    return {
      files: [{ path, content: `${JSON.stringify(content, null, 2)}\n` }],
      directory: workspacePath,
      command: "claude",
      // The option accepts several files, so it would take a prompt that comes after it.
      args: [prompt, "--mcp-config", path],
      notes: [],
    };
  },
};
