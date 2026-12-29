import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { githubAccesses, jobs } from "../db/schema.ts";
import { SecretBox } from "../lib/secret-box.ts";
import { bot, person } from "../test/fake-github.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createToken, json } from "../test/world.ts";
import { setupGitHub, type TypeInfo } from "./setup.test-helper.ts";
import { scheduleGitHubSyncs, syncConnection } from "./sync.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const setup = () => setupGitHub(database);

describe("managing accesses and connections", () => {
  it("lets only owners manage and never returns a token", async () => {
    const { world, home, access, body, connect } = await setup();
    const connection = await connect();
    for (const who of [world.editor, world.viewer]) {
      expect((await who.get(`${home}/github/accesses`)).status).toBe(403);
      expect((await who.post(`${home}/github/connections`, body())).status).toBe(403);
      expect(
        (await who.patch(`${home}/github/connections/${connection.id}`, { paused: true })).status,
      ).toBe(403);
      expect((await who.delete(`${home}/github/connections/${connection.id}`)).status).toBe(403);
      expect((await who.post(`${home}/github/connections/${connection.id}/sync`)).status).toBe(403);
      const seen = await (await who.get(`${home}/github/connections`)).text();
      expect(seen).toContain("acme/widgets");
      expect(seen).not.toContain("good-token");
    }
    const accesses = await (await world.owner.get(`${home}/github/accesses`)).text();
    expect(accesses).not.toContain("good-token");
    expect(accesses).not.toContain("tokenCipher");
    const [stored] = await database.db.select().from(githubAccesses);
    expect(stored?.tokenCipher).not.toContain("good-token");
    expect((await world.outsider.get(`${home}/github/connections`)).status).toBe(404);
    expect((await world.owner.delete(`${home}/github/accesses/${access.id}`)).status).toBe(409);
  });

  it("refuses API tokens", async () => {
    const { world, home } = await setup();
    const minted = await json<{ token: string }>(
      await createToken(world.owner, home, {
        name: "t",
        claims: ["work_items:read", "work_items:write", "structure:read"],
        areaIds: null,
        expiresInDays: null,
      }),
    );
    const client = world.token(minted.token);
    expect((await client.get(`${home}/github/connections`)).status).toBe(403);
    expect((await client.get(`${home}/github/accesses`)).status).toBe(403);
  });

  it("checks the token, the repository and references of the own workspace", async () => {
    const { world, home, body, connect, github } = await setup();
    const bad = await world.owner.post(`${home}/github/accesses`, { name: "B", token: "wrong" });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ error: "github_unauthorized" });
    const unknown = await world.owner.post(
      `${home}/github/connections`,
      body({ repository: "acme/nothing" }),
    );
    expect(await unknown.json()).toMatchObject({ error: "github_not_found" });
    github.repository("acme/silent").hasIssues = false;
    const silent = await world.owner.post(
      `${home}/github/connections`,
      body({ repository: "acme/silent" }),
    );
    expect(await silent.json()).toMatchObject({ error: "github_issues_disabled" });
    // Another workspace's access and area are unknown.
    const elsewhere = await world.owner.post(
      `/workspaces/${world.other}/github/connections`,
      body(),
    );
    expect(elsewhere.status).toBe(400);
    await connect({ repository: "https://github.com/acme/widgets.git" });
    const again = await world.owner.post(`${home}/github/connections`, body());
    expect(await again.json()).toMatchObject({ error: "already_connected" });
  });
});

