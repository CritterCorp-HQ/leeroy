/** What the text before the cursor asks to have suggested. Pure, so it is testable on its own. */

export interface Trigger {
  /** Where the typed text to replace begins, as an index into the given text. */
  start: number;
  query: string;
}

/** A trigger starts a word: nothing before it, a space, a bracket or a quotation mark. */
const BEFORE = String.raw`(?<![^\s(\[{"'„“])`;
/** `#` and a title or identifier. `# ` stays a heading. */
const HASH = new RegExp(`${BEFORE}#([^\\s#\\0][^#\\0]{0,59})$`, "u");
/** An area key with its hyphen, as far as the number is typed. */
const KEY = new RegExp(`${BEFORE}([A-Z][A-Z0-9]{1,4})-\\d{0,9}$`, "u");

export function findReferenceTrigger(before: string, areaKeys: readonly string[]): Trigger | null {
  const key = KEY.exec(before);
  if (key && areaKeys.includes(key[1] as string)) return { start: key.index, query: key[0] };
  const hash = HASH.exec(before);
  return hash ? { start: hash.index, query: hash[1] as string } : null;
}

/** `@` at the start of a word, and what is typed of a name. Not in an e-mail address. */
const MENTION = new RegExp(`${BEFORE}@([^\\s@\\0][^@\\0]{0,40})?$`, "u");

export function findMentionTrigger(before: string): Trigger | null {
  const match = MENTION.exec(before);
  return match ? { start: match.index, query: match[1] ?? "" } : null;
}
