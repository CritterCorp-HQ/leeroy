import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Entry {
  id: string;
  kind: string;
  at: string;
  actor: { kind: string; name: string; viaToken: string | null };
  cascaded: boolean;
  cause?: { kind: string; name: string | null };
  field?: string;
  // biome-ignore lint/suspicious/noExplicitAny: values differ per field
  from?: any;
  // biome-ignore lint/suspicious/noExplicitAny: values differ per field
  to?: any;
}
interface Timeline {
  entries: Entry[];
  nextBefore: string | null;
}
interface Type {
  name: string;
  statuses: { id: string; name: string }[];
}

async function setup() {
  const world = await createWorld(database);
  const home = `/workspaces/${world.home}`;
  const types = await json<Type[]>(await world.owner.get(`${home}/work-item-types`));
  const task = types.find((t) => t.name === "Task") as Type & { id: string };
  const taskId = task.id;
  const status = (name: string) =>
    (task.statuses.find((s) => s.name === name) as { id: string }).id;
  const area = async (name: string, key: string) =>
    json<{ id: string }>(await world.owner.post(`${home}/areas`, { name, key }));
  const create = async (areaId: string, body: Record<string, unknown> = {}) => {
    const res = await world.editor.post(`${home}/work-items`, {
      areaId,
      title: "Item",
      typeId: task.id,
      ...body,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<{ id: string }>(res);
  };
  const patch = (item: { id: string }, body: Record<string, unknown>, who = world.editor) =>
    who.patch(`${home}/work-items/${item.id}`, body);
  const timeline = async (item: { id: string }, who = world.editor) => {
    const res = await who.get(`${home}/work-items/${item.id}/timeline`);
    expect(res.status, await res.clone().text()).toBe(200);
    return json<Timeline>(res);
  };
  /** Entries oldest first, without "created". */
  const changes = async (item: { id: string }) =>
    (await timeline(item)).entries.filter((e) => e.kind === "change").reverse();
  const label = async (name: string) =>
    json<{ id: string }>(await world.editor.post(`${home}/labels`, { name }));
  /** Moves every entry out of the merge window. */
  const age = () =>
    database.client.exec(
      "update activity_entries set touched_at = touched_at - interval '1 hour', created_at = created_at - interval '1 hour'",
    );
  return { world, home, taskId, status, area, create, patch, timeline, changes, label, age };
}

describe("recording", () => {
  it("records 'created' without initial values, by the member", async () => {
    const { create, area, timeline } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id, { priority: "high" });
    const { entries } = await timeline(item);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "created",
      actor: { kind: "member", name: "editor", viaToken: null },
      cascaded: false,
    });
    expect(entries[0]).not.toHaveProperty("to");
  });

  it("records old and new value of a status change with name snapshots", async () => {
    const { create, area, patch, changes, status } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id);
    await patch(item, { statusId: status("In Progress") });
    expect(await changes(item)).toMatchObject([
      { field: "status", from: { name: "Backlog" }, to: { name: "In Progress" } },
    ]);
  });

  it("records the description change without its content", async () => {
    const { create, area, patch, changes } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id);
    await patch(item, { description: "secret text" });
    const [entry] = await changes(item);
    expect(entry?.field).toBe("description");
    expect(JSON.stringify(entry)).not.toContain("secret text");
  });

  it("records a move with both identifiers", async () => {
    const { create, area, patch, changes } = await setup();
    const hl = await area("Homelab", "HL");
    const ha = await area("House", "HA");
    const item = await create(hl.id);
    await patch(item, { areaId: ha.id });
    expect(await changes(item)).toMatchObject([
      {
        field: "area",
        from: { name: "Homelab", identifier: "HL-1" },
        to: { name: "House", identifier: "HA-1" },
      },
    ]);
  });

  it("records changes through a token as the member, via the token", async () => {
    const { world, home, create, area, changes } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id);
    const minted = await json<{ token: string }>(
      await world.editor.post(`${home}/api-tokens`, {
        name: "Home Assistant",
        claims: ["work_items:read", "work_items:write"],
        areaIds: null,
        expiresInDays: null,
      }),
    );
    const client = world.token(minted.token);
    const res = await client.patch(`${home}/work-items/${item.id}`, { priority: "urgent" });
    expect(res.status).toBe(200);
    expect(await changes(item)).toMatchObject([
      {
        field: "priority",
        actor: { kind: "member", name: "editor", viaToken: "Home Assistant" },
      },
    ]);
  });

  it("records every label added or removed", async () => {
    const { create, area, patch, changes, label } = await setup();
    const hl = await area("Homelab", "HL");
    const [bug, ui] = [await label("Bug"), await label("UI")];
    const item = await create(hl.id, { labelIds: [bug.id] });
    await patch(item, { labelIds: [ui.id] });
    expect(await changes(item)).toMatchObject([
      { field: "labels", to: { added: [{ name: "UI" }], removed: [{ name: "Bug" }] } },
    ]);
  });

  it("records parents and relations on both work items", async () => {
    const { world, home, create, area, patch, changes } = await setup();
    const hl = await area("Homelab", "HL");
    const parent = await create(hl.id);
    const child = await create(hl.id);
    const other = await create(hl.id);
    await patch(child, { parentId: parent.id });
    await world.editor.put(`${home}/work-items/${child.id}/relations/${other.id}`, {
      kind: "blocks",
    });
    const [childEntries, parentEntries, otherEntries] = await Promise.all([
      changes(child),
      changes(parent),
      changes(other),
    ]);
    expect(childEntries).toMatchObject([
      { field: "parent", from: null, to: { item: { identifier: "HL-1" } } },
      { field: "relation", to: { view: "blocks", item: { identifier: "HL-3" } } },
    ]);
    expect(parentEntries).toMatchObject([
      { field: "child", from: null, to: { item: { identifier: "HL-2" } } },
    ]);
    expect(otherEntries).toMatchObject([
      { field: "relation", to: { view: "blocked_by", item: { identifier: "HL-2" } } },
    ]);
  });

  it("records the removal of a parent when it is deleted, marked deleted", async () => {
    const { world, home, create, area, patch, changes, age } = await setup();
    const hl = await area("Homelab", "HL");
    const parent = await create(hl.id);
    const child = await create(hl.id);
    await patch(child, { parentId: parent.id });
    await age();
    await world.editor.delete(`${home}/work-items/${parent.id}`);
    const last = (await changes(child)).at(-1);
    expect(last).toMatchObject({
      field: "parent",
      cascaded: true,
      to: null,
      from: { item: { identifier: "HL-1", deleted: true } },
    });
  });
});

