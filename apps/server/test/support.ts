import { randomBytes } from "node:crypto";
import type { FastifyInstance, InjectOptions } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject } from "vitest";
import { createToken, createUser } from "../src/access.js";
import { createApp } from "../src/app.js";
import { Database } from "../src/database/database.js";
import { migrate } from "../src/database/migrate.js";

const postgres = inject("postgres");
export const describeWithPostgres = describe.skipIf(postgres === null);

export async function createDatabase(): Promise<string> {
  const name = `test_${randomBytes(8).toString("hex")}`;
  const client = new pg.Client({ connectionString: postgres ?? "" });
  await client.connect();
  await client.query(`CREATE DATABASE ${name}`);
  await client.end();
  return `${postgres ?? ""}/${name}`;
}

export const openDatabase = (url: string) => new Database(url, () => undefined);

/** Every field that a test reads from some answer. */
export interface Body {
  id: string;
  name: string;
  role: string;
  title: string;
  status: string;
  revision: number;
  code: string;
  token: string;
  expiresAt: string;
  organizationId: string;
  assignedAgentId?: string;
  dependsOn: string[];
  waitingFor: string[];
  total: number;
  present: boolean;
  action: string;
  sequence: number;
  cursor: number;
  hasMore: boolean;
  error: { code: string; message: string };
  user: Body;
  accessToken?: Body;
  task: Body;
  event: { type: string; actorId: string; origin: string; payload: Record<string, unknown> };
  tokens: Body[];
  organizations: Body[];
  members: Body[];
  projects: Body[];
  agents: Body[];
  tasks: Body[];
  assignments: Body[];
  claims: Body[];
  events: Body[];
  entries: Body[];
}

export interface Answer {
  status: number;
  body: Body;
  headers: Record<string, unknown>;
}

/** Sends requests as one user. */
export class Client {
  readonly app: FastifyInstance;
  readonly id: string;
  readonly token: string;

  constructor(app: FastifyInstance, id: string, token: string) {
    this.app = app;
    this.id = id;
    this.token = token;
  }

  async send(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: object,
    headers: Record<string, string> = {},
  ): Promise<Answer> {
    const options: InjectOptions = {
      method,
      url: `/api/v1${path}`,
      headers: { ...(this.token !== "" && { authorization: `Bearer ${this.token}` }), ...headers },
      ...(body && { payload: body }),
    };
    const response = await this.app.inject(options);
    return { status: response.statusCode, body: response.json<Body>(), headers: response.headers };
  }

  /** For requests that must succeed. Returns the body. */
  async ok(...request: Parameters<Client["send"]>): Promise<Body> {
    const { status, body } = await this.send(...request);
    expect(status, JSON.stringify(body)).toBeLessThan(300);
    return body;
  }
}

export interface TestServer {
  app: FastifyInstance;
  database: Database;
  addUser: (name: string) => Promise<Client>;
  /** Adds a user to an organization, and to a project if a role is given. */
  join: (
    owner: Client,
    name: string,
    organizationId: string,
    project?: { id: string; role: string },
  ) => Promise<Client>;
}

/** One server and database for all tests of a file. */
export function useServer(): TestServer {
  const server = {} as TestServer;
  beforeAll(async () => {
    const database = openDatabase(await createDatabase());
    await migrate(database.pool);
    const app = await createApp({
      database,
      requestsPerMinute: 100_000,
      behindProxy: true, // lets tests choose an address
      logLevel: "silent",
    });
    const addUser = (name: string) =>
      database.write(async (tx) => {
        const { id } = await createUser(tx, name);
        const { token } = await createToken(tx, id, { name: "test", expiresInDays: 1 });
        return new Client(app, id, token);
      });
    Object.assign(server, {
      app,
      database,
      addUser,
      join: async (owner, name, organizationId, project) => {
        const user = await addUser(name);
        const invitation = await owner.ok(
          "POST",
          `/organizations/${organizationId}/invitations`,
          {},
          address(),
        );
        await user.ok("POST", "/auth/invitations/accept", { code: invitation.code }, address());
        if (project) {
          const { role } = project;
          await owner.ok("PUT", `/projects/${project.id}/members/${user.id}`, { role });
        }
        return user;
      },
    } satisfies TestServer);
  });
  afterAll(async () => {
    await server.app.close();
    await server.database.close();
  });
  return server;
}

/** A new client address, because some requests are strictly limited per address. */
export const address = () => ({
  "x-forwarded-for": `10.${[...randomBytes(3)].map(String).join(".")}`,
});

export const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
