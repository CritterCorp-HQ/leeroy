import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { workItems } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Status {
  id: string;
  name: string;
  group: string;
  isDefault: boolean;
}
interface Type {
  id: string;
  name: string;
  description: string;
  position: number;
  attributes: Record<string, string>;
  statuses: Status[];
  weightScale: { id: string; steps: { id: string; label: string }[] } | null;
  workItemCount: number;
}
interface Area {
  id: string;
  defaultTypeId: string | null;
  allowedTypes: { typeId: string; weightScaleId: string | null }[];
}

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
const typeBody = (name: string, extra = {}) => ({
  name,
  icon: "IconBug",
  color: "teal",
  ...extra,
});

async function setup() {
  const world = await createWorld(database);
  const ws = base(world.home);
  const types = async () => json<Type[]>(await world.owner.get(`${ws}/work-item-types`));
  const type = async (name: string) => {
    const found = (await types()).find((t) => t.name === name);
    if (!found) throw new Error(`no type ${name}`);
    return found;
  };
  const area = async (name: string, key: string) =>
    json<Area & { id: string }>(await world.owner.post(`${ws}/areas`, { name, key }));
  const create = async (areaId: string, body: Record<string, unknown> = {}) => {
    const res = await world.editor.post(`${ws}/work-items`, { areaId, title: "Item", ...body });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<{ id: string; typeId: string; statusId: string; [k: string]: unknown }>(res);
  };
  const getItem = async (id: string) =>
    json<Record<string, unknown>>(await world.owner.get(`${ws}/work-items/${id}`));
  return { world, ws, types, type, area, create, getItem };
}

describe("reading types", () => {
  it("lets every member read, with rules, statuses and counts; all allowed by default", async () => {
    const { world, ws, type, area, create } = await setup();
    const a = await area("Homelab", "HL");
    await create(a.id);
    const task = await type("Task");
    expect(task.attributes.dueDate).toBe("allowed");
    expect(task.attributes.weight).toBe("allowed");
    expect((await type("Issue")).attributes.weight).toBe("forbidden");
    expect(task.workItemCount).toBe(1);
    expect(task.statuses.map((s) => s.group)).toEqual([
      "backlog",
      "unstarted",
      "started",
      "completed",
      "cancelled",
    ]);
    expect((await world.viewer.get(`${ws}/work-item-types`)).status).toBe(200);
    expect((await world.outsider.get(`${ws}/work-item-types`)).status).toBe(404);
  });

  it("gives the usage numbers for the dialogs", async () => {
    const { world, ws, type, area, create } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    await create(a.id, { dueDate: "2026-01-01" });
    await create(a.id);
    const usage = await json<{
      workItemCount: number;
      byStatus: { statusId: string; count: number }[];
      byArea: { areaId: string; count: number }[];
      attributes: Record<string, { withValue: number; missing: number }>;
    }>(await world.viewer.get(`${ws}/work-item-types/${task.id}/usage`));
    expect(usage.workItemCount).toBe(2);
    expect(usage.byArea).toEqual([{ areaId: a.id, count: 2 }]);
    expect(usage.byStatus.find((s) => s.statusId === task.statuses[0]?.id)?.count).toBe(2);
    expect(usage.attributes.dueDate).toEqual({ withValue: 1, missing: 1 });
  });
});

