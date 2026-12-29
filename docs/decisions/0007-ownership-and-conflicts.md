# 0007: Ownership and conflict detection

**Status:** accepted, 2026-12-28

## Decisions

- **Reports state only what was measured.** Two workspaces changing one file is a `file_overlap`, a warning. A `merge_conflict` is reported only when Git itself cannot merge the commits. Nothing claims that work which merges cleanly also works together.
- **Merges are simulated with `git merge-tree`** (Git 2.38 or newer). It touches no branch, index or working file. It can leave unreferenced objects in the repository, which Git cleans up itself.
- **Every pair of workspaces is merged**, not only pairs sharing a path, because a file in one can collide with a directory in another. The cost grows with the square of the number of workspaces.
- **A workspace's changes are measured from where it left the target branch**, not from its original base. Commits it merged in from the target are not its own.
- **Problems keep one record.** Repeated detections update it, and it is resolved when the problem disappears. If a workspace could not be checked, conflicts involving it stay open. An ignored conflict returns only if its severity or files change.

| Type                  | Meaning                                                        | Severity                                         |
| --------------------- | -------------------------------------------------------------- | ------------------------------------------------ |
| `merge_conflict`      | Git cannot merge two workspaces, or one with the target        | high                                             |
| `file_overlap`        | Two workspaces changed the same file                           | medium if uncommitted work is involved, else low |
| `dependency_conflict` | A workspace lacks commits from a prerequisite task's workspace | medium                                           |
| `stale_base`          | The target branch has commits that the workspace lacks         | medium if both changed the same file, else low   |
| `ownership_overlap`   | Active tasks declared incompatible patterns                    | medium if both are exclusive, else low           |

## Path patterns

- Only `*`, `**` and `?` are special. Brackets are literal, because paths such as `app/[id]/page.tsx` are common.
- A pattern also covers everything below what it matches, so `src/auth` covers the whole directory.
- Letter case is ignored, since Windows and macOS usually treat such names as the same file.
- `advisory` declarations never conflict. `shared` ones conflict only with `exclusive` ones.

## Limits

- Uncommitted work is compared by path only. Its merge result is unknown until it is committed.
- A workspace changing files that another task owns is not reported. The specification defines ownership overlap by declarations alone. `listForPath` can answer the question for one path.
- `dependency_conflict` shows that commits are missing, not that an interface changed.
