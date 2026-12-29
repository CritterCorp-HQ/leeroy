/**
 * OAuth for MCP clients (ADR 0119): pure rules. Storing, issuing and checking is the server's job.
 */

export const ACCESS_TOKEN_PREFIX = "lra_";
export const REFRESH_TOKEN_PREFIX = "lrr_";

export const looksLikeAccessToken = (text: string) => /^lra_[A-Za-z0-9_-]{43}$/.test(text);
export const looksLikeRefreshToken = (text: string) => /^lrr_[A-Za-z0-9_-]{43}$/.test(text);

export const ACCESS_TOKEN_SECONDS = 60 * 60;
/** An authorization ends after this long without use. There is no fixed maximum. */
export const AUTHORIZATION_IDLE_DAYS = 90;
export const AUTHORIZATION_CODE_SECONDS = 5 * 60;
/** A replaced refresh token still works this long, for processes that renew at the same time. */
export const REFRESH_REUSE_GRACE_SECONDS = 60;
/** A registration nobody authorized is forgotten after this long. */
export const UNUSED_CLIENT_HOURS = 24;

export const MAX_CLIENT_NAME_LENGTH = 100;
export const MAX_REDIRECT_URIS = 10;
export const MAX_REDIRECT_URI_LENGTH = 2000;

/** Schemes that run or show content in the browser instead of handing over to a client. */
const REFUSED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "file:",
  "vbscript:",
  "blob:",
  "about:",
  "ws:",
  "wss:",
  "ftp:",
]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

/** Plain HTTP to the computer the browser runs on, as command line clients use it. */
export function isLoopbackRedirect(uri: string): boolean {
  const url = parse(uri);
  return url !== null && url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Whether a client may register `uri`: HTTPS, plain HTTP on the loopback interface, or the own
 * scheme of an installed application. Never with a fragment or credentials.
 */
export function isAllowedRedirectUri(uri: string): boolean {
  if (uri.length > MAX_REDIRECT_URI_LENGTH || uri.includes("#") || /\s/.test(uri)) return false;
  const url = parse(uri);
  if (url?.username !== "" || url.password !== "") return false;
  if (url.protocol === "http:") return isLoopbackRedirect(uri);
  return !REFUSED_SCHEMES.has(url.protocol);
}

/** Exactly a registered one, except that a loopback redirect may use any port (RFC 8252). */
export function redirectUriMatches(registered: readonly string[], uri: string): boolean {
  if (registered.includes(uri)) return true;
  if (!isAllowedRedirectUri(uri) || !isLoopbackRedirect(uri)) return false;
  const portless = (value: string) => {
    const url = new URL(value);
    url.port = "";
    return url.href;
  };
  const wanted = portless(uri);
  return registered.some((r) => isLoopbackRedirect(r) && portless(r) === wanted);
}

/** An S256 challenge: the unpadded base64url of a SHA-256. */
export const isCodeChallenge = (value: string) => /^[A-Za-z0-9_-]{43}$/.test(value);
export const isCodeVerifier = (value: string) => /^[A-Za-z0-9._~-]{43,128}$/.test(value);

/**
 * Whether a requested resource (RFC 8707) is this instance: its origin, or the MCP endpoint with
 * or without a fixed workspace.
 */
export function isOwnResource(resource: string, origin: string): boolean {
  const url = parse(resource);
  if (!url || url.origin !== origin || url.search !== "" || url.hash !== "") return false;
  return /^\/(api\/v1\/mcp(\/[0-9a-fA-F-]{36})?\/?)?$/.test(url.pathname);
}
