import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    /** A project outside this repository in which the packed packages are installed. */
    installed: string;
  }
}

/** Packs every package as it would be published, and installs the result in an empty project. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const directory = await mkdtemp(join(tmpdir(), "agentmesh-packages-"));
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 10 });
  try {
    await yarn(resolve("."), [
      ...["workspaces", "foreach", "--all", "--exclude", "agentmesh"],
      ...["pack", "--out", join(directory, "%s.tgz")],
    ]);
    const packages: Record<string, string> = {};
    for (const file of await readdir(directory)) {
      packages[file.replace("@agentmesh-dev-", "@agentmesh-dev/").replace(/\.tgz$/, "")] =
        `file:./${file}`;
    }
    const { packageManager } = JSON.parse(await readFile("package.json", "utf8")) as {
      packageManager: string;
    };
    const manifest = {
      name: "installed",
      private: true,
      packageManager,
      dependencies: packages,
      // The packages depend on each other's versions, which no registry has yet.
      resolutions: packages,
    };
    await writeFile(join(directory, "package.json"), JSON.stringify(manifest));
    await writeFile(
      join(directory, ".yarnrc.yml"),
      "nodeLinker: node-modules\nenableTelemetry: false\nenableImmutableInstalls: false\n",
    );
    await writeFile(join(directory, "yarn.lock"), "");
    await yarn(directory, ["install"]);
  } catch (error) {
    await remove();
    throw error;
  }
  project.provide("installed", directory);
  return remove;
}

function yarn(cwd: string, args: string[]): Promise<void> {
  return new Promise((done, reject) => {
    // Windows can start `yarn.cmd` only through a shell. Every argument is made above.
    const windows = process.platform === "win32";
    const child = windows
      ? spawn(["yarn", ...args.map((arg) => `"${arg}"`)].join(" "), { cwd, shell: true })
      : spawn("yarn", args, { cwd });
    let output = "";
    const collect = (chunk: Buffer) => (output += chunk.toString());
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", reject).on("close", (code) => {
      if (code === 0) done();
      else reject(new Error(`yarn ${args[0] ?? ""} failed:\n${output}`));
    });
  });
}
