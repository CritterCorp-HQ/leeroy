import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { areaOrders } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Area {
  id: string;
  name: string;
  key: string;
  archivedAt: string | null;
  workItemCount: number;
  subAreas: { id: string; name: string }[];
}
interface SubArea {
  id: string;
  name: string;
  archivedAt: string | null;
  workItemCount: number;
}

const areasPath = (workspaceId: string) => `/workspaces/${workspaceId}/areas`;

async function createArea(
  world: World,
  body: Record<string, unknown>,
  who: "owner" | "editor" | "viewer" | "outsider" = "owner",
  workspaceId = world.home,
) {
  return world[who].post(areasPath(workspaceId), body);
}
async function area(world: World, name: string, key: string, extra = {}) {
  const res = await createArea(world, { name, key, ...extra });
  expect(res.status).toBe(201);
  return json<Area>(res);
}
async function subArea(world: World, areaId: string, name: string) {
  const res = await world.owner.post(`${areasPath(world.home)}/${areaId}/sub-areas`, { name });
  expect(res.status).toBe(201);
  return json<SubArea>(res);
}
const names = async (res: Response) => (await json<{ name: string }[]>(res)).map((a) => a.name);

describe("creating areas", () => {
  it("lets owners and editors create, normalizing name and key", async () => {
    const world = await createWorld(database);
    const created = await createArea(world, {
      name: "  Home   lab ",
      key: " hl ",
      description: "Servers",
      emoji: "🖥️",
      color: "teal",
    });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({
      name: "Home lab",
      key: "HL",
      description: "Servers",
      emoji: "🖥️",
      color: "teal",
      archivedAt: null,
      workItemCount: 0,
      subAreas: [],
    });
    expect((await createArea(world, { name: "House", key: "HAUS" }, "editor")).status).toBe(201);
  });

  it("keeps viewers and outsiders from creating", async () => {
    const world = await createWorld(database);
    expect((await createArea(world, { name: "A", key: "AA" }, "viewer")).status).toBe(403);
    // A member of another workspace doesn't even learn that this one exists.
    expect((await createArea(world, { name: "A", key: "AA" }, "outsider")).status).toBe(404);
  });

  it("validates name, key, description, emoji and color", async () => {
    const world = await createWorld(database);
    const bad = (body: Record<string, unknown>) =>
      createArea(world, { name: "Valid", key: "VA", ...body }).then((r) => r.status);
    expect(await bad({ name: "  " })).toBe(400);
    expect(await bad({ name: "x".repeat(81) })).toBe(400);
    expect(await bad({ key: "V" })).toBe(400);
    expect(await bad({ key: "1AB" })).toBe(400);
    expect(await bad({ key: "ABCDEF" })).toBe(400);
    expect(await bad({ description: "x".repeat(10_001) })).toBe(400);
    expect(await bad({ emoji: "ab" })).toBe(400);
    expect(await bad({ emoji: "🌐🌐" })).toBe(400);
    expect(await bad({ color: "gray" })).toBe(400);
    expect(await bad({ color: "#ff0000" })).toBe(400);
    expect(await bad({ emoji: "🌐", color: "blue", description: "x".repeat(10_000) })).toBe(201);
  });

  it("refuses a name or key that is taken, case-insensitively, archived areas included", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    const clash = await createArea(world, { name: " HOMELAB ", key: "XX" });
    expect(clash.status).toBe(409);
    expect(await json(clash)).toMatchObject({ error: "name_taken" });
    const keyClash = await createArea(world, { name: "Other", key: "hl" });
    expect(keyClash.status).toBe(409);
    expect(await json(keyClash)).toMatchObject({ error: "key_taken" });

    await world.owner.patch(`${areasPath(world.home)}/${homelab.id}`, { archived: true });
    expect((await createArea(world, { name: "homelab", key: "ZZ" })).status).toBe(409);
    expect((await createArea(world, { name: "New", key: "HL" })).status).toBe(409);
  });

  it("allows the same name and key in another workspace", async () => {
    const world = await createWorld(database);
    await area(world, "Homelab", "HL");
    expect(
      (await createArea(world, { name: "Homelab", key: "HL" }, "owner", world.other)).status,
    ).toBe(201);
  });
});

