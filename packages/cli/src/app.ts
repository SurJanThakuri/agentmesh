import { resolve } from "node:path";
import { openProject, type Agent, type AgentMeshClient, type Workspace } from "@agentmesh/sdk";
import type { Command } from "commander";
import { CliError } from "./errors.js";
import { clean, short, type Result } from "./output.js";

export interface Io {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Missing when nobody can answer. */
  confirm: ((question: string) => Promise<boolean>) | undefined;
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
  ): (...args: A) => Promise<void> {
    return this.plain(async (...args: A) => {
      const client = await openProject({ directory: this.directory });
      try {
        return await run(client, ...args);
      } finally {
        await client.close();
      }
    });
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