describe("merging", () => {
  it("merges a field changed again within a minute and keeps oldest from and newest to", async () => {
    const { create, area, patch, changes, status } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id);
    await patch(item, { statusId: status("Todo") });
    await patch(item, { statusId: status("In Progress") });
    expect(await changes(item)).toMatchObject([
      { field: "status", from: { name: "Backlog" }, to: { name: "In Progress" } },
    ]);
  });

  it("drops the entry when the value is back where it started", async () => {
    const { create, area, patch, changes, status } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id);
    await patch(item, { statusId: status("Todo") });
    await patch(item, { statusId: status("Backlog") });
    expect(await changes(item)).toEqual([]);
  });

  it("starts a new entry after the window and for another actor", async () => {
    const { world, home, create, area, patch, changes, status, age } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id);
    await patch(item, { statusId: status("Todo") });
    await age();
    await patch(item, { statusId: status("In Progress") });
    expect(await changes(item)).toHaveLength(2);
    await world.owner.patch(`${home}/work-items/${item.id}`, { statusId: status("Done") });
    expect(await changes(item)).toHaveLength(3);
  });

  it("merges labels as a set difference and lets them cancel out", async () => {
    const { create, area, patch, changes, label } = await setup();
    const hl = await area("Homelab", "HL");
    const [bug, ui] = [await label("Bug"), await label("UI")];
    const item = await create(hl.id);
    await patch(item, { labelIds: [bug.id] });
    await patch(item, { labelIds: [bug.id, ui.id] });
    expect(await changes(item)).toMatchObject([
      { field: "labels", to: { added: [{ name: "Bug" }, { name: "UI" }], removed: [] } },
    ]);
    await patch(item, { labelIds: [] });
    expect(await changes(item)).toEqual([]);
  });

  it("uses a ten minute window for the description", async () => {
    const { create, area, patch, changes } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id);
    await patch(item, { description: "a" });
    await database.client.exec(
      "update activity_entries set touched_at = now() - interval '5 minutes' where field = 'description'",
    );
    await patch(item, { description: "ab" });
    expect(await changes(item)).toHaveLength(1);
  });
});