describe("reading and editing areas", () => {
  it("shows an area with its sub-areas to every member", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    await subArea(world, homelab.id, "Backup");
    const res = await world.viewer.get(`${areasPath(world.home)}/${homelab.id}`);
    expect(await json(res)).toMatchObject({ name: "Homelab", subAreas: [{ name: "Backup" }] });
  });

  it("never shows an area through another workspace", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    expect((await world.outsider.get(`${areasPath(world.home)}/${homelab.id}`)).status).toBe(404);
    expect((await world.owner.get(`${areasPath(world.other)}/${homelab.id}`)).status).toBe(404);
    expect(
      (await world.owner.patch(`${areasPath(world.other)}/${homelab.id}`, { name: "X" })).status,
    ).toBe(404);
    expect((await world.owner.delete(`${areasPath(world.other)}/${homelab.id}`)).status).toBe(404);
    expect((await world.owner.get(`${areasPath(world.home)}/not-an-id`)).status).toBe(404);
  });

  it("renames and changes the key, with conflicts answered as 409", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    await area(world, "House", "HAUS");
    const path = `${areasPath(world.home)}/${homelab.id}`;
    expect(
      await json(await world.editor.patch(path, { name: "Lab", key: "lab", emoji: null })),
    ).toMatchObject({
      name: "Lab",
      key: "LAB",
      emoji: null,
    });
    expect((await world.owner.patch(path, { key: "HAUS" })).status).toBe(409);
    expect((await world.owner.patch(path, { name: "house" })).status).toBe(409);
    // Keeping its own name or key is no conflict.
    expect((await world.owner.patch(path, { name: "LAB", key: "LAB" })).status).toBe(200);
    expect((await world.viewer.patch(path, { name: "Nope" })).status).toBe(403);
  });
});

describe("archiving", () => {
  it("moves an area to the archive and back", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    await area(world, "House", "HAUS");
    const path = `${areasPath(world.home)}/${homelab.id}`;

    const archived = await world.editor.patch(path, { archived: true });
    expect(await json(archived)).toMatchObject({ archivedAt: expect.any(String) });
    expect(await names(await world.viewer.get(areasPath(world.home)))).toEqual(["House"]);
    expect(await names(await world.viewer.get(`${areasPath(world.home)}?archived=true`))).toEqual([
      "Homelab",
    ]);
    expect((await world.viewer.get(path)).status).toBe(200);

    await world.editor.patch(path, { archived: false });
    expect(await names(await world.viewer.get(areasPath(world.home)))).toEqual([
      "Homelab",
      "House",
    ]);
  });

  it("rejects changes to an archived area and its sub-areas, except restoring", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    const backup = await subArea(world, homelab.id, "Backup");
    const path = `${areasPath(world.home)}/${homelab.id}`;
    await world.owner.patch(path, { archived: true });

    expect((await world.owner.patch(path, { name: "New name" })).status).toBe(409);
    expect((await world.owner.patch(path, { archived: true })).status).toBe(409);
    expect((await world.owner.post(`${path}/sub-areas`, { name: "Monitoring" })).status).toBe(409);
    expect((await world.owner.patch(`${path}/sub-areas/${backup.id}`, { name: "B" })).status).toBe(
      409,
    );
    expect((await world.owner.delete(`${path}/sub-areas/${backup.id}`)).status).toBe(409);
    expect(await json(await world.owner.get(`${path}/sub-areas`))).toHaveLength(1);
  });

  it("leaves the archive state of sub-areas as it was when the area is restored", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    const backup = await subArea(world, homelab.id, "Backup");
    await subArea(world, homelab.id, "Monitoring");
    const path = `${areasPath(world.home)}/${homelab.id}`;
    await world.owner.patch(`${path}/sub-areas/${backup.id}`, { archived: true });

    await world.owner.patch(path, { archived: true });
    await world.owner.patch(path, { archived: false });
    const subs = await json<SubArea[]>(await world.owner.get(`${path}/sub-areas`));
    expect(subs.map((s) => [s.name, s.archivedAt !== null])).toEqual([
      ["Backup", true],
      ["Monitoring", false],
    ]);
  });
});

