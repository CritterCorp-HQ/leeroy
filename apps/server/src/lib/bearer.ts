/** How an `Authorization: Bearer` header is read, the same for the CSRF check and sign-in. */

/** The secret of an `Authorization: Bearer` header, or `null`. */
export function bearerToken(headers: Headers): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") ?? "");
  return match?.[1] ?? null;
}

/** Whether the header claims to be a bearer token, readable or not. */
export const claimsBearer = (headers: Headers) =>
  /^Bearer(\s|$)/i.test(headers.get("authorization") ?? "");
