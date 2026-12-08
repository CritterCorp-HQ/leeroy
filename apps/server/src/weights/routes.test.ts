import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Step {
  id: string;
  label: string;
  value: number | null;
}
interface Scale {
  id: string;
  name: string;
  unit: string;
  steps: Step[];
  usage: { types: { id: string; name: string }[]; overrides: { areaId: string; typeId: string }[] };
}
interface Type {
  id: string;
  name: string;
  weightScale: { id: string; steps: Step[] } | null;
}
interface Area {
  id: string;
  allowedTypes: { typeId: string; weightScaleId: string | null }[];
}

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
const fib = {
  name: "Fibonacci",
  unit: "SP",
  steps: [1, 2, 3, 5].map((n) => ({ label: String(n), value: n })),
};

async function setup() {
  const world = await createWorld(database);
  const ws = base(world.home);
  const scales = async () => json<Scale[]>(await world.owner.get(`${ws}/weight-scales`));
  const types = async () => json<Type[]>(await world.owner.get(`${ws}/work-item-types`));
  const type = async (name: string) => {
    const found = (await types()).find((t) => t.name === name);
    if (!found) throw new Error(`no type ${name}`);
    return found;
  };
  const createScale = async (body: Record<string, unknown> = fib) =>
    json<Scale>(await world.owner.post(`${ws}/weight-scales`, body));
  const area = async (name: string, key: string) =>
    json<Area>(await world.owner.post(`${ws}/areas`, { name, key }));
  const item = async (areaId: string, body: Record<string, unknown> = {}) => {
    const res = await world.editor.post(`${ws}/work-items`, { areaId, title: "Item", ...body });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<{ id: string; weightStepId: string | null }>(res);
  };
  const get = async (id: string) =>
    json<{ weightStepId: string | null; typeId: string }>(
      await world.owner.get(`${ws}/work-items/${id}`),
    );
  return { world, ws, scales, types, type, createScale, area, item, get };
}

