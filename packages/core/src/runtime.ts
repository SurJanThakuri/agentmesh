import { randomUUID } from "node:crypto";
import type { UtcTimestamp, Uuid } from "@agentmesh-dev/protocol";

/** Source of the current time, injected so that domain logic stays deterministic in tests. */
export interface Clock {
  now(): UtcTimestamp;
}

/** Source of new entity identifiers. */
export interface IdGenerator {
  next(): Uuid;
}

export const systemClock: Clock = {
  now: () => new Date().toISOString(),
};

export const randomIdGenerator: IdGenerator = {
  next: () => randomUUID(),
};
