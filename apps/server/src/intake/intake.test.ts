import { readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { aiActor } from "../activity/actor.ts";
import { recordSystemComment } from "../activity/record.ts";
import { createAiClient } from "../ai/client.ts";
import { activityEntries, intakeSubmissions, intakes, jobs, workItems } from "../db/schema.ts";
import { JobWorker } from "../jobs/worker.ts";
import { SecretBox } from "../lib/secret-box.ts";
import { createTestDatabase, TestClient } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";
import { INTAKE_JOB, intakeJobHandler } from "./processing.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface TypeInfo {
  id: string;
  name: string;
  statuses: { id: string; name: string; isDefault: boolean }[];
}
const silent = { info() {}, warn() {}, error() {} };

async function setup(options: { proxies?: string[] } = {}) {
  const world = await createWorld(database, options);
  const home = `/workspaces/${world.home}`;
  const types = await json<TypeInfo[]>(await world.owner.get(`${home}/work-item-types`));
  const task = types.find((t) => t.name === "Task") as TypeInfo;
  const issue = types.find((t) => t.name === "Issue") as TypeInfo;
  const area = await json<{ id: string }>(
    await world.owner.post(`${home}/areas`, { name: "Homelab", key: "HL" }),
  );
  const sub = await json<{ id: string }>(
    await world.owner.post(`${home}/areas/${area.id}/sub-areas`, { name: "Backup" }),
  );
  const body = (extra: Record<string, unknown> = {}) => ({
    name: "Problem melden",
    areaId: area.id,
    typeId: task.id,
    statusId: (task.statuses.find((s) => s.isDefault) as { id: string }).id,
    formTitle: "Problem melden",
    ...extra,
  });
  const create = async (extra: Record<string, unknown> = {}, who = world.owner) => {
    const res = await who.post(`${home}/intakes`, body(extra));
    return { res, intake: res.status === 201 ? await json<Created>(res.clone()) : null };
  };
  const visitor = (peer = "203.0.113.7", headers: Record<string, string> = {}) =>
    new TestClient(world.app, { peer, headers });
  const worker = () => {
    const w = new JobWorker({ db: database.db, log: silent });
    w.register(
      INTAKE_JOB,
      intakeJobHandler({
        db: database.db,
        ai: createAiClient({
          db: database.db,
          secrets: new SecretBox("test-secret-test-secret-test-secret-00"),
          fetch: async () => {
            throw new Error("no AI expected");
          },
        }),
      }),
    );
    return w;
  };
  const process = async () => {
    const w = worker();
    await w.tick();
    await w.idle();
  };
  return { world, home, task, issue, area, sub, body, create, visitor, process };
}
interface Created {
  id: string;
  token: string;
  name: string;
  [key: string]: unknown;
}

const submit = (
  who: TestClient,
  token: string,
  body: Record<string, unknown> = { title: "Heizung fällt aus" },
) => who.post(`/intake/${token}`, body);

