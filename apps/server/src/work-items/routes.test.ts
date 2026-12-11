import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { statuses, workItems, workItemTypes } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Type {
  id: string;
  name: string;
  statuses: { id: string; name: string; group: string; isDefault: boolean }[];
  weightScale: { id: string; steps: { id: string; label: string; value: number }[] } | null;
}
interface Item {
  id: string;
  areaId: string;
  subAreaId: string | null;
  number: number;
  identifier: string;
  title: string;
  description?: string;
  typeId: string;
  statusId: string;
  assigneeId: string | null;
  startDate: string | null;
  dueDate: string | null;
  priority: string;
  weightStepId: string | null;
  labelIds: string[];
  createdBy: string | null;
  weightCleared?: boolean;
}

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;

async function setup() {
  const world = await createWorld(database);
  const types = await json<Type[]>(await world.owner.get(`${base(world.home)}/work-item-types`));
  const type = (name: string) => {
    const found = types.find((t) => t.name === name);
    if (!found) throw new Error(`no type ${name}`);
    return found;
  };
  const status = (typeName: string, name: string) => {
    const found = type(typeName).statuses.find((s) => s.name === name);
    if (!found) throw new Error(`no status ${name}`);
    return found.id;
  };
  const area = async (name: string, key: string, workspaceId = world.home) =>
    json<{ id: string }>(await world.owner.post(`${base(workspaceId)}/areas`, { name, key }));
  const subArea = async (areaId: string, name: string) =>
    json<{ id: string }>(
      await world.owner.post(`${base(world.home)}/areas/${areaId}/sub-areas`, { name }),
    );
  const userId = async (who: World["owner"]) =>
    (await json<{ user: { id: string } }>(await who.get("/me"))).user.id;
  const create = async (areaId: string, body: Record<string, unknown> = {}, who = world.editor) => {
    const res = await who.post(`${base(world.home)}/work-items`, {
      areaId,
      title: "Item",
      ...body,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<Item>(res);
  };
  const patch = (item: Item, body: Record<string, unknown>, who = world.editor) =>
    who.patch(`${base(world.home)}/work-items/${item.id}`, body);
  return { world, types, type, status, area, subArea, userId, create, patch };
}

describe("starter data", () => {
  it("gives a new workspace task, issue and epic with their status sets and one scale", async () => {
    const { world, types } = await setup();
    expect(types.map((t) => t.name)).toEqual(["Task", "Issue", "Epic"]);
    const [task, issue, epic] = types;
    expect(task?.statuses.map((s) => [s.name, s.group, s.isDefault])).toEqual([
      ["Backlog", "backlog", true],
      ["Todo", "unstarted", false],
      ["In Progress", "started", false],
      ["Done", "completed", false],
      ["Cancelled", "cancelled", false],
    ]);
    expect(issue?.statuses.map((s) => s.name)).toEqual([
      "New",
      "Investigating",
      "Resolved",
      "Not a problem",
    ]);
    expect(task?.weightScale?.steps.map((s) => [s.label, s.value])).toEqual([
      ["Small", 1],
      ["Medium", 2],
      ["Large", 3],
    ]);
    expect(issue?.weightScale).toBeNull();
    expect(epic?.weightScale?.id).toBe(task?.weightScale?.id);

    // Every workspace gets its own copy, also the one created second.
    const other = await json<Type[]>(await world.owner.get(`${base(world.other)}/work-item-types`));
    expect(other.map((t) => t.name)).toEqual(["Task", "Issue", "Epic"]);
    expect(other[0]?.id).not.toBe(task?.id);
  });

  it("has exactly one default status per type", async () => {
    await setup();
    const rows = await database.db.select().from(statuses).where(eq(statuses.isDefault, true));
    expect(rows).toHaveLength(3 * 2);
  });

  it("is readable by viewers and isolated per workspace", async () => {
    const { world } = await setup();
    expect((await world.viewer.get(`${base(world.home)}/work-item-types`)).status).toBe(200);
    expect((await world.outsider.get(`${base(world.home)}/work-item-types`)).status).toBe(404);
  });
});

describe("creating work items", () => {
  it("defaults to a task in its first status and numbers per area", async () => {
    const { create, area, type, status } = await setup();
    const homelab = await area("Homelab", "HL");
    const house = await area("House", "HAUS");
    const first = await create(homelab.id, { title: "  Backup einrichten " });
    expect(first).toMatchObject({
      title: "Backup einrichten",
      identifier: "HL-1",
      typeId: type("Task").id,
      statusId: status("Task", "Backlog"),
      priority: "none",
      description: "",
      assigneeId: null,
      labelIds: [],
    });
    expect((await create(homelab.id)).identifier).toBe("HL-2");
    expect((await create(house.id)).identifier).toBe("HAUS-1");
  });

  it("stores every attribute", async () => {
    const { world, create, area, subArea, type, status, userId } = await setup();
    const homelab = await area("Homelab", "HL");
    const monitoring = await subArea(homelab.id, "Monitoring");
    const label = await json<{ id: string }>(
      await world.editor.post(`${base(world.home)}/labels`, { name: "Hardware", color: "teal" }),
    );
    const large = type("Epic").weightScale?.steps[2]?.id;
    const editorId = await userId(world.editor);
    const item = await create(homelab.id, {
      title: "Rack",
      description: "# Rack\n\n- one",
      typeId: type("Epic").id,
      statusId: status("Epic", "Todo"),
      subAreaId: monitoring.id,
      assigneeId: editorId,
      startDate: "2026-12-01",
      dueDate: "2026-12-24",
      priority: "high",
      weightStepId: large,
      labelIds: [label.id],
    });
    expect(item).toMatchObject({
      areaId: homelab.id,
      subAreaId: monitoring.id,
      description: "# Rack\n\n- one",
      assigneeId: editorId,
      startDate: "2026-12-01",
      dueDate: "2026-12-24",
      priority: "high",
      weightStepId: large,
      labelIds: [label.id],
      createdBy: editorId,
    });
    expect(await json(await world.viewer.get(`${base(world.home)}/work-items/${item.id}`))).toEqual(
      expect.objectContaining({ title: "Rack", description: "# Rack\n\n- one" }),
    );
  });

  it("is for owners and editors", async () => {
    const { world, area } = await setup();
    const homelab = await area("Homelab", "HL");
    const body = { areaId: homelab.id, title: "Nope" };
    expect((await world.viewer.post(`${base(world.home)}/work-items`, body)).status).toBe(403);
    expect((await world.outsider.post(`${base(world.home)}/work-items`, body)).status).toBe(404);
    expect((await world.owner.post(`${base(world.home)}/work-items`, body)).status).toBe(201);
  });

  it("validates title, description, dates and priority", async () => {
    const { world, area } = await setup();
    const homelab = await area("Homelab", "HL");
    const post = (body: Record<string, unknown>) =>
      world.editor
        .post(`${base(world.home)}/work-items`, { areaId: homelab.id, title: "T", ...body })
        .then((r) => r.status);
    expect(await post({ title: "   " })).toBe(400);
    expect(await post({ title: "x".repeat(256) })).toBe(400);
    expect(await post({ title: "x".repeat(255) })).toBe(201);
    expect(await post({ description: "x".repeat(50_001) })).toBe(400);
    expect(await post({ description: "x".repeat(50_000) })).toBe(201);
    expect(await post({ priority: "critical" })).toBe(400);
    expect(await post({ startDate: "2026-02-30" })).toBe(400);
    expect(await post({ startDate: "2026-12-10", dueDate: "2026-12-09" })).toBe(400);
    expect(await post({ startDate: "2026-12-10", dueDate: "2026-12-10" })).toBe(201);
    expect(await post({ dueDate: "2026-12-09" })).toBe(201);
  });

  it("checks every referenced id against the workspace", async () => {
    const { world, area, subArea, type, status, create } = await setup();
    const homelab = await area("Homelab", "HL");
    const house = await area("House", "HAUS");
    const houseSub = await subArea(house.id, "Garden");
    const foreignArea = await area("Foreign", "FO", world.other);
    const foreignTypes = await json<Type[]>(
      await world.outsider.get(`${base(world.other)}/work-item-types`),
    );
    const foreignLabel = await json<{ id: string }>(
      await world.owner.post(`${base(world.other)}/labels`, { name: "Foreign" }),
    );
    const foreignType = foreignTypes[0];
    const post = async (body: Record<string, unknown>) => {
      const res = await world.editor.post(`${base(world.home)}/work-items`, {
        areaId: homelab.id,
        title: "T",
        ...body,
      });
      return { status: res.status, body: await json<{ field?: string; error?: string }>(res) };
    };

    expect(await post({ areaId: foreignArea.id })).toMatchObject({
      status: 400,
      body: { field: "areaId" },
    });
    expect(await post({ typeId: foreignType?.id })).toMatchObject({ body: { field: "typeId" } });
    expect(await post({ statusId: foreignType?.statuses[0]?.id })).toMatchObject({
      body: { field: "statusId" },
    });
    // A status of another type of the same workspace doesn't fit either.
    expect(await post({ statusId: status("Issue", "New") })).toMatchObject({
      status: 400,
      body: { field: "statusId" },
    });
    expect(await post({ subAreaId: houseSub.id })).toMatchObject({ body: { field: "subAreaId" } });
    expect(await post({ labelIds: [foreignLabel.id] })).toMatchObject({
      body: { field: "labelIds" },
    });
    expect(await post({ weightStepId: foreignType?.weightScale?.steps[0]?.id })).toMatchObject({
      body: { field: "weightStepId" },
    });
    expect(await post({ assigneeId: "nobody" })).toMatchObject({ body: { field: "assigneeId" } });
    // Someone from another workspace can't be assigned.
    const outsiderId = (await json<{ user: { id: string } }>(await world.outsider.get("/me"))).user
      .id;
    expect(await post({ assigneeId: outsiderId })).toMatchObject({ body: { field: "assigneeId" } });
    // Nothing was created by all of that.
    expect(await database.db.select().from(workItems)).toEqual([]);
    expect((await create(homelab.id, { typeId: type("Issue").id })).identifier).toBe("HL-1");
  });

  it("refuses weight on a type without a scale and a step of another scale", async () => {
    const { world, area, type } = await setup();
    const homelab = await area("Homelab", "HL");
    const step = type("Task").weightScale?.steps[0]?.id;
    const res = await world.editor.post(`${base(world.home)}/work-items`, {
      areaId: homelab.id,
      title: "Light",
      typeId: type("Issue").id,
      weightStepId: step,
    });
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ error: "attribute_forbidden", forbidden: ["weight"] });
  });

  it("doesn't assign viewers", async () => {
    const { world, area, userId } = await setup();
    const homelab = await area("Homelab", "HL");
    const res = await world.editor.post(`${base(world.home)}/work-items`, {
      areaId: homelab.id,
      title: "T",
      assigneeId: await userId(world.viewer),
    });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ field: "assigneeId" });
  });

  it("refuses sub-areas that are archived and areas that are", async () => {
    const { world, area, subArea, create } = await setup();
    const homelab = await area("Homelab", "HL");
    const backup = await subArea(homelab.id, "Backup");
    const areaPath = `${base(world.home)}/areas/${homelab.id}`;
    await world.owner.patch(`${areaPath}/sub-areas/${backup.id}`, { archived: true });
    const body = { areaId: homelab.id, title: "T", subAreaId: backup.id };
    expect((await world.editor.post(`${base(world.home)}/work-items`, body)).status).toBe(400);

    await create(homelab.id);
    await world.owner.patch(areaPath, { archived: true });
    const res = await world.editor.post(`${base(world.home)}/work-items`, {
      areaId: homelab.id,
      title: "T",
    });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ error: "area_archived" });
  });
});

