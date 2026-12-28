import { defaultServerConditions } from "vite";
import { defineConfig } from "vitest/config";

// Test workspace packages from source; mirrors `customConditions` in tsconfig.base.json.
const conditions = ["@agentmesh/source", ...defaultServerConditions];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    environment: "node",
    include: ["packages/*/test/**/*.test.ts"],
  },
});
