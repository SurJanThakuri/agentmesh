import { existsSync, lstatSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { GitError } from "./errors.js";

export function samePath(a: string, b: string): boolean {
  return relative(a, b) === "";
}

/** Whether `path` is strictly inside `parent`. Both must be absolute, with symlinks resolved. */
export function isInside(parent: string, path: string): boolean {
  const between = relative(parent, path);
  return (
    between !== "" && between !== ".." && !between.startsWith(`..${sep}`) && !isAbsolute(between)
  );
}

/** Creates `directory` if needed and returns a free path in it, refusing to leave the repository. */
export async function prepareWorktreePath(
  repositoryRoot: string,
  directory: string,
  name: string,
): Promise<string> {
  const root = await realPath(repositoryRoot);
  const requested = resolve(root, directory);
  assertInsideRepository(root, requested);

  // Follow symlinks before creating anything, so that nothing is created outside.
  let existing = requested;
  while (!entryExists(existing)) existing = dirname(existing);
  const parent = resolve(await realPath(existing), relative(existing, requested));
  assertInsideRepository(root, parent);

  await mkdir(parent, { recursive: true });
  // Without this, `git add` in the main working tree would pick up the worktrees.
  await writeFile(join(parent, ".gitignore"), "*\n", { flag: "wx" }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });

  const path = resolve(parent, name);
  if (dirname(path) !== parent) {
    throw new GitError("UNSAFE_PATH", `${name} is not a valid directory name`);
  }
  if (entryExists(path)) throw new GitError("PATH_EXISTS", `${path} already exists`);
  return path;
}

function assertInsideRepository(root: string, path: string): void {
  if (path !== root && !isInside(root, path)) {
    throw new GitError("UNSAFE_PATH", `${path} is outside the repository`);
  }
  const gitDirectory = join(root, ".git");
  if (path === root || samePath(gitDirectory, path) || isInside(gitDirectory, path)) {
    throw new GitError("UNSAFE_PATH", `Worktrees cannot be created directly in ${path}`);
  }
}

/** Finds Git's records of a worktree from the repository, without trusting the worktree. */
export async function findGitDirectory(commonDirectory: string, path: string): Promise<string> {
  const records = join(commonDirectory, "worktrees");
  for (const name of await readdir(records).catch(() => [])) {
    const directory = join(records, name);
    const link = await readFile(join(directory, "gitdir"), "utf8").catch(() => undefined);
    if (link !== undefined && samePath(dirname(resolve(directory, link.trimEnd())), path)) {
      return directory;
    }
  }
  throw new GitError("UNSAFE_PATH", `${path} is not a worktree of this repository`);
}

/**
 * Of the paths that Git is about to create, returns those where something else exists, which Git
 * would overwrite. `replaced` are tracked paths that Git removes at the same time.
 */
export async function findObstacles(
  root: string,
  created: readonly string[],
  replaced: readonly string[],
): Promise<string[]> {
  // Windows and macOS treat names that differ only by case as the same file.
  const fold = (path: string) => (process.platform === "linux" ? path : path.toLowerCase());
  const expected = new Set(replaced.map(fold));
  const obstacles = new Set<string>();
  for (const path of created) {
    const names = path.split("/");
    for (let depth = 1; depth <= names.length; depth += 1) {
      const current = names.slice(0, depth).join("/");
      const entry = lstatSync(join(root, current), { throwIfNoEntry: false });
      if (!entry) break;
      if (entry.isDirectory()) {
        if (depth < names.length) continue;
        const inside = await readdir(join(root, current), { recursive: true, withFileTypes: true });
        for (const item of inside) {
          const file = relative(root, join(item.parentPath, item.name)).replaceAll(sep, "/");
          if (!item.isDirectory() && !expected.has(fold(file))) obstacles.add(file);
        }
      } else if (!expected.has(fold(current))) {
        obstacles.add(current);
      }
      break;
    }
  }
  return [...obstacles].sort();
}

/** Resolves symlinks, and also Windows short names, which Git would report differently. */
export async function realPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (cause) {
    throw new GitError("UNSAFE_PATH", `${path} could not be resolved`, { cause });
  }
}

/** Unlike `existsSync`, this is also true for a broken symlink. */
function entryExists(path: string): boolean {
  return existsSync(path) || lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}
