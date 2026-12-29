import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Refuses a release that is not ready: `yarn release:check v1.2.3`. It changes nothing.

interface Manifest {
  name: string;
  version: string;
  private?: boolean;
  license?: string;
}

const tag = process.argv[2] ?? "";
const problems: string[] = [];
const version = /^v(\d+\.\d+\.\d+(?:-[\w.]+)?)$/.exec(tag)?.[1];
if (version === undefined) problems.push(`"${tag}" is not a release tag such as v1.2.3`);

for (const file of globSync(["packages/*/package.json", "apps/*/package.json"]).sort()) {
  const manifest = JSON.parse(readFileSync(file, "utf8")) as Manifest;
  const problem = (text: string) => problems.push(`${manifest.name}: ${text}`);
  if (version !== undefined && manifest.version !== version) {
    problem(`its version is ${manifest.version}, not ${version}`);
  }
  if (manifest.private) problem("it is marked as private");
  if (!manifest.license) problem("package.json names no license");
  for (const required of ["LICENSE", "README.md"]) {
    if (!existsSync(join(dirname(file), required))) problem(`${required} is missing`);
  }
}
if (version !== undefined && !readFileSync("CHANGELOG.md", "utf8").includes(`\n## ${version}`)) {
  problems.push(`CHANGELOG.md has no section "## ${version}"`);
}

if (problems.length > 0) {
  console.error(`Not ready to release:\n${problems.map((text) => `- ${text}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(`Ready to release ${tag}`);
}
