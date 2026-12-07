import type { Api } from "@leeroy/server/api";
import { hc } from "hono/client";

export const api = hc<Api>("/api");