describe("managing types", () => {
  it("is for owners only", async () => {
    const { world, ws, type } = await setup();
    const task = await type("Task");
    for (const who of [world.editor, world.viewer]) {
      expect((await who.post(`${ws}/work-item-types`, typeBody("Idea"))).status).toBe(403);
      expect((await who.patch(`${ws}/work-item-types/${task.id}`, { name: "X" })).status).toBe(403);
      expect((await who.delete(`${ws}/work-item-types/${task.id}`)).status).toBe(403);
    }
  });

  it("creates a type with a copy of the standard statuses, allowed in no area yet", async () => {
    const { world, ws, area } = await setup();
    const a = await area("Homelab", "HL");
    const res = await world.owner.post(
      `${ws}/work-item-types`,
      typeBody("  Idea  ", { description: " A thought " }),
    );
    expect(res.status).toBe(201);
    const created = await json<Type>(res);
    expect(created).toMatchObject({ name: "Idea", description: "A thought", position: 3 });
    expect(created.statuses.map((s) => s.name)).toEqual([
      "Backlog",
      "Todo",
      "In Progress",
      "Done",
      "Cancelled",
    ]);
    expect(created.statuses.filter((s) => s.isDefault).map((s) => s.name)).toEqual(["Backlog"]);
    const fresh = await json<Area>(await world.owner.get(`${ws}/areas/${a.id}`));
    expect(fresh.allowedTypes.some((t) => t.typeId === created.id)).toBe(false);
  });

  it("copies the statuses of another type, not linked to it", async () => {
    const { world, ws, type } = await setup();
    const issue = await type("Issue");
    const copy = await json<Type>(
      await world.owner.post(
        `${ws}/work-item-types`,
        typeBody("Bug", { copyStatusesFrom: issue.id }),
      ),
    );
    expect(copy.statuses.map((s) => s.name)).toEqual(issue.statuses.map((s) => s.name));
    expect(copy.statuses[0]?.id).not.toBe(issue.statuses[0]?.id);
    expect(copy.statuses.find((s) => s.isDefault)?.name).toBe("New");
  });

  it("rejects duplicate names (case-insensitive), invalid fields and a foreign template", async () => {
    const { world, ws, type } = await setup();
    expect((await world.owner.post(`${ws}/work-item-types`, typeBody(" TASK "))).status).toBe(409);
    expect((await world.owner.post(`${ws}/work-item-types`, typeBody(" "))).status).toBe(400);
    expect(
      (await world.owner.post(`${ws}/work-item-types`, typeBody("x", { icon: "IconNope" }))).status,
    ).toBe(400);
    expect(
      (await world.owner.post(`${ws}/work-item-types`, typeBody("x", { color: "gray" }))).status,
    ).toBe(400);
    const otherTypes = await json<Type[]>(
      await world.outsider.get(`${base(world.other)}/work-item-types`),
    );
    const foreign = otherTypes[0]?.id;
    const res = await world.owner.post(
      `${ws}/work-item-types`,
      typeBody("Idea", { copyStatusesFrom: foreign }),
    );
    expect(res.status).toBe(400);
    expect((await type("Task")).name).toBe("Task");
  });

  it("limits a workspace to 50 types", async () => {
    const { world, ws } = await setup();
    for (let i = 0; i < 47; i++)
      expect((await world.owner.post(`${ws}/work-item-types`, typeBody(`T${i}`))).status).toBe(201);
    const res = await world.owner.post(`${ws}/work-item-types`, typeBody("one too many"));
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ error: "limit_reached" });
  });

  it("edits name, icon, color and description, and orders types", async () => {
    const { world, ws, types, type } = await setup();
    const issue = await type("Issue");
    const res = await world.owner.patch(`${ws}/work-item-types/${issue.id}`, {
      name: "Problem",
      icon: "IconFlag",
      color: "pink",
      description: "Something is wrong",
    });
    expect(await json(res)).toMatchObject({
      name: "Problem",
      icon: "IconFlag",
      color: "pink",
      description: "Something is wrong",
    });
    const ids = (await types()).map((t) => t.id).reverse();
    const ordered = await world.owner.put(`${ws}/work-item-type-order`, { ids });
    expect(ordered.status).toBe(200);
    expect((await types()).map((t) => t.id)).toEqual(ids);
    expect(
      (await world.owner.put(`${ws}/work-item-type-order`, { ids: ids.slice(1) })).status,
    ).toBe(400);
  });
});

