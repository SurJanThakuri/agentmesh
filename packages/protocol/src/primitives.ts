import { z } from "zod";

/** Entity identifier. Lowercase only, because stored IDs are compared as plain text. */
export const uuidSchema = z.uuid().lowercase();
export type Uuid = z.infer<typeof uuidSchema>;

/**
 * UTC timestamp in the exact shape of `Date.prototype.toISOString()`.
 * Fixed millisecond precision makes text order equal to chronological order.
 */
export const utcTimestampSchema = z.iso.datetime({ precision: 3 });
export type UtcTimestamp = z.infer<typeof utcTimestampSchema>;
