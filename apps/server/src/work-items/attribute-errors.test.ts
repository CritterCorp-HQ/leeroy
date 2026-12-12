import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Type {
  id: string;
  name: string;
  weightScale: { steps: { id: string }[] } | null;
}

/** "Issue" has no weight scale (weight forbidden) and, here, also forbids the due date. */
async function setup() {
  const world = await createWorld(database);
  const ws = `/workspaces/${world.home}`;
  const types = await json<Type[]>(await world.owner.get(`${ws}/work-item-types`));
  const issue = types.find((t) => t.name === "Issue") as Type;
  const step = types.find((t) => t.name === "Task")?.weightScale?.steps[0]?.id as string;
  const patch = await world.owner.patch(`${ws}/work-item-types/${issue.id}`, {
    attributes: { dueDate: "forbidden" },
  });
  expect(patch.status, await patch.clone().text()).toBe(200);
  const area = await json<{ id: string }>(
    await world.owner.post(`${ws}/areas`, { name: "Homelab", key: "HL" }),
  );
  const item = await json<{ id: string }>(
    await world.editor.post(`${ws}/work-items`, {
      areaId: area.id,
      title: "Existing",
      typeId: issue.id,
    }),
  );
  return { world, ws, issue, step, area, item };
}

const ALLOWED = ["description", "assignee", "startDate", "priority", "labels"];

describe("attribute_forbidden", () => {
  it("lists every forbidden attribute of a create, the type and what it allows", async () => {
    const { world, ws, issue, step, area } = await setup();
    const res = await world.editor.post(`${ws}/work-items`, {
      areaId: area.id,
      title: "Many",
      typeId: issue.id,
      priority: "high",
      description: "fine",
      dueDate: "2026-12-24",
      weightStepId: step,
    });
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({
      error: "attribute_forbidden",
      message: 'Type "Issue" does not allow: dueDate, weight.',
      type: { id: issue.id, name: "Issue" },
      forbidden: ["dueDate", "weight"],
      allowed: ALLOWED,
    });
  });

  it("lists every forbidden attribute of an update, leaving the allowed ones out", async () => {
    const { world, ws, issue, step, item } = await setup();
    const res = await world.editor.patch(`${ws}/work-items/${item.id}`, {
      priority: "low",
      dueDate: "2026-12-24",
      weightStepId: step,
    });
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({
      error: "attribute_forbidden",
      message: 'Type "Issue" does not allow: dueDate, weight.',
      type: { id: issue.id, name: "Issue" },
      forbidden: ["dueDate", "weight"],
      allowed: ALLOWED,
    });
    // Clearing a forbidden attribute is no violation.
    const cleared = await world.editor.patch(`${ws}/work-items/${item.id}`, {
      dueDate: null,
      weightStepId: null,
    });
    expect(cleared.status).toBe(200);
  });

  it("names a single attribute too", async () => {
    const { world, ws, item } = await setup();
    const res = await world.editor.patch(`${ws}/work-items/${item.id}`, { dueDate: "2026-12-24" });
    expect(await json(res)).toMatchObject({
      message: 'Type "Issue" does not allow: dueDate.',
      forbidden: ["dueDate"],
    });
  });
});

describe("missing_required", () => {
  it("names the type and every missing attribute", async () => {
    const { world, ws, issue, area } = await setup();
    const patch = await world.owner.patch(`${ws}/work-item-types/${issue.id}`, {
      attributes: { description: "required", labels: "required" },
    });
    expect(patch.status).toBe(200);
    const res = await world.editor.post(`${ws}/work-items`, {
      areaId: area.id,
      title: "Bare",
      typeId: issue.id,
    });
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({
      error: "missing_required",
      message: 'Type "Issue" requires: description, labels.',
      type: { id: issue.id, name: "Issue" },
      missing: ["description", "labels"],
    });
  });
});
