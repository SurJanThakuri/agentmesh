import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** How to run this same program again, even when it is not on PATH. */
export function thisProgram(...args: string[]): { command: string; args: string[] } {
  const script = process.argv[1] ?? fileURLToPath(import.meta.url);
  return {
    command: process.execPath,
    args: [...process.execArgv, realpathSync(script), ...args],
  };
}
