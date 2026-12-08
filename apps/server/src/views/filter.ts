/** The filter of a view as request input: JSON in a query parameter or an object in a body. */
import { parseFilter, type WorkItemFilter } from "@leeroy/core";
import { z } from "zod";

const MAX_FILTER_JSON_LENGTH = 20_000;

/** A filter object, checked by `parseFilter` from `@leeroy/core`. */
export const filterBody = z.unknown().transform((value, ctx): WorkItemFilter => {
  const result = parseFilter(value);
  if (!result.ok) {
    ctx.addIssue({ code: "custom", message: result.error });
    return z.NEVER;
  }
  return result.value;
});

/** A filter as JSON text (`?filter={"statusGroups":["started"]}`). */
export const filterParam = z
  .string()
  .max(MAX_FILTER_JSON_LENGTH)
  .transform((text, ctx) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      ctx.addIssue({ code: "custom", message: "filter must be JSON" });
      return z.NEVER;
    }
  })
  .pipe(filterBody);