describe("deleting an area", () => {
  it("is for owners only and takes the sub-areas and their order with it", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    await subArea(world, homelab.id, "Backup");
    await world.owner.put(`/workspaces/${world.home}/area-order`, { ids: [homelab.id] });
    const path = `${areasPath(world.home)}/${homelab.id}`;

    expect((await world.editor.delete(path)).status).toBe(403);
    expect((await world.viewer.delete(path)).status).toBe(403);
    expect((await world.owner.delete(path)).status).toBe(204);
    expect((await world.owner.get(path)).status).toBe(404);
    expect(await database.db.select().from(areaOrders)).toEqual([]);
    expect((await world.owner.delete(path)).status).toBe(404);
  });
});

describe("sub-areas", () => {
  it("are created, renamed, archived and deleted by editors; viewers only read", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    const path = `${areasPath(world.home)}/${homelab.id}/sub-areas`;

    const created = await world.editor.post(path, { name: " Backup ", description: "Borg" });
    expect(created.status).toBe(201);
    const backup = await json<SubArea>(created);
    expect(backup).toMatchObject({ name: "Backup", description: "Borg", workItemCount: 0 });
    expect((await world.viewer.post(path, { name: "X" })).status).toBe(403);
    expect((await world.viewer.get(path)).status).toBe(200);

    expect(
      await json(
        await world.editor.patch(`${path}/${backup.id}`, { name: "Backups", archived: true }),
      ),
    ).toMatchObject({ name: "Backups", archivedAt: expect.any(String) });
    expect((await world.viewer.delete(`${path}/${backup.id}`)).status).toBe(403);
    expect((await world.editor.delete(`${path}/${backup.id}`)).status).toBe(204);
    expect(await json(await world.viewer.get(path))).toEqual([]);
  });

  it("have names that are unique within their area only, archived ones included", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    const house = await area(world, "House", "HAUS");
    const homelabPath = `${areasPath(world.home)}/${homelab.id}/sub-areas`;
    const backup = await subArea(world, homelab.id, "Backup");
    await world.owner.patch(`${homelabPath}/${backup.id}`, { archived: true });

    expect((await world.owner.post(homelabPath, { name: "BACKUP" })).status).toBe(409);
    expect(
      (await world.owner.post(`${areasPath(world.home)}/${house.id}/sub-areas`, { name: "Backup" }))
        .status,
    ).toBe(201);
  });

  it("can't be reached through another area or workspace", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    const house = await area(world, "House", "HAUS");
    const backup = await subArea(world, homelab.id, "Backup");
    const wrongArea = `${areasPath(world.home)}/${house.id}/sub-areas/${backup.id}`;
    expect((await world.owner.patch(wrongArea, { name: "X" })).status).toBe(404);
    expect((await world.owner.delete(wrongArea)).status).toBe(404);
    const wrongWorkspace = `${areasPath(world.other)}/${homelab.id}/sub-areas`;
    expect((await world.owner.get(wrongWorkspace)).status).toBe(404);
    expect(
      (await world.outsider.get(`${areasPath(world.home)}/${homelab.id}/sub-areas`)).status,
    ).toBe(404);
  });
});