describe("attribute rules", () => {
  it("refuses creating without a required attribute (422 with missing) and with a forbidden one", async () => {
    const { world, ws, type, area, create } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    await world.owner.patch(`${ws}/work-item-types/${task.id}`, {
      attributes: {
        description: "required",
        labels: "required",
        priority: "required",
        dueDate: "forbidden",
      },
    });
    const res = await world.editor.post(`${ws}/work-items`, { areaId: a.id, title: "x" });
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({
      error: "missing_required",
      missing: ["description", "priority", "labels"],
    });
    const forbidden = await world.editor.post(`${ws}/work-items`, {
      areaId: a.id,
      title: "x",
      dueDate: "2026-01-01",
      description: "d",
      priority: "low",
    });
    expect(forbidden.status).toBe(422);
    expect(await json(forbidden)).toMatchObject({
      error: "attribute_forbidden",
      forbidden: ["dueDate"],
    });
    const label = await json<{ id: string }>(await world.owner.post(`${ws}/labels`, { name: "l" }));
    expect(
      await create(a.id, { description: "d", priority: "low", labelIds: [label.id] }),
    ).toBeTruthy();
  });

  it("keeps existing gaps but refuses a PATCH that clears a required value", async () => {
    const { world, ws, type, area, create } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    const item = await create(a.id, { priority: "high" });
    const res = await world.owner.patch(`${ws}/work-item-types/${task.id}`, {
      attributes: { description: "required", priority: "required" },
    });
    expect(res.status).toBe(200);
    // The gap (no description) doesn't block other edits.
    expect((await world.editor.patch(`${ws}/work-items/${item.id}`, { title: "New" })).status).toBe(
      200,
    );
    // Clearing the priority does.
    const clear = await world.editor.patch(`${ws}/work-items/${item.id}`, { priority: "none" });
    expect(clear.status).toBe(422);
    expect(await json(clear)).toMatchObject({ missing: ["priority"] });
    expect(
      (await world.editor.patch(`${ws}/work-items/${item.id}`, { priority: "low" })).status,
    ).toBe(200);
  });

  it("forbidding an attribute clears values only after confirmation and counts them", async () => {
    const { world, ws, type, area, create, getItem } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    const item = await create(a.id, { dueDate: "2026-01-01", priority: "high" });
    await create(a.id);
    const refused = await world.owner.patch(`${ws}/work-item-types/${task.id}`, {
      attributes: { dueDate: "forbidden" },
    });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({
      error: "confirmation_required",
      affected: { dueDate: 1 },
    });
    expect((await getItem(item.id)).dueDate).toBe("2026-01-01");
    const ok = await world.owner.patch(`${ws}/work-item-types/${task.id}`, {
      attributes: { dueDate: "forbidden" },
      confirmClear: true,
    });
    expect(ok.status).toBe(200);
    expect(await getItem(item.id)).toMatchObject({ dueDate: null, priority: "high" });
  });

  it("clears forbidden values in archived areas too", async () => {
    const { world, ws, type, area, create, getItem } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    const item = await create(a.id, { description: "text" });
    await world.owner.patch(`${ws}/areas/${a.id}`, { archived: true });
    const res = await world.owner.patch(`${ws}/work-item-types/${task.id}`, {
      attributes: { description: "forbidden" },
      confirmClear: true,
    });
    expect(res.status).toBe(200);
    expect((await getItem(item.id)).description).toBe("");
  });

  it("treats weight as the scale: none means forbidden, a scale means allowed", async () => {
    const { world, ws, type } = await setup();
    const issue = await type("Issue");
    const task = await type("Task");
    const scale = task.weightScale?.id;
    const res = await world.owner.patch(`${ws}/work-item-types/${issue.id}`, {
      weightScaleId: scale,
    });
    expect((await json<Type>(res)).attributes.weight).toBe("allowed");
    const required = await world.owner.patch(`${ws}/work-item-types/${issue.id}`, {
      attributes: { weight: "required" },
    });
    expect((await json<Type>(required)).attributes.weight).toBe("required");
    const none = await world.owner.patch(`${ws}/work-item-types/${issue.id}`, {
      attributes: { weight: "forbidden" },
    });
    expect(await json(none)).toMatchObject({
      weightScale: null,
      attributes: { weight: "forbidden" },
    });
  });
});

