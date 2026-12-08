/** Rules for areas and sub-areas (docs/domain/structure.md). Pure: server and web share them. */

export const MAX_NAME_LENGTH = 80;
export const MAX_DESCRIPTION_LENGTH = 10_000;
export const MIN_KEY_LENGTH = 2;
export const MAX_KEY_LENGTH = 5;

/** The 12 Mantine colors offered for areas and labels; no color at all shows as gray. */
export const COLOR_NAMES = [
  "red",
  "pink",
  "grape",
  "violet",
  "indigo",
  "blue",
  "cyan",
  "teal",
  "green",
  "lime",
  "yellow",
  "orange",
] as const;
export type ColorName = (typeof COLOR_NAMES)[number];

/** Trims a name and collapses inner whitespace; `null` if blank or longer than `max`. */
export function normalizeName(name: string, max = MAX_NAME_LENGTH): string | null {
  const normalized = name.trim().replace(/\s+/g, " ");
  return normalized === "" || [...normalized].length > max ? null : normalized;
}

/** What two names must differ in to count as different (case-insensitive after trimming). */
export const nameIdentity = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

const KEY_PATTERN = /^[A-Z][A-Z0-9]{1,4}$/;

/** Upper-cases and trims a key; `null` unless it is 2–5 uppercase letters or digits starting with a letter. */
export function normalizeAreaKey(key: string): string | null {
  const normalized = key.trim().toUpperCase();
  return KEY_PATTERN.test(normalized) ? normalized : null;
}

/** A key suggested for a new area's name: initials of several words, else the first letters. */
export function suggestAreaKey(name: string): string {
  const words = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((word) => word !== "");
  if (words.length === 0) return "";
  const raw =
    words.length > 1 ? words.map((word) => word[0]).join("") : (words[0] ?? "").slice(0, 3);
  const key = raw.replace(/^[0-9]+/, "").slice(0, MAX_KEY_LENGTH);
  return key.length >= MIN_KEY_LENGTH ? key : "";
}

const EMOJI = /\p{Extended_Pictographic}|^\p{Regional_Indicator}{2}$|^[0-9#*]️?⃣$/u;

/** Whether `value` is exactly one emoji grapheme (a flag, a keycap or a ZWJ sequence count as one). */
export function isSingleEmoji(value: string): boolean {
  const segments = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)];
  return segments.length === 1 && EMOJI.test(value);
}

/**
 * A member's own order merged with what exists. `ids` are all current ids in creation order,
 * `ordered` is the member's stored order. Ids in `ordered` come first in that order (ids that are
 * gone are dropped), new ids follow in creation order.
 */
export function mergeOrder(ids: readonly string[], ordered: readonly string[]): string[] {
  const existing = new Set(ids);
  const first = [...new Set(ordered)].filter((id) => existing.has(id));
  const placed = new Set(first);
  return [...first, ...ids.filter((id) => !placed.has(id))];
}
