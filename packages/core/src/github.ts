/**
 * GitHub connections (docs/domain/github.md, ADR 0112): the rules that need no I/O.
 */
import { MAX_NAME_LENGTH, normalizeName } from "./structure.ts";
import { MAX_TITLE_LENGTH, MAX_WORK_ITEM_DESCRIPTION_LENGTH } from "./work-items.ts";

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
