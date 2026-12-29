import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  connectProject,
  initProject,
  logIn,
  openProject,
  startSyncWorker,
  type AgentMeshClient,
} from "@agentmesh-dev/sdk";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createRepository } from "../../../tests/support.js";
import { createNetwork, type Network } from "./network.js";
import { Client, describeWithPostgres, UNKNOWN_ID, useServer } from "./support.js";

interface Person {
  user: Client;
  network: Network;
  root: string;
  mesh: AgentMeshClient;
}

describeWithPostgres("synchronization", () => {
  const server = useServer();
  const networks: Network[] = [];
  const open: AgentMeshClient[] = [];
  let home: string;
  let port: number;
  let owner: Client;
  let organizationId: string;
  let remoteId: string;
  let ann: Person;
  let ben: Person;
  let count = 0;

  const connect = async (user: Client, options: object, root = createRepository()) => {
    const network = await createNetwork(port);
    networks.push(network);
    await logIn(network.url, user.token);
    await initProject({ directory: root, name: `p${String(count)}` }).then(
      (client) => client.close(),
      () => undefined, // It exists already.
    );
    const { client } = await connectProject({ directory: root, server: network.url, ...options });
    open.push(client);
    return { user, network, root, mesh: client };
  };

  beforeAll(async () => {
    home = mkdtempSync(path.join(tmpdir(), "agentmesh-home-"));
    vi.stubEnv("AGENTMESH_HOME", home);
    await server.app.listen({ host: "127.0.0.1", port: 0 });
    ({ port } = server.app.server.address() as AddressInfo);
    owner = await server.addUser("Olga");
    ({ id: organizationId } = await owner.ok("POST", "/organizations", { name: "Acme" }));
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  beforeEach(async () => {
    count += 1;
    ({ id: remoteId } = await owner.ok("POST", "/projects", {
      organizationId,
      name: `project-${String(count)}`,
      defaultBranch: "main",
    }));
    const project = { id: remoteId, role: "contributor" };
    ann = await connect(await server.join(owner, "Ann", organizationId, project), {
      project: remoteId,
    });
    ben = await connect(await server.join(owner, "Ben", organizationId, project), {
      project: remoteId,
    });
  });
  afterEach(async () => {
    await Promise.all(open.splice(0).map((client) => client.close()));
    await Promise.all(networks.splice(0).map((network) => network.close()));
  });

  const addTask = ({ mesh }: Person, title = "Task") =>
    mesh.tasks.create({ projectId: mesh.project.id, title });
  const addAgent = ({ mesh }: Person, name: string) =>
    mesh.agents.register({ projectId: mesh.project.id, name, provider: "test" });
  const titles = async ({ mesh }: Person) =>
    (await mesh.tasks.list(mesh.project.id)).map(({ title }) => title).sort();
  /** What a person's copy says, in a form that can be compared between machines. */
  const copy = async ({ mesh }: Person) => {
    const { id } = mesh.project;
    const strip = (items: { projectId: string }[]) =>
      items.map((item) => ({ ...item, projectId: "" }));
    return {
      tasks: strip(await mesh.tasks.list(id)),
      agents: strip(await mesh.agents.list(id)),
      claims: strip(await mesh.workflow.listClaims(id)),
      dependencies: await mesh.tasks.listDependencies(id),
    };
  };

  it("shares tasks, dependencies and agents between machines", async () => {
    const first = await addTask(ann, "First");
    const second = await addTask(ann, "Second");
    await ann.mesh.tasks.addDependency(second.id, first.id);
    await ann.mesh.workflow.markReady(first.id);
    await addAgent(ann, "ada");
    await ben.mesh.sync.run();

    expect(await titles(ben)).toEqual(["First", "Second"]);
    expect(await copy(ben)).toEqual(await copy(ann));
    const plan = await ben.mesh.workflow.plan(ben.mesh.project.id);
    expect(plan.map(({ waitingFor }) => waitingFor.length)).toEqual([0, 1]);
    // Everything in a copy belongs to that machine's own project.
    const [task] = await ben.mesh.tasks.list(ben.mesh.project.id);
    expect(task?.projectId).toBe(ben.mesh.project.id);
  });

  it("keeps working offline, and sends everything once after reconnecting", async () => {
    const agent = await addAgent(ann, "ada");
    const { id } = await addTask(ann, "Claimed before");
    await ann.mesh.workflow.markReady(id);
    await ann.mesh.workflow.claim(id, agent.id);

    ann.network.condition = "offline";
    await ann.mesh.workflow.start(id, agent.id);
    await addTask(ann, "Found while offline");
    await ann.mesh.workflow.submit(id, agent.id);
    await expect(ann.mesh.sync.run()).rejects.toMatchObject({ code: "SERVER_UNREACHABLE" });
    const status = await ann.mesh.sync.status();
    expect(status).toMatchObject({ pending: 3, rejected: [] });
    expect(status.lastError).toContain("could not be reached");

    ann.network.condition = "good";
    const report = await ann.mesh.sync.run();
    expect(report).toMatchObject({ acknowledged: 3, rejected: [], upToDate: true });
    // Its own changes do not come back as news.
    expect(report.received).toBe(0);
    await ben.mesh.sync.run();
    expect(await copy(ben)).toEqual(await copy(ann));
    expect((await ben.mesh.tasks.get(id)).status).toBe("review");
  });

  it("does not apply a change twice when an answer is lost", async () => {
    ann.network.condition = "lose-answers";
    await addTask(ann, "Once");
    await expect(ann.mesh.sync.run()).rejects.toMatchObject({ code: "SERVER_UNREACHABLE" });
    expect(ann.network.delivered.filter((path) => path.endsWith("/push")).length).toBeGreaterThan(
      1,
    );
    expect((await ann.mesh.sync.status()).pending).toBe(1);

    ann.network.condition = "good";
    expect(await ann.mesh.sync.run()).toMatchObject({ acknowledged: 1, rejected: [] });
    const events = await owner.ok("GET", `/projects/${remoteId}/events`);
    expect(events.events.filter(({ event }) => event.type === "task.created")).toHaveLength(1);
    expect(await titles(ann)).toEqual(["Once"]);
  });

  it("never grants a claim offline, and only one of two when online", async () => {
    const ada = await addAgent(ann, "ada");
    const bob = await addAgent(ben, "bob");
    const { id } = await addTask(ann);
    await ann.mesh.workflow.markReady(id);
    await ann.mesh.sync.run();
    await ben.mesh.sync.run();

    ann.network.condition = "offline";
    await expect(ann.mesh.workflow.claim(id, ada.id)).rejects.toMatchObject({
      code: "SERVER_UNREACHABLE",
    });
    expect((await ann.mesh.tasks.get(id)).status).toBe("ready");
    expect(await ann.mesh.workflow.listClaims(ann.mesh.project.id)).toEqual([]);

    ann.network.condition = "good";
    const claims = await Promise.allSettled([
      ann.mesh.workflow.claim(id, ada.id),
      ben.mesh.workflow.claim(id, bob.id),
    ]);
    expect(claims.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    await ann.mesh.sync.run();
    await ben.mesh.sync.run();
    expect(await copy(ann)).toEqual(await copy(ben));
    expect(await ann.mesh.workflow.listClaims(ann.mesh.project.id)).toHaveLength(1);
  });

  it("does not claim twice when the answer to a claim is lost", async () => {
    const ada = await addAgent(ann, "ada");
    const { id } = await addTask(ann);
    await ann.mesh.workflow.markReady(id);
    await ann.mesh.sync.run();
    ann.network.beforeAnswer = {
      path: "/claim",
      run: () => {
        ann.network.condition = "lose-answers";
        setTimeout(() => (ann.network.condition = "good"), 50);
        return Promise.resolve();
      },
    };
    const { assignment } = await ann.mesh.workflow.claim(id, ada.id);
    expect(assignment.agentId).toBe(ada.id);
    expect(ann.network.delivered.filter((path) => path.endsWith("/claim"))).toHaveLength(2);
  });

  it("rejects an edit that would undo someone else's, and keeps it for the person", async () => {
    const { id } = await addTask(ann, "Original");
    await ann.mesh.sync.run();
    await ben.mesh.sync.run();
    await ben.mesh.tasks.update(id, { title: "Ben's title" });
    await ben.mesh.sync.run();
    await ann.mesh.tasks.update(id, { title: "Ann's title" });

    const { rejected } = await ann.mesh.sync.run();
    expect(rejected).toHaveLength(1);
    expect((await ann.mesh.tasks.get(id)).title).toBe("Ben's title");
    const status = await ann.mesh.sync.status();
    expect(status.rejected).toMatchObject([
      {
        lastError: expect.stringContaining("REVISION_CONFLICT") as string,
        event: { payload: { changes: { title: "Ann's title" } } },
      },
    ]);
    expect(await ann.mesh.sync.dismissRejected()).toBe(1);
    expect((await ann.mesh.sync.status()).rejected).toEqual([]);
    // The copies agree, so the next edit works.
    await ann.mesh.tasks.update(id, { title: "Both" });
    expect((await ann.mesh.sync.run()).rejected).toEqual([]);
  });

  it("recovers completely if the connection fails right after a rejection", async () => {
    const { id } = await addTask(ann, "Original");
    await ann.mesh.sync.run();
    await owner.ok("PATCH", `/tasks/${id}`, { title: "Server" });
    await ann.mesh.tasks.update(id, { title: "Local" });
    await ann.mesh.sync.push();
    ann.network.condition = "offline";
    await expect(ann.mesh.sync.run()).rejects.toMatchObject({ code: "SERVER_UNREACHABLE" });
    ann.network.condition = "good";
    await ann.mesh.sync.run();
    await ben.mesh.sync.run();
    expect(await copy(ann)).toEqual(await copy(ben));
  });

  it("does not let an expired claim overrule a new one", async () => {
    const ada = await addAgent(ann, "ada");
    const bob = await addAgent(ben, "bob");
    const { id } = await addTask(ann);
    await ann.mesh.workflow.markReady(id);
    await ann.mesh.workflow.claim(id, ada.id);
    ann.network.condition = "offline";
    await ann.mesh.workflow.start(id, ada.id);
    await ann.mesh.workflow.submit(id, ada.id);

    await server.database.pool.query("UPDATE assignments SET expires_at = '2020-01-01'");
    await ben.mesh.workflow.recoverExpiredClaims(ben.mesh.project.id);
    await ben.mesh.workflow.claim(id, bob.id);

    ann.network.condition = "good";
    expect((await ann.mesh.sync.run()).rejected).toHaveLength(2);
    expect(await ann.mesh.tasks.get(id)).toMatchObject({
      status: "claimed",
      assignedAgentId: bob.id,
    });
  });

  it("does not undo a change made while an answer was on its way", async () => {
    const { id } = await addTask(ann, "Before");
    await ann.mesh.sync.run();
    await addTask(ben, "News");
    await ben.mesh.sync.run();
    ann.network.beforeAnswer = {
      path: "/sync/pull",
      run: async () => {
        await ann.mesh.tasks.update(id, { title: "Meanwhile" });
      },
    };
    expect(await ann.mesh.sync.run()).toMatchObject({ rejected: [], upToDate: true });
    expect(await titles(ann)).toEqual(["Meanwhile", "News"]);
    await ben.mesh.sync.run();
    expect(await titles(ben)).toEqual(["Meanwhile", "News"]);
  });

  it("follows a long history in pages, also from two processes at once", async () => {
    for (let index = 0; index < 260; index += 1) {
      const { id } = await addTask(ann, `Task ${String(index).padStart(3, "0")}`);
      await ann.mesh.workflow.markReady(id);
    }
    expect((await ann.mesh.sync.run()).acknowledged).toBe(520);
    const other = await openProject({ directory: ben.root });
    open.push(other);
    await Promise.all([ben.mesh.sync.run(), other.sync.run()]);
    expect(await copy(ben)).toEqual(await copy(ann));
    const events = await ben.mesh.events.list(ben.mesh.project.id, { limit: 1_000 });
    expect(new Set(events.map(({ event }) => event.id)).size).toBe(events.length);
    expect(events.filter(({ event }) => event.type === "task.created")).toHaveLength(260);
  });

  it("removes deleted tasks, but never a workspace", async () => {
    const plain = await addTask(ann, "Plain");
    const used = await addTask(ann, "Used");
    await ann.mesh.sync.run();
    await ben.mesh.sync.run();
    const workspace = await ben.mesh.workspaces.create({
      projectId: ben.mesh.project.id,
      name: "used",
      taskId: used.id,
    });
    await expect(ben.mesh.tasks.delete(used.id)).rejects.toMatchObject({ code: "IN_USE" });
    await owner.ok("DELETE", `/tasks/${plain.id}`);
    await owner.ok("DELETE", `/tasks/${used.id}`);
    await ben.mesh.sync.run();
    expect(await ben.mesh.tasks.list(ben.mesh.project.id)).toMatchObject([
      { id: used.id, status: "cancelled" },
    ]);
    expect((await ben.mesh.workspaces.inspect(workspace.id)).worktree).toBeDefined();
  });

  it("does not let anyone hide a change behind an event that others already have", async () => {
    const { id } = await addTask(ann, "Before");
    await ann.mesh.sync.run();
    await ben.mesh.sync.run();
    const [known] = await ben.mesh.events.list(ben.mesh.project.id);
    const change = (eventId: string | undefined) => ({
      projectId: remoteId,
      operations: [
        {
          key: randomUUID(),
          event: {
            ...known?.event,
            id: eventId,
            projectId: remoteId,
            type: "task.updated",
            payload: { taskId: id, revision: 2, changes: { title: "After" } },
          },
        },
      ],
    });
    const { events } = await ann.user.ok("GET", `/projects/${remoteId}/events`);
    const shared = events.map(({ event }) => event as unknown as { id: string });
    expect(await ben.user.ok("POST", "/sync/push", change(shared[0]?.id))).toMatchObject({
      results: [{ status: "rejected", code: "ALREADY_EXISTS" }],
    });

    // Even a server that allows it cannot make a machine skip an event that it did not send.
    const [local] = await ann.mesh.events.list(ann.mesh.project.id);
    await ben.user.ok("POST", "/sync/push", change(local?.event.id));
    expect(await ann.mesh.sync.run()).toMatchObject({ received: 1 });
    const types = (await ann.mesh.events.list(ann.mesh.project.id)).map(({ event }) => event.type);
    expect(types).toContain("task.updated");
  });

  it("does not let a server write this machine's own history, or never finish", async () => {
    await addTask(ann, "Task");
    await ann.mesh.sync.run();
    ben.network.rewrite = (url, body) => {
      if (!url.includes("/sync/pull")) return body;
      const page = JSON.parse(body) as { events: { event: object }[] };
      const [first] = page.events;
      if (!first) return body;
      const forged = {
        id: UNKNOWN_ID,
        type: "integration.approved",
        payload: { integrationId: UNKNOWN_ID, revision: 2, approvedBy: "Ben" },
      };
      page.events = [
        ...page.events.map((item) => ({ ...item, event: { ...item.event, origin: "local" } })),
        { ...first, event: { ...first.event, ...forged, origin: "local" } },
      ];
      return JSON.stringify(page);
    };
    await ben.mesh.sync.run();
    const history = (await ben.mesh.events.list(ben.mesh.project.id)).map(({ event }) => event);
    expect(history.some(({ type }) => type === "integration.approved")).toBe(false);
    expect(history.find(({ type }) => type === "task.created")?.origin).toBe("remote");

    ben.network.rewrite = (url, body) =>
      url.includes("/sync/pull") ? JSON.stringify({ ...JSON.parse(body), hasMore: true }) : body;
    await expect(ben.mesh.sync.run()).rejects.toMatchObject({ code: "RESPONSE_INVALID" });
  });

  it("rejects text that PostgreSQL cannot store, instead of waiting for ever", async () => {
    const { id } = await addTask(ann, "Fine");
    await ann.mesh.sync.run();
    const [created] = (await ann.mesh.events.list(ann.mesh.project.id)).slice(-1);
    const operation = (title: string) => ({
      key: randomUUID(),
      event: {
        ...created?.event,
        id: randomUUID(),
        projectId: remoteId,
        type: "task.updated",
        payload: { taskId: id, revision: 2, changes: { title } },
      },
    });
    const answer = await ann.user.ok("POST", "/sync/push", {
      projectId: remoteId,
      operations: [operation("half \ud83d"), operation("whole")],
    });
    expect(answer).toMatchObject({
      results: [{ status: "rejected", code: "VALIDATION_FAILED" }, { status: "acknowledged" }],
    });
    await expect(addTask(ann, "half \ud83d")).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("imports many dependencies without stopping the server for everyone else", async () => {
    const { id: projectId } = await owner.ok("POST", "/projects", {
      organizationId,
      name: "large",
      defaultBranch: "main",
    });
    const now = new Date().toISOString();
    const tasks = Array.from({ length: 200 }, (_, index) => ({
      ...{ id: randomUUID(), title: `Task ${String(index)}`, status: "backlog", priority: 0 },
      ...{ revision: 1, createdAt: now, updatedAt: now },
    }));
    const dependencies = tasks.flatMap((task, index) =>
      tasks.slice(index + 1).map((other) => ({
        ...{ id: randomUUID(), type: "blocks" },
        ...{ taskId: task.id, dependsOnTaskId: other.id },
      })),
    );
    // The last one closes a cycle, so that nothing is stored and only the check is measured.
    const last = { ...dependencies[0], id: randomUUID() };
    const cycle = { ...last, taskId: tasks.at(-1)?.id, dependsOnTaskId: tasks[0]?.id };
    const body = { agents: [], tasks, dependencies: [...dependencies, cycle] };
    const started = performance.now();
    const refused = await owner.send("POST", `/projects/${projectId}/import`, body);
    expect(refused.body.error.code).toBe("DEPENDENCY_CYCLE");
    expect(performance.now() - started).toBeLessThan(5_000);

    const [task] = tasks;
    const tooLarge = { agents: [], tasks: [{ ...task, revision: 2 ** 40 }], dependencies: [] };
    const invalid = await owner.send("POST", `/projects/${projectId}/import`, tooLarge);
    expect(invalid.status).toBe(400);
  });

  it("keeps unsent changes when access is lost", async () => {
    await owner.ok("DELETE", `/projects/${remoteId}/members/${ann.user.id}`);
    await addTask(ann, "Unsent");
    await expect(ann.mesh.sync.run()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await ann.mesh.sync.status()).toMatchObject({ pending: 1, rejected: [] });
    expect(await titles(ann)).toEqual(["Unsent"]);
  });

  it("applies agent ownership and refuses changes that need the server's decision", async () => {
    const ada = await addAgent(ann, "ada");
    const { id } = await addTask(ann);
    await ann.mesh.workflow.markReady(id);
    await ann.mesh.workflow.claim(id, ada.id);
    await ben.mesh.sync.run();
    // Ben's copy lets him try, but the server knows whose agent it is.
    await ben.mesh.workflow.start(id, ada.id);
    const { rejected } = await ben.mesh.sync.run();
    expect(rejected[0]?.lastError).toContain("FORBIDDEN");
    expect((await ben.mesh.tasks.get(id)).status).toBe("claimed");

    const [created] = (await ann.mesh.events.list(ann.mesh.project.id)).filter(
      ({ event }) => event.type === "task.claimed",
    );
    const forged = await ann.user.ok("POST", "/sync/push", {
      projectId: remoteId,
      operations: [
        { key: UNKNOWN_ID, event: { ...created?.event, id: UNKNOWN_ID, projectId: remoteId } },
      ],
    });
    expect(forged).toMatchObject({ results: [{ status: "rejected", code: "VALIDATION_FAILED" }] });
  });

  it("uploads an existing project, and lets a clone connect from its configuration", async () => {
    const root = createRepository();
    const local = await initProject({ directory: root, name: `existing-${String(count)}` });
    const { id: projectId } = local.project;
    const agent = await local.agents.register({ projectId, name: "ada", provider: "test" });
    const done = await local.tasks.create({ projectId, title: "Done" });
    const next = await local.tasks.create({ projectId, title: "Next" });
    await local.tasks.addDependency(next.id, done.id);
    await local.workflow.markReady(done.id);
    await local.workflow.claim(done.id, agent.id);
    const options = { createIn: { organizationId } };
    await expect(connect(owner, options, root)).rejects.toMatchObject({ code: "IN_USE" });
    await local.workflow.start(done.id, agent.id);
    await local.workflow.submit(done.id, agent.id);
    await local.workflow.complete(done.id);
    await local.close();

    const declined = { ...options, beforeUpload: () => Promise.reject(new Error("No")) };
    await expect(connect(owner, declined, root)).rejects.toThrow("No");
    const uploaded = await connect(owner, options, root);
    expect(await uploaded.mesh.tasks.get(done.id)).toMatchObject({ status: "completed" });
    await uploaded.mesh.workflow.markReady(next.id);
    expect((await uploaded.mesh.sync.run()).rejected).toEqual([]);

    const config = JSON.parse(readFileSync(uploaded.mesh.configPath, "utf8")) as {
      sync: { projectId: string };
    };
    expect(JSON.stringify(config)).not.toContain("amt_");
    // Two projects with work are not mixed.
    const other = createRepository();
    const separate = await initProject({ directory: other, name: "other" });
    await separate.tasks.create({ projectId: separate.project.id, title: "Mine" });
    await separate.close();
    await expect(connect(owner, { project: config.sync.projectId }, other)).rejects.toMatchObject({
      code: "IN_USE",
    });
    const untouched = await openProject({ directory: other });
    open.push(untouched);
    expect(untouched.project.mode).toBe("local");
  });

  it("synchronizes in the background, and recovers after an interruption", async () => {
    const onError = vi.fn<(error: Error) => void>();
    const onRejected = vi.fn();
    const worker = startSyncWorker({
      sync: ann.mesh.sync,
      intervalMs: 60_000,
      onError,
      onRejected,
      retryBaseMs: 50,
    });
    const arrived = (title: string) =>
      vi.waitFor(
        async () => {
          await ben.mesh.sync.run();
          expect(await titles(ben)).toContain(title);
        },
        { timeout: 20_000, interval: 100 },
      );
    try {
      await addTask(ann, "Online");
      worker.wake();
      await arrived("Online");

      ann.network.condition = "offline";
      await addTask(ann, "Offline");
      worker.wake();
      await vi.waitFor(
        () => {
          expect(onError).toHaveBeenCalled();
        },
        { timeout: 20_000 },
      );
      ann.network.condition = "good";
      await arrived("Offline");
      // Reported once, not for every attempt.
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onRejected).not.toHaveBeenCalled();
    } finally {
      await worker.stop();
    }
  });
});
