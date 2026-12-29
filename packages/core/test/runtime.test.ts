import { expect, it } from "vitest";
import { randomIdGenerator, systemClock } from "@agentmesh-dev/core";
import { utcTimestampSchema, uuidSchema } from "@agentmesh-dev/protocol";

it("systemClock produces protocol-valid timestamps", () => {
  expect(utcTimestampSchema.safeParse(systemClock.now()).success).toBe(true);
});

it("randomIdGenerator produces distinct protocol-valid IDs", () => {
  const first = randomIdGenerator.next();
  expect(uuidSchema.safeParse(first).success).toBe(true);
  expect(randomIdGenerator.next()).not.toBe(first);
});