describe("cascaded changes", () => {
  it("records a deleted label on every work item that had it, flagged", async () => {
    const { world, home, create, area, changes, label, age } = await setup();
    const hl = await area("Homelab", "HL");
    const bug = await label("Bug");
    const a = await create(hl.id, { labelIds: [bug.id] });
    const b = await create(hl.id, { labelIds: [bug.id] });
    await age();
    expect((await world.editor.delete(`${home}/labels/${bug.id}`)).status).toBe(204);
    for (const item of [a, b])
      expect(await changes(item)).toMatchObject([
        {
          field: "labels",
          cascaded: true,
          cause: { kind: "label_deleted", name: "Bug" },
          actor: { name: "editor" },
          to: { removed: [{ name: "Bug" }] },
        },
      ]);
  });

  it("records a deleted sub-area and a deleted project", async () => {
    const { world, home, create, area, changes } = await setup();
    const hl = await area("Homelab", "HL");
    const sub = await json<{ id: string }>(
      await world.owner.post(`${home}/areas/${hl.id}/sub-areas`, { name: "Backup" }),
    );
    const project = await json<{ id: string }>(
      await world.owner.post(`${home}/projects`, { name: "Planner" }),
    );
    const item = await create(hl.id, { subAreaId: sub.id, projectId: project.id });
    await world.owner.delete(`${home}/areas/${hl.id}/sub-areas/${sub.id}`);
    await world.owner.delete(`${home}/projects/${project.id}`);
    const entries = await changes(item);
    expect(entries.map((e) => [e.field, e.cascaded, e.from?.name])).toEqual([
      ["subArea", true, "Backup"],
      ["project", true, "Planner"],
    ]);
  });

  it("records a deleted status and unassigns a member who left", async () => {
    const { world, home, taskId, create, area, changes, status } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id, { statusId: status("Todo") });
    const res = await world.owner.delete(
      `${home}/work-item-types/${taskId}/statuses/${status("Todo")}?targetStatusId=${status("Backlog")}`,
    );
    expect(res.status).toBe(204);
    expect(await changes(item)).toMatchObject([
      { field: "status", cascaded: true, cause: { kind: "status_deleted", name: "Todo" } },
    ]);

    const members = await json<{ userId: string; name: string }[]>(
      await world.owner.get(`${home}/members`),
    );
    const editor = members.find((m) => m.name === "editor") as { userId: string };
    await world.editor.patch(`${home}/work-items/${item.id}`, { assigneeId: editor.userId });
    expect((await world.editor.delete(`${home}/members/${editor.userId}`)).status).toBe(204);
    const owner = await world.owner.get(`${home}/work-items/${item.id}/timeline`);
    const last = (await json<Timeline>(owner)).entries[0];
    expect(last).toMatchObject({ field: "assignee", cascaded: true, to: null });
  });
});

