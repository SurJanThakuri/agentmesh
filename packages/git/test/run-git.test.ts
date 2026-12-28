import { expect, it } from "vitest";
import { runGit } from "../src/run-git.js";

const withCode = (code: string): unknown => expect.objectContaining({ code });

it("stops Git when it runs too long", async () => {
  // An alias is the simplest way to make Git itself wait.
  const args = ["-c", "alias.wait=!sleep 20", "wait"];
  const started = Date.now();
  await expect(runGit(".", args, { timeoutMs: 300 })).rejects.toThrow(withCode("GIT_TIMEOUT"));
  expect(Date.now() - started).toBeLessThan(5_000);
});

it("stops Git when it prints too much", async () => {
  await expect(runGit(".", ["help", "--all"], { maxOutputBytes: 100 })).rejects.toThrow(
    withCode("GIT_OUTPUT_TOO_LARGE"),
  );
});
