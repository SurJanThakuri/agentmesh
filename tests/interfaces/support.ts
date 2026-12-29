import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { run } from "../../packages/cli/src/run.js";
import { createRepository } from "../support.js";

const fromSource = pathToFileURL(resolve("packages/storage/test/fixtures/run-from-source.js")).href;

/** Arguments that make Node run the CLI from its TypeScript source. */
export const CLI_PROCESS = [
  "--conditions=@agentmesh-dev/source",
  `--import=${fromSource}`,
  resolve("packages/cli/src/bin.ts"),
];

export const runProcess = (cwd: string, ...args: string[]) =>
  promisify(execFile)(process.execPath, [...CLI_PROCESS, ...args], { cwd });

/** Runs commands in this process, in a repository that already has AgentMesh. */
export async function setupCli({
  checks = [] as string[],
  answer = undefined as boolean | undefined,
} = {}) {
  const root = createRepository();
  const questions: string[] = [];
  let answering = answer;
  let secret = "";
  const execute = async (cwd: string, args: string[]) => {
    let stdout = "";
    let stderr = "";
    const code = await run(args, {
      cwd,
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      confirm:
        answering === undefined
          ? undefined
          : (question) => {
              questions.push(question);
              return Promise.resolve(answering === true);
            },
      readSecret: () => Promise.resolve(secret),
    });
    return { code, stdout, stderr };
  };
  const text = (...args: string[]) => execute(root, args);
  /** Runs with `--json`, and fails unless the command succeeds. */
  const json = async <T = { id: string }>(...args: string[]): Promise<T> => {
    const { code, stdout, stderr } = await execute(root, [...args, "--json"]);
    if (code !== 0) throw new Error(`${args.join(" ")} exited with ${String(code)}: ${stderr}`);
    return JSON.parse(stdout) as T;
  };
  /** Runs with `--json`, and returns the exit code and error code. */
  const failure = async (...args: string[]) => {
    const { code, stdout, stderr } = await execute(root, [...args, "--json"]);
    if (stdout !== "") throw new Error(`Unexpected output: ${stdout}`);
    return [code, (JSON.parse(stderr) as { error: { code: string } }).error.code];
  };

  await json("init", "--name", "demo");
  const configPath = join(root, ".agentmesh", "config.json");
  if (checks.length > 0) {
    const config = JSON.parse(readFileSync(configPath, "utf8")) as { integration: object };
    config.integration = { ...config.integration, checks };
    writeFileSync(configPath, JSON.stringify(config));
  }
  const answerWith = (next: boolean) => {
    answering = next;
  };
  const setSecret = (next: string) => {
    secret = next;
  };
  return { root, configPath, questions, execute, text, json, failure, answerWith, setSecret };
}
