import { claudeCode } from "./claude-code.js";
import { codex } from "./codex.js";
import type { AgentAdapter } from "./contract.js";
import { openCode } from "./opencode.js";

export { GENERATED_MARKER } from "./contract.js";
export type { AgentAdapter, GeneratedFile, Launch, LaunchContext } from "./contract.js";
export { detectAgent } from "./detect.js";
export type { Detection } from "./detect.js";

/** Agents that AgentMesh knows how to start. Any other agent can use the brief of its task. */
export const adapters: readonly AgentAdapter[] = [claudeCode, codex, openCode];
