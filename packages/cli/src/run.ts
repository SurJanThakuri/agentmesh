import { styleText } from "node:util";
import { Command, CommanderError } from "commander";
import manifest from "../package.json" with { type: "json" };
import { App, type Io } from "./app.js";
import { addAgentCommands } from "./commands/agent.js";
import { addConflictCommands, addOwnershipCommands } from "./commands/conflict.js";
import { addIntegrationCommands } from "./commands/integrate.js";
import { addMcpCommands } from "./commands/mcp.js";
import { addPrepareCommands } from "./commands/prepare.js";
import { addProjectCommands } from "./commands/project.js";
import { addSyncCommands } from "./commands/sync.js";
import { addTaskCommands } from "./commands/task.js";
import { addWorkspaceCommands } from "./commands/workspace.js";
import { describeError, EXIT } from "./errors.js";
import { clean } from "./output.js";

/** Runs one command and returns its exit code. Never throws. */
export async function run(args: readonly string[], io: Io): Promise<number> {
  const json = args.includes("--json");
  const program = new Command("agentmesh")
    .description("Coordinate coding agents that work on one repository in parallel")
    .version(manifest.version)
    .option("--json", "print results and errors as JSON")
    .option("--no-color", "do not color messages")
    .option("--verbose", "show technical details of errors")
    .option("--cwd <directory>", "run as if started in this directory")
    .exitOverride()
    .configureOutput({
      writeOut: io.stdout,
      writeErr: (text) => {
        if (!json) io.stderr(text);
      },
    });
  const app = new App(program, io);
  addProjectCommands(app);
  const task = addTaskCommands(app);
  const agent = addAgentCommands(app);
  addPrepareCommands(app, agent, task);
  addWorkspaceCommands(app);
  addOwnershipCommands(app);
  addConflictCommands(app);
  addIntegrationCommands(app);
  addSyncCommands(app);
  addMcpCommands(app);

  const fail = (code: string, message: string) => {
    if (json) {
      io.stderr(`${JSON.stringify({ error: { code, message } })}\n`);
      return;
    }
    const label = app.options.color
      ? styleText("red", "Error:", { stream: process.stderr })
      : "Error:";
    io.stderr(`${label} ${clean(message)}\n`);
  };

  try {
    await program.parseAsync(args, { from: "user" });
    return app.exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      // Commander has already printed its message, or the help or version that was asked for.
      if (error.exitCode === 0) return EXIT.ok;
      if (json) fail("USAGE", error.message.replace(/^error: /, ""));
      return EXIT.usage;
    }
    const { code, message, exit } = describeError(error);
    fail(code, message);
    if (app.options.verbose && error instanceof Error) {
      for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
        io.stderr(`${clean(cause.stack ?? cause.message)}\n`);
      }
    }
    return exit;
  }
}