describe("listing work items", () => {
  it("needs an area and can narrow to a sub-area", async () => {
    const { world, area, subArea, create } = await setup();
    const homelab = await area("Homelab", "HL");
    const house = await area("House", "HAUS");
    const backup = await subArea(homelab.id, "Backup");
    await create(homelab.id, { title: "One", subAreaId: backup.id });
    await create(homelab.id, { title: "Two" });
    await create(house.id, { title: "Three" });

    expect((await world.viewer.get(`${base(world.home)}/work-items`)).status).toBe(400);
    expect((await world.viewer.get(`${base(world.home)}/work-items?areaId=nope`)).status).toBe(400);
    const all = await json<Item[]>(
      await world.viewer.get(`${base(world.home)}/work-items?areaId=${homelab.id}`),
    );
    expect(all.map((i) => i.title)).toEqual(["One", "Two"]);
    expect(all[0]).not.toHaveProperty("description");
    const narrowed = await json<Item[]>(
      await world.viewer.get(
        `${base(world.home)}/work-items?areaId=${homelab.id}&subAreaId=${backup.id}`,
      ),
    );
    expect(narrowed.map((i) => i.title)).toEqual(["One"]);
  });

  it("shows nothing of another workspace", async () => {
    const { world, area, create } = await setup();
    const homelab = await area("Homelab", "HL");
    await create(homelab.id);
    expect(
      (await world.outsider.get(`${base(world.home)}/work-items?areaId=${homelab.id}`)).status,
    ).toBe(404);
    // Naming the area through another workspace finds nothing.
    expect(
      await json(await world.owner.get(`${base(world.other)}/work-items?areaId=${homelab.id}`)),
    ).toEqual([]);
  });

  it("counts work items on areas and sub-areas", async () => {
    const { world, area, subArea, create } = await setup();
    const homelab = await area("Homelab", "HL");
    const backup = await subArea(homelab.id, "Backup");
    await create(homelab.id, { subAreaId: backup.id });
    await create(homelab.id);
    const fetched = await json<{ workItemCount: number; subAreas: { workItemCount: number }[] }>(
      await world.viewer.get(`${base(world.home)}/areas/${homelab.id}`),
    );
    expect(fetched.workItemCount).toBe(2);
    expect(fetched.subAreas[0]?.workItemCount).toBe(1);
  });
});

