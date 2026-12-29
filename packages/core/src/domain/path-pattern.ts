/** Matches zero or more elements when it is `many`, and otherwise one element. */
type Element<T> = { many: true } | { many: false; value: T };
/** One character, or undefined for `?`. */
type Character = string | undefined;
type Name = readonly Element<Character>[];
type Pattern = readonly Element<Name>[];

const many = { many: true } as const;
const one = <T>(value: T): Element<T> => ({ many: false, value });

/** Whether a pattern covers a repository-relative path. Letter case is ignored. */
export function matchesPath(pattern: string, path: string): boolean {
  return intersect(parsePattern(pattern), literalPath(path), namesIntersect);
}

/** Whether any path could be covered by both patterns. */
export function patternsOverlap(a: string, b: string): boolean {
  return intersect(parsePattern(a), parsePattern(b), namesIntersect);
}

/**
 * Case is ignored because Windows and macOS usually treat names that differ only by case as one
 * file. For a warning, that is a better mistake than missing a real overlap.
 */
const normalize = (text: string) => text.normalize("NFC").toLowerCase();

function parsePattern(pattern: string): Pattern {
  const names = normalize(pattern)
    .split("/")
    .map((name): Element<Name> => {
      if (name === "**") return many;
      return one(
        Array.from(name, (character) => {
          if (character === "*") return many;
          return one(character === "?" ? undefined : character);
        }),
      );
    });
  // A pattern also covers everything below what it matches.
  return [...names, many];
}

function literalPath(path: string): Pattern {
  return normalize(path)
    .split("/")
    .map((name) => one(Array.from(name, (character) => one(character))));
}

const namesIntersect = (a: Name, b: Name) => intersect(a, b, charactersIntersect);
const charactersIntersect = (a: Character, b: Character) =>
  a === undefined || b === undefined || a === b;

/**
 * Whether some sequence matches both `a` and `b`. Works backwards through every pair of positions,
 * so the cost is bounded by the two lengths however many wildcards there are.
 */
function intersect<T>(
  a: readonly Element<T>[],
  b: readonly Element<T>[],
  elementsIntersect: (a: T, b: T) => boolean,
): boolean {
  // after[j] answers for a[i + 1..] and b[j..]; current[j] answers for a[i..] and b[j..].
  let after: boolean[] = [];
  for (let i = a.length; i >= 0; i--) {
    const current: boolean[] = [];
    for (let j = b.length; j >= 0; j--) {
      const left = a[i];
      const right = b[j];
      if (!left && !right) current[j] = true;
      else if (left?.many) current[j] = Boolean(after[j]) || (!!right && Boolean(current[j + 1]));
      else if (right?.many) current[j] = Boolean(current[j + 1]) || (!!left && Boolean(after[j]));
      else if (!left || !right) current[j] = false;
      else current[j] = Boolean(after[j + 1]) && elementsIntersect(left.value, right.value);
    }
    after = current;
  }
  return after[0] ?? false;
}