describe("importing issues", () => {
  it("imports open issues once, with origin and activity, but no pull requests or bots", async () => {
    const { github, repo, connect, sync, items, onlyItem, timeline, defaultStatus } = await setup();
    github.issue(repo, {
      title: "Widget breaks",
      body: "It ![broke](https://example.com/b.png).",
      user: person("alice"),
    });
    github.issue(repo, { title: "A pull request", pull_request: {} });
    github.issue(repo, { title: "Bot noise", user: bot("renovate[bot]") });
    github.issue(repo, {
      title: "Old and closed",
      state: "closed",
      created_at: "2020-01-01T00:00:00Z",
    });
    await connect();
    await sync();
    await sync();
    const item = await onlyItem();
    expect(item).toMatchObject({
      identifier: "HL-1",
      title: "Widget breaks",
      description: "It [broke](<https://example.com/b.png>).",
      statusId: defaultStatus.id,
      githubRepoId: "4711",
      github: {
        repository: "acme/widgets",
        number: 1,
        url: "https://github.com/acme/widgets/issues/1",
        authorLogin: "alice",
        state: "open",
        gone: null,
      },
    });
    expect(await timeline(item.id)).toMatchObject([
      { kind: "created", actor: { kind: "github", name: "GitHub" } },
    ]);
    expect((await items()).length).toBe(1);
  });

  it("imports new issues afterwards, also one already closed again", async () => {
    const { github, repo, connect, sync, items } = await setup();
    await connect();
    await sync();
    github.issue(repo, { title: "New" });
    github.issue(repo, { title: "Opened and closed", state: "closed" });
    await sync();
    expect((await items()).map((i) => i.title).sort()).toEqual(["New", "Opened and closed"]);
  });

  it("follows pagination", async () => {
    const { github, repo, connect, sync, items } = await setup();
    for (let i = 0; i < 205; i++) github.issue(repo);
    await connect();
    await sync();
    expect((await items()).length).toBe(205);
  });

  it("shortens texts that are too long and links the original", async () => {
    const { github, repo, connect, sync, onlyItem } = await setup();
    github.issue(repo, { title: "t".repeat(400), body: "b".repeat(60_000) });
    await connect();
    await sync();
    const item = await onlyItem();
    expect([...item.title]).toHaveLength(255);
    expect(item.description).toHaveLength(50_000);
    expect(item.description.endsWith("[…](https://github.com/acme/widgets/issues/1)")).toBe(true);
  });

  it("only mentions later edits, and keeps the work item's texts", async () => {
    const { github, repo, connect, sync, onlyItem, timeline } = await setup();
    const issue = github.issue(repo, { title: "Before" });
    await connect();
    await sync();
    github.change(issue, { title: "After", body: "new text" });
    await sync();
    await sync();
    const item = await onlyItem();
    expect(item.title).toBe("Before");
    const comments = (await timeline(item.id)).filter((e) => e.kind === "comment");
    expect(comments).toMatchObject([
      { actor: { kind: "github" }, system: { key: "github.edited" } },
    ]);
  });

  it("imports each issue once when two runs overlap or a run is repeated", async () => {
    const { github, repo, connect, items } = await setup();
    github.issue(repo);
    github.issue(repo);
    const connection = await connect();
    const deps = {
      db: database.db,
      secrets: new SecretBox("test-secret-test-secret-test-secret-00"),
      fetch: github.fetch,
    };
    await Promise.all([syncConnection(deps, connection.id), syncConnection(deps, connection.id)]);
    // As after a restart before the run was noted as done: nothing says it happened.
    await database.client.exec("update github_connections set synced_until = null");
    await syncConnection(deps, connection.id);
    expect((await items()).map((i) => i.identifier)).toEqual(["HL-1", "HL-2"]);
  });

  it("does not import a deleted work item's issue again", async () => {
    const { github, repo, world, home, connect, sync, items } = await setup();
    const issue = github.issue(repo);
    await connect();
    await sync();
    const [item] = await items();
    await world.owner.delete(`${home}/work-items/${item?.id}`);
    github.change(issue, { title: "Still here" });
    await sync();
    expect(await items()).toEqual([]);
  });

  it("enqueues one sync per due connection, and none while one is queued", async () => {
    const { connect } = await setup();
    await connect();
    const later = new Date(Date.now() + 60 * 60_000);
    await scheduleGitHubSyncs(database.db, new Date(Date.now() + 1000));
    await scheduleGitHubSyncs(database.db, later);
    expect(await database.db.select().from(jobs)).toHaveLength(1);
  });

  it("syncs every five minutes, and at once on request", async () => {
    const { github, repo, world, home, connect, worker, items } = await setup();
    const connection = await connect();
    await worker().drain();
    github.issue(repo);
    await worker().drain();
    expect(await items()).toEqual([]);
    expect(
      (await world.owner.post(`${home}/github/connections/${connection.id}/sync`)).status,
    ).toBe(202);
    await worker().drain();
    expect((await items()).length).toBe(1);
  });
});