describe("editing work items", () => {
  it("changes only the fields sent, and clears with null", async () => {
    const { world, area, create, patch, status } = await setup();
    const homelab = await area("Homelab", "HL");
    const item = await create(homelab.id, {
      title: "Old",
      priority: "low",
      dueDate: "2026-12-24",
      description: "keep",
    });
    const res = await patch(item, {
      title: "New",
      statusId: status("Task", "In Progress"),
      dueDate: null,
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({
      title: "New",
      priority: "low",
      description: "keep",
      dueDate: null,
      statusId: status("Task", "In Progress"),
    });
    expect((await patch(item, { title: "" })).status).toBe(400);
    expect((await patch(item, { startDate: "2027-01-01", dueDate: "2026-12-31" })).status).toBe(
      400,
    );
    expect((await patch(item, { priority: "high" }, world.viewer)).status).toBe(403);
  });

  it("maps the status by group when the type changes", async () => {
    const { create, area, patch, type, status } = await setup();
    const homelab = await area("Homelab", "HL");
    const item = await create(homelab.id, { statusId: status("Task", "In Progress") });
    const toIssue = await json<Item>(await patch(item, { typeId: type("Issue").id }));
    expect(toIssue.statusId).toBe(status("Issue", "Investigating"));
    // A group the target lacks falls back to its default status.
    const todo = await create(homelab.id, { statusId: status("Task", "Todo") });
    expect((await json<Item>(await patch(todo, { typeId: type("Issue").id }))).statusId).toBe(
      status("Issue", "New"),
    );
    // An explicit status wins, but must fit the new type.
    const explicit = await json<Item>(
      await patch(item, { typeId: type("Task").id, statusId: status("Task", "Done") }),
    );
    expect(explicit.statusId).toBe(status("Task", "Done"));
    expect((await patch(item, { statusId: status("Issue", "New") })).status).toBe(400);
  });

  it("keeps the weight on the same scale and clears it otherwise", async () => {
    const { create, area, patch, type } = await setup();
    const homelab = await area("Homelab", "HL");
    const medium = type("Task").weightScale?.steps[1]?.id;
    const item = await create(homelab.id, { weightStepId: medium });

    const toEpic = await json<Item>(await patch(item, { typeId: type("Epic").id }));
    expect(toEpic).toMatchObject({ weightStepId: medium, weightCleared: false });
    const toIssue = await json<Item>(await patch(item, { typeId: type("Issue").id }));
    expect(toIssue).toMatchObject({ weightStepId: null, weightCleared: true });
    // Nothing to clear when there was no weight.
    const light = await create(homelab.id);
    expect(await json(await patch(light, { typeId: type("Issue").id }))).toMatchObject({
      weightCleared: false,
    });
  });

  it("moves to another area with the next number there and clears the sub-area", async () => {
    const { world, create, area, subArea, patch } = await setup();
    const homelab = await area("Homelab", "HL");
    const house = await area("House", "HAUS");
    const backup = await subArea(homelab.id, "Backup");
    const garden = await subArea(house.id, "Garden");
    const mover = await create(homelab.id, { subAreaId: backup.id });
    await create(house.id);

    const moved = await json<Item>(await patch(mover, { areaId: house.id }));
    expect(moved).toMatchObject({
      areaId: house.id,
      number: 2,
      identifier: "HAUS-2",
      subAreaId: null,
    });
    // The number it left is not given out again.
    expect((await create(homelab.id)).identifier).toBe("HL-2");
    // A sub-area of the old area doesn't come along, one of the new area can be set.
    expect((await patch(moved, { subAreaId: backup.id })).status).toBe(400);
    expect(await json(await patch(moved, { subAreaId: garden.id }))).toMatchObject({
      subAreaId: garden.id,
    });
    expect((await patch(moved, { areaId: homelab.id, subAreaId: garden.id })).status).toBe(400);
    const foreign = await json<{ id: string }>(
      await world.owner.post(`${base(world.other)}/areas`, { name: "F", key: "FO" }),
    );
    expect((await patch(moved, { areaId: foreign.id })).status).toBe(400);
  });

  it("doesn't move into or out of an archived area, nor edit its work items", async () => {
    const { world, create, area, patch } = await setup();
    const homelab = await area("Homelab", "HL");
    const house = await area("House", "HAUS");
    const item = await create(homelab.id);
    const other = await create(house.id);
    await world.owner.patch(`${base(world.home)}/areas/${homelab.id}`, { archived: true });

    expect((await patch(other, { areaId: homelab.id })).status).toBe(409);
    expect((await patch(item, { areaId: house.id })).status).toBe(409);
    expect((await patch(item, { title: "Changed" })).status).toBe(409);
    expect((await world.editor.delete(`${base(world.home)}/work-items/${item.id}`)).status).toBe(
      409,
    );
    // Still readable.
    expect((await world.viewer.get(`${base(world.home)}/work-items/${item.id}`)).status).toBe(200);
    expect(
      (
        await json<Item[]>(
          await world.viewer.get(`${base(world.home)}/work-items?areaId=${homelab.id}`),
        )
      ).length,
    ).toBe(1);
  });

  it("assigns owners and editors only, and keeps a downgraded viewer assigned", async () => {
    const { world, create, area, patch, userId } = await setup();
    const homelab = await area("Homelab", "HL");
    const item = await create(homelab.id);
    const editorId = await userId(world.editor);
    expect(await json(await patch(item, { assigneeId: editorId }))).toMatchObject({
      assigneeId: editorId,
    });
    expect((await patch(item, { assigneeId: await userId(world.viewer) })).status).toBe(400);

    await world.owner.patch(`${base(world.home)}/members/${editorId}`, { role: "viewer" });
    const stays = await json<Item>(
      await world.viewer.get(`${base(world.home)}/work-items/${item.id}`),
    );
    expect(stays.assigneeId).toBe(editorId);
    // Unrelated edits don't trip over the now invalid assignee.
    expect((await patch(item, { priority: "high" }, world.owner)).status).toBe(200);
    expect(await json(await patch(item, { assigneeId: null }, world.owner))).toMatchObject({
      assigneeId: null,
    });
  });

  it("unassigns a member who leaves the workspace", async () => {
    const { world, create, area, userId } = await setup();
    const homelab = await area("Homelab", "HL");
    const editorId = await userId(world.editor);
    const item = await create(homelab.id, { assigneeId: editorId });
    expect((await world.editor.delete(`${base(world.home)}/members/${editorId}`)).status).toBe(204);
    const after = await json<Item>(
      await world.viewer.get(`${base(world.home)}/work-items/${item.id}`),
    );
    expect(after.assigneeId).toBeNull();
  });

  it("replaces labels", async () => {
    const { world, create, area, patch } = await setup();
    const homelab = await area("Homelab", "HL");
    const make = async (name: string) =>
      (await json<{ id: string }>(await world.editor.post(`${base(world.home)}/labels`, { name })))
        .id;
    const [a, b] = [await make("A"), await make("B")];
    const item = await create(homelab.id, { labelIds: [a] });
    expect((await json<Item>(await patch(item, { labelIds: [b, a] }))).labelIds.sort()).toEqual(
      [a, b].sort(),
    );
    expect((await json<Item>(await patch(item, { labelIds: [] }))).labelIds).toEqual([]);
  });
});

describe("deleting work items", () => {
  it("is for owners and editors and never reuses the number", async () => {
    const { world, create, area } = await setup();
    const homelab = await area("Homelab", "HL");
    const item = await create(homelab.id);
    const path = `${base(world.home)}/work-items/${item.id}`;
    expect((await world.viewer.delete(path)).status).toBe(403);
    expect((await world.editor.delete(path)).status).toBe(204);
    expect((await world.editor.get(path)).status).toBe(404);
    expect((await create(homelab.id)).identifier).toBe("HL-2");
  });

  it("can't reach work items through another workspace", async () => {
    const { world, create, area } = await setup();
    const homelab = await area("Homelab", "HL");
    const item = await create(homelab.id);
    expect((await world.outsider.get(`${base(world.home)}/work-items/${item.id}`)).status).toBe(
      404,
    );
    expect((await world.owner.get(`${base(world.other)}/work-items/${item.id}`)).status).toBe(404);
    expect(
      (await world.owner.patch(`${base(world.other)}/work-items/${item.id}`, { title: "X" }))
        .status,
    ).toBe(404);
    expect((await world.owner.delete(`${base(world.other)}/work-items/${item.id}`)).status).toBe(
      404,
    );
    expect((await world.owner.get(`${base(world.home)}/work-items/nope`)).status).toBe(404);
  });

  it("goes with the area, while deleting a sub-area keeps the work item in its area", async () => {
    const { world, create, area, subArea } = await setup();
    const homelab = await area("Homelab", "HL");
    const backup = await subArea(homelab.id, "Backup");
    const item = await create(homelab.id, { subAreaId: backup.id });
    const areaPath = `${base(world.home)}/areas/${homelab.id}`;

    expect((await world.editor.delete(`${areaPath}/sub-areas/${backup.id}`)).status).toBe(204);
    const kept = await json<Item>(
      await world.viewer.get(`${base(world.home)}/work-items/${item.id}`),
    );
    expect(kept).toMatchObject({ areaId: homelab.id, subAreaId: null });

    expect((await world.owner.delete(areaPath)).status).toBe(204);
    expect((await world.viewer.get(`${base(world.home)}/work-items/${item.id}`)).status).toBe(404);
  });

  it("goes with the workspace, types and statuses included", async () => {
    const { world, create, area } = await setup();
    const homelab = await area("Homelab", "HL");
    await create(homelab.id);
    expect((await world.owner.delete(base(world.home))).status).toBe(204);
    expect(await database.db.select().from(workItems)).toEqual([]);
    expect(await database.db.select().from(workItemTypes)).toHaveLength(3);
  });
});

describe("labels", () => {
  it("are created, renamed, recolored and deleted by editors; viewers read", async () => {
    const { world } = await setup();
    const path = `${base(world.home)}/labels`;
    const created = await world.editor.post(path, { name: "  Hardware ", color: "teal" });
    expect(created.status).toBe(201);
    const label = await json<{ id: string }>(created);
    expect(await json(await world.viewer.get(path))).toEqual([
      { id: label.id, name: "Hardware", color: "teal", description: "", workItemCount: 0 },
    ]);
    expect(
      await json(await world.editor.patch(`${path}/${label.id}`, { name: "HW", color: null })),
    ).toMatchObject({
      name: "HW",
      color: null,
    });
    expect((await world.viewer.post(path, { name: "X" })).status).toBe(403);
    expect((await world.viewer.patch(`${path}/${label.id}`, { name: "X" })).status).toBe(403);
    expect((await world.viewer.delete(`${path}/${label.id}`)).status).toBe(403);
    expect((await world.editor.delete(`${path}/${label.id}`)).status).toBe(204);
    expect(await json(await world.viewer.get(path))).toEqual([]);
  });

  it("validate name and color and keep names unique case-insensitively", async () => {
    const { world } = await setup();
    const path = `${base(world.home)}/labels`;
    expect((await world.editor.post(path, { name: "  " })).status).toBe(400);
    expect((await world.editor.post(path, { name: "x".repeat(51) })).status).toBe(400);
    expect((await world.editor.post(path, { name: "A", color: "gray" })).status).toBe(400);
    const a = await json<{ id: string }>(await world.editor.post(path, { name: "Hardware" }));
    const clash = await world.editor.post(path, { name: " hardware " });
    expect(clash.status).toBe(409);
    expect(await json(clash)).toMatchObject({ error: "name_taken" });
    const b = await json<{ id: string }>(await world.editor.post(path, { name: "Software" }));
    expect((await world.editor.patch(`${path}/${b.id}`, { name: "HARDWARE" })).status).toBe(409);
    expect((await world.editor.patch(`${path}/${a.id}`, { name: "HARDWARE" })).status).toBe(200);
    // Another workspace may use the name.
    expect(
      (await world.owner.post(`${base(world.other)}/labels`, { name: "Hardware" })).status,
    ).toBe(201);
  });

  it("can't be reached through another workspace", async () => {
    const { world } = await setup();
    const label = await json<{ id: string }>(
      await world.editor.post(`${base(world.home)}/labels`, { name: "Hardware" }),
    );
    expect(
      (await world.owner.patch(`${base(world.other)}/labels/${label.id}`, { name: "X" })).status,
    ).toBe(404);
    expect((await world.owner.delete(`${base(world.other)}/labels/${label.id}`)).status).toBe(404);
    expect((await world.outsider.get(`${base(world.home)}/labels`)).status).toBe(404);
  });

  it("count their work items and disappear from them when deleted", async () => {
    const { world, create, area } = await setup();
    const homelab = await area("Homelab", "HL");
    const label = await json<{ id: string }>(
      await world.editor.post(`${base(world.home)}/labels`, { name: "Hardware" }),
    );
    const item = await create(homelab.id, { labelIds: [label.id] });
    await create(homelab.id, { labelIds: [label.id] });
    expect(await json(await world.viewer.get(`${base(world.home)}/labels`))).toMatchObject([
      { workItemCount: 2 },
    ]);
    await world.editor.delete(`${base(world.home)}/labels/${label.id}`);
    const after = await json<Item>(
      await world.viewer.get(`${base(world.home)}/work-items/${item.id}`),
    );
    expect(after.labelIds).toEqual([]);
  });
});
