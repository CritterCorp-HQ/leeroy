/**
 * API tokens (ADR 0103): what a token may do (claims) and where (scope). Pure rules; storing and
 * checking tokens is the server's job.
 */

/** Per resource and action; what each one opens is documented in docs/integrations/api.md. */
export const API_CLAIMS = [
  "work_items:read",
  "work_items:write",
  "work_items:delete",
  "structure:read",
  "structure:write",
  "config:read",
  "config:write",
] as const;
export type ApiClaim = (typeof API_CLAIMS)[number];

export const isApiClaim = (value: unknown): value is ApiClaim =>
  typeof value === "string" && (API_CLAIMS as readonly string[]).includes(value);

/**
 * Which areas a token sees. `null` is the whole workspace (and every request of a signed-in
 * user); a set is exactly those areas, possibly none (all of them were deleted since).
 */
export type AreaScope = ReadonlySet<string> | null;

export const inScope = (scope: AreaScope, areaId: string) => scope === null || scope.has(areaId);

/** The area ids of `ids` that `scope` includes. */
export const filterInScope = (scope: AreaScope, ids: readonly string[]) =>
  scope === null ? [...ids] : ids.filter((id) => scope.has(id));

export const MAX_TOKEN_NAME_LENGTH = 80;
/** Longest lifetime a token can be given; tokens without an expiry are allowed too. */
export const MAX_TOKEN_LIFETIME_DAYS = 3650;

/** The built-in pictures a token's identity can use (ADR 0118); they ship with the app. */
export const IDENTITY_ICONS = ["robot"] as const;
export type IdentityIcon = (typeof IDENTITY_ICONS)[number];

export const TOKEN_PREFIX = "lrt_";

/** Whether `text` has the shape of a token, so the server doesn't hash arbitrary headers. */
export const looksLikeToken = (text: string) => /^lrt_[A-Za-z0-9_-]{43}$/.test(text);

/** The claims a member of this role can put on a token: it never exceeds what they may do. */
export function claimsForRole(role: "owner" | "editor" | "viewer"): readonly ApiClaim[] {
  if (role === "owner") return API_CLAIMS;
  if (role === "editor") return API_CLAIMS.filter((claim) => claim !== "config:write");
  return API_CLAIMS.filter((claim) => claim.endsWith(":read"));
}

/**
 * The claims of `granted` that the workspace's ceiling doesn't allow (ADR 0117). A `null` ceiling
 * allows everything.
 */
export const claimsAboveCeiling = (
  granted: readonly string[],
  ceiling: readonly string[] | null,
): ApiClaim[] =>
  ceiling === null ? [] : granted.filter(isApiClaim).filter((claim) => !ceiling.includes(claim));

/** What a grant really allows: what it says, within the ceiling and the member's role. */
export function effectiveClaims(
  granted: readonly string[],
  ceiling: readonly string[] | null,
  role: "owner" | "editor" | "viewer",
): ApiClaim[] {
  const allowed = claimsForRole(role);
  return allowed.filter(
    (claim) => granted.includes(claim) && (ceiling === null || ceiling.includes(claim)),
  );
}
