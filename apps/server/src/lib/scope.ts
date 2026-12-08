import type { AreaScope } from "@leeroy/core";
import { type Column, inArray, type SQL, sql } from "drizzle-orm";

/** A condition limiting `column` (an area id) to the scope; `undefined` for the whole workspace. */
export function areaCondition(column: Column, scope: AreaScope): SQL | undefined {
  if (scope === null) return undefined;
  return scope.size === 0 ? sql`false` : inArray(column, [...scope]);
}