describe("edge cases", () => {
  it.each(["deleted", "transferred"] as const)(
    "keeps the work item of a %s issue and stops syncing it",
    async (reason) => {
      const { github, repo, connect, sync, onlyItem, timeline } = await setup();
      const issue = github.issue(repo);
      await connect();
      await sync();
      github.repository("acme/other");
      github.change(
        issue,
        reason === "deleted" ? { deleted: true } : { transferredTo: "acme/other" },
      );
      await sync();
      await sync();
      const item = await onlyItem();
      expect(item.github?.gone).toBe(reason);
      expect((await timeline(item.id)).filter((e) => e.kind === "comment")).toMatchObject([
        { system: { key: `github.${reason}` } },
      ]);
    },
  );

  it("notices that a closed issue was deleted", async () => {
    const { github, repo, connect, sync, onlyItem } = await setup();
    const issue = github.issue(repo);
    await connect();
    await sync();
    github.change(issue, { state: "closed" });
    await sync();
    github.change(issue, { deleted: true });
    await sync();
    expect((await onlyItem()).github?.gone).toBe("deleted");
  });

  it("creates a new work item for an issue transferred into another connected repository", async () => {
    const { github, repo, connect, sync, items } = await setup();
    const other = github.repository("acme/other", 9);
    const issue = github.issue(repo);
    await connect();
    await connect({ repository: "acme/other" });
    await sync();
    github.change(issue, { transferredTo: "acme/other" });
    github.issue(other, { title: issue.title });
    await sync();
    expect((await items()).map((i) => i.githubRepoId).sort()).toEqual(["4711", "9"]);
  });

  it("follows a renamed repository", async () => {
    const { github, repo, connect, sync, onlyItem, connections } = await setup();
    github.issue(repo);
    await connect();
    await sync();
    github.rename(repo, "acme/gadgets");
    await sync();
    expect((await connections())[0]?.repository).toBe("acme/gadgets");
    expect((await onlyItem()).github).toMatchObject({ repository: "acme/gadgets", gone: null });
  });

  it("relinks instead of duplicating after connecting again", async () => {
    const { github, repo, world, home, connect, sync, items } = await setup();
    github.issue(repo);
    const connection = await connect();
    await sync();
    await world.owner.delete(`${home}/github/connections/${connection.id}`);
    expect((await items()).length).toBe(1);
    await connect();
    await sync();
    expect((await items()).length).toBe(1);
  });

  it("pauses while the connection is paused or its area or sub-area archived", async () => {
    const { github, repo, world, home, area, connect, sync, items } = await setup();
    const sub = await json<{ id: string }>(
      await world.owner.post(`${home}/areas/${area.id}/sub-areas`, { name: "Backup" }),
    );
    const connection = await connect({ subAreaId: sub.id });
    await sync();
    github.issue(repo);
    const patch = (values: unknown) =>
      world.owner.patch(`${home}/github/connections/${connection.id}`, values);
    await patch({ paused: true });
    await sync();
    expect(await items()).toEqual([]);
    await patch({ paused: false });
    await world.owner.patch(`${home}/areas/${area.id}/sub-areas/${sub.id}`, { archived: true });
    await sync();
    expect(await items()).toEqual([]);
    await world.owner.patch(`${home}/areas/${area.id}/sub-areas/${sub.id}`, { archived: false });
    await world.owner.patch(`${home}/areas/${area.id}`, { archived: true });
    await sync();
    await world.owner.patch(`${home}/areas/${area.id}`, { archived: false });
    expect(await items()).toEqual([]);
    await sync();
    expect((await items()).map((i) => i.subAreaId)).toEqual([sub.id]);
  });

  it("shows the last error and a rejected token, and recovers", async () => {
    const { github, repo, world, home, connect, sync, connections, items } = await setup();
    github.issue(repo);
    await connect();
    github.tokens.clear();
    await sync();
    expect((await connections())[0]?.lastErrorCode).toBe("unauthorized");
    const accesses = async () =>
      json<{ rejectedAt: string | null }[]>(await world.owner.get(`${home}/github/accesses`));
    expect((await accesses())[0]?.rejectedAt).not.toBeNull();
    github.tokens.add("good-token");
    await sync();
    expect((await connections())[0]?.lastErrorCode).toBeNull();
    expect((await accesses())[0]?.rejectedAt).toBeNull();
    expect((await items()).length).toBe(1);
  });

  it("waits as long as GitHub asks for a rate limit", async () => {
    const { github, connect, sync, connections } = await setup();
    await connect();
    github.failWith(() => new Response("{}", { status: 403, headers: { "retry-after": "3600" } }));
    await sync();
    expect((await connections())[0]?.lastErrorCode).toBe("rate_limited");
    github.failWith(null);
    const before = github.requests.length;
    await sync();
    expect(github.requests.length).toBe(before);
  });

  it("reports a type the area no longer allows", async () => {
    const { github, repo, world, home, area, types, connect, sync, connections, items } =
      await setup();
    const connection = await connect();
    github.issue(repo);
    const other = types.find((t) => t.name === "Issue") as TypeInfo;
    // Removing the type from the area moves the connection to the type that stays.
    const res = await world.owner.patch(`${home}/areas/${area.id}`, {
      allowedTypeIds: [other.id],
      defaultTypeId: other.id,
      typeMigrations: { [types.find((t) => t.name === "Task")?.id as string]: other.id },
    });
    expect(res.status).toBe(200);
    await sync();
    expect((await connections())[0]).toMatchObject({ id: connection.id, lastErrorCode: null });
    expect((await items())[0]?.typeId).toBe(other.id);
  });

  it("filters by origin", async () => {
    const { github, repo, world, home, area, connect, sync, items } = await setup();
    github.issue(repo);
    await connect();
    await sync();
    await world.owner.post(`${home}/work-items`, { areaId: area.id, title: "By hand" });
    const filtered = async (filter: unknown) =>
      (await items(`filter=${encodeURIComponent(JSON.stringify(filter))}`)).map((i) => i.title);
    expect(await filtered({ fromGithub: true })).toEqual(["Issue 1"]);
    expect(await filtered({ fromGithub: false })).toEqual(["By hand"]);
    expect(await filtered({ githubRepoIds: ["4711"] })).toEqual(["Issue 1"]);
    expect(await filtered({ githubRepoIds: [null] })).toEqual(["By hand"]);
    const view = await world.owner.post(`${home}/views`, {
      name: "From widgets",
      filter: { githubRepoIds: ["4711"] },
    });
    expect(view.status).toBe(201);
  });
});
