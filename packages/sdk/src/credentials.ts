import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { normalizeServerUrl, ServerConnection } from "./connection.js";
import { ClientError } from "./errors.js";

const credentialsSchema = z.strictObject({
  version: z.literal(1),
  /** By server address, so that a token is only ever sent to the server it belongs to. */
  servers: z.record(z.string(), z.strictObject({ token: z.string().min(1) })),
});
type Credentials = z.infer<typeof credentialsSchema>;

/** Belongs to the person, not to a repository. `AGENTMESH_HOME` changes the directory. */
const directory = () => process.env["AGENTMESH_HOME"] ?? join(homedir(), ".agentmesh");

/** Checks a token with its server and stores it for this user of the computer. */
export async function logIn(
  server: string,
  token: string,
): Promise<{ server: string; user: { id: string; name: string } }> {
  const url = normalizeServerUrl(server);
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new ClientError("CREDENTIALS_INVALID", "This is not an access token");
  }
  const { user } = await new ServerConnection(url, () => Promise.resolve(token)).request(
    "GET",
    "/auth/me",
    z.object({ user: z.object({ id: z.string(), name: z.string() }) }),
  );
  const credentials = await read();
  await save({ ...credentials, servers: { ...credentials.servers, [url]: { token } } });
  return { server: url, user };
}

/** Forgets the token here. It stays valid until it expires or is revoked on the server. */
export async function logOut(server: string): Promise<void> {
  const url = normalizeServerUrl(server);
  const credentials = await read();
  const { [url]: removed, ...servers } = credentials.servers;
  if (!removed) throw notLoggedIn(url);
  await save({ ...credentials, servers });
}

/** A connection that looks for its token when it is first used. */
export const connectTo = (server: string): ServerConnection => {
  const url = normalizeServerUrl(server);
  return new ServerConnection(url, async () => {
    const entry = (await read()).servers[url];
    if (!entry) throw notLoggedIn(url);
    return entry.token;
  });
};

const notLoggedIn = (url: string) =>
  new ClientError("NOT_LOGGED_IN", `There is no access token for ${url}. Run \`agentmesh login\``);

async function read(): Promise<Credentials> {
  const path = join(directory(), "credentials.json");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, servers: {} };
    throw error;
  }
  try {
    return credentialsSchema.parse(JSON.parse(text));
  } catch {
    // The cause could contain part of a token.
    throw new ClientError("CREDENTIALS_INVALID", `${path} is damaged. Delete it and log in again`);
  }
}

/** Replaces the file in one step. Only this user can read it, where the system supports that. */
async function save(credentials: Credentials): Promise<void> {
  await mkdir(directory(), { recursive: true, mode: 0o700 });
  const path = join(directory(), "credentials.json");
  const temporary = `${path}.${randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(credentials, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