describe("managing intakes", () => {
  it("lets only owners manage; others see them without the link", async () => {
    const { world, home, create } = await setup();
    expect((await create({}, world.editor)).res.status).toBe(403);
    expect((await create({}, world.viewer)).res.status).toBe(403);
    const { intake } = await create();
    expect(intake?.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const who of [world.editor, world.viewer]) {
      const list = await json<Record<string, unknown>[]>(await who.get(`${home}/intakes`));
      expect(list).toHaveLength(1);
      expect(JSON.stringify(list)).not.toContain(intake?.token ?? "?");
      expect(list[0]).not.toHaveProperty("linkRetrievable");
      expect((await who.get(`${home}/intakes/${intake?.id}/link`)).status).toBe(403);
      expect((await who.patch(`${home}/intakes/${intake?.id}`, { enabled: false })).status).toBe(
        403,
      );
      expect((await who.delete(`${home}/intakes/${intake?.id}`)).status).toBe(403);
      expect((await who.post(`${home}/intakes/${intake?.id}/link/regenerate`, {})).status).toBe(
        403,
      );
      expect((await who.get(`${home}/intakes/${intake?.id}/submissions`)).status).toBe(403);
    }
    expect((await world.outsider.get(`${home}/intakes`)).status).toBe(404);
  });

  it("is not reachable with an API token", async () => {
    const { world, home } = await setup();
    const minted = await json<{ token: string }>(
      await world.owner.post(`${home}/api-tokens`, {
        name: "t",
        claims: ["work_items:read", "work_items:write", "work_items:delete", "structure:read"],
        areaIds: null,
        expiresInDays: null,
      }),
    );
    const client = world.token(minted.token);
    expect((await client.get(`${home}/intakes`)).status).toBe(403);
  });

  it("lets owners retrieve the link at any time and generate a new one", async () => {
    const { world, home, create, visitor } = await setup();
    const { intake } = await create();
    const first = await json<{ token: string }>(
      await world.owner.get(`${home}/intakes/${intake?.id}/link`),
    );
    expect(first.token).toBe(intake?.token);
    const next = await json<{ token: string }>(
      await world.owner.post(`${home}/intakes/${intake?.id}/link/regenerate`, {}),
    );
    expect(next.token).not.toBe(first.token);
    expect((await visitor().get(`/intake/${first.token}`)).status).toBe(404);
    expect((await visitor().get(`/intake/${next.token}`)).status).toBe(200);
  });

  it("validates target, type, status, name, emoji and the number of intakes", async () => {
    const { world, home, area, issue, sub, create, body } = await setup();
    const status = async (extra: Record<string, unknown>) => (await create(extra)).res.status;
    expect(await status({ typeId: issue.id })).toBe(400); // statusId is a Task status
    expect(
      await status({ typeId: issue.id, statusId: issue.statuses.find((s) => s.isDefault)?.id }),
    ).toBe(201);
    expect(await status({ name: "x", areaId: "00000000-0000-4000-8000-000000000000" })).toBe(400);
    expect(await status({ name: "x2", statusId: issue.statuses[0]?.id })).toBe(400);
    expect(await status({ name: "sub", subAreaId: sub.id })).toBe(201);
    const other = await json<{ id: string }>(
      await world.owner.post(`${home}/areas`, { name: "House", key: "HA" }),
    );
    const otherSub = await json<{ id: string }>(
      await world.owner.post(`${home}/areas/${other.id}/sub-areas`, { name: "Garden" }),
    );
    expect(await status({ name: "wrong sub", subAreaId: otherSub.id })).toBe(400);
    expect(await status({ name: "PROBLEM MELDEN" })).toBe(409);
    expect(await status({ name: "emoji", formEmoji: "🔥" })).toBe(201);
    expect(await status({ name: "emoji2", formEmoji: "ab" })).toBe(400);
    expect(await status({ name: "", formTitle: "x" })).toBe(400);
    expect(await status({ name: "limit", dailyLimit: 0 })).toBe(400);
    expect(await status({ name: "limit", dailyLimit: 10_001 })).toBe(400);
    expect(await status({ name: "mode", nameMode: "sometimes" })).toBe(400);
    // 20 per workspace (4 exist: Problem melden, Issue, sub, emoji)
    for (let i = 0; i < 17; i += 1) expect(await status({ name: `n${i}` })).toBe(201);
    expect(await status({ name: "one too many" })).toBe(409);
    expect(body().areaId).toBe(area.id);
  });

  it("can't change the target, but everything else", async () => {
    const { world, home, create, area } = await setup();
    const { intake } = await create();
    const res = await world.owner.patch(`${home}/intakes/${intake?.id}`, {
      name: "Neu",
      enabled: false,
      dailyLimit: 5,
      areaId: "00000000-0000-4000-8000-000000000000",
    });
    expect(await json(res)).toMatchObject({
      name: "Neu",
      enabled: false,
      dailyLimit: 5,
      areaId: area.id,
    });
  });
});