describe("weight scales", () => {
  it("lists the starter scale; everyone reads, only owners write", async () => {
    const { world, ws, scales } = await setup();
    const [size] = await scales();
    expect(size?.steps.map((s) => s.label)).toEqual(["Small", "Medium", "Large"]);
    expect(size?.usage.types.map((t) => t.name)).toEqual(["Task", "Epic"]);
    expect((await world.viewer.get(`${ws}/weight-scales`)).status).toBe(200);
    expect((await world.outsider.get(`${ws}/weight-scales`)).status).toBe(404);
    for (const who of [world.editor, world.viewer]) {
      expect((await who.post(`${ws}/weight-scales`, fib)).status).toBe(403);
      expect((await who.patch(`${ws}/weight-scales/${size?.id}`, { name: "x" })).status).toBe(403);
      expect((await who.delete(`${ws}/weight-scales/${size?.id}`)).status).toBe(403);
    }
  });

  it("creates scales (numeric and named), with a unique name", async () => {
    const { world, ws, createScale } = await setup();
    const created = await createScale({ ...fib, name: " Fibonacci " });
    expect(created).toMatchObject({ name: "Fibonacci", unit: "SP" });
    expect(created.steps.map((s) => s.value)).toEqual([1, 2, 3, 5]);
    const named = await createScale({
      name: "T-shirt",
      steps: ["S", "M", "L"].map((label) => ({ label, value: null })),
    });
    expect(named.unit).toBe("");
    expect(
      (await world.owner.post(`${ws}/weight-scales`, { ...fib, name: "fibonacci" })).status,
    ).toBe(409);
  });

  it("validates the steps", async () => {
    const { world, ws } = await setup();
    const post = (steps: unknown[]) =>
      world.owner.post(`${ws}/weight-scales`, { name: "S", steps });
    const reason = async (res: Response) => (await json<{ reason: string }>(res)).reason;
    expect(await reason(await post([{ label: "a", value: null }]))).toBe("step_count");
    expect(
      await reason(
        await post([
          { label: "a", value: 1 },
          { label: "b", value: null },
        ]),
      ),
    ).toBe("mixed_values");
    expect(
      await reason(
        await post([
          { label: "a", value: 2 },
          { label: "b", value: 1 },
        ]),
      ),
    ).toBe("values_not_ascending");
    expect(
      await reason(
        await post([
          { label: "a", value: null },
          { label: "A", value: null },
        ]),
      ),
    ).toBe("duplicate_label");
    expect(
      await reason(
        await post([
          { label: "a", value: 1.234 },
          { label: "b", value: 2 },
        ]),
      ),
    ).toBe("invalid_value");
    const res = await world.owner.post(`${ws}/weight-scales`, {
      name: "S",
      unit: "x".repeat(11),
      steps: [],
    });
    expect(res.status).toBe(400);
  });

  it("renames, renumbers and reorders steps without touching work items", async () => {
    const { world, ws, createScale, type, area, item, get } = await setup();
    const scale = await createScale();
    const task = await type("Task");
    await world.owner.patch(`${ws}/work-item-types/${task.id}`, { weightScaleId: scale.id });
    const a = await area("Homelab", "HL");
    const weighted = await item(a.id, { weightStepId: scale.steps[2]?.id });
    // Swap two labels, rename, new number; ids stay.
    const [s1, s2, s3, s5] = scale.steps;
    const res = await world.owner.patch(`${ws}/weight-scales/${scale.id}`, {
      name: "Points",
      steps: [
        { id: s1?.id, label: "2", value: 1 },
        { id: s2?.id, label: "1", value: 2 },
        { id: s3?.id, label: "three", value: 4 },
        { id: s5?.id, label: "5", value: 8 },
      ],
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const updated = await json<Scale>(res);
    expect(updated.name).toBe("Points");
    expect(updated.steps.map((s) => [s.id, s.label])).toEqual([
      [s1?.id, "2"],
      [s2?.id, "1"],
      [s3?.id, "three"],
      [s5?.id, "5"],
    ]);
    expect((await get(weighted.id)).weightStepId).toBe(s3?.id);
    // Numbers must stay ascending in the new order.
    const bad = await world.owner.patch(`${ws}/weight-scales/${scale.id}`, {
      steps: [
        { id: s2?.id, label: "1", value: 2 },
        { id: s1?.id, label: "2", value: 1 },
      ],
    });
    expect(bad.status).toBe(422);
  });

  it("deleting a step in use needs a replacement or none, with counts", async () => {
    const { world, ws, createScale, type, area, item, get } = await setup();
    const scale = await createScale();
    const task = await type("Task");
    await world.owner.patch(`${ws}/work-item-types/${task.id}`, { weightScaleId: scale.id });
    const a = await area("Homelab", "HL");
    const [s1, s2, s3, s5] = scale.steps;
    const one = await item(a.id, { weightStepId: s3?.id });
    const two = await item(a.id, { weightStepId: s5?.id });
    const keep = [s1, s2].map((s) => ({ id: s?.id, label: s?.label, value: s?.value }));
    const url = `${ws}/weight-scales/${scale.id}`;
    const refused = await world.owner.patch(url, { steps: keep });
    expect(refused.status).toBe(409);
    const body = await json<{ steps: { stepId: string; count: number }[] }>(refused);
    expect(body.steps.map((s) => s.count)).toEqual([1, 1]);
    // A step of another scale is no replacement.
    const other = (await json<Scale[]>(await world.owner.get(`${ws}/weight-scales`))).find(
      (s) => s.id !== scale.id,
    );
    const foreign = await world.owner.patch(url, {
      steps: keep,
      stepMapping: { [s3?.id as string]: other?.steps[0]?.id, [s5?.id as string]: null },
    });
    expect(foreign.status).toBe(422);
    const ok = await world.owner.patch(url, {
      steps: keep,
      stepMapping: { [s3?.id as string]: s2?.id as string, [s5?.id as string]: null },
    });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await get(one.id)).weightStepId).toBe(s2?.id);
    expect((await get(two.id)).weightStepId).toBeNull();
  });

  it("offers no 'none' where weight is required", async () => {
    const { world, ws, createScale, type, area, item } = await setup();
    const scale = await createScale();
    const task = await type("Task");
    await world.owner.patch(`${ws}/work-item-types/${task.id}`, {
      weightScaleId: scale.id,
      attributes: { weight: "required" },
    });
    const a = await area("Homelab", "HL");
    const [s1, s2, s3] = scale.steps;
    await item(a.id, { weightStepId: s3?.id });
    const res = await world.owner.patch(`${ws}/weight-scales/${scale.id}`, {
      steps: [s1, s2].map((s) => ({ id: s?.id, label: s?.label, value: s?.value })),
      stepMapping: { [s3?.id as string]: null },
    });
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ steps: [{ noneAllowed: false }] });
  });

  it("deleting a scale in use is refused with the types and areas; an unused one goes", async () => {
    const { world, ws, createScale, type, area } = await setup();
    const task = await type("Task");
    const used = task.weightScale?.id;
    const refused = await world.owner.delete(`${ws}/weight-scales/${used}`);
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({
      error: "scale_in_use",
      types: [{ name: "Task" }, { name: "Epic" }],
    });
    const scale = await createScale();
    const a = await area("Homelab", "HL");
    await world.owner.patch(`${ws}/areas/${a.id}`, {
      weightScaleOverrides: { [task.id]: scale.id },
    });
    const overridden = await world.owner.delete(`${ws}/weight-scales/${scale.id}`);
    expect(overridden.status).toBe(409);
    expect(await json(overridden)).toMatchObject({
      overrides: [{ areaId: a.id, areaName: "Homelab", typeName: "Task" }],
    });
    await world.owner.patch(`${ws}/areas/${a.id}`, { weightScaleOverrides: { [task.id]: null } });
    expect((await world.owner.delete(`${ws}/weight-scales/${scale.id}`)).status).toBe(204);
  });
});

