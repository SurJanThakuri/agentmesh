import type { Options } from "tsup";

/** Build settings shared by every library package: ESM, with declarations and source maps. */
export const libraryBuild: Options = {
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  dts: true,
  sourcemap: true,
  clean: true,
};
