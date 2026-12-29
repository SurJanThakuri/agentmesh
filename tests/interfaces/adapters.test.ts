import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, Task, Workspace } from "@agentmesh-dev/sdk";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { describe, expect, it, onTestFinished } from "vitest";
import { git, write } from "../support.js";
import { runProcess, setupCli } from "./support.js";

interface Prepared {
  adapter: string;
  files: { path: string; content: string }[];
  directory: string;
  command: string;
  args: string[];
}

async function setup(adapter = "claude-code") {
  const cli = await setupCli();
  const agent = await cli.json<Agent>(
    ...["agent", "register", "ada", "--provider", "test", "--adapter", adapter],
  );
  const task = await cli.json<Task>(
    ...["task", "create", "Add login", "--ready", "--description", "Use the existing form."],
  );
  const workspace = await cli.json<Workspace>(
    ...["workspace", "create", "login", "--task", task.id, "--agent", "ada"],
  );
  // The generated files start the running program again, so this must be the real one.
  const prepare = async (...args: string[]) => {
    const { stdout } = await runProcess(cli.root, "agent", "prepare", "login", "--json", ...args);
    return JSON.parse(stdout) as Prepared;
  };
  return { ...cli, agent, task, workspace, prepare };
}

/** Starts the server as an agent would, and asks for the brief. */
async function readBrief(command: string, args: string[], cwd: string, taskId: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command, args, cwd }));
  onTestFinished(() => client.close());
  const { content } = await client.callTool({ name: "get_brief", arguments: { taskId } });
  const [part] = content;
  const { brief } = JSON.parse(part?.type === "text" ? part.text : "{}") as { brief: string };
  await client.close();
  return brief;
}

describe("preparing an agent", () => {
  it("gives Claude Code a working server, and changes nothing in the repository", async () => {
    const { root, workspace, task, prepare } = await setup();
    const { files, directory, command, args } = await prepare();
    expect([directory, command]).toEqual([workspace.path, "claude"]);
    const path = args.at(-1) ?? "";
    expect(files.map((file) => file.path)).toEqual([path]);
    const config = JSON.parse(readFileSync(path, "utf8")) as {
      mcpServers: { agentmesh: { command: string; args: string[] } };
    };
    const server = config.mcpServers.agentmesh;
    const brief = await readBrief(server.command, server.args, root, task.id);
    expect(brief).toContain("Use the existing form.");
    expect(brief).toContain(`Work only in: ${workspace.path}`);
    expect(git(workspace.path, "status", "--porcelain", "--ignored")).toBe("");
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe(
      "?? .agentmesh/.gitignore\n?? .agentmesh/config.json",
    );
  });

  it("gives OpenCode one configuration that finds the agent from the workspace", async () => {
    const { root, workspace, task, prepare, json } = await setup("opencode");
    const { files, args } = await prepare();
    expect(args[0]).toBe("--prompt");
    const text = files[0]?.content ?? "";
    const config = JSON.parse(text.slice(text.indexOf("\n"))) as {
      mcp: { servers: { agentmesh: { command: [string, ...string[]] } } };
    };
    const [command, ...serverArgs] = config.mcp.servers.agentmesh.command;
    expect(serverArgs).not.toContain("--agent");
    const brief = await readBrief(command, serverArgs, workspace.path, task.id);
    expect(brief).toContain("You are the agent ada");

    const outside = runProcess(root, "mcp", "start");
    await expect(outside).rejects.toMatchObject({ code: 2 });
    await json("workspace", "remove", "login");
    expect(existsSync(files[0]?.path ?? "")).toBe(true);
  });

  it("does not replace a file that it did not generate", async () => {
    const { workspace, prepare } = await setup("opencode");
    const file = join(workspace.path, "..", ".opencode");
    write(file, "opencode.jsonc", "{}");
    await expect(prepare()).rejects.toMatchObject({ code: 4 });
    expect(readFileSync(join(file, "opencode.jsonc"), "utf8")).toBe("{}");
  });

  it("needs a known adapter, a task and an agent", async () => {
    const { json, failure } = await setupCli();
    await json("agent", "register", "ada", "--provider", "test");
    const { id } = await json<Task>("task", "create", "Task", "--ready");
    await json("workspace", "create", "plain", "--agent", "ada");
    expect(await failure("agent", "prepare", "plain")).toEqual([2, "VALIDATION_FAILED"]);
    await json("workspace", "create", "full", "--agent", "ada", "--task", id);
    expect(await failure("agent", "prepare", "full")).toEqual([2, "VALIDATION_FAILED"]);
    expect(await failure("agent", "prepare", "full", "--adapter", "x")).toEqual([2, "USAGE"]);
    expect((await json<Prepared>("agent", "prepare", "full", "--adapter", "codex")).files).toEqual(
      [],
    );
    await json("agent", "register", "bob", "--provider", "test");
    await json("task", "claim", id, "--agent", "bob");
    expect(await failure("agent", "prepare", "full", "--adapter", "codex")).toEqual([
      4,
      "NOT_ASSIGNED",
    ]);
  });

  it("tells any other agent which commands to run, and they work", async () => {
    const { text, task, workspace, execute } = await setup();
    const { stdout } = await text("task", "brief", task.id, "--agent", "ada");
    const commands = [...stdout.matchAll(/`agentmesh ([^`<]+)`/g)].map(([, command]) => command);
    expect(commands).toHaveLength(5);
    for (const command of commands) {
      const { code, stderr } = await execute(workspace.path, (command ?? "").split(" "));
      expect([command, code, stderr]).toEqual([command, 0, ""]);
    }
    expect((await text("task", "show", task.id)).stdout).toMatch(/Status: +review/);
  });
});
