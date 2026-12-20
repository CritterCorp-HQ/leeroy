import type { Api } from "@leeroy/server/api";
import { hc } from "hono/client";

// Use the browser HTTP cache for conditional GETs. Fetch returns the cached 200 body
// after successful 304 revalidation.
export const api = hc<Api>("/api");
