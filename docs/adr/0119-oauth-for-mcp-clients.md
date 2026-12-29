# 0119 — MCP clients sign in with OAuth

- **Status:** Accepted
- **Date:** 2026-12-29
- **Extends:** [ADR 0106](0106-mcp-server.md) (MCP server),
  [ADR 0117](0117-account-tokens-with-grants.md) (tokens and grants)

## Context

Hosted AI products only connect to remote MCP servers through OAuth, and command line agents needed
their token replaced by hand whenever it expired.

## Decision

- **Leeroy is its own authorization server**, as the MCP authorization specification describes:
  protected resource metadata (RFC 9728), server metadata (RFC 8414), authorization code with PKCE
  (S256 only), issuer in the response (RFC 9207), revocation (RFC 7009). No external provider.
- **An authorization is an API token without a static secret.** Same list, grants, ceilings,
  identity and revocation; authorization is decided by the same code on every request.
- **Consent** by a signed-in member on `/oauth/authorize`: a new access (no workspace preselected)
  or an existing OAuth access again, which keeps its grants. Reconnecting signs out the client that
  was connected before.
- **Dynamic Client Registration** (RFC 7591), public clients only. It gives no access. It is rate
  limited per address, never-authorized registrations expire after a day, and at most 1000 of them
  are kept. Client ID Metadata Documents, which the current specification prefers, are not offered:
  they make the server fetch addresses chosen by strangers. Claude and Codex fall back to
  registration.
- **Redirect addresses:** HTTPS, HTTP on the loopback interface (any port), or an application's own
  scheme. Matched exactly otherwise.
- **Lifetimes:** access tokens one hour, authorization codes five minutes and single use. The
  authorization ends after 90 days without use; there is no fixed maximum.
- **Refresh tokens rotate.** A replaced one still works for 60 seconds, so processes renewing at
  once don't end the connection. Presented later it counts as copied: all tokens of the
  authorization are deleted. The entry and its grants stay and can be reconnected.
- Only SHA-256 hashes of codes and tokens are stored.
- **Audience.** `resource` must name this instance. An access token is accepted by the MCP endpoint
  and the REST API of this instance, like an API token; the MCP tools are REST calls.
- **No scopes.** The member chooses claims and areas at consent; what a client asks for doesn't
  widen them.

## Consequences

- The token and revocation endpoints skip the CSRF check: they read no cookie.
- Behind a reverse proxy without `TRUSTED_PROXIES`, all clients share one rate limit.
- `/.well-known/` must reach Leeroy.
- A client's name is its own claim; the consent page says so and shows where the access goes.
