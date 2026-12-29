import { defineConfig } from "vitest/config";

/**
 * Tests of the built packages, as a user would install them. Unlike the other tests they use no
 * source of AgentMesh, so they need `yarn build` first.
 */
export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 120_000,
    include: ["tests/packages/**/*.test.ts"],
    globalSetup: ["tests/packages/install.ts", "apps/server/test/postgres.ts"],
  },
});
