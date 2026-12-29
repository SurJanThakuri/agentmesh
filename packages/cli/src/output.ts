/** What a command produced: `data` for `--json`, `text` for people. */
export interface Result {
  data: unknown;
  text: string;
  exitCode?: number;
}

/**
 * Removes control characters, and characters that reorder text. Agents write titles and file
 * names, which could otherwise change what the terminal shows.
 */
export function clean(text: string): string {
  return text.replace(
    /[^\P{Cc}\n\t]|[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu,
    "",
  );
}

/** For names within a sentence or list, where a line break could imitate other output. */
export const oneLine = (text: string): string => clean(text).replaceAll(/\s+/g, " ");

export function table(headers: string[], rows: string[][]): string {
  const cells = [headers, ...rows].map((row) => row.map(oneLine));
  const widths = headers.map((_, column) =>
    Math.max(...cells.map((row) => row[column]?.length ?? 0)),
  );
  return cells
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

/** A list as a table, or a sentence when it is empty. */
export function list<T>(
  items: readonly T[],
  empty: string,
  headers: string[],
  row: (item: T) => string[],
): Result {
  return { data: items, text: items.length === 0 ? empty : table(headers, items.map(row)) };
}

/** Label and value pairs, without the ones that have no value. */
export function fields(entries: [label: string, value: string | number | undefined][]): string {
  const present = entries.flatMap(([label, value]) =>
    value === undefined || value === "" ? [] : [[label, String(value)] as const],
  );
  const width = Math.max(...present.map(([label]) => label.length)) + 1;
  return present.map(([label, value]) => `${`${label}:`.padEnd(width)} ${value}`).join("\n");
}

/** Enough of an ID to recognize it. Commands accept any unique start of an ID. */
export const short = (id: string | undefined): string => id?.slice(0, 8) ?? "";
