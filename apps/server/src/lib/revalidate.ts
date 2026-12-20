import { etag } from "hono/etag";
import { createMiddleware } from "hono/factory";

const validate = etag();

/** Cache only in the requesting client, and validate on every read. */
export const revalidate = createMiddleware(async (c, next) => {
  await validate(c, next);
  if (c.res.ok || c.res.status === 304) {
    c.header("Cache-Control", "private, no-cache");
  }
});
