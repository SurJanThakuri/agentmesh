#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { run } from "./run.js";

process.exitCode = await run(process.argv.slice(2), {
  cwd: process.cwd(),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  confirm:
    process.stdin.isTTY && process.stderr.isTTY
      ? async (question) => {
          const terminal = createInterface({ input: process.stdin, output: process.stderr });
          try {
            return /^y(?:es)?$/i.test((await terminal.question(`${question} [y/N] `)).trim());
          } finally {
            terminal.close();
          }
        }
      : undefined,
});
