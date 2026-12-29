import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapters, detectAgent, type LaunchContext } from "@agentmesh-dev/adapters";
import { describe, expect, it, onTestFinished, vi } from "vitest";

const context: LaunchContext = {
  server: { command: "C:\\node.exe", args: ["bin.js", "--agent", "it's"] },
  sharedServer: { command: "C:\\node.exe", args: ["bin.js"] },
  workspacePath: join("repo", "workspaces", "one"),
  workspaceName: "one",
  sessionDirectory: join("repo", "sessions"),
  workspacesDirectory: join("repo", "workspaces"),
  prompt: "Do the task",
};
const prepare = (id: string) => {
  const launch = adapters.find((adapter) => adapter.id === id)?.prepare(context);
  if (!launch) throw new Error(`No adapter ${id}`);
  return launch;
};

describe("adapters", () => {
  it.each(adapters.map(({ id }) => id))(
    "%s starts in the workspace and writes outside it",
    (id) => {
      const { directory, args, files } = prepare(id);
      expect(directory).toBe(context.workspacePath);
      expect(args).toContain(context.prompt);
      for (const { path } of files) expect(path.startsWith(context.workspacePath)).toBe(false);
    },
  );

  it("puts Claude Code's prompt before the option that accepts several values", () => {
    const { args } = prepare("claude-code");
    expect(args.indexOf(context.prompt)).toBeLessThan(args.indexOf("--mcp-config"));
  });

  it("writes Codex settings as TOML", () => {
    expect(prepare("codex").args).toEqual([
      "--config",
      "mcp_servers.agentmesh.command='C:\\node.exe'",
      "--config",
      `mcp_servers.agentmesh.args=['bin.js', '--agent', "it's"]`,
      "Do the task",
    ]);
  });
});

describe("detecting agents", () => {
  const windows = process.platform === "win32";

  function install(name: string, script: string): string {
    const directory = mkdtempSync(join(tmpdir(), "agentmesh path "));
    onTestFinished(() => {
      rmSync(directory, { recursive: true, force: true });
    });
    const path = join(directory, windows ? `${name}.cmd` : name);
    writeFileSync(path, windows ? `@echo off\r\n${script}\r\n` : `#!/bin/sh\n${script}\n`);
    chmodSync(path, 0o755);
    vi.stubEnv("PATH", directory);
    onTestFinished(() => void vi.unstubAllEnvs());
    return path;
  }

  it("finds a program and its version", async () => {
    const path = install("demo", 'echo "demo v1.2.3-beta (Demo)"');
    expect(await detectAgent({ executable: "demo" })).toEqual({
      installed: true,
      path,
      version: "1.2.3-beta",
    });
    expect(await detectAgent({ executable: "other" })).toEqual({ installed: false });
  });

  it("reports a program that has no version", async () => {
    const path = install("demo", "exit 1");
    expect(await detectAgent({ executable: "demo" })).toEqual({ installed: true, path });
  });

  it("ignores relative directories on PATH", async () => {
    install("demo", "echo 1.0.0");
    vi.stubEnv("PATH", ".");
    expect(await detectAgent({ executable: "demo" })).toEqual({ installed: false });
  });
});