describe("personal order", () => {
  it("orders areas per member, appending new ones", async () => {
    const world = await createWorld(database);
    const a = await area(world, "A", "AA");
    const b = await area(world, "B", "BB");
    const c = await area(world, "C", "CC");
    const order = `/workspaces/${world.home}/area-order`;

    expect(await names(await world.owner.get(areasPath(world.home)))).toEqual(["A", "B", "C"]);
    expect((await world.editor.put(order, { ids: [c.id, a.id] })).status).toBe(204);
    expect(await names(await world.editor.get(areasPath(world.home)))).toEqual(["C", "A", "B"]);
    // Others keep creation order…
    expect(await names(await world.owner.get(areasPath(world.home)))).toEqual(["A", "B", "C"]);
    // …and a new area comes after the ones already ordered.
    await area(world, "D", "DD");
    expect(await names(await world.editor.get(areasPath(world.home)))).toEqual([
      "C",
      "A",
      "B",
      "D",
    ]);
    // Viewers order for themselves as well.
    expect((await world.viewer.put(order, { ids: [b.id] })).status).toBe(204);
    expect(await names(await world.viewer.get(areasPath(world.home)))).toEqual([
      "B",
      "A",
      "C",
      "D",
    ]);
  });

  it("refuses ids of another workspace, duplicates and junk", async () => {
    const world = await createWorld(database);
    const a = await area(world, "A", "AA");
    const foreign = await json<Area>(
      await createArea(world, { name: "Foreign", key: "FO" }, "owner", world.other),
    );
    const order = `/workspaces/${world.home}/area-order`;
    expect((await world.owner.put(order, { ids: [a.id, foreign.id] })).status).toBe(400);
    expect((await world.owner.put(order, { ids: [a.id, a.id] })).status).toBe(400);
    expect((await world.owner.put(order, { ids: ["nope"] })).status).toBe(400);
    expect((await world.owner.put(order, { ids: [] })).status).toBe(204);
  });

  it("orders sub-areas per member within their area", async () => {
    const world = await createWorld(database);
    const homelab = await area(world, "Homelab", "HL");
    const house = await area(world, "House", "HAUS");
    const backup = await subArea(world, homelab.id, "Backup");
    const monitoring = await subArea(world, homelab.id, "Monitoring");
    const garden = await subArea(world, house.id, "Garden");
    const path = `${areasPath(world.home)}/${homelab.id}`;

    expect(
      (await world.editor.put(`${path}/sub-area-order`, { ids: [monitoring.id, backup.id] }))
        .status,
    ).toBe(204);
    expect(await names(await world.editor.get(`${path}/sub-areas`))).toEqual([
      "Monitoring",
      "Backup",
    ]);
    expect(await names(await world.owner.get(`${path}/sub-areas`))).toEqual([
      "Backup",
      "Monitoring",
    ]);
    // The list of areas carries the same order.
    const listed = await json<Area[]>(await world.editor.get(areasPath(world.home)));
    expect(listed.find((x) => x.id === homelab.id)?.subAreas.map((s) => s.name)).toEqual([
      "Monitoring",
      "Backup",
    ]);
    // Another area's sub-area doesn't belong into this order.
    expect((await world.editor.put(`${path}/sub-area-order`, { ids: [garden.id] })).status).toBe(
      400,
    );
    expect(
      (
        await world.editor.put(`${areasPath(world.other)}/${homelab.id}/sub-area-order`, {
          ids: [],
        })
      ).status,
    ).toBe(404);
  });

  it("is removed together with the member", async () => {
    const world = await createWorld(database);
    const a = await area(world, "A", "AA");
    await world.editor.put(`/workspaces/${world.home}/area-order`, { ids: [a.id] });
    expect(
      await database.db.select().from(areaOrders).where(eq(areaOrders.areaId, a.id)),
    ).toHaveLength(1);
    await database.client.exec("delete from users where email = 'editor@example.com'");
    expect(await database.db.select().from(areaOrders)).toEqual([]);
  });
});
