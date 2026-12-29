import { describe, expect, it } from "vitest";
import { utcTimestampSchema, uuidSchema } from "@agentmesh-dev/protocol";

describe("uuidSchema", () => {
  it("accepts a lowercase UUID", () => {
    expect(uuidSchema.safeParse("3f0c8a52-7b1e-4c8e-9d55-0a6c1f1b2e34").success).toBe(true);
  });

  it.each(["", "not-a-uuid", "3F0C8A52-7B1E-4C8E-9D55-0A6C1F1B2E34"])("rejects %j", (value) => {
    expect(uuidSchema.safeParse(value).success).toBe(false);
  });
});

describe("utcTimestampSchema", () => {
  it("accepts Date.toISOString() output", () => {
    expect(utcTimestampSchema.safeParse(new Date(0).toISOString()).success).toBe(true);
  });

  it.each([
    ["an offset", "2026-01-01T00:00:00.000+05:45"],
    ["no time zone", "2026-01-01T00:00:00.000"],
    ["no milliseconds", "2026-01-01T00:00:00Z"],
    ["an impossible date", "2026-02-30T00:00:00.000Z"],
  ])("rejects a timestamp with %s", (_label, value) => {
    expect(utcTimestampSchema.safeParse(value).success).toBe(false);
  });
});
