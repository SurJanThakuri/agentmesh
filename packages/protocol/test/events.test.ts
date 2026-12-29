import { expect, it } from "vitest";
import { agentMeshEventSchema } from "@agentmesh-dev/protocol";

const event = {
  id: "3f0c8a52-7b1e-4c8e-9d55-0a6c1f1b2e34",
  projectId: "9b2f6a1e-52c4-4f0f-8a57-6f2b7a3c1d90",
  type: "project.initialized",
  version: 1,
  payload: { name: "demo", defaultBranch: "main", mode: "local" },
  occurredAt: "2026-01-01T00:00:00.000Z",
  recordedAt: "2026-01-01T00:00:00.000Z",
  origin: "local",
};

it("accepts a known event", () => {
  expect(agentMeshEventSchema.parse(event)).toEqual(event);
});

it.each([
  ["type", { type: "project.exploded" }],
  ["version", { version: 2 }],
  ["payload field", { payload: { ...event.payload, rootPath: "/home/me/demo" } }],
  ["payload for another type", { type: "task.created" }],
])("rejects an unknown %s", (_label, change) => {
  expect(agentMeshEventSchema.safeParse({ ...event, ...change }).success).toBe(false);
});
