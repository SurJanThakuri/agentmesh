import type { ChangedFile } from "@agentmesh-dev/core";

/** Splits output in which every item ends with a NUL byte. */
function splitNul(output: string): string[] {
  const items = output.split("\0");
  items.pop();
  return items;
}

export interface WorktreeEntry {
  path: string;
  head: string;
  /** The checked-out branch as a full ref name. */
  branch: string | undefined;
  bare: boolean;
  prunable: boolean;
  lockReason: string | undefined;
}

/** Parses `git worktree list --porcelain -z`. The main working tree always comes first. */
export function parseWorktreeList(output: string): WorktreeEntry[] {
  return output
    .split("\0\0")
    .filter((block) => block !== "")
    .map((block) => {
      const attributes = new Map(
        block.split("\0").map((line) => {
          const space = line.indexOf(" ");
          return space === -1 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)];
        }),
      );
      return {
        path: attributes.get("worktree") ?? "",
        head: attributes.get("HEAD") ?? "",
        branch: attributes.get("branch"),
        bare: attributes.has("bare"),
        prunable: attributes.has("prunable"),
        lockReason: attributes.get("locked"),
      };
    });
}

export interface StatusOutput {
  head: string;
  branch: string | undefined;
  changed: string[];
  untracked: string[];
  ignored: string[];
}

/** Parses `git status --porcelain=v2 -z --branch`. */
export function parseStatus(output: string): StatusOutput {
  const status: StatusOutput = {
    head: "",
    branch: undefined,
    changed: [],
    untracked: [],
    ignored: [],
  };
  const items = splitNul(output)[Symbol.iterator]();
  for (const item of items) {
    // Paths may contain spaces, so skip a fixed number of fields to reach them.
    const afterFields = (count: number) => item.split(" ").slice(count).join(" ");
    switch (item[0]) {
      case "#":
        if (item.startsWith("# branch.oid ")) status.head = afterFields(2);
        if (item.startsWith("# branch.head ") && afterFields(2) !== "(detached)") {
          status.branch = afterFields(2);
        }
        break;
      case "1":
        status.changed.push(afterFields(8));
        break;
      case "2":
        status.changed.push(afterFields(9));
        items.next(); // The original path of a rename.
        break;
      case "u":
        status.changed.push(afterFields(10));
        break;
      case "?":
        status.untracked.push(afterFields(1));
        break;
      case "!":
        status.ignored.push(afterFields(1));
        break;
      default:
        throw new Error(`Unexpected git status output: ${item}`);
    }
  }
  return status;
}

/**
 * Files in the index whose changes `git status` does not show: those the user told Git to ignore,
 * and submodules. Parses `git ls-files -v --stage -z`.
 */
export function parseUnwatched(output: string): string[] {
  return splitNul(output).flatMap((item) => {
    const [fields = "", ...path] = item.split("\t");
    const [tag = "", mode] = fields.split(" ");
    const hidden = tag === "S" || tag !== tag.toUpperCase();
    return hidden || mode === "160000" ? [path.join("\t")] : [];
  });
}

/** Parses `git diff --raw --numstat -z`, which lists every change and then every line count. */
export function parseDiff(output: string): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  const items = splitNul(output)[Symbol.iterator]();
  const next = () => items.next().value ?? "";

  for (const item of items) {
    if (item.startsWith(":")) {
      const kind = item.split(" ").at(-1)?.[0];
      const first = next();
      if (kind === "R") {
        const path = next();
        files.set(path, { path, previousPath: first, change: "renamed" });
      } else if (kind === "C") {
        const path = next();
        files.set(path, { path, change: "added" });
      } else {
        const change = kind === "A" ? "added" : kind === "D" ? "deleted" : "modified";
        files.set(first, { path: first, change });
      }
    } else {
      const [additions = "", deletions = "", ...rest] = item.split("\t");
      let path = rest.join("\t");
      if (path === "") {
        next(); // The original path of a rename.
        path = next();
      }
      const file = files.get(path);
      // Binary files have "-" instead of counts.
      if (file && additions !== "-") {
        file.additions = Number(additions);
        file.deletions = Number(deletions);
      }
    }
  }
  return [...files.values()];
}
