import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

/** Infrastructure and interface libraries that must never reach the domain (spec section 4). */
const infrastructure = [
  "better-sqlite3",
  "drizzle-orm",
  "drizzle-orm/*",
  "pg",
  "commander",
  "fastify",
  "@modelcontextprotocol/*",
  "child_process",
  "node:child_process",
  "fs",
  "fs/*",
  "node:fs",
  "node:fs/*",
];

/**
 * @param {string} name package directory, below `packages` unless it has a path
 * @param {string[]} group forbidden import patterns
 * @param {string} message
 */
const boundary = (name, group, message) => ({
  files: [`${name.includes("/") ? name : `packages/${name}`}/src/**/*.ts`],
  rules: {
    "@typescript-eslint/no-restricted-imports": ["error", { patterns: [{ group, message }] }],
  },
});

export default defineConfig(
  globalIgnores(["**/dist/", "**/coverage/", ".yarn/", ".agentmesh/"]),
  js.configs.recommended,
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      // The root project has every file. One program for each package would need far more memory.
      parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // Allow `const { unwanted, ...rest } = value` as a way to omit a property.
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
    },
  },
  boundary(
    "protocol",
    [...infrastructure, "@agentmesh-dev/*"],
    "protocol is the leaf package: it may depend only on zod.",
  ),
  boundary(
    "core",
    [...infrastructure, "@agentmesh-dev/*", "!@agentmesh-dev/protocol"],
    "core must stay independent of infrastructure: define a port and inject it.",
  ),
  boundary(
    "storage",
    ["@agentmesh-dev/*", "!@agentmesh-dev/core", "!@agentmesh-dev/protocol"],
    "storage may depend only on core and protocol.",
  ),
  boundary(
    "git",
    ["@agentmesh-dev/*", "!@agentmesh-dev/core", "!@agentmesh-dev/protocol"],
    "git may depend only on core and protocol.",
  ),
  boundary(
    "sdk",
    ["@agentmesh-dev/cli", "@agentmesh-dev/mcp"],
    "sdk is used by the other interfaces and must not depend on them.",
  ),
  boundary(
    "adapters",
    ["@agentmesh-dev/*"],
    "adapters only describe how to start agents, and must not depend on AgentMesh itself.",
  ),
  boundary(
    "mcp",
    [
      "@agentmesh-dev/*",
      "!@agentmesh-dev/protocol",
      "!@agentmesh-dev/sdk",
      "child_process",
      "node:child_process",
      "fs",
      "fs/*",
      "node:fs",
      "node:fs/*",
    ],
    "mcp reaches the project only through sdk, never files or processes.",
  ),
  boundary(
    "cli",
    [
      "@agentmesh-dev/*",
      "!@agentmesh-dev/adapters",
      "!@agentmesh-dev/mcp",
      "!@agentmesh-dev/protocol",
      "!@agentmesh-dev/sdk",
    ],
    "cli may depend only on sdk, mcp, adapters and protocol.",
  ),
  boundary(
    "apps/server",
    [
      "@agentmesh-dev/*",
      "!@agentmesh-dev/core",
      "!@agentmesh-dev/protocol",
      "child_process",
      "node:child_process",
    ],
    "the server may depend only on core and protocol, and never starts processes.",
  ),
  prettier,
);
