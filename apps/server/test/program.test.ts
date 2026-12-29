import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { hashSecret } from "../src/access.js";
import { createApp, describe as describeError } from "../src/app.js";
import { readConfig } from "../src/config.js";
import { assertMigrated, migrate } from "../src/database/migrate.js";
import { runProgram } from "../src/program.js";
import { Client, createDatabase, describeWithPostgres, openDatabase } from "./support.js";

const url = "postgres://user:hunter2@127.0.0.1:1/none";

describe("configuration", () => {
  it("listens only on this machine by default", async () => {
    const config = await readConfig({ AGENTMESH_DATABASE_URL: url });
    expect(config).toMatchObject({ host: "127.0.0.1", port: 4310, behindProxy: false });
  });

  it("refuses to listen on a network without TLS", async () => {
    const environment = { AGENTMESH_DATABASE_URL: url, AGENTMESH_HOST: "0.0.0.0" };
    await expect(readConfig(environment)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(
      readConfig({ ...environment, AGENTMESH_BEHIND_PROXY: "true" }),
    ).resolves.toMatchObject({ host: "0.0.0.0" });
    await expect(
      readConfig({ ...environment, AGENTMESH_TLS_CERT_FILE: "cert.pem" }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });
});

describe("an unavailable database", () => {
  it("is reported without its address or password", async () => {
    const database = openDatabase(url);
    const app = await createApp({
      database,
      requestsPerMinute: 100,
      behindProxy: false,
      logLevel: "silent",
    });
    const { status, body } = await new Client(app, "", "").send("GET", "/health");
    expect([status, body.error.code]).toEqual([503, "UNAVAILABLE"]);
    await app.close();
    await database.close();

    const writeError = vi.fn<(text: string) => void>();
    const code = await runProgram(["migrate"], {
      environment: { AGENTMESH_DATABASE_URL: url },
      write: () => undefined,
      writeError,
      stopped: () => Promise.resolve(),
    });
    expect(code).not.toBe(0);
    expect(writeError.mock.calls.join()).not.toContain("hunter2");
  });
});

describeWithPostgres("database", () => {
  it("is migrated once when several servers start together", async () => {
    const address = await createDatabase();
    const databases = [openDatabase(address), openDatabase(address), openDatabase(address)];
    const [first] = databases;
    if (!first) return;
    await expect(assertMigrated(first.pool)).rejects.toMatchObject({ code: "SCHEMA_OUTDATED" });
    const applied = await Promise.all(databases.map(({ pool }) => migrate(pool)));
    expect(applied.filter((count) => count > 0)).toHaveLength(1);
    await assertMigrated(first.pool);

    await first.pool.query("UPDATE schema_version SET applied = 99");
    await expect(assertMigrated(first.pool)).rejects.toMatchObject({ code: "SCHEMA_TOO_NEW" });
    await expect(migrate(first.pool)).rejects.toMatchObject({ code: "SCHEMA_TOO_NEW" });
    await Promise.all(databases.map((database) => database.close()));
  });

  it("keeps its data when it is upgraded from the first version", async () => {
    const database = openDatabase(await createDatabase());
    const { pool } = database;
    const initial = new URL("../migrations/0000_initial.sql", import.meta.url);
    await pool.query((await readFile(initial, "utf8")).replaceAll("--> statement-breakpoint", ""));
    await pool.query(
      "CREATE TABLE schema_version (id boolean PRIMARY KEY DEFAULT true CHECK (id), applied integer NOT NULL)",
    );
    await pool.query("INSERT INTO schema_version (applied) VALUES (1)");
    const [organizationId, code] = [randomUUID(), "ami_from-the-first-version"];
    await pool.query("INSERT INTO organizations VALUES ($1, 'Old', now())", [organizationId]);
    await pool.query(
      "INSERT INTO invitations (id, organization_id, role, hash, created_at, expires_at) VALUES ($1, $2, 'owner', $3, now(), now() + interval '1 day')",
      [randomUUID(), organizationId, hashSecret(code)],
    );
    await expect(assertMigrated(pool)).rejects.toMatchObject({ code: "SCHEMA_OUTDATED" });
    expect(await migrate(pool)).toBe(1);
    await assertMigrated(pool);

    const app = await createApp({
      database,
      requestsPerMinute: 100,
      behindProxy: false,
      logLevel: "silent",
    });
    const joined = await new Client(app, "", "").ok("POST", "/auth/invitations/accept", {
      code,
      name: "Ann",
    });
    const ann = new Client(app, joined.user.id, joined.accessToken?.token ?? "");
    expect((await ann.ok("GET", "/organizations")).organizations).toMatchObject([
      { id: organizationId, name: "Old", role: "owner" },
    ]);
    await app.close();
    await database.close();
  });

  it("does not allow history to change", async () => {
    const database = openDatabase(await createDatabase());
    await migrate(database.pool);
    await database.pool.query(
      "INSERT INTO audit_log (action, details, recorded_at) VALUES ('test', '{}', now())",
    );
    for (const statement of ["UPDATE audit_log SET action = 'x'", "DELETE FROM audit_log"]) {
      await expect(database.pool.query(statement)).rejects.toThrow(/append-only/i);
    }
    await expect(database.pool.query("TRUNCATE audit_log")).rejects.toThrow(/append-only/i);
    await database.close();
  });

  it("keeps query parameters out of the log", async () => {
    const database = openDatabase(await createDatabase());
    const failure: unknown = await database
      .write((tx) => tx.execute(sql`SELECT * FROM missing WHERE a = ${"private text"}`))
      .catch((error: unknown) => error);
    const logged = JSON.stringify(describeError(failure));
    expect(logged).toContain("missing");
    expect(logged).not.toContain("private text");
    await database.close();
  });

  it("runs the program: migrate, create a user, serve, stop", async () => {
    let output = "";
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    const program = {
      environment: {
        AGENTMESH_DATABASE_URL: await createDatabase(),
        AGENTMESH_PORT: "0",
        AGENTMESH_LOG_LEVEL: "silent",
      },
      write: (text: string) => {
        output += text;
      },
      writeError: (text: string) => {
        output += text;
      },
      stopped: () => stopped,
    };
    expect(await runProgram(["serve"], program)).toBe(5);
    expect(output).toContain("agentmesh-server migrate");
    expect(await runProgram(["migrate"], program)).toBe(0);
    expect(await runProgram(["create-user"], program)).toBe(2);
    expect(await runProgram(["create-user", "Ann"], program)).toBe(0);
    expect(output).toMatch(/amt_[\w-]{43}\n/);
    const serving = runProgram(["serve"], program);
    stop();
    expect(await serving).toBe(0);
  });
});
