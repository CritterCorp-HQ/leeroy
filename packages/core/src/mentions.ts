/**
 * Mentions of members in Markdown text (ADR 0116): an ordinary link with its own scheme,
 * `[@Name](mention:<userId>)`. The id names the member; the name is what it was when written.
 */

const SCHEME = "mention:";
const HREF = /^mention:([A-Za-z0-9_-]{1,64})$/;

/** The member a link address mentions; `null` when it is no mention. */
export const mentionedUserId = (href: string): string | null => HREF.exec(href)?.[1] ?? null;

export const mentionHref = (userId: string) => `${SCHEME}${userId}`;

/** The Markdown for a mention, with what would end or format the link text escaped. */
export const mentionMarkdown = (name: string, userId: string) =>
  `[@${name.replace(/[\\[\]*_`<&~]/g, "\\$&")}](${mentionHref(userId)})`;

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("de");

/** Whether typing `query` finds the name: any part of it, ignoring case and accents. */
export const nameMatches = (name: string, query: string) => fold(name).includes(fold(query));

/**
 * The text with every mention replaced by a nameless one, for readers who must not learn who is
 * meant (public pages).
 */
export const anonymizeMentions = (markdown: string) =>
  markdown.replace(/\[(?:\\.|[^\\[\]])*\]\(\s*mention:[^)]*\)/g, `[@…](${SCHEME}-)`);

/** Whether the position in Markdown source is inside a code block or inline code. */
export function isInCode(markdown: string, position: number): boolean {
  const lines = markdown.slice(0, position).split("\n");
  const current = lines.pop() ?? "";
  let fence: string | null = null;
  for (const line of lines) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!mark) continue;
    if (fence === null) fence = mark;
    else if (mark.startsWith(fence)) fence = null;
  }
  if (fence !== null) return true;
  // Indented code starts after a blank line.
  if (/^( {4}|\t)/.test(current)) {
    let above = lines.length - 1;
    while (above >= 0 && /^( {4}|\t)/.test(lines[above] as string)) above--;
    if (above < 0 || (lines[above] as string).trim() === "") return true;
  }
  // An odd number of backtick runs of one length leaves a code span open.
  const open = new Map<number, number>();
  for (const run of current.match(/`+/g) ?? [])
    open.set(run.length, (open.get(run.length) ?? 0) + 1);
  return [...open.values()].some((count) => count % 2 === 1);
}
