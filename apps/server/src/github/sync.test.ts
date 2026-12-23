import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bot, person } from "../test/fake-github.ts";
import { createTestDatabase } from "../test/harness.ts";
import { json } from "../test/world.ts";
import { type GitHubWorld, setupGitHub, type TypeInfo } from "./setup.test-helper.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

/** A connected repository with one imported issue. */
async function imported() {
  const s = await setupGitHub(database);
  const issue = s.github.issue(s.repo);
  const connection = await s.connect();
  await s.sync();
  const work = await s.onlyItem();
  const setStatus = async (name: string) => {
    const res = await s.world.owner.patch(`${s.home}/work-items/${work.id}`, {
      statusId: s.status(name).id,
    });
    if (res.status !== 200) throw new Error(await res.text());
  };
  const statusName = async () => {
    const current = await s.item(work.id);
    return s.types.flatMap((t) => t.statuses).find((x) => x.id === current.statusId)?.name;
  };
  return { ...s, issue, work, connection, setStatus, statusName };
}

const commentBodies = async (s: GitHubWorld, id: string) =>
  (await s.timeline(id)).filter((e) => e.kind === "comment" && e.body).map((e) => e.body);

describe("Leeroy → GitHub", () => {
  it.each([
    ["Done", "completed"],
    ["Cancelled", "not_planned"],
  ])("closes the issue for %s, once, and reopens it", async (statusName, reason) => {
    const s = await imported();
    await s.setStatus(statusName);
    await s.sync();
    await s.sync();
    expect(s.github.writes).toEqual([
      { repository: "acme/widgets", number: 1, state: "closed", state_reason: reason },
    ]);
    await s.setStatus("Todo");
    await s.sync();
    await s.sync();
    expect(s.github.writes).toHaveLength(2);
    expect(s.github.writes[1]).toMatchObject({ state: "open" });
    expect(await s.statusName()).toBe("Todo");
  });

  it("changes the reason when done becomes cancelled, and writes nothing else", async () => {
    const s = await imported();
    await s.world.owner.patch(`${s.home}/work-items/${s.work.id}`, {
      title: "Renamed",
      description: "Changed",
    });
    await s.world.owner.post(`${s.home}/work-items/${s.work.id}/comments`, { body: "Hi" });
    await s.setStatus("In Progress");
    await s.sync();
    expect(s.github.writes).toEqual([]);
    await s.setStatus("Done");
    await s.sync();
    await s.setStatus("Cancelled");
    await s.sync();
    expect(s.github.writes.map((w) => w.state_reason)).toEqual(["completed", "not_planned"]);
    expect(s.github.requests.filter((r) => !r.startsWith("GET "))).toHaveLength(2);
  });
});

describe("GitHub → Leeroy", () => {
  it.each([
    ["completed", "Done"],
    ["not_planned", "Cancelled"],
    ["duplicate", "Cancelled"],
  ])("moves the work item when closed as %s, and back to the start", async (reason, expected) => {
    const s = await imported();
    s.github.change(s.issue, { state: "closed", state_reason: reason });
    await s.sync();
    await s.sync();
    expect(await s.statusName()).toBe(expected);
    expect((await s.item(s.work.id)).github?.state).toBe("closed");
    s.github.change(s.issue, { state: "open", state_reason: "reopened" });
    await s.sync();
    await s.sync();
    expect(await s.statusName()).toBe(s.defaultStatus.name);
    // Nothing the sync did travels back.
    expect(s.github.writes).toEqual([]);
    const moves = (await s.timeline(s.work.id)).filter((e) => e.field === "status");
    expect(moves.map((e) => e.actor.kind)).toEqual(["github", "github"]);
  });

  it("leaves a work item that is in a matching status group already", async () => {
    const s = await imported();
    await s.setStatus("Cancelled");
    s.github.change(s.issue, { state: "closed", state_reason: "not_planned" });
    await s.sync();
    expect(s.github.writes).toEqual([]);
    expect(await s.statusName()).toBe("Cancelled");
  });

  it("lets Leeroy win when both changed", async () => {
    const s = await imported();
    await s.setStatus("Done");
    s.github.change(s.issue, { state: "closed", state_reason: "not_planned" });
    await s.sync();
    await s.sync();
    expect(await s.statusName()).toBe("Done");
    expect(s.issue.state_reason).toBe("completed");
  });

  it("applies the closing of an issue that was closed before its import", async () => {
    const s = await setupGitHub(database);
    await s.connect();
    await s.sync();
    s.github.issue(s.repo, { state: "closed", state_reason: "completed" });
    await s.sync();
    expect((await s.onlyItem()).statusId).toBe(s.status("Done").id);
    expect(s.github.writes).toEqual([]);
  });

  it("uses the first status of the group, or the default, after a type change", async () => {
    const s = await imported();
    const other = s.types.find((t) => t.name === "Issue") as TypeInfo;
    const res = await s.world.owner.patch(`${s.home}/work-items/${s.work.id}`, {
      typeId: other.id,
    });
    expect(res.status).toBe(200);
    s.github.change(s.issue, { state: "closed", state_reason: "completed" });
    await s.sync();
    const first = other.statuses.find((x) => x.group === "completed");
    expect((await s.item(s.work.id)).statusId).toBe(first?.id);
    s.github.change(s.issue, { state: "open" });
    await s.sync();
    expect((await s.item(s.work.id)).statusId).toBe(other.statuses.find((x) => x.isDefault)?.id);
  });

  it("restores an archived work item when the issue is reopened", async () => {
    const s = await imported();
    await s.setStatus("Done");
    await s.sync();
    await s.world.owner.post(`${s.home}/work-items/${s.work.id}/archive`);
    s.github.change(s.issue, { state: "open", state_reason: "reopened" });
    await s.sync();
    expect((await s.items()).map((i) => i.id)).toEqual([s.work.id]);
    expect(await s.statusName()).toBe(s.defaultStatus.name);
    expect((await s.timeline(s.work.id)).map((e) => e.kind)).toContain("restored");
  });

  it("catches up after a pause", async () => {
    const s = await imported();
    const patch = (paused: boolean) =>
      s.world.owner.patch(`${s.home}/github/connections/${s.connection.id}`, { paused });
    await patch(true);
    await s.setStatus("Done");
    s.github.comment(s.repo, s.issue, "While you were away");
    await s.sync();
    expect(s.github.writes).toEqual([]);
    await patch(false);
    await s.sync();
    expect(s.issue.state).toBe("closed");
    expect(await commentBodies(s, s.work.id)).toEqual(["While you were away"]);
  });

  it("catches up after connecting again", async () => {
    const s = await imported();
    s.github.comment(s.repo, s.issue, "first");
    await s.sync();
    await s.world.owner.delete(`${s.home}/github/connections/${s.connection.id}`);
    s.github.comment(s.repo, s.issue, "second");
    await s.setStatus("Done");
    await s.connect();
    await s.sync();
    expect(await commentBodies(s, s.work.id)).toEqual(["second", "first"]);
    expect(s.issue.state).toBe("closed");
  });

  it("marks an issue gone that can't be closed because it was deleted", async () => {
    const s = await imported();
    s.github.change(s.issue, { state: "closed", state_reason: "completed" });
    await s.sync();
    s.issue.deleted = true;
    await s.setStatus("Todo");
    await s.sync();
    expect((await s.item(s.work.id)).github?.gone).toBe("deleted");
  });
});

