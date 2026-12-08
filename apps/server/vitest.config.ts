import { defineProject } from "vitest/config";

export default defineProject({
  // Every test file boots its own PostgreSQL (PGlite); on a busy machine that exceeds 10 s.
  test: { name: "server", environment: "node", hookTimeout: 60_000 },
});
