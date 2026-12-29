import { join } from "node:path";
import { GENERATED_MARKER, type AgentAdapter } from "./contract.js";

/**
 * OpenCode has no configuration for a single session, but reads the directories above the one it
 * works in. One file beside the workspaces serves them all, so it cannot name an agent.
 */
export const openCode: AgentAdapter = {
  id: "opencode",
  name: "OpenCode",
  executable: "opencode",
  prepare({ sharedServer, workspacesDirectory, workspacePath, prompt }) {
    const content = {
      mcp: {
        servers: {
          agentmesh: {
            type: "local",
            command: [sharedServer.command, ...sharedServer.args],
          },
        },
      },
    };
    return {
      files: [
        {
          path: join(workspacesDirectory, ".opencode", "opencode.jsonc"),
          content: `${GENERATED_MARKER}\n${JSON.stringify(content, null, 2)}\n`,
        },
      ],
      directory: workspacePath,
      command: "opencode",
      args: ["--prompt", prompt],
      notes: [],
    };
  },
};
