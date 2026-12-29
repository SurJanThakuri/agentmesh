import { resolve } from "node:path";
import { openProject, type Agent, type AgentMeshClient, type Workspace } from "@agentmesh-dev/sdk";
import type { Command } from "commander";
import { CliError } from "./errors.js";
import { clean, short, type Result } from "./output.js";

export interface Io {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Missing when nobody can answer. */
  confirm: ((question: string) => Promise<boolean>) | undefined;
  /** Asks without showing the answer, or reads standard input if nobody can answer. */
  readSecret: (question: string) => Promise<string>;
}

export interface GlobalOptions {
  json?: true;
  color: boolean;
  verbose?: true;
  cwd?: string;
}

/** Shared by all commands: opens the project, prints results and asks questions. */
export class App {
  readonly #io: Io;
  readonly program: Command;
  exitCode = 0;

  constructor(program: Command, io: Io) {
    this.program = program;
    this.#io = io;
  }

  get options(): GlobalOptions {
    return this.program.opts<GlobalOptions>();
  }

  get directory(): string {
    return resolve(this.#io.cwd, this.options.cwd ?? ".");
  }

  /** Makes a Commander action from a function that needs the project. */
  project<A extends unknown[]>(
    run: (client: AgentMeshClient, ...args: A) => Promise<Result | undefined>,
    { send = true }: { send?: boolean } = {},
  ): (...args: A) => Promise<void> {
    return async (...args: A) => {
      const client = await openProject({ directory: this.directory });
      try {
        await this.plain(() => run(client, ...args))();
        if (send) await this.#sendChanges(client);
      } finally {
        await client.close();
      }
    };
  }

  plain<A extends unknown[]>(
    run: (...args: A) => Promise<Result | undefined>,
  ): (...args: A) => Promise<void> {
    return async (...args) => {
      const result = await run(...args);
      if (!result) return;
      this.exitCode = result.exitCode ?? 0;
      this.#io.stdout(
        this.options.json
          ? `${JSON.stringify(result.data, null, 2)}\n`
          : `${clean(result.text).trimEnd()}\n`,
      );
    };
  }

  readSecret(question: string): Promise<string> {
    return this.#io.readSecret(question);
  }

  /** In a shared project, tells the server at once if possible. Changes are already safe here. */
  async #sendChanges(client: AgentMeshClient): Promise<void> {
    if ((await client.sync.status()).pending === 0) return;
    let rejected;
    try {
      ({ rejected } = await client.sync.run());
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.notice(`Saved here, but not sent to the server yet: ${reason}`);
      return;
    }
    if (rejected.length === 0) return;
    const reasons = rejected.map(({ lastError = "" }) => lastError).join("; ");
    throw new CliError("CHANGE_REJECTED", `The server rejected this change: ${reasons}`);
  }

  /** Something to read before answering a question. Left out of JSON output. */
  notice(text: string): void {
    if (!this.options.json) this.#io.stderr(`${clean(text).trimEnd()}\n`);
  }

  /** Continues only if someone agrees now, or agreed beforehand with `--yes`. */
  async confirm(question: string, yes: true | undefined): Promise<void> {
    if (yes) return;
    if (this.options.json || !this.#io.confirm) {
      throw new CliError("CONFIRMATION_REQUIRED", `${question} To agree, repeat this with --yes`);
    }
    await this.#ask(this.#io.confirm, question);
  }

  /** Continues only if someone agrees now, in a terminal. Nothing can agree beforehand. */
  async confirmInPerson(question: string): Promise<void> {
    if (this.options.json || !this.#io.confirm) {
      throw new CliError(
        "CONFIRMATION_REQUIRED",
        "A person must do this in a terminal, without --json",
      );
    }
    await this.#ask(this.#io.confirm, question);
  }

  async #ask(confirm: NonNullable<Io["confirm"]>, question: string): Promise<void> {
    if (!(await confirm(clean(question)))) {
      throw new CliError("DECLINED", "Nothing was changed");
    }
  }
}

/** Finds an item by its full ID, exact name, or the unique start of its ID. */
export function pick<T extends { id: string }>(
  kind: string,
  items: readonly T[],
  reference: string,
  nameOf: (item: T) => string | undefined = () => undefined,
): T {
  const exact = items.find(({ id }) => id === reference);
  if (exact) return exact;
  const named = items.filter((item) => nameOf(item) === reference);
  const matches =
    named.length > 0 ? named : items.filter(({ id }) => reference && id.startsWith(reference));
  const [match, another] = matches;
  if (!match) throw new CliError("NOT_FOUND", `${kind} ${reference} was not found`);
  if (another) {
    const candidates = matches.map(({ id }) => short(id)).join(", ");
    throw new CliError("AMBIGUOUS", `${kind} ${reference} could be any of: ${candidates}`);
  }
  return match;
}

export async function pickTask({ project, tasks }: AgentMeshClient, reference: string) {
  return pick("Task", await tasks.list(project.id), reference);
}

export async function pickAgent(
  { project, agents }: AgentMeshClient,
  reference: string,
): Promise<Agent> {
  return pick("Agent", await agents.list(project.id), reference, ({ name }) => name);
}

export async function pickWorkspace(
  { project, workspaces }: AgentMeshClient,
  reference: string,
): Promise<Workspace> {
  return pick("Workspace", await workspaces.list(project.id), reference, ({ name }) => name);
}
