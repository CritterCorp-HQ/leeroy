import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestApp, createTestDatabase } from "../test/harness.ts";
import { json } from "../test/world.ts";
import { migrationsFolder } from "./migrate.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());

it("gives workspaces that exist before the migration the same starter data as new ones", async () => {
  const { client } = createTestApp(database.db);
  const owner = client();
  await owner.signUp("owner@example.com", "Olga");
  const created = await json<{ id: string }>(await owner.post("/workspaces", { name: "New" }));
  const typesOf = async (workspaceId: string) =>
    (
      await database.client.query<Record<string, unknown>>(
        `select t.name, t.icon, t.color, t.position, (t.weight_scale_id is not null) as scaled,
           (select json_agg(json_build_array(s.name, s."group", s.color, s.position, s.is_default) order by s.position)
              from statuses s where s.type_id = t.id) as statuses,
           (select json_agg(json_build_array(w.label, w.value, w.position) order by w.position)
              from weight_steps w where w.scale_id = t.weight_scale_id) as steps
         from work_item_types t where t.workspace_id = $1 order by t.position`,
        [workspaceId],
      )
    ).rows;

  // A workspace as it was before: no starter data, then the backfill step of the migration.
  const [old] = (
    await database.client.query<{ id: string }>(
      "insert into workspaces (name) values ('Old') returning id",
    )
  ).rows;
  if (!old) throw new Error("no workspace");
  const sql = readFileSync(join(migrationsFolder, "0001_areas_and_work_items.sql"), "utf8");
  const backfill = sql.split("--> statement-breakpoint").find((part) => part.includes("DO $$"));
  if (!backfill) throw new Error("backfill not found in migration");
  const expected = await typesOf(created.id);
  await database.client.exec("delete from work_item_types; delete from weight_scales");
  await database.client.exec(backfill);

  expect(await typesOf(old.id)).toEqual(expected);
  expect(await typesOf(created.id)).toEqual(expected);
  expect(expected).toHaveLength(3);
});
