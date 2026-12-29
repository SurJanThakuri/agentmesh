import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client as McpClient, InMemoryTransport } from "@modelcontextprotocol/client";
import { createAgentServer } from "@agentmesh-dev/mcp";
import { openProject } from "@agentmesh-dev/sdk";
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { setupCli } from "../../../tests/interfaces/support.js";
import { createNetwork, type Network } from "./network.js";
import { describeWithPostgres, useServer, type Client } from "./support.js";

describeWithPostgres("commands and agents in a shared project", () => {
  const server = useServer();
  let home: string;
  let port: number;
  let owner: Client;
  let network: Network;
  let count = 0;

  beforeAll(async () => {
    home = mkdtempSync(path.join(tmpdir(), "agentmesh-home-"));
    vi.stubEnv("AGENTMESH_HOME", home);
    await server.app.listen({ host: "127.0.0.1", port: 0 });
    ({ port } = server.app.server.address() as AddressInfo);
    owner = await server.addUser("Olga");
    await owner.ok("POST", "/organizations", { name: "Acme" });
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  beforeEach(async () => {
    network = await createNetwork(port);
    onTestFinished(() => network.close());
  });

  const setupShared = async () => {
    count += 1;
    const cli = await setupCli();
    await cli.json("agent", "register", "ada", "--provider", "test");
    cli.setSecret(`${owner.token}\n`);
    await cli.json("login", network.url);
    // Every repository is called "demo", so each gets its own organization.
    const { id } = await owner.ok("POST", "/organizations", { name: `Org ${String(count)}` });
    const connect = ["sync", "connect", network.url, "--create", "--organization", id];
    return { cli, connect };
  };

  it("logs in, asks before uploading, connects and reports what happens", async () => {
    const cli = await setupCli();
    expect(await cli.failure("login", "http://example.com")).toEqual([2, "SERVER_ADDRESS_INVALID"]);
    cli.setSecret(`amt_${"x".repeat(43)}`);
    expect(await cli.failure("login", network.url)).toEqual([5, "UNAUTHENTICATED"]);
    expect(await cli.failure("sync")).toEqual([4, "NOT_SHARED"]);

    const shared = await setupShared();
    expect(await shared.cli.failure(...shared.connect)).toEqual([4, "CONFIRMATION_REQUIRED"]);
    const { stdout, code } = await shared.cli.text(...shared.connect, "--yes");
    expect([code, stdout]).toEqual([0, expect.stringContaining("Connected to demo")]);
    expect((await shared.cli.text("status")).stdout).toContain(network.url);
    expect(await shared.cli.failure(...shared.connect, "--yes")).toEqual([4, "ALREADY_CONNECTED"]);
  });

  it("sends changes at once, says when it cannot, and reports rejections", async () => {
    const { cli, connect } = await setupShared();
    await cli.json(...connect, "--yes");
    const task = await cli.json("task", "create", "Shared");
    expect((await owner.ok("GET", `/tasks/${task.id}`)).title).toBe("Shared");

    network.condition = "offline";
    const offline = await cli.text("task", "create", "Offline");
    expect(offline.code).toBe(0);
    expect(offline.stderr).toContain("Saved here, but not sent to the server yet");
    expect(await cli.failure("task", "claim", task.id, "--agent", "ada")).toEqual([
      5,
      "SERVER_UNREACHABLE",
    ]);
    expect((await cli.text("sync", "status")).stdout).toMatch(/Waiting to be sent:\s+1/);
    expect((await cli.text("doctor")).stdout).toContain("waiting to be sent");

    network.condition = "good";
    await owner.ok("PATCH", `/tasks/${task.id}`, { title: "Elsewhere" });
    const rejected = await cli.text("task", "update", task.id, "--title", "Mine");
    expect(rejected.code).toBe(4);
    expect(rejected.stderr).toContain("REVISION_CONFLICT");
    expect((await cli.text("sync", "status")).stdout).toContain("task.updated");
    expect((await cli.json<{ title: string }>("task", "show", task.id)).title).toBeDefined();
    await cli.json("sync", "dismiss");
    expect((await cli.text("sync", "status")).stdout).toMatch(/Rejected:\s+0/);
  });

  it("lets an agent finish claimed work while the server is unreachable", async () => {
    const { cli, connect } = await setupShared();
    await cli.json(...connect, "--yes");
    const { id } = await cli.json("task", "create", "Work");
    await cli.json("task", "ready", id);

    const mesh = await openProject({ directory: cli.root });
    const [agent] = await mesh.agents.list(mesh.project.id);
    if (!agent) throw new Error("No agent");
    await mesh.agents.update(agent.id, {
      capabilities: ["task:read", "task:claim", "task:update"],
    });
    const onError = vi.fn();
    const onChange = vi.fn();
    const mcp = createAgentServer({
      client: mesh,
      agent: await mesh.agents.get(agent.id),
      onError,
      onChange,
    });
    const [near, far] = InMemoryTransport.createLinkedPair();
    const caller = new McpClient({ name: "test", version: "1" });
    await Promise.all([mcp.connect(far), caller.connect(near)]);
    const call = async (name: string, args = {}) => {
      const { isError, content } = await caller.callTool({ name, arguments: args });
      return { isError: isError ?? false, text: JSON.stringify(content) };
    };

    try {
      expect((await call("claim_task", { taskId: id })).isError).toBe(false);
      network.condition = "offline";
      expect((await call("start_task", { taskId: id })).isError).toBe(false);
      expect((await call("submit_task", { taskId: id })).isError).toBe(false);
      expect((await call("heartbeat")).text).toContain("SERVER_UNREACHABLE");
      expect(onChange).toHaveBeenCalledTimes(3);
      expect(onError).not.toHaveBeenCalled();
      network.condition = "good";
      expect((await mesh.sync.run()).rejected).toEqual([]);
      expect((await owner.ok("GET", `/tasks/${id}`)).status).toBe("review");
    } finally {
      await caller.close();
      await mesh.close();
    }
  });
});