describe("changing a work item's type", () => {
  it("clears forbidden attributes, reports them and maps the status", async () => {
    const { world, ws, type, area, create } = await setup();
    const a = await area("Homelab", "HL");
    const issue = await type("Issue");
    const task = await type("Task");
    await world.owner.patch(`${ws}/work-item-types/${issue.id}`, {
      attributes: { dueDate: "forbidden" },
    });
    const item = await create(a.id, {
      dueDate: "2026-02-01",
      weightStepId: task.weightScale?.steps[0]?.id,
    });
    const res = await world.editor.patch(`${ws}/work-items/${item.id}`, { typeId: issue.id });
    expect(res.status).toBe(200);
    const body = await json<Record<string, unknown>>(res);
    expect(body).toMatchObject({ dueDate: null, weightStepId: null, weightCleared: true });
    expect(body.clearedAttributes).toEqual(["dueDate", "weight"]);
  });

  it("requires the target type to be allowed in the area (422)", async () => {
    const { world, ws, type, area, create } = await setup();
    const a = await area("Homelab", "HL");
    const issue = await type("Issue");
    const task = await type("Task");
    const item = await create(a.id);
    const taskOnly = await world.owner.patch(`${ws}/areas/${a.id}`, {
      allowedTypeIds: [task.id],
      typeMigrations: {},
    });
    expect(taskOnly.status, await taskOnly.clone().text()).toBe(200);
    const res = await world.editor.patch(`${ws}/work-items/${item.id}`, { typeId: issue.id });
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ error: "type_not_allowed" });
    const create422 = await world.editor.post(`${ws}/work-items`, {
      areaId: a.id,
      title: "x",
      typeId: issue.id,
    });
    expect(create422.status).toBe(422);
  });

  it("moving into an area that doesn't allow the type needs a new type in the same request", async () => {
    const { world, ws, type, area, create } = await setup();
    const a = await area("Homelab", "HL");
    const b = await area("House", "HO");
    const task = await type("Task");
    const issue = await type("Issue");
    await world.owner.patch(`${ws}/areas/${b.id}`, { allowedTypeIds: [issue.id] });
    const item = await create(a.id, { typeId: task.id });
    const refused = await world.editor.patch(`${ws}/work-items/${item.id}`, { areaId: b.id });
    expect(refused.status).toBe(422);
    const moved = await world.editor.patch(`${ws}/work-items/${item.id}`, {
      areaId: b.id,
      typeId: issue.id,
    });
    expect(moved.status).toBe(200);
    expect(await json(moved)).toMatchObject({ areaId: b.id, typeId: issue.id });
  });
});

