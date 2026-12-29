/**
 * Presenting a work item's timeline (docs/domain/activity.md) for a model: who, when, what. The
 * timeline route already resolves names (entries carry snapshots) and honours the token's scope, so
 * this only makes it compact and readable; it never looks anything up.
 */

/** An entry or comment of `GET …/timeline`, as far as the tools read it. */
export interface TimelineEntry {
  id: string;
  kind: string;
  at: string;
  actor: {
    kind: string;
    name: string;
    userId: string | null;
    /** The API token's name; `""` if only its id is known, `null` if no token was involved. */
    viaToken: string | null;
    /** The identity the token acted under (ADR 0118). */
    identity?: { name: string } | null;
  };
  cascaded?: boolean;
  cause?: { kind: string; name: string | null };
  field?: string;
  from?: unknown;
  to?: unknown;
  // Comments
  edited?: boolean;
  editedAt?: string;
  body?: string;
  system?: { key: string; params: Record<string, unknown> };
  /** Comments from GitHub: where they were written. */
  sourceUrl?: string;
}

/** "Anna", "Anna via API token "Home Assistant"", "Claude (for Anna via …)", "Leeroy (system)". */
export function who({ actor }: TimelineEntry): string {
  const kind = actor.kind === "member" ? "" : ` (${actor.kind})`;
  const via =
    actor.viaToken === null
      ? ""
      : actor.viaToken === ""
        ? " via API token"
        : ` via API token "${actor.viaToken}"`;
  if (actor.identity) return `${actor.identity.name} (for ${actor.name}${via})`;
  return `${actor.name}${kind}${via}`;
}

/** A comment, oldest-first readers' form: id, author, times, Markdown body or system message. */
export function presentComment(entry: TimelineEntry) {
  return {
    id: entry.id,
    author: who(entry),
    ...(entry.actor.userId && { authorId: entry.actor.userId }),
    createdAt: entry.at,
    ...(entry.editedAt && { editedAt: entry.editedAt }),
    ...(entry.system
      ? { system: entry.system }
      : { body: entry.body ?? "", ...(entry.sourceUrl && { sourceUrl: entry.sourceUrl }) }),
  };
}

const NONE = "(none)";
const OUT_OF_SCOPE = "a work item outside the token's scope";

interface ItemValue {
  item?: { identifier: string; title: string; deleted?: boolean } | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function itemText(value: unknown): string {
  if (!isObject(value)) return NONE;
  const item = (value as ItemValue).item;
  if (!item) return OUT_OF_SCOPE;
  return `${item.identifier} "${item.title}"${item.deleted ? " (deleted)" : ""}`;
}

/** One side of a change, as text. */
function valueText(field: string, value: unknown): string {
  if (value === null || value === undefined) return NONE;
  if (typeof value === "string") return field === "title" ? `"${value}"` : value;
  if (!isObject(value)) return String(value);
  if (field === "parent" || field === "child") return itemText(value);
  if (field === "area" && typeof value.identifier === "string")
    return `${String(value.name)} (${value.identifier})`;
  return typeof value.name === "string" ? value.name : JSON.stringify(value);
}

function relationText(value: unknown): string {
  if (!isObject(value)) return NONE;
  return `${String(value.view)} ${itemText(value)}`;
}

/** What a `change` entry changed, in one line. */
export function changeText(entry: TimelineEntry): string {
  const field = entry.field ?? "?";
  const { from, to } = entry;
  switch (field) {
    case "description":
      // The text itself is in the work item (get_work_item); the history only says it changed.
      return "changed the description";
    case "labels": {
      const { added = [], removed = [] } = (isObject(to) ? to : {}) as {
        added?: { name: string }[];
        removed?: { name: string }[];
      };
      const parts = [...added.map((l) => `+${l.name}`), ...removed.map((l) => `-${l.name}`)];
      return `labels: ${parts.join(", ") || NONE}`;
    }
    case "child":
      return from === null || from === undefined
        ? `child added: ${itemText(to)}`
        : `child removed: ${itemText(from)}`;
    case "relation":
      if (from === null || from === undefined) return `relation added: ${relationText(to)}`;
      if (to === null || to === undefined) return `relation removed: ${relationText(from)}`;
      return `relation: ${relationText(from)} → ${relationText(to)}`;
    default:
      return `${field}: ${valueText(field, from)} → ${valueText(field, to)}`;
  }
}

const DELETED_COMMENT: Record<string, string> = {
  own: "deleted their own comment",
  other: "deleted someone else's comment",
  system: "deleted a system comment",
};

/** An entry of the activity stream: `by`, `at` and, per kind, what happened. */
export function presentTimelineEntry(entry: TimelineEntry) {
  const base = { id: entry.id, at: entry.at, by: who(entry) };
  switch (entry.kind) {
    case "comment":
      return {
        ...base,
        kind: "comment",
        ...(entry.editedAt && { editedAt: entry.editedAt }),
        ...(entry.system
          ? { system: entry.system }
          : { body: entry.body ?? "", ...(entry.sourceUrl && { sourceUrl: entry.sourceUrl }) }),
      };
    case "created":
      return { ...base, kind: "created", what: "created the work item" };
    case "archived":
      return { ...base, kind: "archived", what: "archived the work item" };
    case "restored":
      return { ...base, kind: "restored", what: "restored the work item from the archive" };
    case "comment_deleted":
      return {
        ...base,
        kind: "comment_deleted",
        what:
          DELETED_COMMENT[(entry.to as { whose?: string } | null)?.whose ?? ""] ??
          "deleted a comment",
      };
    default:
      return {
        ...base,
        kind: "change",
        what: changeText(entry),
        ...(entry.cascaded && {
          followUp: true,
          ...(entry.cause && {
            cause: entry.cause.name
              ? `${entry.cause.kind} "${entry.cause.name}"`
              : entry.cause.kind,
          }),
        }),
      };
  }
}