describe("the public surface", () => {
  it("shows only the form, with protective headers, and no workspace data", async () => {
    const { create, visitor, world } = await setup();
    const bytes = await readFile(new URL("../demo/avatars/fox.webp", import.meta.url));
    const uploaded = await world.owner.put("/account/avatar", { image: bytes.toString("base64") });
    expect(uploaded.status).toBe(200);
    const { image } = await json<{ image: string }>(uploaded);
    const { intake } = await create({
      formEmoji: "🔥",
      formExplanation: "Beschreibe **kurz**.",
      nameMode: "required",
      emailMode: "hidden",
    });
    const res = await visitor().get(`/intake/${intake?.token}`);
    expect(res.status).toBe(200);
    expect(await res.clone().text()).not.toContain(image);
    expect(await json(res)).toEqual({
      title: "Problem melden",
      emoji: "🔥",
      explanation: "Beschreibe **kurz**.",
      nameMode: "required",
      emailMode: "hidden",
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
  });

  it("never tells who the explanation mentions", async () => {
    const { create, visitor } = await setup();
    const { intake } = await create({
      formExplanation: "Fragt [@Anna Muster](mention:user123).",
    });
    const res = await visitor().get(`/intake/${intake?.token}`);
    expect((await json<{ explanation: string }>(res)).explanation).toBe("Fragt [@…](mention:-).");
  });

  it("answers identically for unknown, malformed, replaced, disabled and archived links", async () => {
    const { world, home, area, sub, create, visitor } = await setup();
    const { intake: replaced } = await create({ name: "replaced" });
    const { intake: disabled } = await create({ name: "disabled", enabled: false });
    const { intake: archivedArea } = await create({ name: "archived area" });
    const { intake: archivedSub } = await create({ name: "archived sub", subAreaId: sub.id });
    await world.owner.post(`${home}/intakes/${replaced?.id}/link/regenerate`, {});
    await world.owner.patch(`${home}/areas/${area.id}/sub-areas/${sub.id}`, { archived: true });
    const links = [
      "x".repeat(43),
      "x".repeat(201),
      "not a token!",
      "%00",
      replaced?.token,
      disabled?.token,
      archivedSub?.token,
    ];
    const seen = new Set<string>();
    for (const link of links) {
      for (const send of [
        () => visitor().get(`/intake/${link}`),
        () => submit(visitor(), link as string),
      ]) {
        const res = await send();
        seen.add(`${res.status} ${await res.text()}`);
      }
    }
    expect(seen).toEqual(new Set(['404 {"error":"not_found"}']));
    await world.owner.patch(`${home}/areas/${area.id}`, { archived: true });
    const res = await visitor().get(`/intake/${archivedArea?.token}`);
    expect(`${res.status} ${await res.text()}`).toBe('404 {"error":"not_found"}');
  });

  it("answers 202 {ok:true} and nothing else, and stores the submission unchanged", async () => {
    const { create, visitor } = await setup();
    const { intake } = await create({ nameMode: "optional", emailMode: "optional" });
    const res = await submit(visitor(), intake?.token ?? "", {
      title: "  Heizung  ",
      text: "Kalt\r\nseit gestern",
      name: "Max",
      email: "max@example.com",
    });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('{"ok":true}');
    expect(res.headers.get("cache-control")).toBe("no-store");
    const [row] = await database.db.select().from(intakeSubmissions);
    expect(row).toMatchObject({
      title: "Heizung",
      text: "Kalt\nseit gestern",
      name: "Max",
      email: "max@example.com",
      status: "pending",
    });
    const queued = await database.db.select().from(jobs).where(eq(jobs.kind, INTAKE_JOB));
    expect(queued).toHaveLength(1);
  });

  it("validates every field mode without echoing anything but field names", async () => {
    const { create, visitor } = await setup();
    const { intake } = await create({ nameMode: "required", emailMode: "hidden" });
    const token = intake?.token ?? "";
    const missing = await submit(visitor(), token, { title: "t" });
    expect(missing.status).toBe(400);
    expect(await json(missing)).toEqual({
      error: "invalid_request",
      fields: { name: "required" },
    });
    expect((await submit(visitor(), token, { title: "", name: "x" })).status).toBe(400);
    expect((await submit(visitor(), token, { title: "t", name: "x".repeat(101) })).status).toBe(
      400,
    );
    expect((await submit(visitor(), token, { title: "x".repeat(256), name: "n" })).status).toBe(
      400,
    );
    expect(
      (await submit(visitor(), token, { title: "t", name: "n", text: "x".repeat(10_001) })).status,
    ).toBe(400);
    // Hidden e-mail is ignored, never stored.
    expect(
      (await submit(visitor(), token, { title: "t", name: "n", email: "a@b.de" })).status,
    ).toBe(202);
    const [row] = await database.db.select().from(intakeSubmissions);
    expect(row?.email).toBeNull();
    const required = await create({ name: "mail", emailMode: "required", nameMode: "hidden" });
    expect((await submit(visitor(), required.intake?.token ?? "", { title: "t" })).status).toBe(
      400,
    );
    expect(
      (await submit(visitor(), required.intake?.token ?? "", { title: "t", email: "no" })).status,
    ).toBe(400);
    expect(
      (
        await submit(visitor(), required.intake?.token ?? "", {
          title: "t",
          email: "ok@example.com",
        })
      ).status,
    ).toBe(202);
  });

  it("refuses a body that is too large", async () => {
    const { create, visitor } = await setup();
    const { intake } = await create();
    const res = await submit(visitor(), intake?.token ?? "", {
      title: "t",
      text: "x".repeat(100_000),
    });
    expect(res.status).toBe(413);
  });

  it("sets protective headers on the page route", async () => {
    const { world } = await setup();
    const res = await world.app.request("/intake/anything");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("limits", () => {
  it("allows three per fifteen minutes per source, counting sources separately", async () => {
    const { create, visitor } = await setup();
    const { intake } = await create();
    const token = intake?.token ?? "";
    for (let i = 0; i < 3; i += 1)
      expect((await submit(visitor("198.51.100.1"), token)).status).toBe(202);
    const refused = await submit(visitor("198.51.100.1"), token);
    expect(refused.status).toBe(429);
    expect(await json(refused)).toEqual({ error: "rate_limited" });
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await submit(visitor("198.51.100.2"), token)).status).toBe(202);
  });

  it("counts an IPv6 /64 as one source", async () => {
    const { create, visitor } = await setup();
    const { intake } = await create();
    const token = intake?.token ?? "";
    for (const last of ["1", "2", "3"])
      expect((await submit(visitor(`2001:db8:1:2::${last}`), token)).status).toBe(202);
    expect((await submit(visitor("2001:db8:1:2:ffff::9"), token)).status).toBe(429);
    expect((await submit(visitor("2001:db8:1:3::1"), token)).status).toBe(202);
  });

  it("believes X-Forwarded-For only from a trusted proxy", async () => {
    const plain = await setup();
    const { intake } = await plain.create();
    const token = intake?.token ?? "";
    // No trusted proxy: a forged header doesn't make a new source.
    for (let i = 0; i < 3; i += 1)
      expect(
        (await submit(plain.visitor("198.51.100.1", { "x-forwarded-for": `1.1.1.${i}` }), token))
          .status,
      ).toBe(202);
    expect(
      (await submit(plain.visitor("198.51.100.1", { "x-forwarded-for": "9.9.9.9" }), token)).status,
    ).toBe(429);

    await database.reset();
    const proxied = await setup({ proxies: ["10.0.0.0/8"] });
    const created = await proxied.create();
    const proxiedToken = created.intake?.token ?? "";
    const via = (client: string) =>
      submit(proxied.visitor("10.0.0.5", { "x-forwarded-for": client }), proxiedToken);
    for (let i = 0; i < 3; i += 1) expect((await via("203.0.113.9")).status).toBe(202);
    expect((await via("203.0.113.9")).status).toBe(429);
    expect((await via("203.0.113.10")).status).toBe(202);
  });

  it("stops at the daily limit for every source", async () => {
    const { create, visitor } = await setup();
    const { intake } = await create({ dailyLimit: 2 });
    const token = intake?.token ?? "";
    expect((await submit(visitor("198.51.100.1"), token)).status).toBe(202);
    expect((await submit(visitor("198.51.100.2"), token)).status).toBe(202);
    const refused = await submit(visitor("198.51.100.3"), token);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    // After a day the oldest submission has slid out of the window.
    await database.client.exec(
      "update intake_submissions set created_at = now() - interval '25 hours'",
    );
    expect((await submit(visitor("198.51.100.3"), token)).status).toBe(202);
  });

  it("stops at 500 unprocessed submissions per workspace", async () => {
    const { world, create, visitor } = await setup();
    const { intake } = await create();
    await database.client.exec(
      `insert into intake_submissions (workspace_id, intake_id, title, status, created_at)
       select '${world.home}', '${intake?.id}', 'x', 'pending', now() - interval '3 days'
       from generate_series(1, 500)`,
    );
    expect((await submit(visitor(), intake?.token ?? "")).status).toBe(429);
    await database.client.exec("update intake_submissions set status = 'processed' where true");
    expect((await submit(visitor(), intake?.token ?? "")).status).toBe(202);
  });

  it("drops a filled honeypot like a success, stores and counts nothing", async () => {
    const { create, visitor } = await setup();
    const { intake } = await create();
    const token = intake?.token ?? "";
    for (let i = 0; i < 5; i += 1) {
      const res = await submit(visitor(), token, { title: "buy now", website: "http://spam" });
      expect(res.status).toBe(202);
      expect(await res.text()).toBe('{"ok":true}');
    }
    expect(await database.db.select().from(intakeSubmissions)).toHaveLength(0);
    expect((await submit(visitor(), token)).status).toBe(202);
  });

  it("starts the counters afresh with a new link", async () => {
    const { world, home, create, visitor } = await setup();
    const { intake } = await create();
    for (let i = 0; i < 3; i += 1) await submit(visitor(), intake?.token ?? "");
    expect((await submit(visitor(), intake?.token ?? "")).status).toBe(429);
    const next = await json<{ token: string }>(
      await world.owner.post(`${home}/intakes/${intake?.id}/link/regenerate`, {}),
    );
    expect((await submit(visitor(), next.token)).status).toBe(202);
  });

  it("never stores the address", async () => {
    const { create, visitor } = await setup();
    const { intake } = await create();
    await submit(visitor("198.51.100.77"), intake?.token ?? "");
    const dump = JSON.stringify([
      await database.db.select().from(intakeSubmissions),
      await database.db.select().from(intakes),
      await database.db.select().from(jobs),
    ]);
    expect(dump).not.toContain("198.51.100.77");
  });
});

describe("processing", () => {
  it("creates the work item in the configured type and status with its origin", async () => {
    const { world, home, task, area, sub, create, visitor, process } = await setup();
    const status = task.statuses.find((s) => s.name === "Todo");
    const { intake } = await create({
      subAreaId: sub.id,
      statusId: status?.id,
      nameMode: "optional",
      emailMode: "optional",
    });
    await submit(visitor(), intake?.token ?? "", {
      title: "Heizung fällt aus",
      text: "Seit **gestern**.",
      name: "Max",
      email: "max@example.com",
    });
    await process();
    const [item] = await database.db.select().from(workItems);
    expect(item).toMatchObject({
      title: "Heizung fällt aus",
      description: "Seit **gestern**.",
      areaId: area.id,
      subAreaId: sub.id,
      typeId: task.id,
      statusId: status?.id,
      createdBy: null,
      originIntakeId: intake?.id,
      originIntakeName: "Problem melden",
      originSubmitterName: "Max",
      originSubmitterEmail: "max@example.com",
    });
    const detail = await json<{ origin: Record<string, unknown>; identifier: string }>(
      await world.viewer.get(`${home}/work-items/${item?.id}`),
    );
    expect(detail.identifier).toBe("HL-1");
    expect(detail.origin).toMatchObject({
      intakeName: "Problem melden",
      submitterName: "Max",
      submitterEmail: "max@example.com",
    });
    // API tokens get no e-mail address, neither here nor in the repeat report (LR-41).
    await recordSystemComment(
      database.db,
      world.home,
      item?.id ?? "",
      aiActor(),
      "intake.repeat_report",
      { name: "Max", email: "max@example.com" },
    );
    const minted = await json<{ token: string }>(
      await world.owner.post(`${home}/api-tokens`, {
        name: "Automation",
        claims: ["work_items:read"],
        areaIds: null,
        expiresInDays: null,
      }),
    );
    const program = world.token(minted.token);
    const forToken = await json<{ origin: Record<string, unknown> }>(
      await program.get(`${home}/work-items/${item?.id}`),
    );
    expect(forToken.origin).toMatchObject({ submitterName: "Max", submitterEmail: null });
    const timeline = await (await program.get(`${home}/work-items/${item?.id}/timeline`)).text();
    expect(timeline).toContain("intake.repeat_report");
    expect(timeline).not.toContain("max@example.com");
    // Members see it as before.
    expect(
      await (await world.viewer.get(`${home}/work-items/${item?.id}/timeline`)).text(),
    ).toContain("max@example.com");
    // Lists carry no submitter data.
    const list = await world.viewer.get(`${home}/work-items?areaId=${area.id}`);
    expect(await list.text()).not.toContain("max@example.com");
    const [created] = await database.db
      .select()
      .from(activityEntries)
      .where(eq(activityEntries.workItemId, item?.id ?? ""));
    expect(created).toMatchObject({
      kind: "created",
      actorKind: "intake",
      intakeId: intake?.id,
      actorName: "Problem melden",
    });
    const log = await json<{ status: string; workItemIdentifier: string }[]>(
      await world.owner.get(`${home}/intakes/${intake?.id}/submissions`),
    );
    expect(log[0]).toMatchObject({ status: "processed", workItemIdentifier: "HL-1" });
  });

  it("keeps the origin when the intake is deleted, and filters by it", async () => {
    const { world, home, area, create, visitor, process } = await setup();
    const { intake } = await create();
    await submit(visitor(), intake?.token ?? "");
    await process();
    const manual = await json<{ id: string }>(
      await world.editor.post(`${home}/work-items`, { areaId: area.id, title: "Manual" }),
    );
    const list = async (filter: unknown) =>
      (
        await json<{ title: string }[]>(
          await world.viewer.get(
            `${home}/work-items?filter=${encodeURIComponent(JSON.stringify(filter))}`,
          ),
        )
      ).map((i) => i.title);
    expect(await list({ fromIntake: true })).toEqual(["Heizung fällt aus"]);
    expect(await list({ fromIntake: false })).toEqual(["Manual"]);
    expect(await list({ intakeIds: [intake?.id] })).toEqual(["Heizung fällt aus"]);
    expect(await list({ intakeIds: [null] })).toEqual(["Manual"]);
    await world.owner.delete(`${home}/intakes/${intake?.id}`);
    const [item] = await database.db
      .select()
      .from(workItems)
      .where(eq(workItems.title, "Heizung fällt aus"));
    expect(item).toMatchObject({ originIntakeId: null, originIntakeName: "Problem melden" });
    expect(await list({ fromIntake: true })).toEqual(["Heizung fällt aus"]);
    expect(manual.id).toBeTruthy();
  });

  it("keeps a failed submission for the owner to process again or discard", async () => {
    const { world, home, issue, create, visitor, process } = await setup();
    const { intake } = await create();
    await submit(visitor(), intake?.token ?? "");
    // The configured status doesn't belong to the type any more (should not happen).
    await database.db
      .update(intakes)
      .set({ statusId: issue.statuses[0]?.id as string })
      .where(eq(intakes.id, intake?.id ?? ""));
    await process();
    const log = await json<{ id: string; status: string; error: string }[]>(
      await world.owner.get(`${home}/intakes/${intake?.id}/submissions`),
    );
    expect(log[0]?.status).toBe("failed");
    expect(log[0]?.error.length).toBeGreaterThan(0);
    expect(await database.db.select().from(workItems)).toHaveLength(0);

    const url = `${home}/intakes/${intake?.id}/submissions/${log[0]?.id}`;
    expect((await world.editor.post(`${url}/retry`, {})).status).toBe(403);
    expect((await world.owner.post(`${url}/retry`, {})).status).toBe(204);
    expect((await world.owner.post(`${url}/retry`, {})).status).toBe(404); // pending now
    await process();
    expect(
      (
        await database.db
          .select()
          .from(intakeSubmissions)
          .where(eq(intakeSubmissions.id, log[0]?.id ?? ""))
      )[0]?.status,
    ).toBe("failed");
    expect((await world.owner.delete(url)).status).toBe(204);
    expect(await database.db.select().from(intakeSubmissions)).toHaveLength(0);
  });

  it("deletes processed submissions from the log after 30 days", async () => {
    const { create, visitor, process } = await setup();
    const { intake } = await create();
    await submit(visitor("198.51.100.1"), intake?.token ?? "");
    await process();
    await database.client.exec(
      "update intake_submissions set processed_at = now() - interval '31 days'",
    );
    await submit(visitor("198.51.100.2"), intake?.token ?? "", { title: "second" });
    await process();
    const rows = await database.db.select().from(intakeSubmissions);
    expect(rows.map((r) => r.title)).toEqual(["second"]);
    expect(await database.db.select().from(workItems)).toHaveLength(2);
  });
});

describe("follows the configuration", () => {
  it("moves intakes with a deleted status and a deleted type", async () => {
    const { world, home, task, issue, create } = await setup();
    const todo = task.statuses.find((s) => s.name === "Todo") as { id: string };
    const backlog = task.statuses.find((s) => s.isDefault) as { id: string };
    const { intake } = await create({ statusId: todo.id });
    const row = () =>
      database.db
        .select()
        .from(intakes)
        .where(eq(intakes.id, intake?.id ?? ""));
    const noTarget = await world.owner.delete(
      `${home}/work-item-types/${task.id}/statuses/${todo.id}`,
    );
    expect(noTarget.status).toBe(409); // the intake needs a target as work items do
    expect(
      (
        await world.owner.delete(
          `${home}/work-item-types/${task.id}/statuses/${todo.id}?targetStatusId=${backlog.id}`,
        )
      ).status,
    ).toBe(204);
    expect((await row())[0]?.statusId).toBe(backlog.id);

    expect((await world.owner.delete(`${home}/work-item-types/${task.id}`)).status).toBe(409);
    expect(
      (await world.owner.delete(`${home}/work-item-types/${task.id}?targetTypeId=${issue.id}`))
        .status,
    ).toBe(204);
    expect((await row())[0]).toMatchObject({
      typeId: issue.id,
      statusId: issue.statuses.find((s) => s.isDefault)?.id,
    });
  });
});
