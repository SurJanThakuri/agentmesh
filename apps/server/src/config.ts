import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ServerError } from "./errors.js";

const port = z.coerce.number().int().min(0).max(65_535);
const flag = z.enum(["true", "false"]).transform((value) => value === "true");

const environmentSchema = z.object({
  AGENTMESH_DATABASE_URL: z.string().min(1),
  AGENTMESH_HOST: z.string().min(1).default("127.0.0.1"),
  AGENTMESH_PORT: port.default(4310),
  AGENTMESH_TLS_CERT_FILE: z.string().min(1).optional(),
  AGENTMESH_TLS_KEY_FILE: z.string().min(1).optional(),
  /** Set only if a reverse proxy adds TLS, and clients cannot reach this server directly. */
  AGENTMESH_BEHIND_PROXY: flag.default(false),
  AGENTMESH_LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "silent"]).default("info"),
  AGENTMESH_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).default(600),
});

export interface ServerConfig {
  databaseUrl: string;
  host: string;
  port: number;
  tls: { cert: Buffer; key: Buffer } | undefined;
  behindProxy: boolean;
  logLevel: string;
  requestsPerMinute: number;
}

/** Secrets come only from the environment. Refuses to send tokens over a network without TLS. */
export async function readConfig(environment: NodeJS.ProcessEnv): Promise<ServerConfig> {
  const result = environmentSchema.safeParse(environment);
  // Messages name the variables, never their values.
  if (!result.success) throw invalid(z.prettifyError(result.error));
  const values = result.data;
  const certFile = values.AGENTMESH_TLS_CERT_FILE;
  const keyFile = values.AGENTMESH_TLS_KEY_FILE;
  if ((certFile === undefined) !== (keyFile === undefined)) {
    throw invalid("Set both AGENTMESH_TLS_CERT_FILE and AGENTMESH_TLS_KEY_FILE, or neither");
  }
  const host = values.AGENTMESH_HOST;
  const local = ["127.0.0.1", "::1", "localhost"].includes(host);
  const behindProxy = values.AGENTMESH_BEHIND_PROXY;
  if (!local && certFile === undefined && !behindProxy) {
    throw invalid(
      `Listening on ${host} needs TLS. Set the TLS files, or AGENTMESH_BEHIND_PROXY=true if a proxy adds TLS`,
    );
  }
  return {
    databaseUrl: values.AGENTMESH_DATABASE_URL,
    host,
    port: values.AGENTMESH_PORT,
    tls:
      certFile === undefined || keyFile === undefined
        ? undefined
        : { cert: await readFile(certFile), key: await readFile(keyFile) },
    behindProxy,
    logLevel: values.AGENTMESH_LOG_LEVEL,
    requestsPerMinute: values.AGENTMESH_REQUESTS_PER_MINUTE,
  };
}

const invalid = (message: string) => new ServerError("CONFIG_INVALID", message);
