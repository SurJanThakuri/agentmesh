import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { z } from "zod";
import { ClientError, RemoteError } from "./errors.js";

const TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 128 * 1024 * 1024;
/** The server, or something before it, may work again soon. */
const TEMPORARY: ReadonlySet<number> = new Set([429, 502, 503, 504]);

export interface RequestOptions {
  body?: object;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  /** How often to try in total if the server cannot be reached. */
  attempts?: number;
}

/**
 * The address of a server, in one form for comparing. Tokens are sent to it, so it must use HTTPS
 * unless it is on this machine.
 */
export function normalizeServerUrl(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch (cause) {
    throw new ClientError("SERVER_ADDRESS_INVALID", `${address} is not a server address`, {
      cause,
    });
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new ClientError("SERVER_ADDRESS_INVALID", "The server address must start with https://");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ClientError(
      "SERVER_ADDRESS_INVALID",
      "The server address must not contain a user, password, query or fragment",
    );
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Waits longer after each failure, and randomly, so that many clients do not return at once. */
export function retryDelay(
  failures: number,
  { baseMs, maxMs }: { baseMs: number; maxMs: number },
  random: () => number = Math.random,
): number {
  const longest = Math.min(maxMs, baseMs * 2 ** (failures - 1));
  return Math.round(longest / 2 + (random() * longest) / 2);
}

/** Sends requests to one server as one user. */
export class ServerConnection {
  readonly #url: string;
  readonly #token: () => Promise<string>;

  /** @param token is asked for only when a request is made */
  constructor(url: string, token: () => Promise<string>) {
    this.#url = normalizeServerUrl(url);
    this.#token = token;
  }

  /** Changes can be repeated safely, because every attempt carries the same key. */
  async request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    schema: z.ZodType<T>,
    { body, signal, timeoutMs = TIMEOUT_MS, attempts = 3 }: RequestOptions = {},
  ): Promise<T> {
    const headers = {
      accept: "application/json",
      authorization: `Bearer ${await this.#token()}`,
      ...(body && { "content-type": "application/json" }),
      ...(method !== "GET" && { "idempotency-key": randomUUID() }),
    };
    for (let attempt = 1; ; attempt += 1) {
      try {
        const answer = await this.#send(path, {
          method,
          headers,
          // Following a redirect could send the token to another server.
          redirect: "error",
          signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]),
          ...(body && { body: JSON.stringify(body) }),
        });
        const result = schema.safeParse(answer);
        if (result.success) return result.data;
        throw new RemoteError(
          "RESPONSE_INVALID",
          "The server's answer was not understood. It may need another version of AgentMesh",
          { cause: result.error },
        );
      } catch (error) {
        signal?.throwIfAborted();
        const temporary = error instanceof RemoteError && error.temporary;
        if (!temporary || attempt >= attempts) throw error;
        await sleep(retryDelay(attempt, { baseMs: 200, maxMs: 2_000 }), undefined, {
          ...(signal && { signal }),
        });
      }
    }
  }

  async #send(path: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.#url}/api/v1${path}`, init);
      text = await readText(response);
    } catch (cause) {
      if (cause instanceof RemoteError) throw cause;
      throw new RemoteError("SERVER_UNREACHABLE", `${this.#url} could not be reached`, {
        cause,
        temporary: true,
      });
    }
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      answer = undefined;
    }
    if (response.ok) return answer;

    const temporary = TEMPORARY.has(response.status);
    const { error } = (answer ?? {}) as { error?: { code?: unknown; message?: unknown } };
    if (typeof error?.code === "string" && typeof error.message === "string") {
      throw new RemoteError(error.code, error.message, { temporary });
    }
    throw new RemoteError(
      "SERVER_FAILED",
      `${this.#url} answered with status ${String(response.status)}`,
      { temporary },
    );
  }
}

async function readText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    const bytes = chunk as Uint8Array;
    size += bytes.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      throw new RemoteError("RESPONSE_INVALID", "The server's answer is too large");
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}
