/**
 * GitHub connections (docs/domain/github.md, ADR 0112): the rules that need no I/O.
 */
import { MAX_NAME_LENGTH, normalizeName } from "./structure.ts";
import {
  MAX_TITLE_LENGTH,
  MAX_WORK_ITEM_DESCRIPTION_LENGTH,
  type StatusGroup,
} from "./work-items.ts";

/** A duplicate is marked or mentioned, never skipped: every issue needs its own work item. */
export const GITHUB_DUPLICATE_MODES = ["mark", "comment"] as const;
export type GitHubDuplicateMode = (typeof GITHUB_DUPLICATE_MODES)[number];

/** How often a connection is synced. */
export const GITHUB_SYNC_INTERVAL_MS = 5 * 60_000;
export const MAX_GITHUB_ACCESSES = 20;
export const MAX_GITHUB_CONNECTIONS = 50;
export const MAX_GITHUB_TOKEN_LENGTH = 500;

export const normalizeGitHubAccessName = (name: string) => normalizeName(name, MAX_NAME_LENGTH);

/** Why a sync failed, for the UI to explain. */
export const GITHUB_ERROR_CODES = [
  "unauthorized",
  "forbidden",
  "not_found",
  "rate_limited",
  "unreachable",
  "invalid_response",
  "token_unreadable",
  "configuration",
  "internal",
] as const;
export type GitHubErrorCode = (typeof GITHUB_ERROR_CODES)[number];

/** `owner/name` from what a person types: the short form or the repository's address. */
export function parseRepository(value: string): string | null {
  const path = value
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  const match = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(path);
  if (!match || match[2] === "." || match[2] === "..") return null;
  return `${match[1]}/${match[2]}`;
}

export const issueUrl = (repository: string, number: number) =>
  `https://github.com/${repository}/issues/${number}`;

/** A title from GitHub, shortened to what a work item takes. */
export function githubTitle(title: string): string {
  const text = title.replace(/\s+/g, " ").trim();
  if (text === "") return "–";
  const characters = [...text];
  return characters.length <= MAX_TITLE_LENGTH
    ? text
    : `${characters.slice(0, MAX_TITLE_LENGTH - 1).join("")}…`;
}

/** A text from GitHub within `max`; a longer one is cut and links to the original. */
export function shortenGitHubText(text: string, url: string, max: number): string {
  if (text.length <= max) return text;
  const more = `\n\n[…](${url})`;
  // Not between the halves of a surrogate pair.
  return `${text.slice(0, max - more.length).replace(/[\uD800-\uDBFF]$/, "")}${more}`;
}

export const githubDescription = (text: string, url: string) =>
  shortenGitHubText(text, url, MAX_WORK_ITEM_DESCRIPTION_LENGTH);

/**
 * What an issue and its work item can say about being done: open, or closed as one of GitHub's
 * two reasons. `duplicate` counts as not planned.
 */
export type IssueState = "open" | "completed" | "not_planned";

export const issueStateOfGroup = (group: StatusGroup): IssueState =>
  group === "completed" ? "completed" : group === "cancelled" ? "not_planned" : "open";

export const issueStateOfGitHub = (state: "open" | "closed", reason: string | null): IssueState =>
  state === "open"
    ? "open"
    : reason === "not_planned" || reason === "duplicate"
      ? "not_planned"
      : "completed";

/**
 * Who follows whom. `synced` is the work item's state and `seen` the issue's at the last sync,
 * `item` and `issue` are theirs now. If both changed, Leeroy wins; if the side to change already
 * matches, nothing happens. A change the sync made itself is recorded as synced and seen, so it
 * never travels back.
 */
export function reconcileIssueState({
  synced,
  seen,
  item,
  issue,
}: {
  synced: IssueState;
  seen: IssueState;
  item: IssueState;
  issue: IssueState;
}): "close_or_reopen_issue" | "move_work_item" | "nothing" {
  if (item !== synced) return item === issue ? "nothing" : "close_or_reopen_issue";
  if (issue !== seen) return item === issue ? "nothing" : "move_work_item";
  return "nothing";
}
