import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    /** Address of the test server, or null if PostgreSQL is not installed. */
    postgres: string | null;
  }
}

const execute = promisify(execFile);
const program = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);

/** Runs a private PostgreSQL server for the tests, and removes it afterwards. */
export default async function setup(
  project: TestProject,
): Promise<(() => Promise<void>) | undefined> {
  const bin = await findPostgres();
  if (bin === undefined) {
    if (process.env["CI"]) throw new Error("PostgreSQL is required to test the server");
    console.warn("PostgreSQL was not found. Skipping the server's tests.");
    project.provide("postgres", null);
    return undefined;
  }

  const directory = await mkdtemp(path.join(tmpdir(), "agentmesh-postgres-"));
  const data = path.join(directory, "data");
  const passwordFile = path.join(directory, "password");
  const password = randomBytes(16).toString("hex");
  const port = await freePort();
  const stop = async () => {
    await control(bin, ["stop", "-D", data, "-m", "immediate", "-w"]).catch(() => undefined);
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    await writeFile(passwordFile, password, { mode: 0o600 });
    await execute(path.join(bin, program("initdb")), [
      ...["-D", data, "-U", "postgres", "-E", "UTF8", "--locale=C", "--no-sync"],
      ...["-A", "scram-sha-256", `--pwfile=${passwordFile}`],
    ]);
    await appendFile(
      path.join(data, "postgresql.conf"),
      `\nlisten_addresses = '127.0.0.1'\nport = ${String(port)}\nunix_socket_directories = ''\nfsync = off\n`,
    );
    await control(bin, ["start", "-D", data, "-l", path.join(directory, "log"), "-w"]);
  } catch (error) {
    await stop();
    throw error;
  }
  project.provide("postgres", `postgres://postgres:${password}@127.0.0.1:${String(port)}`);
  return stop;
}

/** The server would keep any pipe open, so output is ignored. */
function control(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    spawn(path.join(bin, program("pg_ctl")), args, { stdio: "ignore", windowsHide: true })
      .on("error", reject)
      .on("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`pg_ctl ${args[0] ?? ""} failed with code ${String(code)}`));
      });
  });
}

async function findPostgres(): Promise<string | undefined> {
  const configured = process.env["AGENTMESH_TEST_POSTGRES_BIN"];
  if (configured) return configured;
  const parents = [
    path.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "PostgreSQL"),
    "/usr/lib/postgresql",
  ];
  const candidates: string[] = [];
  for (const parent of parents) {
    const versions = await readdir(parent).catch(() => []);
    versions.sort((a, b) => Number(b) - Number(a));
    candidates.push(...versions.map((version) => path.join(parent, version, "bin")));
  }
  for (const prefix of ["/opt/homebrew/opt", "/usr/local/opt"]) {
    const formulas = await readdir(prefix).catch(() => []);
    candidates.push(
      ...formulas
        .filter((name) => name.startsWith("postgresql"))
        .map((name) => path.join(prefix, name, "bin")),
    );
  }
  return candidates.find((candidate) => existsSync(path.join(candidate, program("initdb"))));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === "object") resolve(address.port);
        else reject(new Error("No free port was found"));
      });
    });
  });
}
