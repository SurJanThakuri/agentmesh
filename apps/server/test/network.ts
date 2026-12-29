import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * - `offline` drops every connection.
 * - `lose-answers` delivers requests, but drops the connection before the answer.
 */
export type Condition = "good" | "offline" | "lose-answers";

export interface Network {
  url: string;
  condition: Condition;
  /** Requests that reached the server, such as `POST /api/v1/sync/push`. */
  delivered: string[];
  /** Runs once, after the server has answered the next request to this path. */
  beforeAnswer: { path: string; run: () => Promise<void> } | undefined;
  /** Changes answers, as a dishonest server would. */
  rewrite: ((url: string, body: string) => string) | undefined;
  close: () => Promise<void>;
}

/** An unreliable connection to a server. Each person in a test gets their own. */
export async function createNetwork(targetPort: number): Promise<Network> {
  const network: Network = {
    url: "",
    condition: "good",
    delivered: [],
    beforeAnswer: undefined,
    rewrite: undefined,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
  const server = http.createServer((request, response) => {
    if (network.condition === "offline") {
      request.socket.destroy();
      return;
    }
    const { method, url = "", headers } = request;
    const forwarded = http.request(
      { host: "127.0.0.1", port: targetPort, method, path: url, headers },
      (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => {
          network.delivered.push(`${method ?? ""} ${url.split("?")[0] ?? ""}`);
          const finish = () => {
            if (network.condition === "lose-answers") {
              request.socket.destroy();
              return;
            }
            const body = Buffer.concat(chunks);
            const { "content-length": _, ...headers } = answer.headers;
            response.writeHead(answer.statusCode ?? 500, headers);
            response.end(network.rewrite ? network.rewrite(url, body.toString("utf8")) : body);
          };
          const { beforeAnswer } = network;
          if (beforeAnswer && url.includes(beforeAnswer.path)) {
            network.beforeAnswer = undefined;
            void beforeAnswer.run().finally(finish);
          } else {
            finish();
          }
        });
      },
    );
    forwarded.on("error", () => {
      request.socket.destroy();
    });
    request.pipe(forwarded);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  network.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return network;
}
