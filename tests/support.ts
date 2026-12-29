import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GitCli } from "@agentmesh-dev/git";
import { afterAll, expect, onTestFinished } from "vitest";

/** A directory deleted after the test. The space and accent check that paths are handled safely. */
export function temporaryDirectory(): string {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "agentmesh é ")));
  onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return directory;
}

export function git(directory: string, ...args: string[]): string {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function write(directory: string, path: string, content: string): void {
  const target = join(directory, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

export function commitAll(directory: string, message: string): string {
  git(directory, "add", "--all");
  git(directory, "commit", "--quiet", "--message", message);
  return git(directory, "rev-parse", "HEAD");
}

/** `cpSync` in Node 22 writes to the wrong place on Windows if a path has an accent. */
export function copyDirectory(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    if (entry.isDirectory()) copyDirectory(source, target);
    else copyFileSync(source, target);
  }
}

let template: string | undefined;
afterAll(() => {
  if (template !== undefined) rmSync(template, { recursive: true, force: true });
});

/** A repository with one commit on `main`, and `ignored/` and `.env` in its .gitignore. */
export function createRepository(): string {
  // Starting Git is slow on Windows, so set up one repository per test file and copy it.
  template ??= createTemplate();
  const root = join(temporaryDirectory(), "repo");
  copyDirectory(template, root);
  return root;
}

function createTemplate(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "agentmesh template ")));
  git(root, "init", "--quiet", "--initial-branch=main");
  appendFileSync(
    join(root, ".git", "config"),
    "[user]\nname = Test\nemail = test@example.invalid\n[commit]\ngpgsign = false\n[core]\nautocrlf = false\n",
  );
  write(root, ".gitignore", "ignored/\n.env\n");
  write(root, "readme.txt", "one\ntwo\nthree\nfour\nfive\n");
  write(root, "old name.txt", "a file\nthat will\nbe renamed\nlater\n");
  commitAll(root, "Initial commit");
  return root;
}

export const withCode = (code: string): unknown => expect.objectContaining({ code });

export const cli = new GitCli();
export const DIRECTORY = ".agentmesh/workspaces";

export async function addWorktree(root: string, name = "one") {
  const path = await cli.prepareWorktreePath(root, DIRECTORY, name);
  const commit = await cli.resolveCommit(root, "main");
  await cli.addWorktree(root, { path, branch: `agentmesh/${name}`, commit });
  return { path, commit };
}

/** A directory link that needs no special permission on Windows. */
export function linkDirectory(target: string, path: string): void {
  symlinkSync(target, path, "junction");
}
