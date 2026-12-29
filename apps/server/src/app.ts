import type { ServerOptions } from "node:https";
import { AgentMeshError, type DomainErrorCode } from "@agentmesh/core";
import rateLimit from "@fastify/rate-limit";
import { DrizzleQueryError, sql } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { findUserByToken } from "./access.js";
import type { Database } from "./database/database.js";
import { ServerError, type ServerErrorCode } from "./errors.js";
import { Requests } from "./requests.js";
import { addOrganizationRoutes } from "./routes/organizations.js";
import { addProjectRoutes } from "./routes/projects.js";
import { addTaskRoutes } from "./routes/tasks.js";

export interface AppOptions {
  database: Database;
  requestsPerMinute: number;
  behindProxy: boolean;
  logLevel: string;
  tls?: Pick<ServerOptions, "cert" | "key"> | undefined;
}

const STATUS: Partial<Record<DomainErrorCode | ServerErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  DEPENDENCY_CYCLE: 400,
  INVITATION_INVALID: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_KEY_REUSED: 422,
  RATE_LIMITED: 429,
  UNAVAILABLE: 503,
};
/** Any other expected failure means that the request does not fit the current state. */
const CONFLICT = 409;

export async function createApp(options: AppOptions): Promise<FastifyInstance> {
  const { database, requestsPerMinute, behindProxy, logLevel, tls } = options;
  const app: FastifyInstance = Fastify({
    // Fastify's request log contains method, URL and address, but no headers or bodies.
    logger: { level: logLevel, redact: ["req.headers.authorization"] },
    trustProxy: behindProxy,
    bodyLimit: 256 * 1024,
    ...(tls && { https: { cert: tls.cert, key: tls.key } }),
  } as object);

  app.setErrorHandler<Error>((error, request, reply) => {
    let status = 500;
    let code = "INTERNAL_ERROR";
    let message = "An unexpected error occurred";
    if (error instanceof AgentMeshError) {
      ({ code, message } = error as AgentMeshError);
      status = STATUS[code as DomainErrorCode] ?? CONFLICT;
    } else if ("statusCode" in error && Number(error.statusCode) < 500) {
      status = Number(error.statusCode);
      code = "REQUEST_INVALID";
      message = error.message;
    }
    if (status >= 500) request.log.error({ causes: describe(error) }, "request failed");
    return reply.status(status).send({ error: { code, message } });
  });
  app.setNotFoundHandler((_, reply) =>
    reply.status(404).send({ error: { code: "NOT_FOUND", message: "There is nothing here" } }),
  );

  await app.register(rateLimit, {
    max: requestsPerMinute,
    timeWindow: "1 minute",
    errorResponseBuilder: (_, { after }): Error =>
      new ServerError("RATE_LIMITED", `Too many requests. Try again in ${after}`),
  });

  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request, reply) => {
    void reply.header("cache-control", "no-store");
    const { authentication = "required" } = request.routeOptions.config;
    // Unknown addresses have no route, and are answered without checking a token.
    if (authentication === "none" || request.is404) return;
    const { authorization } = request.headers;
    if (authorization === undefined && authentication === "optional") return;
    const token = /^Bearer (amt_[\w-]{43})$/.exec(authorization ?? "")?.[1];
    const user =
      token === undefined ? undefined : await database.read((tx) => findUserByToken(tx, token));
    if (!user) {
      void reply.header("www-authenticate", "Bearer");
      throw new ServerError("UNAUTHENTICATED", "A valid access token is required");
    }
    request.user = user;
  });

  const requests = new Requests(database);
  await app.register(
    (api, _, done) => {
      api.get("/health", { config: { authentication: "none" } }, async () => {
        await database.read((tx) => tx.execute(sql`SELECT 1`));
        return { status: "ok" };
      });
      addOrganizationRoutes(api, requests);
      addProjectRoutes(api, requests);
      addTaskRoutes(api, requests);
      done();
    },
    { prefix: "/api/v1" },
  );
  return app;
}

/** For the log. Database errors can contain what users wrote, so only safe parts are kept. */
export function describe(error: unknown): { code?: string; message?: string; stack?: string }[] {
  const causes = [];
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current instanceof DrizzleQueryError) continue; // Its message has all parameters.
    const { message, stack } = current;
    const code = "code" in current && typeof current.code === "string" ? current.code : undefined;
    causes.push({
      ...(code !== undefined && { code }),
      message,
      ...(stack !== undefined && { stack }),
    });
  }
  return causes;
}
