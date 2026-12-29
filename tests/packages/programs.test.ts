import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import BetterSqlite3 from "better-sqlite3";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { write } from "../support.js";
import { COMMAND, createProject } from "./support.js";

/** What only separate programs can show: a crash at a bad moment, and an agent's connection. */
describe("the installed packages", () => {
  it("find and repair a worktree whose creation was interrupted", async () => {
    const project = await createProject();
    const { root } = project;
    // Git runs this hook while it creates a worktree, which leaves time to end the command.
    write(
      root,
      ".git/hooks/post-checkout",
      '#!/bin/sh\necho x > "$(dirname "$0")/started"\nsleep 3\n',
    );
    await chmod(join(root, ".git/hooks/post-checkout"), 0o755);
    const child = spawn(process.execPath, [COMMAND, "workspace", "create", "one"], {
      cwd: root,
      stdio: "ignore",
    });
    await vi.waitFor(
      () => {
        expect(existsSync(join(root, ".git/hooks/started"))).toBe(true);
      },
      { timeout: 30_000, interval: 20 },
    );
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;

    const diagnosis = await project.run(["doctor"]);
    expect(diagnosis.code).toBe(4);
    expect(diagnosis.stdout).toContain("creating it was interrupted");
    // It may still be running somewhere, so it is repaired only after 15 minutes.
    await project.run(["doctor", "--fix"]);
    expect(await project.json("workspace", "list")).toMatchObject([{ status: "creating" }]);
    const database = new BetterSqlite3(join(root, ".agentmesh", "state.db"));
    database.exec("UPDATE workspaces SET updated_at = '2026-01-01T00:00:00.000Z'");
    database.close();
    const repaired = await project.run(["doctor", "--fix"]);
    expect(repaired.stdout).toMatch(/\[repaired\] Workspace one is now (active|failed)/);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await project.json("workspace", "remove", "one", "--yes");
    expect(await project.json("workspace", "list")).toEqual([]);
    expect(await project.json("doctor")).toMatchObject({ healthy: true });
  });

  it("serve an agent through MCP, with the version of the package", async () => {
    const project = await createProject();
    const client = new Client({ name: "test", version: "1.0.0" });
    onTestFinished(() => client.close());
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [COMMAND, "--cwd", project.root, "mcp", "start", "--agent", "ada"],
      }),
    );
    const { version } = JSON.parse(readFileSync("packages/cli/package.json", "utf8")) as {
      version: string;
    };
    expect(client.getServerVersion()).toMatchObject({ name: "agentmesh", version });
    expect((await project.run(["--version"])).stdout.trim()).toBe(version);
    const { isError } = await client.callTool({
      name: "create_task",
      arguments: { title: "From an agent" },
    });
    expect(isError).not.toBe(true);
    expect(await project.json("task", "list")).toMatchObject([{ title: "From an agent" }]);
  });
});
