import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { temporaryDirectory } from "../support.js";
import { CLI_PROCESS } from "./support.js";

const TOKEN = `amt_${"s".repeat(43)}`;

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

/** Runs the real program and types the token into its standard input. */
async function logIn(url: string) {
  const home = temporaryDirectory();
  const child = spawn(process.execPath, [...CLI_PROCESS, "login", url], {
    env: { ...process.env, AGENTMESH_HOME: home },
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stdin.end(`${TOKEN}\n`);
  const code = await new Promise((resolve) => child.on("close", resolve));
  return { code, output, credentials: join(home, "credentials.json") };
}

describe("logging in to a server", () => {
  it("stores the token for that server only, and never prints it", async () => {
    const url = await listen((request, response) => {
      const known = request.headers.authorization === `Bearer ${TOKEN}`;
      response.writeHead(known ? 200 : 401, { "content-type": "application/json" });
      response.end(JSON.stringify({ user: { id: "1", name: "Ann" } }));
    });
    const { code, output, credentials } = await logIn(url);
    expect(output).toContain("as Ann");
    expect(output).not.toContain(TOKEN);
    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(credentials, "utf8"))).toEqual({
      version: 1,
      servers: { [url]: { token: TOKEN } },
    });
  });

  it("does not follow a redirect with the token", async () => {
    const received: unknown[] = [];
    const other = await listen((request, response) => {
      received.push(request.headers);
      response.end("{}");
    });
    const url = await listen((_, response) => {
      response.writeHead(307, { location: `${other}/api/v1/auth/me` }).end();
    });
    const { code, credentials } = await logIn(url);
    expect(code).toBe(5);
    expect(received).toEqual([]);
    expect(existsSync(credentials)).toBe(false);
  });
});
