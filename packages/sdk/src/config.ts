import { uuidSchema } from "@agentmesh-dev/protocol";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { z } from "zod";
import { ClientError } from "./errors.js";

/**
 * `.agentmesh/config.json`, which is meant to be committed. It must not contain secrets. Only
 * settings that have an effect are accepted, so that a misspelled one is not silently ignored.
 */
export const configSchema = z.strictObject({
  version: z.literal(1),
  project: z.strictObject({
    name: z.string().trim().min(1).max(200),
    defaultBranch: z.string().min(1).max(200),
  }),
  workspace: z
    .strictObject({
      /** Relative to the repository root. */
      directory: z.string().min(1).default(".agentmesh/workspaces"),
      branchPrefix: z.string().default("agentmesh/"),
    })
    .prefault({}),
  coordination: z
    .strictObject({
      /** How long a claim lasts without a heartbeat. */
      leaseMinutes: z
        .int()
        .min(1)
        .max(7 * 24 * 60)
        .default(30),
    })
    .prefault({}),
  integration: z
    .strictObject({
      /** Shell commands that must pass, in order, in a fresh checkout of the merged work. */
      checks: z.array(z.string().trim().min(1)).default([]),
      checkTimeoutMinutes: z
        .int()
        .min(1)
        .max(24 * 60)
        .default(15),
      /** Names of secret-looking environment variables that checks may see. Never values. */
      allowedSecrets: z
        .array(z.string().regex(/^[A-Za-z_]\w*$/, "Use the name of an environment variable"))
        .default([]),
      /** Runs the checks in a new Docker container instead of on this computer. */
      sandbox: z
        .strictObject({
          image: z
            .string()
            .max(300)
            .regex(/^[A-Za-z0-9][\w.:/@-]*$/, "Use the name of a Docker image, such as node:24"),
          /** Also lets checks reach services on this computer and its network. */
          network: z.boolean().default(false),
          memoryMb: z.int().min(128).max(1_048_576).default(4_096),
        })
        .optional(),
    })
    .prefault({}),
  /** Set by connecting to a server. Colleagues who clone the repository then connect to the same. */
  sync: z
    .strictObject({
      server: z.string().min(1),
      projectId: uuidSchema,
      intervalSeconds: z.int().min(5).max(3_600).default(30),
    })
    .optional(),
});
export type Config = z.infer<typeof configSchema>;

export async function readConfig(path: string): Promise<Config> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new ClientError("CONFIG_INVALID", `${path} could not be read`, { cause });
    }
    throw new ClientError(
      "NOT_INITIALIZED",
      "AgentMesh is not set up in this repository. Run `agentmesh init`",
      { cause },
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (cause) {
    throw new ClientError("CONFIG_INVALID", `${path} is not valid JSON`, { cause });
  }
  const result = configSchema.safeParse(value);
  if (!result.success) {
    throw new ClientError("CONFIG_INVALID", `${path}:\n${z.prettifyError(result.error)}`, {
      cause: result.error,
    });
  }
  return result.data;
}

/** Fails if the file exists. */
export async function createConfig(path: string, config: Config): Promise<void> {
  try {
    await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx" });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    throw new ClientError("ALREADY_INITIALIZED", `${path} already exists`, { cause });
  }
}

/** Adds the server to the file and keeps everything else in it. */
export async function saveSyncSettings(
  path: string,
  sync: { server: string; projectId: string },
): Promise<void> {
  const { sync: previous } = await readConfig(path);
  const text = (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  const settings = { ...(previous && { intervalSeconds: previous.intervalSeconds }), ...sync };
  const config = { ...(JSON.parse(text) as object), sync: settings };
  const temporary = `${path}.${randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
