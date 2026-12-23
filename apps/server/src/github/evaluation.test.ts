import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { jobs, workItemRelations } from "../db/schema.ts";
import { person } from "../test/fake-github.ts";
import { createTestDatabase } from "../test/harness.ts";
import { json } from "../test/world.ts";
import { setupGitHub } from "./setup.test-helper.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

async function setup() {
  const calls: { messages: { content: string }[] }[] = [];
  let reply: () => Response = () => answer({});
  const answer = (content: unknown) =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }));
  const s = await setupGitHub(database, async (_input, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return reply();
  });
  await s.world.owner.put(`${s.home}/ai/settings`, {
    baseUrl: "https://ai.example.com/v1",
    apiKey: "k",
    model: "m",
  });
  return {
    ...s,
    calls,
    says: (content: unknown) => {
      reply = () => answer(content);
    },
    fails: () => {
      reply = () => new Response("down", { status: 500 });
    },
  };
}

const classify = { priority: true };

describe("AI evaluation of imported issues", () => {
  it("classifies the work item, without sending the author", async () => {
    const s = await setup();
    s.says({ priority: { value: "high", reason: "urgent" } });
    s.github.issue(s.repo, { title: "Down", body: "All of it", user: person("secretlogin") });
    await s.connect({ aiClassify: classify });
    await s.sync();
    const item = await s.onlyItem();
    expect(item).toMatchObject({ priority: "high" });
    const comment = (await s.timeline(item.id)).find((e) => e.system);
    expect(comment).toMatchObject({ actor: { kind: "ai" }, system: { key: "github.evaluation" } });
    expect(JSON.stringify(s.calls)).not.toContain("secretlogin");
    expect(s.calls).toHaveLength(1);
  });

  it.each(["mark", "comment"])("gives a duplicate its own work item (%s)", async (mode) => {
    const s = await setup();
    await s.world.owner.post(`${s.home}/work-items`, { areaId: s.area.id, title: "Existing" });
    s.says({ duplicate: { identifier: "HL-1", reason: "same" } });
    s.github.issue(s.repo);
    await s.connect({ aiDuplicateMode: mode });
    await s.sync();
    expect((await s.items()).length).toBe(2);
    const relations = await database.db.select().from(workItemRelations);
    expect(relations.map((r) => r.kind)).toEqual(mode === "mark" ? ["duplicate_of"] : []);
  });

  it("refuses to skip duplicates", async () => {
    const s = await setup();
    const res = await s.world.owner.post(
      `${s.home}/github/connections`,
      s.body({ aiDuplicateMode: "skip" }),
    );
    expect(res.status).toBe(400);
  });

  it("imports without AI when it fails, after one retry", async () => {
    const s = await setup();
    s.fails();
    s.github.issue(s.repo);
    await s.connect({ aiClassify: classify });
    await s.sync();
    const item = await s.onlyItem();
    expect((await s.timeline(item.id)).filter((e) => e.system)).toEqual([]);
    const [job] = await database.db.select().from(jobs);
    expect(job).toMatchObject({ kind: "github.evaluate", status: "pending", attempts: 1 });
    await database.client.exec("update jobs set run_after = now() - interval '1 second'");
    await s.worker().drain();
    expect((await s.timeline(item.id)).filter((e) => e.system)).toMatchObject([
      { system: { key: "ai.failed" } },
    ]);
  });

  it("keeps what a person set while the AI was thinking", async () => {
    const s = await setup();
    s.fails();
    s.github.issue(s.repo);
    await s.connect({ aiClassify: classify });
    await s.sync();
    const item = await s.onlyItem();
    await s.world.owner.patch(`${s.home}/work-items/${item.id}`, { priority: "low" });
    s.says({ priority: { value: "urgent", reason: "x" } });
    await database.client.exec("update jobs set run_after = now() - interval '1 second'");
    await s.worker().drain();
    expect(await json(await s.world.owner.get(`${s.home}/work-items/${item.id}`))).toMatchObject({
      priority: "low",
    });
  });
});