describe("a type's scale", () => {
  it("another scale needs a mapping for the weights in use; areas with an override are untouched", async () => {
    const { world, ws, createScale, type, area, item, get } = await setup();
    const fibScale = await createScale();
    const task = await type("Task");
    const [small, medium] = task.weightScale?.steps ?? [];
    const a = await area("Homelab", "HL");
    const b = await area("House", "HO");
    await world.owner.patch(`${ws}/areas/${b.id}`, {
      weightScaleOverrides: { [task.id]: fibScale.id },
    });
    const plain = await item(a.id, { weightStepId: small?.id });
    const overridden = await item(b.id, { weightStepId: fibScale.steps[0]?.id });
    const url = `${ws}/work-item-types/${task.id}`;
    const refused = await world.owner.patch(url, { weightScaleId: fibScale.id });
    // The type moves onto the very scale the override has: the override is dropped, the work
    // items there stay, only `plain` needs a mapping.
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ steps: [{ stepId: small?.id, count: 1 }] });
    const ok = await world.owner.patch(url, {
      weightScaleId: fibScale.id,
      stepMapping: { [small?.id as string]: fibScale.steps[1]?.id as string },
    });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await get(plain.id)).weightStepId).toBe(fibScale.steps[1]?.id);
    expect((await get(overridden.id)).weightStepId).toBe(fibScale.steps[0]?.id);
    const fresh = await json<Area>(await world.owner.get(`${ws}/areas/${b.id}`));
    expect(fresh.allowedTypes.find((t) => t.typeId === task.id)?.weightScaleId).toBeNull();
    expect(medium).toBeTruthy();
  });

  it("no scale behaves like forbidding weight: values are cleared after confirmation", async () => {
    const { world, ws, type, area, item, get } = await setup();
    const task = await type("Task");
    const a = await area("Homelab", "HL");
    const weighted = await item(a.id, { weightStepId: task.weightScale?.steps[0]?.id });
    const url = `${ws}/work-item-types/${task.id}`;
    const refused = await world.owner.patch(url, { weightScaleId: null });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ affected: { weight: 1 } });
    expect((await world.owner.patch(url, { weightScaleId: null, confirmClear: true })).status).toBe(
      200,
    );
    expect((await get(weighted.id)).weightStepId).toBeNull();
  });
});