describe("statuses", () => {
  it("adds a status, edits it, changes its group and sets the default", async () => {
    const { world, ws, type } = await setup();
    const issue = await type("Issue");
    const added = await json<Type>(
      await world.owner.post(`${ws}/work-item-types/${issue.id}/statuses`, {
        name: " Waiting ",
        group: "unstarted",
      }),
    );
    const status = added.statuses.find((s) => s.name === "Waiting");
    expect(status?.group).toBe("unstarted");
    // Lands in its group's place, not at the end.
    expect(added.statuses.map((s) => s.name)).toEqual([
      "New",
      "Waiting",
      "Investigating",
      "Resolved",
      "Not a problem",
    ]);
    const edited = await json<Type>(
      await world.owner.patch(`${ws}/work-item-types/${issue.id}/statuses/${status?.id}`, {
        group: "started",
        isDefault: true,
        color: "lime",
      }),
    );
    expect(edited.statuses.filter((s) => s.isDefault).map((s) => s.name)).toEqual(["Waiting"]);
    const stillDefault = await world.owner.patch(
      `${ws}/work-item-types/${issue.id}/statuses/${status?.id}`,
      { isDefault: false },
    );
    expect(stillDefault.status).toBe(422);
    const dup = await world.owner.post(`${ws}/work-item-types/${issue.id}/statuses`, {
      name: "waiting",
      group: "started",
    });
    expect(dup.status).toBe(409);
  });

  it("limits a type to 50 statuses", async () => {
    const { world, ws, type } = await setup();
    const issue = await type("Issue");
    for (let i = 0; i < 46; i++)
      expect(
        (
          await world.owner.post(`${ws}/work-item-types/${issue.id}/statuses`, {
            name: `S${i}`,
            group: "started",
          })
        ).status,
      ).toBe(201);
    const res = await world.owner.post(`${ws}/work-item-types/${issue.id}/statuses`, {
      name: "more",
      group: "started",
    });
    expect(res.status).toBe(422);
  });

  it("orders within a group; the groups keep their fixed order", async () => {
    const { world, ws, type } = await setup();
    const task = await type("Task");
    const withOne = await json<Type>(
      await world.owner.post(`${ws}/work-item-types/${task.id}/statuses`, {
        name: "Review",
        group: "started",
      }),
    );
    const started = withOne.statuses.filter((s) => s.group === "started").map((s) => s.id);
    // Everything reversed: still sorted by group, the two started statuses swapped.
    const ids = withOne.statuses.map((s) => s.id).reverse();
    const res = await json<Type>(
      await world.owner.put(`${ws}/work-item-types/${task.id}/status-order`, { ids }),
    );
    expect(res.statuses.map((s) => s.group)).toEqual([
      "backlog",
      "unstarted",
      "started",
      "started",
      "completed",
      "cancelled",
    ]);
    expect(res.statuses.filter((s) => s.group === "started").map((s) => s.id)).toEqual(
      started.reverse(),
    );
    expect(
      (
        await world.owner.put(`${ws}/work-item-types/${task.id}/status-order`, {
          ids: ids.slice(1),
        })
      ).status,
    ).toBe(400);
  });

  it("deleting a status moves its work items to the target in one go", async () => {
    const { world, ws, type, area, create, getItem } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    const done = task.statuses.find((s) => s.name === "Done");
    const cancelled = task.statuses.find((s) => s.name === "Cancelled");
    const item = await create(a.id, { statusId: done?.id });
    const url = `${ws}/work-item-types/${task.id}/statuses/${done?.id}`;
    const refused = await world.owner.delete(url);
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ error: "target_required", workItemCount: 1 });
    expect((await world.owner.delete(`${url}?targetStatusId=${done?.id}`)).status).toBe(400);
    const foreign = (
      await json<Type[]>(await world.outsider.get(`${base(world.other)}/work-item-types`))
    )[0]?.statuses[0]?.id;
    expect((await world.owner.delete(`${url}?targetStatusId=${foreign}`)).status).toBe(400);
    expect((await world.owner.delete(`${url}?targetStatusId=${cancelled?.id}`)).status).toBe(204);
    expect((await getItem(item.id)).statusId).toBe(cancelled?.id);
  });

  it("can't delete the default or the last status", async () => {
    const { world, ws, type } = await setup();
    const issue = await type("Issue");
    const def = issue.statuses.find((s) => s.isDefault);
    const res = await world.owner.delete(`${ws}/work-item-types/${issue.id}/statuses/${def?.id}`);
    expect(await json(res)).toMatchObject({ error: "default_status" });
    for (const status of issue.statuses.filter((s) => !s.isDefault))
      expect(
        (await world.owner.delete(`${ws}/work-item-types/${issue.id}/statuses/${status.id}`))
          .status,
      ).toBe(204);
    const last = await world.owner.delete(`${ws}/work-item-types/${issue.id}/statuses/${def?.id}`);
    expect(await json(last)).toMatchObject({ error: "last_status" });
  });

  it("checks status ids against their type", async () => {
    const { world, ws, type } = await setup();
    const issue = await type("Issue");
    const task = await type("Task");
    const status = task.statuses[0]?.id;
    expect(
      (
        await world.owner.patch(`${ws}/work-item-types/${issue.id}/statuses/${status}`, {
          name: "x",
        })
      ).status,
    ).toBe(404);
  });
});

describe("deleting a type", () => {
  it("converts its work items to the target type, also in archived areas", async () => {
    const { world, ws, type, area, create, getItem } = await setup();
    const a = await area("Homelab", "HL");
    const b = await area("House", "HO");
    const issue = await type("Issue");
    const task = await type("Task");
    await world.owner.patch(`${ws}/areas/${b.id}`, {
      allowedTypeIds: [issue.id],
      defaultTypeId: issue.id,
    });
    const one = await create(a.id, { typeId: issue.id });
    const two = await create(b.id, { typeId: issue.id });
    await world.owner.patch(`${ws}/areas/${b.id}`, { archived: true });
    const url = `${ws}/work-item-types/${issue.id}`;
    const refused = await world.owner.delete(url);
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ error: "target_required", workItemCount: 2 });
    expect((await world.owner.delete(`${url}?targetTypeId=${issue.id}`)).status).toBe(400);
    expect((await world.owner.delete(`${url}?targetTypeId=${task.id}`)).status).toBe(204);
    expect(await getItem(one.id)).toMatchObject({ typeId: task.id });
    expect(await getItem(two.id)).toMatchObject({ typeId: task.id });
    // The target became allowed (and the default) where the deleted type was the default.
    const area2 = await json<Area>(await world.owner.get(`${ws}/areas/${b.id}`));
    expect(area2.allowedTypes.map((t) => t.typeId)).toEqual([task.id]);
    expect(area2.defaultTypeId).toBe(task.id);
    expect(
      (await json<Type[]>(await world.owner.get(`${ws}/work-item-types`))).map((t) => t.name),
    ).toEqual(["Task", "Epic"]);
  });

  it("deletes an unused type and keeps areas valid; the last type stays", async () => {
    const { world, ws, type, area } = await setup();
    const a = await area("Homelab", "HL");
    const issue = await type("Issue");
    const task = await type("Task");
    const epic = await type("Epic");
    await world.owner.patch(`${ws}/areas/${a.id}`, {
      allowedTypeIds: [issue.id],
      defaultTypeId: issue.id,
    });
    expect((await world.owner.delete(`${ws}/work-item-types/${issue.id}`)).status).toBe(204);
    const fresh = await json<Area>(await world.owner.get(`${ws}/areas/${a.id}`));
    expect(fresh.allowedTypes).toHaveLength(1);
    expect(fresh.defaultTypeId).toBe(fresh.allowedTypes[0]?.typeId);
    await world.owner.delete(`${ws}/work-item-types/${epic.id}`);
    const last = await world.owner.delete(`${ws}/work-item-types/${task.id}`);
    expect(last.status).toBe(409);
    expect(await json(last)).toMatchObject({ error: "last_type" });
    expect(await database.db.select().from(workItems)).toEqual([]);
  });
});

