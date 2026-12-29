import { z } from "zod";

/**
 * A pattern for repository-relative paths. `*` matches within one name, `**` matches any number of
 * directories, and `?` matches one character. Everything else is literal, including the brackets
 * in paths such as `app/[id]/page.tsx`. A pattern also covers everything below what it matches.
 *
 * Stored in one form on every platform: forward slashes, with no leading `./` or trailing slash.
 */
export const pathPatternSchema = z
  .string()
  .max(1_000)
  .transform((pattern) =>
    pattern
      .trim()
      .normalize("NFC")
      .replaceAll("\\", "/")
      .replace(/^(?:\.\/+)+/, "")
      .replace(/\/{2,}/g, "/")
      .replace(/(?<=[^/])\/$/, ""),
  )
  .refine((pattern) => pattern !== "" && pattern !== ".", {
    error: "Must not be empty. Use ** for the whole repository",
  })
  .refine((pattern) => !/^(?:\/|[a-z]:)/i.test(pattern), {
    error: "Must be relative to the repository root",
  })
  .refine((pattern) => !pattern.split("/").some((name) => name === "." || name === ".."), {
    error: "Must not contain . or .. as a directory",
  });
