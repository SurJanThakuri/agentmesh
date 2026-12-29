import { AgentMeshError } from "@agentmesh-dev/core";
import { lt } from "drizzle-orm";
import { audit, createToken, createUser } from "./access.js";
import { createApp, describe } from "./app.js";
import { readConfig, type ServerConfig } from "./config.js";
import { Database } from "./database/database.js";
import { assertMigrated, migrate } from "./database/migrate.js";
import { idempotencyKeys } from "./database/schema.js";

const USAGE = `Usage: agentmesh-server <command>

  migrate              create or update the database tables
  create-user <name>   add a user, and print an access token once
  serve                start the server

Settings come from environment variables. See https://github.com/SurJanThakuri/agentmesh/blob/main/docs/guides/server.md.
`;

const DAY_MS = 24 * 60 * 60_000;
/** Longer than a client can reasonably be offline before it repeats a request. */
const KEEP_IDEMPOTENCY_KEYS_MS = 30 * DAY_MS;
const SHUTDOWN_TIMEOUT_MS = 15_000;

export interface Program {
  environment: NodeJS.ProcessEnv;
  write: (text: string) => void;
  writeError: (text: string) => void;
  /** Resolves when the server should stop. */
  stopped: () => Promise<void>;
}

/** Returns the exit code. */
export async function runProgram(args: readonly string[], program: Program): Promise<number> {
  try {
    return await run(args, program);
  } catch (error) {
    const [cause] = describe(error);
    program.writeError(`${cause?.message ?? "An unexpected error occurred"}\n`);
    return error instanceof AgentMeshError ? 5 : 1;
  }
}

async function run([command, name, ...rest]: readonly string[], program: Program): Promise<number> {
  const { write, writeError } = program;
  const user = name?.trim() ?? "";
  const valid =
    command === "create-user"
      ? user !== "" && rest.length === 0
      : (command === "migrate" || command === "serve") && name === undefined;
  if (!valid) {
    writeError(USAGE);
    return 2;
  }
  const config = await readConfig(program.environment);
  const database = new Database(config.databaseUrl, (error) => {
    writeError(`Database connection lost: ${error.message}\n`);
  });
  try {
    if (command === "migrate") {
      write(`Applied ${String(await migrate(database.pool))} migrations\n`);
      return 0;
    }
    await assertMigrated(database.pool);
    if (command === "create-user") await addUser(database, user, write);
    else await serve(database, config, program);
    return 0;
  } finally {
    await database.close();
  }
}

async function addUser(database: Database, name: string, write: Program["write"]): Promise<void> {
  const { user, token } = await database.write(async (tx) => {
    const created = await createUser(tx, name);
    await audit(tx, { action: "user.created", details: { userId: created.id } });
    return {
      user: created,
      token: await createToken(tx, created.id, { name: "first", expiresInDays: 90 }),
    };
  });
  write(
    `Created user ${user.name} (${user.id})\nAccess token, valid until ${token.expiresAt} and not shown again:\n${token.token}\n`,
  );
}

/** Runs until the process is asked to stop, then finishes the requests that have started. */
async function serve(database: Database, config: ServerConfig, program: Program): Promise<void> {
  const app = await createApp({ database, ...config });
  const purge = async () => {
    const before = new Date(Date.now() - KEEP_IDEMPOTENCY_KEYS_MS).toISOString();
    try {
      await database.write((tx) =>
        tx.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, before)),
      );
    } catch (error) {
      app.log.error({ causes: describe(error) }, "old idempotency keys could not be deleted");
    }
  };
  const stopped = program.stopped();
  await app.listen({ host: config.host, port: config.port });
  await purge();
  const timer = setInterval(() => void purge(), DAY_MS);
  await stopped;
  clearInterval(timer);
  setTimeout(() => {
    program.writeError("Requests did not finish in time\n");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
  await app.close();
}
