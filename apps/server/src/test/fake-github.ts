/**
 * GitHub as far as the connection talks to it, in memory and behind an injected `fetch`. Times are
 * real ones unless a test sets them, so `since` queries behave as on GitHub.
 */
export interface FakeIssue {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  state_reason: string | null;
  user: { login: string; type: string };
  created_at: string;
  updated_at: string;
  pull_request?: unknown;
  deleted?: boolean;
  /** `owner/name` it was transferred to. */
  transferredTo?: string;
  comments?: number;
}
export interface FakeComment {
  id: number;
  issue: number;
  body: string;
  user: { login: string; type: string };
  created_at: string;
  updated_at: string;
}

export interface FakeRepository {
  id: number;
  fullName: string;
  hasIssues: boolean;
  issues: FakeIssue[];
  discussion: FakeComment[];
  /** Old names, which GitHub redirects. */
  former: string[];
}

export const person = (login: string) => ({ login, type: "User" });
export const bot = (login: string) => ({ login, type: "Bot" });

export function createFakeGitHub({ pageSize = 100 } = {}) {
  const repositories: FakeRepository[] = [];
  /** Every request, as `METHOD /path?query`. */
  const requests: string[] = [];
  const tokens = new Set(["good-token"]);
  /** Everything written to GitHub. */
  const writes: Record<string, unknown>[] = [];
  let commentId = 1000;
  const state: { failure: (() => Response) | null } = { failure: null };

  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  const missing = () => json({ message: "Not Found" }, 404);

  const find = (name: string) =>
    repositories.find((r) =>
      [r.fullName, ...r.former].some((n) => n.toLowerCase() === name.toLowerCase()),
    );

  const shape = (repo: FakeRepository, issue: FakeIssue) => ({
    ...issue,
    repository_url: `https://api.github.com/repos/${repo.fullName}`,
  });

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.github.com") throw new Error(`unexpected host: ${url}`);
    const method = init?.method ?? "GET";
    requests.push(`${method} ${url.pathname}${url.search}`);
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    if (!tokens.has(authorization.replace("Bearer ", "")))
      return json({ message: "Bad credentials" }, 401);
    if (state.failure) return state.failure();
    if (url.pathname === "/rate_limit") return json({});

    const match = /^\/repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(url.pathname);
    const repo = match && find(match[1] as string);
    if (!match || !repo) return missing();
    const rest = match[2] ?? "";
    if (rest === "")
      return json({ id: repo.id, full_name: repo.fullName, has_issues: repo.hasIssues });

    const commentShape = (c: FakeComment) => ({
      ...c,
      html_url: `https://github.com/${repo.fullName}/issues/${c.issue}#issuecomment-${c.id}`,
      issue_url: `https://api.github.com/repos/${repo.fullName}/issues/${c.issue}`,
    });
    if (rest === "issues/comments") {
      const since = url.searchParams.get("since") ?? "";
      return json(repo.discussion.filter((c) => c.updated_at >= since).map(commentShape));
    }
    const ofIssue = /^issues\/(\d+)\/comments$/.exec(rest);
    if (ofIssue)
      return json(repo.discussion.filter((c) => c.issue === Number(ofIssue[1])).map(commentShape));

    if (rest === "issues") {
      const wanted = url.searchParams.get("state");
      const since = url.searchParams.get("since");
      const per = Math.min(Number(url.searchParams.get("per_page") ?? 30), pageSize);
      const page = Number(url.searchParams.get("page") ?? 1);
      const all = repo.issues.filter(
        (i) =>
          !i.deleted &&
          !i.transferredTo &&
          (wanted === "all" || i.state === (wanted ?? "open")) &&
          (!since || i.updated_at >= since),
      );
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      return json(
        all.slice((page - 1) * per, page * per).map((i) => shape(repo, i)),
        200,
        page * per < all.length ? { link: `<${next}>; rel="next"` } : {},
      );
    }

    const single = /^issues\/(\d+)$/.exec(rest);
    if (single) {
      const issue = repo.issues.find((i) => i.number === Number(single[1]));
      if (!issue) return missing();
      if (issue.deleted) return json({ message: "This issue was deleted" }, 410);
      if (method === "PATCH") {
        const patch = JSON.parse(String(init?.body));
        writes.push({ repository: repo.fullName, number: issue.number, ...patch });
        Object.assign(issue, patch, { updated_at: new Date().toISOString() });
        return json(shape(repo, issue));
      }
      if (issue.transferredTo) {
        // `fetch` follows the redirect and answers with the issue in its new home.
        const target = find(issue.transferredTo);
        return target ? json(shape(target, { ...issue, number: 1000 })) : missing();
      }
      return json(shape(repo, issue));
    }
    return missing();
  };

  return {
    fetch,
    requests,
    writes,
    tokens,
    comment(repo: FakeRepository, issue: FakeIssue, body: string, user = person("octocat")) {
      const now = new Date().toISOString();
      const comment = {
        id: ++commentId,
        issue: issue.number,
        body,
        user,
        created_at: now,
        updated_at: now,
      };
      repo.discussion.push(comment);
      issue.comments = (issue.comments ?? 0) + 1;
      return comment;
    },
    /** Answer everything with this until set to null. */
    failWith(response: (() => Response) | null) {
      state.failure = response;
    },
    repository(fullName: string, id = repositories.length + 1) {
      const repo: FakeRepository = {
        id,
        fullName,
        hasIssues: true,
        issues: [],
        discussion: [],
        former: [],
      };
      repositories.push(repo);
      return repo;
    },
    rename(repo: FakeRepository, fullName: string) {
      repo.former.push(repo.fullName);
      repo.fullName = fullName;
    },
    issue(repo: FakeRepository, values: Partial<FakeIssue> = {}) {
      const number = values.number ?? repo.issues.length + 1;
      const now = new Date().toISOString();
      const issue: FakeIssue = {
        number,
        title: `Issue ${number}`,
        body: "",
        state: "open",
        state_reason: null,
        user: person("octocat"),
        created_at: now,
        updated_at: now,
        ...values,
      };
      repo.issues.push(issue);
      return issue;
    },
    /** Changes an issue as someone on GitHub would. */
    change(issue: FakeIssue, values: Partial<FakeIssue>) {
      Object.assign(issue, { updated_at: new Date().toISOString() }, values);
    },
  };
}
export type FakeGitHub = ReturnType<typeof createFakeGitHub>;
