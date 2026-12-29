import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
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
    const transport = new StdioServerTransport();
    const handle = serveStdio(() => createAgentServer(options), { transport, onerror: onError });
    // Only the end of the connection counts. A server can close earlier: if the client falls back
    // to an older protocol, `serveStdio` replaces its first server with another one.
    const { onclose } = transport;
    transport.onclose = () => {
      onclose?.();
      resolve();
    };
    signal?.addEventListener(
      "abort",
      () => {
        void handle.close().finally(resolve);
      },
      { once: true },
    );
  });
}