describe("more cascades", () => {
  it("records a deleted type and a deleted account (by the system)", async () => {
    const { world, home, taskId, create, area, changes, timeline } = await setup();
    const hl = await area("Homelab", "HL");
    const types = await json<{ id: string; name: string }[]>(
      await world.owner.get(`${home}/work-item-types`),
    );
    const issue = types.find((t) => t.name === "Issue") as { id: string };
    const item = await create(hl.id);
    await world.owner.patch(`${home}/areas/${hl.id}`, { allowedTypeIds: [taskId, issue.id] });
    const res = await world.owner.delete(
      `${home}/work-item-types/${taskId}?targetTypeId=${issue.id}`,
    );
    expect(res.status).toBe(204);
    expect(await changes(item)).toMatchObject([
      { field: "type", cascaded: true, cause: { kind: "type_deleted", name: "Task" } },
      { field: "status", cascaded: true },
    ]);

    const members = await json<{ userId: string; name: string }[]>(
      await world.owner.get(`${home}/members`),
    );
    const editor = members.find((m) => m.name === "editor") as { userId: string };
    await world.owner.patch(`${home}/work-items/${item.id}`, { assigneeId: editor.userId });
    expect((await world.owner.delete(`/admin/users/${editor.userId}`)).status).toBe(200);
    const last = (await timeline(item, world.owner)).entries[0];
    expect(last).toMatchObject({
      field: "assignee",
      cascaded: true,
      to: null,
      actor: { kind: "system", name: "Leeroy" },
    });
  }, 20_000);
});

describe("timeline API", () => {
  it("pages newest first with a cursor", async () => {
    const { world, home, create, area, patch, age } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await create(hl.id);
    for (const priority of ["low", "medium", "high"]) {
      await age();
      await patch(item, { priority });
    }
    const url = `${home}/work-items/${item.id}/timeline`;
    const first = await json<Timeline>(await world.viewer.get(`${url}?limit=2`));
    expect(first.entries.map((e) => e.to)).toEqual(["high", "medium"]);
    expect(first.nextBefore).not.toBeNull();
    const second = await json<Timeline>(
      await world.viewer.get(`${url}?limit=2&before=${encodeURIComponent(first.nextBefore ?? "")}`),
    );
    expect(second.entries.map((e) => e.kind)).toEqual(["change", "created"]);
    expect(second.nextBefore).toBeNull();
    expect((await world.viewer.get(`${url}?before=nonsense`)).status).toBe(400);
    expect((await world.viewer.get(`${url}?limit=201`)).status).toBe(400);
  });

  it("is not readable outside the workspace or the token's claims and scope", async () => {
    const { world, home, create, area, patch } = await setup();
    const hl = await area("Homelab", "HL");
    const di = await area("Dining", "DI");
    const outside = await create(di.id);
    const inside = await create(hl.id);
    await patch(inside, { parentId: outside.id });
    expect((await world.outsider.get(`${home}/work-items/${inside.id}/timeline`)).status).toBe(404);

    const mint = async (claims: string[], areaIds: string[] | null) =>
      world.token(
        (
          await json<{ token: string }>(
            await world.owner.post(`${home}/api-tokens`, {
              name: "t",
              claims,
              areaIds,
              expiresInDays: null,
            }),
          )
        ).token,
      );
    const noRead = await mint(["structure:read"], null);
    expect((await noRead.get(`${home}/work-items/${inside.id}/timeline`)).status).toBe(403);

    const limited = await mint(["work_items:read"], [hl.id]);
    const body = await json<Timeline>(
      await limited.get(`${home}/work-items/${inside.id}/timeline`),
    );
    const parent = body.entries.find((e) => e.field === "parent");
    expect(parent?.to).toEqual({ item: null });
    expect(JSON.stringify(body)).not.toContain("DI-1");
    expect((await limited.get(`${home}/work-items/${outside.id}/timeline`)).status).toBe(404);
  });
});
