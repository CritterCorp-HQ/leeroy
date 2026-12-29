/**
 * The data migration to account tokens with grants (ADR 0117): tokens made before keep working
 * with exactly the access they had.
 */
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";
import { migrationsFolder } from "./migrate.ts";

/** The last migration before tokens moved to accounts. */
const BEFORE = "0020_project_displays";

let folder: string;
let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "leeroy-migrations-"));
  await cp(migrationsFolder, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8"));
  const last = journal.entries.findIndex((e: { tag: string }) => e.tag === BEFORE);
  journal.entries = journal.entries.slice(0, last + 1);
  await writeFile(journalPath, JSON.stringify(journal));
  database = await createTestDatabase({ folder });
});
afterAll(async () => {
  await database.close();
  await rm(folder, { recursive: true, force: true });
});

const secretOf = (letter: string) => `lrt_${letter.repeat(43)}`;

describe("migrating workspace tokens to grants", () => {
  it("gives every token one grant and leaves its access unchanged", {
    timeout: 30_000,
  }, async () => {
    const world = await createWorld(database);
    const home = `/workspaces/${world.home}`;
    const area = async (name: string, key: string) =>
      json<{ id: string }>(await world.owner.post(`${home}/areas`, { name, key }));
    const hl = await area("Homelab", "HL");
    const di = await area("Dienste", "DI");

    const userId = async (email: string) =>
      (
        await database.client.query<{ id: string }>("select id from users where email = $1", [
          email,
        ])
      ).rows[0]?.id as string;
    const insert = async (
      letter: string,
      email: string,
      { allAreas = true, expires = false, revoked = false } = {},
    ) => {
      const { rows } = await database.client.query<{ id: string }>(
        `insert into api_tokens (workspace_id, user_id, name, token_hash, prefix, claims, all_areas, expires_at, revoked_at)
         values ($1, $2, $3, $4, 'lrt_', '{work_items:read,structure:read}', $5,
           case when $6 then now() + interval '30 days' end, case when $7 then now() end)
         returning id`,
        [
          world.home,
          await userId(email),
          letter,
          createHash("sha256").update(secretOf(letter)).digest("hex"),
          allAreas,
          expires,
          revoked,
        ],
      );
      return rows[0]?.id as string;
    };
    await insert("a", "owner@example.com", { expires: true });
    const limited = await insert("b", "editor@example.com", { allAreas: false });
    await database.client.query(
      "insert into api_token_areas (workspace_id, token_id, area_id) values ($1, $2, $3)",
      [world.home, limited, hl.id],
    );
    await insert("c", "owner@example.com", { revoked: true });

    await database.migrate();

    const whole = world.token(secretOf("a"));
    const scoped = world.token(secretOf("b"));
    expect((await whole.get(`${home}/areas/${di.id}`)).status).toBe(200);
    expect((await scoped.get(`${home}/areas/${hl.id}`)).status).toBe(200);
    expect((await scoped.get(`${home}/areas/${di.id}`)).status).toBe(404);
    expect((await whole.post(`${home}/areas`, { name: "x", key: "XX" })).status).toBe(403);
    expect((await whole.get(`/workspaces/${world.other}/areas`)).status).toBe(404);
    expect((await world.token(secretOf("c")).get(`${home}/areas`)).status).toBe(401);

    const grants = await database.client.query<{ n: number }>(
      "select count(*)::int as n from api_token_grants group by token_id",
    );
    expect(grants.rows.map((r) => r.n)).toEqual([1, 1, 1]);
    const lifetimes = await database.client.query<{ lifetime_days: number | null }>(
      "select lifetime_days from api_tokens order by name",
    );
    expect(lifetimes.rows.map((r) => r.lifetime_days)).toEqual([30, null, null]);
  });
});
