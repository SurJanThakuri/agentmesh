import type { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createAgentServer, type AgentServerOptions } from "./server.js";

/**
 * Serves one agent over standard input and output until the other side disconnects or `signal`
 * aborts. Nothing else may write to standard output meanwhile.
 */
export async function serveAgent(
  options: AgentServerOptions & { signal?: AbortSignal },
): Promise<void> {
  const { signal, onError } = options;
  await new Promise<void>((resolve) => {
    const create = (): McpServer => {
      const server = createAgentServer(options);
      server.server.onclose = resolve;
      return server;
    };
    const handle = serveStdio(create, { onerror: onError });
    // The server is created on the first message, so it cannot report an earlier disconnection.
    process.stdin.once("end", resolve).once("close", resolve);
    signal?.addEventListener(
      "abort",
      () => {
        void handle.close().finally(resolve);
      },
      { once: true },
    );
  });
}
