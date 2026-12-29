import { setTimeout } from "node:timers/promises";
import { eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { assignments } from "../src/database/schema.js";
import { Client, describeWithPostgres, useServer } from "./support.js";

describeWithPostgres("shared tasks", () => {
  const server = useServer();
  let owner: Client;
  let ann: Client;
  let ben: Client;
  let projectId: string;
  let names = 0;

  beforeAll(async () => {
    owner = await server.addUser("Olga");
    const { id: organizationId } = await owner.ok("POST", "/organizations", { name: "Acme" });
    ({ id: projectId } = await owner.ok("POST", "/projects", {
      organizationId,
      name: "app",
      defaultBranch: "main",
    }));
    const project = { id: projectId, role: "contributor" };
    ann = await server.join(owner, "Ann", organizationId, project);
    ben = await server.join(owner, "Ben", organizationId, project);
  });

  const addAgent = async (user: Client) => {
    names += 1;
    const { id } = await user.ok("POST", `/projects/${projectId}/agents`, {
      name: `agent-${String(names)}`,
      provider: "test",
      capabilities: [],
    });
    return id;
  };
  const addTask = (fields: object = {}) =>
    ann.ok("POST", `/projects/${projectId}/tasks`, { title: "Task", ...fields });
  const addReadyTask = async () => {
    const { id } = await addTask();
    await ann.ok("POST", `/tasks/${id}/ready`);
    return id;
  };

  it("grants a claim to exactly one of many agents", async () => {
    const agents = [];
    for (let index = 0; index < 12; index += 1) {
      const user = index % 2 === 0 ? ann : ben;
      agents.push({ user, agentId: await addAgent(user) });
    }
    for (let round = 0; round < 5; round += 1) {
      const taskId = await addReadyTask();
      const answers = await Promise.all(
        agents.map(({ user, agentId }) => user.send("POST", `/tasks/${taskId}/claim`, { agentId })),
      );
      expect(answers.filter(({ status }) => status === 200)).toHaveLength(1);
      expect(answers.filter(({ status }) => status === 409)).toHaveLength(11);
      const rows = await server.database.read((tx) =>
        tx.select().from(assignments).where(eq(assignments.taskId, taskId)),
      );
      expect(rows).toHaveLength(1);
    }
  });

  it("moves a task from creation to completion", async () => {
    const agentId = await addAgent(ann);
    const taskId = await addReadyTask();
    const act = (action: string) => ann.ok("POST", `/tasks/${taskId}/${action}`, { agentId });
    expect((await act("claim")).task.status).toBe("claimed");
    expect((await act("start")).status).toBe("in_progress");
    expect((await act("heartbeat")).revision).toBeGreaterThan(1);
    expect((await act("submit")).status).toBe("review");
    const returned = await owner.ok("POST", `/tasks/${taskId}/request-changes`, { reason: "More" });
    expect(returned.status).toBe("in_progress");
    await act("submit");
    expect((await owner.ok("POST", `/tasks/${taskId}/complete`)).status).toBe("completed");
  });

  it("lets only an agent's own user act as it", async () => {
    const agentId = await addAgent(ann);
    const taskId = await addReadyTask();
    expect((await ben.send("POST", `/tasks/${taskId}/claim`, { agentId })).status).toBe(403);
    // Not even the owner of the organization.
    expect((await owner.send("POST", `/tasks/${taskId}/claim`, { agentId })).status).toBe(403);
    await ann.ok("POST", `/tasks/${taskId}/claim`, { agentId });
    for (const action of ["start", "submit", "release", "heartbeat"]) {
      const { status } = await ben.send("POST", `/tasks/${taskId}/${action}`, { agentId });
      expect([action, status]).toEqual([action, 403]);
    }
    expect((await ben.send("POST", `/agents/${agentId}/heartbeat`)).status).toBe(403);
    expect((await ben.send("PATCH", `/agents/${agentId}`, { name: "mine" })).status).toBe(403);

    await ann.ok("POST", `/tasks/${taskId}/start`, { agentId });
    const reason = { reason: "Stuck" };
    expect((await ben.send("POST", `/tasks/${taskId}/block`, reason)).status).toBe(403);
    expect((await owner.ok("POST", `/tasks/${taskId}/block`, reason)).status).toBe("blocked");
  });

  it("respects dependencies and rejects cycles", async () => {
    const first = await addTask({ title: "First" });
    const second = await addTask({ title: "Second", dependsOn: [first.id] });
    expect((await ann.ok("GET", `/tasks/${second.id}`)).dependsOn).toEqual([first.id]);
    const early = await ann.send("POST", `/tasks/${second.id}/ready`);
    expect([early.status, early.body.error.code]).toEqual([409, "NOT_READY"]);
    const cycle = await ann.send("PUT", `/tasks/${first.id}/dependencies/${second.id}`);
    expect([cycle.status, cycle.body.error.code]).toEqual([400, "DEPENDENCY_CYCLE"]);

    const { tasks, total } = await ann.ok("GET", `/projects/${projectId}/tasks?limit=500`);
    expect(total).toBe(tasks.length);
    expect(tasks.find(({ id }) => id === second.id)?.waitingFor).toEqual([first.id]);
    await ann.ok("DELETE", `/tasks/${second.id}/dependencies/${first.id}`);
    expect((await ann.ok("POST", `/tasks/${second.id}/ready`)).status).toBe("ready");
  });

  it("detects concurrent edits by revision", async () => {
    const { id, revision } = await addTask();
    const answers = await Promise.all(
      [ann, ben].map((user, index) =>
        user.send("PATCH", `/tasks/${id}`, {
          title: `Edit ${String(index)}`,
          expectedRevision: revision,
        }),
      ),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
  });

  it("rejects invalid input", async () => {
    const path = `/projects/${projectId}/tasks`;
    for (const body of [{}, { title: "" }, { title: "T", surprise: 1 }, { title: "a\u0000b" }]) {
      const { status, body: answer } = await ann.send("POST", path, body);
      expect([body, status, answer.error.code]).toEqual([body, 400, "VALIDATION_FAILED"]);
    }
    expect((await ann.send("GET", "/tasks/nonsense")).status).toBe(400);
    expect((await ann.send("POST", path, { title: "x".repeat(300_000) })).status).toBe(413);
  });

  it("recovers claims that expired", async () => {
    const agentId = await addAgent(ann);
    const taskId = await addReadyTask();
    await ann.ok("POST", `/tasks/${taskId}/claim`, { agentId });
    await server.database.write((tx) =>
      tx
        .update(assignments)
        .set({ expiresAt: "2020-01-01T00:00:00.000Z" })
        .where(eq(assignments.taskId, taskId)),
    );
    const { tasks } = await ben.ok("POST", `/projects/${projectId}/recover-claims`);
    expect(tasks).toMatchObject([{ id: taskId, status: "ready" }]);
  });

  it("shows which agents are present", async () => {
    const agentId = await addAgent(ann);
    const find = async () =>
      (await ben.ok("GET", `/projects/${projectId}/presence`)).agents.find(
        ({ id }) => id === agentId,
      );
    expect(await find()).toMatchObject({ present: false });
    await ann.ok("POST", `/agents/${agentId}/heartbeat`);
    expect(await find()).toMatchObject({ present: true });
  });

  it("applies a repeated request once", async () => {
    const path = `/projects/${projectId}/tasks`;
    const count = async () => (await ann.ok("GET", path)).total;
    const before = await count();
    const key = { "idempotency-key": "create-task-1" };
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => ann.send("POST", path, { title: "Once" }, key)),
    );
    expect(answers.map(({ status }) => status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(answers.map(({ body }) => body.id)).size).toBe(1);
    expect(answers.filter(({ headers }) => headers["idempotency-replayed"])).toHaveLength(4);
    expect(await count()).toBe(before + 1);

    const different = await ann.send("POST", path, { title: "Other" }, key);
    expect([different.status, different.body.error.code]).toEqual([422, "IDEMPOTENCY_KEY_REUSED"]);
    // Keys belong to one user.
    expect((await ben.ok("POST", path, { title: "Once" }, key)).id).not.toBe(answers[0]?.body.id);
  });

  it("does not remember failed requests", async () => {
    const agentId = await addAgent(ann);
    const { id } = await addTask();
    const claim = () =>
      ann.send("POST", `/tasks/${id}/claim`, { agentId }, { "idempotency-key": "claim-later" });
    expect((await claim()).status).toBe(409);
    await ann.ok("POST", `/tasks/${id}/ready`);
    expect((await claim()).status).toBe(200);
  });

  it("does not repeat an answer to someone who lost access", async () => {
    const { organizationId } = await owner.ok("GET", `/projects/${projectId}`);
    const user = await server.join(owner, "Gone", organizationId, {
      id: projectId,
      role: "contributor",
    });
    const send = () =>
      user.send(
        "POST",
        `/projects/${projectId}/tasks`,
        { title: "Private" },
        { "idempotency-key": "private-task" },
      );
    expect((await send()).status).toBe(201);
    await owner.ok("DELETE", `/projects/${projectId}/members/${user.id}`);
    expect((await send()).status).toBe(404);
  });

  it("refuses to remember an answer that contains a secret", async () => {
    const key = { "idempotency-key": "secret-token" };
    expect((await ann.send("POST", "/auth/tokens", { name: "x" }, key)).status).toBe(400);
  });

  it("commits changes to a project one after another, so that no event appears late", async () => {
    // Stands for another request that has written an event but not committed it yet.
    const other = await server.database.pool.connect();
    await other.query("BEGIN");
    await other.query("SELECT 1 FROM projects WHERE id = $1 FOR NO KEY UPDATE", [projectId]);
    let finished = false;
    const request = addTask().then(() => {
      finished = true;
    });
    await setTimeout(500);
    const finishedEarly = finished;
    await other.query("COMMIT");
    other.release();
    await request;
    expect(finishedEarly).toBe(false);
  });

  it("delivers every event once and in order while others write", async () => {
    const path = `/sync/pull?projectId=${projectId}`;
    let cursor = 0;
    const received: number[] = [];
    const pull = async () => {
      const page = await ben.ok("GET", `${path}&cursor=${String(cursor)}&limit=7`);
      received.push(...page.events.map(({ sequence }) => sequence));
      ({ cursor } = page);
      return page.hasMore;
    };
    const state = { writing: true };
    const writers = Promise.all(
      Array.from({ length: 30 }, (_, index) => (index % 2 ? ann : ben)).map((user) =>
        user.ok("POST", `/projects/${projectId}/tasks`, { title: "Event" }),
      ),
    ).finally(() => {
      state.writing = false;
    });
    while (state.writing) await pull();
    await writers;
    while (await pull());

    const all = [];
    let after = 0;
    for (;;) {
      const page = await ben.ok(
        "GET",
        `/projects/${projectId}/events?cursor=${String(after)}&limit=500`,
      );
      all.push(...page.events);
      after = page.cursor;
      if (!page.hasMore) break;
    }
    expect(received).toEqual(all.map(({ sequence }) => sequence));
    expect(all[0]?.event).toMatchObject({
      type: "project.initialized",
      origin: "remote",
      actorId: owner.id,
      payload: { mode: "shared" },
    });
  });
});
