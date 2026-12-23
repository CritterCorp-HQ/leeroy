/**
 * The part of GitHub's REST API the connection needs. Knows nothing about the database; `fetch`
 * is injected. The token only ever goes to `api.github.com`.
 */
import type { GitHubErrorCode, IssueState } from "@leeroy/core";
import { z } from "zod";

export const GITHUB_API = "https://api.github.com";
const PAGE_SIZE = 100;
/** Stops a runaway pagination; 100 000 entries are far beyond any repository meant here. */
const MAX_PAGES = 1000;
const TIMEOUT_MS = 30_000;

export class GitHubError extends Error {
  readonly code: GitHubErrorCode;
  /** For `rate_limited`: not before this time. */
  readonly retryAt: Date | null;
  constructor(code: GitHubErrorCode, message: string, retryAt: Date | null = null) {
    super(message);
    this.code = code;
    this.retryAt = retryAt;
  }
}

const user = z.object({ login: z.string(), type: z.string() }).nullable();

const issue = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.enum(["open", "closed"]),
  state_reason: z.string().nullish(),
  user,
  repository_url: z.string(),
  created_at: z.string(),
  /** How many comments it has. */
  comments: z.number().int().optional(),
  /** Present on pull requests, which the issue endpoints list as well. */
  pull_request: z.unknown().optional(),
});
export type GitHubIssue = z.infer<typeof issue>;

const comment = z.object({
  id: z.number().int(),
  body: z.string().nullish(),
  user,
  html_url: z.string(),
  issue_url: z.string(),
  created_at: z.string(),
});
export type GitHubComment = z.infer<typeof comment>;

const repository = z.object({
  id: z.number().int(),
  full_name: z.string(),
  has_issues: z.boolean(),
});
export interface GitHubRepository {
  id: string;
  fullName: string;
  hasIssues: boolean;
}

/** An issue asked for on its own: still there, or no longer in this repository. */
export type IssueLookup =
  | { kind: "found"; issue: GitHubIssue }
  | { kind: "gone"; reason: "deleted" | "transferred" };

export function createGitHubClient({
  token,
  fetch,
  now = () => new Date(),
}: {
  token: string;
  fetch: typeof globalThis.fetch;
  now?: () => Date;
}) {
  async function request(url: string, init: { method?: string; body?: unknown } = {}) {
    // Paginated links come from the response: never send the token anywhere else.
    if (!url.startsWith(`${GITHUB_API}/`))
      throw new GitHubError("invalid_response", "GitHub pointed to another host.");
    let response: Response;
    try {
      response = await fetch(url, {
        method: init.method ?? "GET",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "Leeroy",
          "x-github-api-version": "2022-11-28",
          ...(init.body !== undefined && { "content-type": "application/json" }),
        },
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new GitHubError("unreachable", error instanceof Error ? error.message : String(error));
    }
    return response;
  }

  async function failure(response: Response): Promise<GitHubError> {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    const message = `${response.status} ${typeof body?.message === "string" ? body.message.slice(0, 300) : response.statusText}`;
    if (response.status === 401) return new GitHubError("unauthorized", message);
    const after = Number(response.headers.get("retry-after"));
    const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
    if (
      (response.status === 403 || response.status === 429) &&
      (after > 0 || exhausted || response.status === 429 || /rate limit/i.test(message))
    ) {
      const reset = Number(response.headers.get("x-ratelimit-reset"));
      const retryAt =
        after > 0
          ? new Date(now().getTime() + after * 1000)
          : exhausted && reset > 0
            ? new Date(reset * 1000)
            : new Date(now().getTime() + 60_000);
      return new GitHubError("rate_limited", message, retryAt);
    }
    if (response.status === 403) return new GitHubError("forbidden", message);
    if (response.status === 404 || response.status === 410)
      return new GitHubError("not_found", message);
    return new GitHubError("unreachable", message);
  }

  async function parse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    const body = await response.json().catch(() => undefined);
    const parsed = schema.safeParse(body);
    if (!parsed.success)
      throw new GitHubError("invalid_response", "GitHub answered in an unexpected form.");
    return parsed.data;
  }

  /** All pages of a list, following the `Link` header. */
  async function list<T>(path: string, item: z.ZodType<T>): Promise<T[]> {
    const all: T[] = [];
    let url: string | null = `${GITHUB_API}${path}`;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const response: Response = await request(url);
      if (!response.ok) throw await failure(response);
      all.push(...(await parse(response, z.array(item))));
      url = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1] ?? null;
    }
    return all;
  }

  return {
    /** Whether GitHub accepts the token at all. */
    async checkToken() {
      const response = await request(`${GITHUB_API}/rate_limit`);
      if (!response.ok) throw await failure(response);
    },

    async repository(name: string): Promise<GitHubRepository> {
      const response = await request(`${GITHUB_API}/repos/${name}`);
      if (!response.ok) throw await failure(response);
      const found = await parse(response, repository);
      return { id: String(found.id), fullName: found.full_name, hasIssues: found.has_issues };
    },

    /** Fails when the token may not read the issues. */
    async checkIssues(name: string) {
      const response = await request(`${GITHUB_API}/repos/${name}/issues?per_page=1`);
      if (!response.ok) throw await failure(response);
    },

    openIssues: (name: string) =>
      list(`/repos/${name}/issues?state=open&per_page=${PAGE_SIZE}`, issue),

    updatedIssues: (name: string, since: Date) =>
      list(
        `/repos/${name}/issues?state=all&sort=updated&direction=asc&since=${since.toISOString()}&per_page=${PAGE_SIZE}`,
        issue,
      ),

    comments: (name: string, number: number) =>
      list(`/repos/${name}/issues/${number}/comments?per_page=${PAGE_SIZE}`, comment),

    /** Comments of all issues (and pull requests) of the repository changed since then. */
    updatedComments: (name: string, since: Date) =>
      list(
        `/repos/${name}/issues/comments?sort=updated&direction=asc&since=${since.toISOString()}&per_page=${PAGE_SIZE}`,
        comment,
      ),

    /** The only thing ever written to GitHub: whether an issue is open or closed, and why. */
    async setIssueState(name: string, number: number, state: IssueState) {
      const response = await request(`${GITHUB_API}/repos/${name}/issues/${number}`, {
        method: "PATCH",
        body:
          state === "open"
            ? { state: "open", state_reason: "reopened" }
            : { state: "closed", state_reason: state },
      });
      if (!response.ok) throw await failure(response);
    },

    async issue(name: string, number: number): Promise<IssueLookup> {
      const response = await request(`${GITHUB_API}/repos/${name}/issues/${number}`);
      if (response.status === 404 || response.status === 410)
        return { kind: "gone", reason: "deleted" };
      if (!response.ok) throw await failure(response);
      const found = await parse(response, issue);
      // A transferred issue redirects to its new home.
      const here =
        found.repository_url.toLowerCase() === `${GITHUB_API}/repos/${name}`.toLowerCase() &&
        found.number === number;
      return here ? { kind: "found", issue: found } : { kind: "gone", reason: "transferred" };
    },
  };
}
export type GitHubClient = ReturnType<typeof createGitHubClient>;

export const isBot = (author: GitHubIssue["user"]) => author?.type === "Bot";
export const isPullRequest = (entry: GitHubIssue) => entry.pull_request !== undefined;
/** Accounts that were deleted on GitHub show up as `ghost` there too. */
export const loginOf = (author: GitHubIssue["user"]) => author?.login ?? "ghost";
