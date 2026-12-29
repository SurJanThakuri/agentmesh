import { matchesPath, patternsOverlap } from "@agentmesh-dev/core";
import { describe, expect, it } from "vitest";

describe("matchesPath", () => {
  it.each([
    ["src/auth", "src/auth/deep/login.ts", true],
    ["src/auth", "src/authentication.ts", false],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/deep/a.ts", false],
    ["**/*.test.ts", "a.test.ts", true],
    ["**/*.test.ts", "x/y/a.test.ts", true],
    ["src/**/index.ts", "src/index.ts", true],
    ["file?.txt", "file1.txt", true],
    ["file?.txt", "file.txt", false],
    ["app/[id]/page.tsx", "app/[id]/page.tsx", true],
    ["app/[id]/page.tsx", "app/i/page.tsx", false],
    ["Src/Auth", "src/auth/a.ts", true],
    ["a.b", "axb", false],
  ])("%j covers %j: %j", (pattern, path, expected) => {
    expect(matchesPath(pattern, path)).toBe(expected);
  });
});

describe("patternsOverlap", () => {
  it.each([
    ["src/auth", "src/auth/login.ts", true],
    ["src/auth", "src/billing", false],
    ["src/**", "**/*.md", true],
    ["src/*.ts", "src/*.md", false],
    ["a*c", "ab*", true],
    ["a*c", "b*", false],
    ["**", "anything", true],
  ])("%j and %j: %j", (a, b, expected) => {
    expect([patternsOverlap(a, b), patternsOverlap(b, a)]).toEqual([expected, expected]);
  });

  it("stays fast with many wildcards", () => {
    const pattern = `${"*a".repeat(200)}/${"**/x/".repeat(100)}b`;
    const started = Date.now();
    expect(patternsOverlap(pattern, `${"a*".repeat(200)}/c`)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

it("agrees with an independent matcher on random patterns", () => {
  // A small, fixed-seed generator, so that a failure can be repeated.
  let seed = 42;
  const pick = <T>(items: readonly T[]): T => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return items[Math.floor((seed / 2_147_483_648) * items.length)] as T;
  };
  const join = (names: readonly string[]) =>
    Array.from({ length: pick([1, 2, 3]) }, () => pick(names)).join("/");
  const toRegExp = (pattern: string) => {
    const source = pattern
      .split("/")
      .map((name) =>
        name === "**" ? "(?:[^/]+/)*" : `${name.replaceAll("*", "[^/]*").replaceAll("?", "[^/]")}/`,
      )
      .join("");
    return new RegExp(`^${source}(?:[^/]+/)*$`);
  };

  const names = ["a", "b", "ab", "ba"];
  const paths = names.flatMap((x) => [
    x,
    ...names.flatMap((y) => [`${x}/${y}`, ...names.map((z) => `${x}/${y}/${z}`)]),
  ]);
  const patterns = Array.from({ length: 150 }, () => join([...names, "*", "**", "a*", "?", "?b"]));
  const covered = patterns.map((pattern) => {
    const expected = paths.filter((path) => toRegExp(pattern).test(`${path}/`));
    expect([pattern, paths.filter((path) => matchesPath(pattern, path))]).toEqual([
      pattern,
      expected,
    ]);
    return new Set(expected);
  });
  // Patterns that cover a common path must overlap.
  patterns.forEach((a, i) => {
    patterns.forEach((b, j) => {
      const common = [...(covered[i] ?? [])].some((path) => covered[j]?.has(path));
      if (common) expect([a, b, patternsOverlap(a, b)]).toEqual([a, b, true]);
    });
  });
});