describe("allowed types per area", () => {
  it("a new area allows all types with the first as default; editors change it, viewers don't", async () => {
    const { world, ws, type, area } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    const epic = await type("Epic");
    expect(a.allowedTypes).toHaveLength(3);
    expect(a.defaultTypeId).toBe(task.id);
    const res = await world.editor.patch(`${ws}/areas/${a.id}`, {
      allowedTypeIds: [task.id, epic.id],
      defaultTypeId: epic.id,
    });
    expect(await json(res)).toMatchObject({ defaultTypeId: epic.id });
    expect(
      (await world.viewer.patch(`${ws}/areas/${a.id}`, { allowedTypeIds: [task.id] })).status,
    ).toBe(403);
    expect((await world.owner.patch(`${ws}/areas/${a.id}`, { allowedTypeIds: [] })).status).toBe(
      400,
    );
  });

  it("refuses a default type that isn't allowed, and ids of another workspace", async () => {
    const { world, ws, type, area } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    const issue = await type("Issue");
    const bad = await world.owner.patch(`${ws}/areas/${a.id}`, {
      allowedTypeIds: [task.id],
      defaultTypeId: issue.id,
    });
    expect(bad.status).toBe(422);
    const foreign = (
      await json<Type[]>(await world.outsider.get(`${base(world.other)}/work-item-types`))
    )[0]?.id;
    expect(
      (await world.owner.patch(`${ws}/areas/${a.id}`, { allowedTypeIds: [foreign] })).status,
    ).toBe(400);
  });

  it("quick create uses the area's default type", async () => {
    const { world, ws, type, area, create } = await setup();
    const a = await area("Homelab", "HL");
    const epic = await type("Epic");
    await world.owner.patch(`${ws}/areas/${a.id}`, { defaultTypeId: epic.id });
    expect((await create(a.id)).typeId).toBe(epic.id);
  });

  it("removing a type needs a target for its work items there and converts them", async () => {
    const { world, ws, type, area, create, getItem } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    const issue = await type("Issue");
    const epic = await type("Epic");
    const item = await create(a.id, { typeId: issue.id });
    const url = `${ws}/areas/${a.id}`;
    const body = { allowedTypeIds: [task.id, epic.id] };
    const refused = await world.editor.patch(url, body);
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({
      error: "migration_required",
      types: [{ typeId: issue.id, count: 1 }],
    });
    // A target that is not allowed any more doesn't count.
    expect(
      (await world.editor.patch(url, { ...body, typeMigrations: { [issue.id]: issue.id } })).status,
    ).toBe(422);
    const ok = await world.editor.patch(url, { ...body, typeMigrations: { [issue.id]: task.id } });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(await getItem(item.id)).toMatchObject({ typeId: task.id });
  });

  it("is read-only for an archived area", async () => {
    const { world, ws, type, area } = await setup();
    const a = await area("Homelab", "HL");
    const task = await type("Task");
    await world.owner.patch(`${ws}/areas/${a.id}`, { archived: true });
    expect(
      (await world.owner.patch(`${ws}/areas/${a.id}`, { allowedTypeIds: [task.id] })).status,
    ).toBe(409);
  });
});
