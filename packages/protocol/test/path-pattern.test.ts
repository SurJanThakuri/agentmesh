import { pathPatternSchema } from "@agentmesh-dev/protocol";
import { expect, it } from "vitest";

it.each([
  ["src\\auth\\*.ts", "src/auth/*.ts"],
  ["./src//auth/", "src/auth"],
  [" docs/** ", "docs/**"],
  ["app/[id]/page.tsx", "app/[id]/page.tsx"],
  ["cafe\u0301.txt", "caf\u00e9.txt"],
  [".github", ".github"],
])("stores %j as %j", (input, expected) => {
  expect(pathPatternSchema.parse(input)).toBe(expected);
});

it.each([
  "",
  " ",
  ".",
  "./",
  "/",
  "/etc",
  "\\\\server\\share",
  "C:\\work",
  "c:/x",
  "../up",
  "a/../b",
  "..",
])("rejects %j", (input) => {
  expect(pathPatternSchema.safeParse(input).success).toBe(false);
});
