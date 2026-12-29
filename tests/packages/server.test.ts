import { join } from "node:path";
import { describe, expect, inject, it } from "vitest";
import { commitAll, copyDirectory, git, temporaryDirectory } from "../support.js";
import { createProject, Repository, Server } from "./support.js";

const postgres = inject("postgres");

/** The end-to-end scenarios of the specification that need a server. */
describe("the installed packages", () => {
  it.skipIf(postgres === null)(
    "share tasks through a server, claim each once, and survive its crash",
    async () => {
      const server = new Server(`${postgres ?? ""}/postgres`);
      expect(await server.admin("migrate")).toContain("Applied 2");
      const [ann, ben] = [await server.addUser("Ann"), await server.addUser("Ben")];
      await server.start();

      const first = await createProject();
      const { id: organization } = await server.request<{ id: string }>(
        ...([ann, "POST", "/organizations", { name: "Acme" }] as const),
      );
      expect((await first.run(["login", server.url], ann)).code).toBe(0);
      const connected = await first.json<{ project: { id: string } }>(
        ...["sync", "connect", server.url, "--create", "--yes"],
      );
      const projectId = connected.project.id;
      const { code } = await server.request<{ code: string }>(
        ...([ann, "POST", `/organizations/${organization}/invitations`, {}] as const),
      );
      await server.request(ben, "POST", "/auth/invitations/accept", { code });
      const { user } = await server.request<{ user: { id: string } }>(ben, "GET", "/auth/me");
      const member = `/projects/${projectId}/members/${user.id}`;
      await server.request(ann, "PUT", member, { role: "contributor" });

      // Ben clones the repository to another computer.
      commitAll(first.root, "Share the project");
      const clone = join(temporaryDirectory(), "repo");
      copyDirectory(join(first.root, ".git"), join(clone, ".git"));
      git(clone, "reset", "--quiet", "--hard");
      const second = new Repository(clone);
      expect((await second.run(["login", server.url], ben)).code).toBe(0);
      await second.json("sync", "connect");
      await second.json("agent", "register", "cy", "--provider", "test");

      for (let round = 1; round <= 3; round++) {
        const { id } = await first.json("task", "create", `Race ${String(round)}`, "--ready");
        await second.json("sync");
        const results = await Promise.all([
          first.run(["task", "claim", id, "--agent", "ada", "--json"]),
          second.run(["task", "claim", id, "--agent", "cy", "--json"]),
        ]);
        expect(results.map((result) => result.code).sort()).toEqual([0, 4]);
        const loser = results.find((result) => result.code !== 0);
        expect(loser?.stderr).toContain("ALREADY_CLAIMED");
      }

      await server.kill();
      for (const name of ["Offline A", "Offline B"]) await second.json("task", "create", name);
      expect(await second.failure("sync")).toBe("SERVER_UNREACHABLE");
      await server.start();
      // Several programs that send the same waiting changes at once must not repeat them.
      await Promise.all([second.run(["sync"]), second.run(["sync"]), second.run(["sync"])]);
      await second.json("sync");
      await first.json("sync");
      const names = async (repository: Repository) =>
        (await repository.json<{ title: string }[]>("task", "list"))
          .map(({ title }) => title)
          .sort();
      const expected = [1, 2, 3].map((round) => `Race ${String(round)}`);
      expect(await names(first)).toEqual(["Offline A", "Offline B", ...expected]);
      expect(await names(second)).toEqual(await names(first));
      const { events } = await server.request<{ events: { event: { type: string } }[] }>(
        ...([ann, "GET", `/projects/${projectId}/events?limit=100`] as const),
      );
      expect(events.filter(({ event }) => event.type === "task.created")).toHaveLength(5);
      expect(await second.json("sync", "status")).toMatchObject({ pending: 0, rejected: [] });
    },
  );
});
