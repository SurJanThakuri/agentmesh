import { defaultServerConditions } from "vite";
import { defineConfig } from "vitest/config";

// Test workspace packages from source; mirrors `customConditions` in tsconfig.base.json.
// Node itself never uses `module`, which some packages reserve for files that only bundlers accept.
const conditions = [
  "@agentmesh-dev/source",
  ...defaultServerConditions.filter((condition) => condition !== "module"),
];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    environment: "node",
    // Tests that run Git start many processes, which is slow on Windows and busy machines.
    testTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: "local",
          include: ["packages/*/test/**/*.test.ts", "tests/**/*.test.ts"],
          exclude: ["tests/packages/**"], // See vitest.packages.config.ts.
        },
      },
      {
        extends: true,
        test: {
          name: "server",
          include: ["apps/server/test/**/*.test.ts"],
          // Starts a private PostgreSQL server, only when these tests run.
          globalSetup: ["apps/server/test/postgres.ts"],
        },
      },
    ],
  },
});
