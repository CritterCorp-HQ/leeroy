/** The unique index (or constraint) a failed write violated, `null` for any other error. */
export function uniqueViolation(error: unknown): string | null {
  // Drizzle wraps the driver's error as `cause`; both drivers expose PostgreSQL's fields.
  for (let e = error as Record<string, unknown> | undefined, depth = 0; e && depth < 3; depth++) {
    if (e.code === "23505") return typeof e.constraint === "string" ? e.constraint : "";
    e = e.cause as Record<string, unknown> | undefined;
  }
  return null;
}