describe("comments", () => {
  it("brings existing and new comments with author and link, once, without bots", async () => {
    const s = await setupGitHub(database);
    const issue = s.github.issue(s.repo);
    s.github.comment(s.repo, issue, "Me ![too](https://e.com/i.png)", person("bob"));
    s.github.comment(s.repo, issue, "beep", bot("ci[bot]"));
    s.github.issue(s.repo, { pull_request: {} });
    await s.connect();
    await s.sync();
    const item = await s.onlyItem();
    s.github.comment(s.repo, issue, "x".repeat(20_000), person("carol"));
    await s.sync();
    await s.sync();
    const comments = (await s.timeline(item.id)).filter((e) => e.kind === "comment");
    expect(comments.map((c) => [c.actor.kind, c.actor.name])).toEqual(
      expect.arrayContaining([
        ["github", "bob"],
        ["github", "carol"],
      ]),
    );
    expect(comments).toHaveLength(2);
    const bob = comments.find((c) => c.actor.name === "bob");
    expect(bob?.body).toBe("Me [too](<https://e.com/i.png>)");
    expect(bob?.sourceUrl).toContain("https://github.com/acme/widgets/issues/1#issuecomment-");
    expect(comments.find((c) => c.actor.name === "carol")?.body).toHaveLength(10_000);
  });

  it("does not bring back a comment deleted in Leeroy", async () => {
    const s = await imported();
    const comment = s.github.comment(s.repo, s.issue, "spam");
    await s.sync();
    const entry = (
      await json<{ entries: { id: string; kind: string }[] }>(
        await s.world.owner.get(`${s.home}/work-items/${s.work.id}/timeline`),
      )
    ).entries.find((e) => e.kind === "comment");
    expect((await s.world.owner.delete(`${s.home}/comments/${entry?.id}`)).status).toBe(204);
    comment.updated_at = new Date().toISOString();
    await s.sync();
    expect(await commentBodies(s, s.work.id)).toEqual([]);
  });

  it("adds comments on an issue that stays closed once the work item is restored", async () => {
    const s = await imported();
    await s.setStatus("Done");
    await s.sync();
    await s.world.owner.post(`${s.home}/work-items/${s.work.id}/archive`);
    s.github.comment(s.repo, s.issue, "late");
    await s.sync();
    await s.sync();
    expect(await commentBodies(s, s.work.id)).toEqual([]);
    await s.world.owner.post(`${s.home}/work-items/${s.work.id}/restore`);
    await s.sync();
    expect(await commentBodies(s, s.work.id)).toEqual(["late"]);
    expect((await s.items()).length).toBe(1);
  });
});

describe("target statuses", () => {
  it("must be of the matching group", async () => {
    const s = await setupGitHub(database);
    const res = await s.world.owner.post(
      `${s.home}/github/connections`,
      s.body({ completedStatusId: s.status("Todo").id }),
    );
    expect(await res.json()).toMatchObject({ field: "completedStatusId" });
  });
});
