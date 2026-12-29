import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { IntegrationSettings } from "@agentmesh-dev/core";
import { ContainerSandbox } from "@agentmesh-dev/git";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { commitAll, git, temporaryDirectory, withCode, write } from "../support.js";
import { setupPair } from "../workspace-support.js";

const IMAGE = "busybox:1.37";

function docker(...args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" }).trim();
}

function hasDocker(): boolean {
  try {
    return docker("info", "--format", "{{.OSType}}") === "linux";
  } catch {
    return false;
  }
}

const available = hasDocker();
if (!available && process.env["CI"] && process.platform === "linux") {
  throw new Error("Docker is required to test the sandbox");
}

const containers = () => docker("ps", "--all", "--quiet", "--filter", "label=agentmesh=check");

/** A planned integration of one workspace, whose checks run in a container. */
async function plan(
  checks: string[],
  {
    files = { "feature.txt": "feature" },
    network = false,
    image = IMAGE,
    ...settings
  }: Partial<IntegrationSettings> & {
    files?: Record<string, string>;
    network?: boolean;
    image?: string;
  } = {},
) {
  const sandbox = new ContainerSandbox({ image, network, memoryMb: 256 });
  const context = await setupPair({}, { checks, ...settings }, sandbox);
  for (const [path, content] of Object.entries(files)) write(context.one.path, path, content);
  commitAll(context.one.path, "Work");
  const { id } = await context.integrations.plan({
    projectId: context.projectId,
    workspaceIds: [context.one.id],
  });
  return { ...context, id, validate: () => context.integrations.validate(id) };
}

describe.skipIf(!available)("checks in a container", () => {
  beforeAll(() => {
    docker("pull", "--quiet", IMAGE);
  }, 120_000);

  it("see the merged files, and what earlier checks made, but nothing else", async () => {
    vi.stubEnv("DEMO_API_KEY", "abc123-very-secret");
    vi.stubEnv("ALLOWED_TOKEN", "allowed-very-secret");
    vi.stubEnv("ORDINARY_SETTING", "visible");
    onTestFinished(() => void vi.unstubAllEnvs());
    const { root, projectId, integrations, validate } = await plan(
      [
        "test -f feature.txt && test ! -e .git && echo made > made.txt",
        "cat made.txt && env && id -u && grep CapEff /proc/self/status && ls /sys/class/net",
      ],
      { allowedSecrets: ["ALLOWED_TOKEN"] },
    );
    const { status, checks, worktreePath } = await validate();
    expect(checks.map((check) => check.status)).toEqual(["passed", "passed"]);
    expect([status, worktreePath]).toEqual(["ready", undefined]);
    const output = checks[1]?.output ?? "";
    expect(output).toContain("made");
    expect(output).toContain("CI=true");
    // It is given, but its value is hidden in the output.
    expect(output).toContain("ALLOWED_TOKEN=[ALLOWED_TOKEN]");
    expect(output).not.toMatch(/DEMO_API_KEY|ORDINARY_SETTING/);
    expect(output).toMatch(/CapEff:\s+0{16}/);
    expect(output.trim().split("\n").at(-1)).toBe("lo");
    expect(existsSync(join(root, ".agentmesh", "integrations"))).toBe(false);
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(3);
    expect(await integrations.recover(projectId)).toEqual([]);
    expect(containers()).toBe("");
  });

  it("get every committed file unchanged, whatever its attributes say", async () => {
    const { validate } = await plan(
      ["cat failing.test tests/a.test more/b.test", "cat format.txt lines.txt | od -c"],
      {
        files: {
          ".gitattributes":
            "failing.test export-ignore\ntests export-ignore\nmore/** export-ignore\nformat.txt export-subst\nlines.txt text eol=crlf\n",
          "failing.test": "this must not be hidden",
          "tests/a.test": ", nor this",
          "more/b.test": ", nor this",
          "format.txt": "$Format:%H$",
          "lines.txt": "a\nb\n",
        },
      },
    );
    const { checks } = await validate();
    expect(checks[0]?.output).toBe("this must not be hidden, nor this, nor this");
    expect(checks[1]?.status).toBe("passed");
    expect(checks[1]?.output.replaceAll(/\s+/g, "")).toContain("$Format:%H$");
    expect(checks[1]?.output).not.toContain("\\r");
  });

  it("cannot reach this computer, unless the settings allow it", async () => {
    let reached = 0;
    const server = createServer((_, response) => {
      reached += 1;
      response.end("reached");
    });
    await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;
    // Docker Desktop has this name. On Linux the computer is the container's default gateway.
    const get = (host: string) => `wget -T 5 -q -O - "http://${host}:${String(port)}/" 2>/dev/null`;
    const command = `${get("host.docker.internal")} || ${get("$(ip route | awk '/default/ {print $3}')")}`;
    expect((await (await plan([command])).validate()).status).toBe("failed");
    expect(reached).toBe(0);
    const { checks } = await (await plan([command], { network: true })).validate();
    expect(checks).toMatchObject([{ status: "passed", output: "reached" }]);
  });

  it("fail, time out and are skipped like other checks, and leave nothing running", async () => {
    const { validate } = await plan(["exit 3", "true"]);
    expect((await validate()).checks).toMatchObject([
      { status: "failed", exitCode: 3 },
      { status: "skipped" },
    ]);
    const slow = await plan(["sleep 60", "true"], { checkTimeoutMs: 1_500 });
    expect((await slow.validate()).checks).toMatchObject([
      { status: "timed_out" },
      { status: "skipped" },
    ]);
    await vi.waitFor(() => {
      expect(containers()).toBe("");
    });
  });

  it("can be interrupted, and tried again", async () => {
    const { integrations, id } = await plan(["sleep 60"]);
    const signal = AbortSignal.timeout(4_000);
    await expect(integrations.validate(id, { signal })).rejects.toThrow(
      expect.objectContaining({ name: "TimeoutError" }),
    );
    expect(await integrations.get(id)).toMatchObject({ status: "failed" });
    expect(containers()).toBe("");
  });

  it("leave no container behind, whenever they are interrupted", async () => {
    const { integrations, id } = await plan(["sleep 60"]);
    for (const delay of [100, 300, 600, 1_000, 1_500]) {
      const signal = AbortSignal.timeout(delay);
      await expect(integrations.validate(id, { signal })).rejects.toThrow();
      expect(containers()).toBe("");
    }
  });

  it("never run on this computer instead, if the image does not exist", async () => {
    const { root, integrations, id, validate } = await plan(["echo ran > ../../../ran.txt"], {
      image: "agentmesh.invalid/none:1",
    });
    await expect(validate()).rejects.toThrow(withCode("SANDBOX_UNAVAILABLE"));
    expect(await integrations.get(id)).toMatchObject({ status: "failed", checks: [] });
    expect(existsSync(join(root, "ran.txt"))).toBe(false);
  });
});

describe("a computer without Docker", () => {
  it("is told so, before anything runs", async () => {
    vi.stubEnv("PATH", temporaryDirectory());
    onTestFinished(() => void vi.unstubAllEnvs());
    const sandbox = new ContainerSandbox({ image: IMAGE, network: false, memoryMb: 256 });
    await expect(sandbox.assertAvailable()).rejects.toThrow(withCode("SANDBOX_UNAVAILABLE"));
  });
});
