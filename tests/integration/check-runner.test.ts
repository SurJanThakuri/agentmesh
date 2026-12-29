import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ShellCheckRunner } from "@agentmesh-dev/git";
import { describe, expect, it, vi } from "vitest";
import { temporaryDirectory } from "../support.js";

/** Runs a Node script as a check, in a directory whose name has a space. */
function runScript(source: string, timeoutMs = 30_000, allowedSecrets: string[] = []) {
  const directory = temporaryDirectory();
  writeFileSync(join(directory, "check.cjs"), source);
  return {
    directory,
    result: new ShellCheckRunner().run("node check.cjs", { directory, timeoutMs, allowedSecrets }),
  };
}

describe("ShellCheckRunner", () => {
  it("reports success with the output of both streams", async () => {
    const { result } = runScript(`console.log(process.env.CI); console.error("careful")`);
    const { status, exitCode, output } = await result;
    expect([status, exitCode]).toEqual(["passed", 0]);
    expect(output).toMatch(/true/);
    expect(output).toMatch(/careful/);
  });

  it("reports failure as a result", async () => {
    expect(await runScript("process.exit(3)").result).toMatchObject({
      status: "failed",
      exitCode: 3,
    });
    const runner = new ShellCheckRunner();
    const options = { directory: temporaryDirectory(), timeoutMs: 30_000, allowedSecrets: [] };
    expect((await runner.run("agentmesh-no-such-program", options)).status).toBe("failed");
    const missing = { ...options, directory: join(options.directory, "missing") };
    expect((await runner.run("node --version", missing)).status).toBe("failed");
  });

  it("stops a command and the processes it started when time runs out", async () => {
    const child = `setTimeout(() => require("fs").writeFileSync("survived", ""), 5000)`;
    const { directory, result } = runScript(
      `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(child)}]);
       setInterval(() => {}, 1000);`,
      2_000,
    );
    expect(await result).toMatchObject({ status: "timed_out" });
    await sleep(5_000);
    expect(existsSync(join(directory, "survived"))).toBe(false);
  });

  it("stops a command when it is aborted", async () => {
    const directory = temporaryDirectory();
    writeFileSync(join(directory, "check.cjs"), "setInterval(() => {}, 1000)");
    const options = { directory, timeoutMs: 30_000, allowedSecrets: [] };
    const signal = AbortSignal.timeout(1_000);
    await expect(
      new ShellCheckRunner().run("node check.cjs", { ...options, signal }),
    ).rejects.toThrow(expect.objectContaining({ name: "TimeoutError" }));
  });

  it("does not wait for a background process that keeps the output open", async () => {
    const { result } = runScript(
      `require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 8000)"],
         { stdio: "inherit", detached: true, cwd: require("os").tmpdir() }).unref();`,
    );
    const { status, durationMs } = await result;
    expect(status).toBe("passed");
    expect(durationMs).toBeLessThan(7_000);
  });

  it("keeps only the end of long output", async () => {
    const { result } = runScript(`console.log("x".repeat(200000) + "the end")`);
    const { output } = await result;
    expect(output.length).toBeLessThanOrEqual(16_000);
    expect(output).toMatch(/the end\s*$/);
  });

  it("withholds secrets and Git's repository variables, and hides allowed secrets in output", async () => {
    vi.stubEnv("DEMO_API_KEY", "abc123-very-secret");
    vi.stubEnv("DEMO_TOKEN", "def456-very-secret");
    vi.stubEnv("GIT_DIR", "somewhere");
    const { result } = runScript(
      `const { DEMO_API_KEY, DEMO_TOKEN, GIT_DIR } = process.env;
       console.log(DEMO_API_KEY, DEMO_TOKEN, DEMO_TOKEN?.length, GIT_DIR);`,
      30_000,
      ["DEMO_TOKEN"],
    );
    const { output } = await result;
    vi.unstubAllEnvs();
    expect(output.trim()).toBe("undefined [DEMO_TOKEN] 18 undefined");
  });
});