describe("per-area override", () => {
  it("is for owners, replaces a scale only and keeps weights on the effective scale", async () => {
    const { world, ws, createScale, type, area, item } = await setup();
    const fibScale = await createScale();
    const task = await type("Task");
    const issue = await type("Issue");
    const a = await area("Homelab", "HL");
    const url = `${ws}/areas/${a.id}`;
    expect(
      (await world.editor.patch(url, { weightScaleOverrides: { [task.id]: fibScale.id } })).status,
    ).toBe(403);
    // A type without a scale can't get one from an area.
    const none = await world.owner.patch(url, {
      weightScaleOverrides: { [issue.id]: fibScale.id },
    });
    expect(none.status).toBe(422);
    const ok = await world.owner.patch(url, { weightScaleOverrides: { [task.id]: fibScale.id } });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(
      (await json<Area>(ok)).allowedTypes.find((t) => t.typeId === task.id)?.weightScaleId,
    ).toBe(fibScale.id);
    // The type's own scale is no longer valid there; the override's is.
    const wrong = await world.editor.post(`${ws}/work-items`, {
      areaId: a.id,
      title: "x",
      weightStepId: task.weightScale?.steps[0]?.id,
    });
    expect(wrong.status).toBe(400);
    expect((await item(a.id, { weightStepId: fibScale.steps[0]?.id })).weightStepId).toBe(
      fibScale.steps[0]?.id,
    );
  });

  it("changing an override maps the weights in the area", async () => {
    const { world, ws, createScale, type, area, item, get } = await setup();
    const fibScale = await createScale();
    const task = await type("Task");
    const a = await area("Homelab", "HL");
    const weighted = await item(a.id, { weightStepId: task.weightScale?.steps[1]?.id });
    const url = `${ws}/areas/${a.id}`;
    const body = { weightScaleOverrides: { [task.id]: fibScale.id } };
    const refused = await world.owner.patch(url, body);
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ error: "mapping_required", steps: [{ count: 1 }] });
    const ok = await world.owner.patch(url, {
      ...body,
      stepMapping: { [task.weightScale?.steps[1]?.id as string]: fibScale.steps[2]?.id as string },
    });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await get(weighted.id)).weightStepId).toBe(fibScale.steps[2]?.id);
  });

  it("moving a work item to another effective scale clears the weight; the same scale keeps it", async () => {
    const { world, ws, createScale, type, area, item } = await setup();
    const fibScale = await createScale();
    const task = await type("Task");
    const a = await area("Homelab", "HL");
    const b = await area("House", "HO");
    const c = await area("Garden", "GA");
    await world.owner.patch(`${ws}/areas/${b.id}`, {
      weightScaleOverrides: { [task.id]: fibScale.id },
    });
    const weighted = await item(a.id, { weightStepId: task.weightScale?.steps[0]?.id });
    const sameScale = await world.editor.patch(`${ws}/work-items/${weighted.id}`, { areaId: c.id });
    expect(await json(sameScale)).toMatchObject({
      weightStepId: task.weightScale?.steps[0]?.id,
      weightCleared: false,
    });
    const other = await world.editor.patch(`${ws}/work-items/${weighted.id}`, { areaId: b.id });
    expect(await json(other)).toMatchObject({ weightStepId: null, weightCleared: true });
  });

  it("with a required weight, moving to another scale needs a new weight in the request (422)", async () => {
    const { world, ws, createScale, type, area, item } = await setup();
    const fibScale = await createScale();
    const task = await type("Task");
    await world.owner.patch(`${ws}/work-item-types/${task.id}`, {
      attributes: { weight: "required" },
    });
    const a = await area("Homelab", "HL");
    const b = await area("House", "HO");
    await world.owner.patch(`${ws}/areas/${b.id}`, {
      weightScaleOverrides: { [task.id]: fibScale.id },
    });
    const weighted = await item(a.id, { weightStepId: task.weightScale?.steps[0]?.id });
    const url = `${ws}/work-items/${weighted.id}`;
    const refused = await world.editor.patch(url, { areaId: b.id });
    expect(refused.status).toBe(422);
    expect(await json(refused)).toMatchObject({ missing: ["weight"] });
    const ok = await world.editor.patch(url, { areaId: b.id, weightStepId: fibScale.steps[0]?.id });
    expect(ok.status, await ok.clone().text()).toBe(200);
  });
});
