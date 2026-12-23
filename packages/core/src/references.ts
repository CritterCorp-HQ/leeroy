/** References to work items in Markdown text (ADR 0114). Pure: server and web share it. */

/** An area key, a hyphen and a number; upper case and a whole word only. */
const REFERENCE =
  /(?<![\p{L}\p{N}_]|[\p{L}\p{N}]-)[A-Z][A-Z0-9]{1,4}-[1-9]\d{0,8}(?![\p{L}\p{N}_]|-[\p{L}\p{N}])/gu;

export interface ReferenceMatch {
  start: number;
  end: number;
  identifier: string;
}

export function findReferences(text: string): ReferenceMatch[] {
  return [...text.matchAll(REFERENCE)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    identifier: match[0],
  }));
}

/** The parts of an identifier, in any case; `null` when the text is none. */
export function parseIdentifier(text: string): { key: string; number: number } | null {
  const match = /^([A-Za-z][A-Za-z0-9]{1,4})-([1-9]\d{0,8})$/.exec(text.trim());
  return match ? { key: (match[1] as string).toUpperCase(), number: Number(match[2]) } : null;
}

/** The id in the URL of a work item of this workspace on this instance; otherwise `null`. */
export function workItemIdFromUrl(url: string, origin: string, workspaceId: string): string | null {
  const prefix = `${origin}/workspaces/${workspaceId}/work-items/`;
  if (!url.startsWith(prefix)) return null;
  const id = url.slice(prefix.length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}
