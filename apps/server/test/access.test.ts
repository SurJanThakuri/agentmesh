import { createHash } from "node:crypto";
import { beforeAll, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { accessTokens, invitations } from "../src/database/schema.js";
import { address, Client, describeWithPostgres, UNKNOWN_ID, useServer } from "./support.js";

describeWithPostgres("identity and access", () => {
  const server = useServer();
  let owner: Client;
  let organizationId: string;
  let projectId: string;

  beforeAll(async () => {
    owner = await server.addUser("Olga");
    ({ id: organizationId } = await owner.ok("POST", "/organizations", { name: "Acme" }));
    ({ id: projectId } = await owner.ok("POST", "/projects", {
      organizationId,
      name: "app",
      defaultBranch: "main",
    }));
  });

  const invite = (by: Client, body: object = {}) =>
    by.send("POST", `/organizations/${organizationId}/invitations`, body, address());
  const accept = (by: Client, body: object) =>
    by.send("POST", "/auth/invitations/accept", body, address());
  const anonymous = () => new Client(server.app, "", "");

  it("answers health checks without a token, and nothing else", async () => {
    expect(await anonymous().send("GET", "/health")).toMatchObject({
      status: 200,
      body: { status: "ok" },
    });
    for (const path of ["/auth/me", "/projects", `/projects/${projectId}`, "/organizations"]) {
      const { status, body } = await anonymous().send("GET", path);
      expect([path, status, body.error.code]).toEqual([path, 401, "UNAUTHENTICATED"]);
    }
  });

  it("rejects wrong and malformed tokens", async () => {
    for (const token of ["nonsense", `amt_${"a".repeat(43)}`, `${owner.token}x`]) {
      const { status, headers } = await new Client(server.app, "", token).send("GET", "/auth/me");
      expect([token, status]).toEqual([token, 401]);
      expect(headers["www-authenticate"]).toBe("Bearer");
    }
  });

  it("stores only hashes of secrets", async () => {
    const { body: invitation } = await invite(owner);
    const [tokens, codes] = await server.database.read(async (tx) => [
      await tx.select().from(accessTokens),
      await tx.select().from(invitations),
    ]);
    const stored = JSON.stringify([tokens, codes]);
    expect(stored).not.toContain(owner.token);
    expect(stored).not.toContain(invitation.code);
    expect(stored).toContain(createHash("sha256").update(owner.token).digest("hex"));
  });

  it("creates tokens, lists them without the secret, and revokes them", async () => {
    const user = await server.addUser("Tom");
    const created = await user.ok("POST", "/auth/tokens", { name: "laptop" }, address());
    const second = new Client(server.app, user.id, created.token);
    expect((await second.ok("GET", "/auth/me")).user).toEqual({ id: user.id, name: "Tom" });

    const { tokens } = await user.ok("GET", "/auth/tokens");
    expect(tokens.map(({ name }) => name)).toEqual(["test", "laptop"]);
    expect(JSON.stringify(tokens)).not.toMatch(/amt_|hash/);

    // Other people's tokens look as if they did not exist.
    expect((await owner.send("DELETE", `/auth/tokens/${created.id}`)).status).toBe(404);
    await user.ok("DELETE", `/auth/tokens/${created.id}`);
    expect((await second.send("GET", "/auth/me")).status).toBe(401);
    expect((await user.send("GET", "/auth/me")).status).toBe(200);
  });

  it("rejects expired tokens", async () => {
    const user = await server.addUser("Expired");
    await server.database.write((tx) =>
      tx.insert(accessTokens).values({
        id: UNKNOWN_ID,
        userId: user.id,
        name: "old",
        hash: createHash("sha256")
          .update(`amt_${"b".repeat(43)}`)
          .digest("hex"),
        createdAt: "2020-01-01T00:00:00.000Z",
        expiresAt: "2020-01-02T00:00:00.000Z",
      }),
    );
    const old = new Client(server.app, user.id, `amt_${"b".repeat(43)}`);
    expect((await old.send("GET", "/auth/me")).status).toBe(401);
  });

  it("creates a user from an invitation, once, even when used several times at once", async () => {
    const { body: invitation } = await invite(owner);
    const answers = await Promise.all(
      ["Ann", "Bob", "Cem", "Dee"].map((name) =>
        accept(anonymous(), { code: invitation.code, name }),
      ),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 400, 400, 400]);
    const joined = answers.find(({ status }) => status === 201)?.body;
    const user = new Client(server.app, joined?.user.id ?? "", joined?.accessToken?.token ?? "");
    expect((await user.ok("GET", "/organizations")).organizations).toMatchObject([
      { id: organizationId, role: "member" },
    ]);
    // Members do not see projects before they are added to them.
    expect((await user.ok("GET", "/projects")).projects).toEqual([]);
    expect((await user.send("GET", `/projects/${projectId}`)).status).toBe(404);
  });

  it("rejects expired and unknown invitations", async () => {
    await server.database.write((tx) =>
      tx.insert(invitations).values({
        id: UNKNOWN_ID,
        organizationId,
        role: "member",
        hash: createHash("sha256").update("ami_old").digest("hex"),
        createdAt: "2020-01-01T00:00:00.000Z",
        expiresAt: "2020-01-02T00:00:00.000Z",
      }),
    );
    for (const code of ["ami_old", "ami_unknown"]) {
      const { status, body } = await accept(anonymous(), { code, name: "Eve" });
      expect([status, body.error.code]).toEqual([400, "INVITATION_INVALID"]);
    }
  });

  it("lets only owners manage members and read the audit log", async () => {
    const member = await server.join(owner, "Mia", organizationId);
    const members = `/organizations/${organizationId}/members`;
    expect((await invite(member)).status).toBe(403);
    expect((await member.send("PUT", `${members}/${member.id}`, { role: "owner" })).status).toBe(
      403,
    );
    expect((await member.send("DELETE", `${members}/${owner.id}`)).status).toBe(403);
    expect((await member.send("GET", `/organizations/${organizationId}/audit`)).status).toBe(403);
    expect((await member.ok("GET", members)).members.map(({ name }) => name)).toContain("Olga");

    const { entries } = await owner.ok("GET", `/organizations/${organizationId}/audit?limit=200`);
    expect(entries.map(({ action }) => action)).toEqual(
      expect.arrayContaining([
        "organization.created",
        "project.created",
        "invitation.created",
        "member.joined",
      ]),
    );
    expect(JSON.stringify(entries)).not.toMatch(/am[it]_/);

    const outsider = await server.addUser("Out");
    expect((await outsider.send("GET", members)).status).toBe(404);
  });

  it("always keeps an owner, even when two leave at once", async () => {
    const first = await server.addUser("First");
    const { id } = await first.ok("POST", "/organizations", { name: "Pair" });
    const second = await server.join(first, "Second", id);
    const members = `/organizations/${id}/members`;
    const demoted = await first.send("PUT", `${members}/${first.id}`, { role: "member" });
    expect([demoted.status, demoted.body.error.code]).toEqual([409, "LAST_OWNER"]);

    await first.ok("PUT", `${members}/${second.id}`, { role: "owner" });
    const answers = await Promise.all(
      [first, second].map((user) => user.send("DELETE", `${members}/${user.id}`)),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
  });

  it("lets owners see and revoke invitations", async () => {
    const invitationsPath = `/organizations/${organizationId}/invitations`;
    const { body: invitation } = await invite(owner);
    const listed = await owner.ok("GET", invitationsPath);
    expect(listed).toMatchObject({
      invitations: expect.arrayContaining([
        expect.objectContaining({ id: invitation.id, role: "member", createdBy: owner.id }),
      ]) as unknown,
    });
    expect(JSON.stringify(listed)).not.toContain(invitation.code);
    const member = await server.join(owner, "Ned", organizationId);
    const one = `${invitationsPath}/${invitation.id}`;
    expect((await member.send("GET", invitationsPath)).status).toBe(403);
    expect((await member.send("DELETE", one)).status).toBe(403);
    await owner.ok("DELETE", one);
    expect((await owner.send("DELETE", one)).status).toBe(404);
    const { body } = await accept(anonymous(), { code: invitation.code, name: "Eve" });
    expect(body.error.code).toBe("INVITATION_INVALID");
  });

  it.each(["removed", "made a member"])(
    "revokes the invitations of an owner who is %s",
    async (change) => {
      const { body: first } = await invite(owner, { role: "owner" });
      const second = await server.addUser("Second");
      await accept(second, { code: first.code });
      const { body: kept } = await invite(second, { role: "owner" });
      const { body: other } = await invite(owner);
      const path = `/organizations/${organizationId}/members/${second.id}`;
      if (change === "removed") await owner.ok("DELETE", path);
      else await owner.ok("PUT", path, { role: "member" });
      const { body } = await accept(anonymous(), { code: kept.code, name: "Second again" });
      expect(body.error.code).toBe("INVITATION_INVALID");
      expect((await accept(anonymous(), { code: other.code, name: "Other" })).status).toBe(201);
    },
  );

  it("ends all access when someone is removed", async () => {
    const project = { id: projectId, role: "contributor" };
    const member = await server.join(owner, "Leo", organizationId, project);
    await member.ok("GET", `/projects/${projectId}`);
    await owner.ok("DELETE", `/organizations/${organizationId}/members/${member.id}`);
    expect((await member.send("GET", `/projects/${projectId}`)).status).toBe(404);

    // Joining again does not bring the old project role back.
    const { body: invitation } = await invite(owner);
    expect((await accept(member, { code: invitation.code })).status).toBe(201);
    expect((await member.send("GET", `/projects/${projectId}`)).status).toBe(404);
  });

  it("adds only people of the organization to a project", async () => {
    const outsider = await server.addUser("Zoe");
    const path = `/projects/${projectId}/members/${outsider.id}`;
    expect((await owner.send("PUT", path, { role: "viewer" })).status).toBe(404);
    const elsewhere = await outsider.send("POST", "/projects", {
      organizationId,
      name: "x",
      defaultBranch: "main",
    });
    expect(elsewhere.status).toBe(404);
  });

  it("applies the project roles", async () => {
    const join = (name: string, role: string) =>
      server.join(owner, name, organizationId, { id: projectId, role });
    const viewer = await join("V", "viewer");
    const contributor = await join("C", "contributor");
    const maintainer = await join("M", "maintainer");
    const task = await contributor.ok("POST", `/projects/${projectId}/tasks`, { title: "T" });

    const status = async (user: Client, ...request: Parameters<Client["send"]>) =>
      (await user.send(...request)).status;
    expect(await status(viewer, "GET", `/tasks/${task.id}`)).toBe(200);
    expect(await status(viewer, "GET", `/projects/${projectId}/events`)).toBe(200);
    expect(await status(viewer, "POST", `/projects/${projectId}/tasks`, { title: "X" })).toBe(403);
    expect(await status(viewer, "POST", `/tasks/${task.id}/ready`)).toBe(403);
    for (const action of ["complete", "cancel"]) {
      expect(await status(contributor, "POST", `/tasks/${task.id}/${action}`)).toBe(403);
    }
    expect(await status(contributor, "DELETE", `/tasks/${task.id}`)).toBe(403);
    expect(await status(contributor, "PATCH", `/projects/${projectId}`, { name: "n" })).toBe(403);
    const self = `/projects/${projectId}/members/${contributor.id}`;
    expect(await status(contributor, "PUT", self, { role: "maintainer" })).toBe(403);
    expect(await status(maintainer, "PATCH", `/projects/${projectId}`, { name: "app" })).toBe(200);
    expect(await status(maintainer, "DELETE", `/tasks/${task.id}`)).toBe(200);
  });

  it("does not reveal what exists in other organizations", async () => {
    const stranger = await server.addUser("Stranger");
    const { id: other } = await stranger.ok("POST", "/organizations", { name: "Other" });
    const theirs = await stranger.ok("POST", "/projects", {
      organizationId: other,
      name: "app",
      defaultBranch: "main",
    });
    const task = await owner.ok("POST", `/projects/${projectId}/tasks`, { title: "Secret" });
    const agent = await owner.ok("POST", `/projects/${projectId}/agents`, {
      name: "secret-agent",
      provider: "test",
      capabilities: [],
    });

    for (const [kind, id] of [
      ["tasks", task.id],
      ["agents", agent.id],
      ["projects", projectId],
    ] as const) {
      const real = await stranger.send("GET", `/${kind}/${id}`);
      const imagined = await stranger.send("GET", `/${kind}/${UNKNOWN_ID}`);
      expect(real.status).toBe(404);
      expect(real.body.error.message.replace(id, "ID")).toBe(
        imagined.body.error.message.replace(UNKNOWN_ID, "ID"),
      );
    }
    // An ID from another project cannot be used inside one's own project either.
    const mine = await stranger.ok("POST", `/projects/${theirs.id}/tasks`, { title: "Mine" });
    const assigned = await stranger.send("POST", `/tasks/${mine.id}/assign`, { agentId: agent.id });
    expect(assigned.status).toBe(404);
    const linked = await stranger.send("PUT", `/tasks/${mine.id}/dependencies/${task.id}`);
    expect(linked.status).toBe(404);
    expect((await stranger.ok("GET", "/projects")).projects.map(({ id }) => id)).toEqual([
      theirs.id,
    ]);
  });

  it("limits requests with wrong tokens", async () => {
    const app = await createApp({
      database: server.database,
      requestsPerMinute: 5,
      behindProxy: true,
      logLevel: "silent",
    });
    const guess = new Client(app, "", `amt_${"x".repeat(43)}`);
    const statuses = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push((await guess.send("GET", "/projects")).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    await app.close();
  });

  it("limits how often secrets can be tried from one address", async () => {
    const from = address();
    const statuses = [];
    for (let attempt = 0; attempt < 21; attempt += 1) {
      const answer = await anonymous().send(
        "POST",
        "/auth/invitations/accept",
        { code: "ami_guess", name: "G" },
        from,
      );
      statuses.push(answer.status);
    }
    expect(statuses).toEqual([...Array<number>(20).fill(400), 429]);
  });
});
