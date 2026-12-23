/** Current and former identifiers of work items (ADR 0114). */
import { type parseIdentifier, workItemIdentifier } from "@leeroy/core";
import { and, desc, eq, or, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { areas, workItemFormerIdentifiers as formers, workItems } from "../db/schema.ts";

type Ref = NonNullable<ReturnType<typeof parseIdentifier>>;

/**
 * The work items identifiers name in a workspace, keyed by identifier. The current one wins over a
 * former one, among former ones the latest. Scope, archive and the like are the caller's to apply.
 */
export async function resolveIdentifiers(
  db: Pick<Database, "select">,
  workspaceId: string,
  refs: readonly Ref[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (refs.length === 0) return found;
  const current = await db
    .select({ id: workItems.id, key: areas.key, number: workItems.number })
    .from(workItems)
    .innerJoin(areas, eq(areas.id, workItems.areaId))
    .where(
      and(
        eq(workItems.workspaceId, workspaceId),
        or(...refs.map((r) => and(eq(areas.key, r.key), eq(workItems.number, r.number)))),
      ),
    );
  for (const row of current) found.set(workItemIdentifier(row.key, row.number), row.id);
  const open = refs.filter((r) => !found.has(workItemIdentifier(r.key, r.number)));
  if (open.length === 0) return found;
  const former = await db
    .select({ id: formers.workItemId, key: formers.key, number: formers.number })
    .from(formers)
    .where(
      and(
        eq(formers.workspaceId, workspaceId),
        or(...open.map((r) => and(eq(formers.key, r.key), eq(formers.number, r.number)))),
      ),
    )
    .orderBy(desc(formers.createdAt), desc(formers.workItemId));
  for (const row of former) {
    const identifier = workItemIdentifier(row.key, row.number);
    if (!found.has(identifier)) found.set(identifier, row.id);
  }
  return found;
}

/** Keeps the identifier a work item is about to lose by moving. Call inside the moving write. */
export async function rememberIdentifier(
  tx: Pick<Database, "execute">,
  workspaceId: string,
  workItemId: string,
) {
  await tx.execute(sql`
    insert into ${formers} (workspace_id, work_item_id, key, number)
    select ${workItems.workspaceId}, ${workItems.id}, ${areas.key}, ${workItems.number}
    from ${workItems} inner join ${areas} on ${areas.id} = ${workItems.areaId}
    where ${workItems.workspaceId} = ${workspaceId} and ${workItems.id} = ${workItemId}
    on conflict (work_item_id, key, number) do update set created_at = now()`);
}

/** Keeps the identifiers of an area's work items before its key changes. */
export async function rememberAreaKey(
  tx: Pick<Database, "execute">,
  workspaceId: string,
  areaId: string,
  oldKey: string,
) {
  await tx.execute(sql`
    insert into ${formers} (workspace_id, work_item_id, key, number)
    select ${workItems.workspaceId}, ${workItems.id}, ${oldKey}, ${workItems.number}
    from ${workItems}
    where ${workItems.workspaceId} = ${workspaceId} and ${workItems.areaId} = ${areaId}
    on conflict (work_item_id, key, number) do update set created_at = now()`);
}
