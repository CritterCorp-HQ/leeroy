# Architecture

## Overview

```
                  ┌──────────────── Docker container ────────────────┐
 Browser ──HTTP──▶│  Node.js process                                 │
   (SPA)          │  ┌────────────┐   ┌────────────────────────────┐ │
                  │  │ static web │   │ API (Hono)                 │ │
                  │  │ apps/web   │   │ /api/*                     │ │
                  │  └────────────┘   └─────────────┬──────────────┘ │
                  └─────────────────────────────────┼────────────────┘
                                                    ▼
                                               PostgreSQL
```

Next to it runs the **updater** — the same image with another command — which can update the app
from the admin page ([ADR 0009](adr/0009-updates-via-updater-sidecar.md)). Images are signed by CI,
and the updater refuses and never runs one that isn't
([ADR 0025](adr/0025-signed-images-and-verified-updates.md)).

One image, one app process: it serves the web app and the JSON API. PostgreSQL is the only other
service ([ADR 0003](adr/0003-postgresql.md)). An app that needs background jobs (imports,
reminders) runs them in the same process; Budget Budget does that with pg-boss (its ADR 0006),
which needs no further service.

## Repository layout

pnpm workspace, TypeScript everywhere ([ADR 0002](adr/0002-typescript-monorepo.md)).

```
apps/
  server/            API, database
    src/
      main.ts        process entry: config → migrations → HTTP
      app.ts         Hono app; `createApi` defines /api routes
      api.ts         type-only export for the web client (Hono RPC)
      config.ts      environment parsing (zod)
      auth/          better-auth setup (sign-up rules), session/role middleware, invitations,
                     sessions.ts (lifetime, own sessions), user-admin.ts (disable/delete users)
      workspaces/    /api/workspaces: workspaces, members, invitations
      system/        client for the updater's API (System page)
      demo/          `pnpm demo`: per-worktree PostgreSQL, demo data set, seed through the API
      db/            Drizzle schema, client, migrations runner
      test/          test harness: real app + real migrations on PGlite
      lib/           cross-cutting helpers: CSRF guard, client IP, SecretBox for stored
                     credentials, validation
      <area>/        the app's domain: one directory per area with routes.ts (+ tests)
    drizzle/         generated SQL migrations (committed)
  updater/           sidecar that updates the deployment (Docker CLI + Compose), no dependencies
    src/
      updater.ts     check / update state machine (backup → recreate → health → self-update)
      docker.ts      Docker and Compose commands, project discovery via Compose labels
      verify.ts      signature policy and the cosign verifier (also run by CI after signing)
      server.ts      internal HTTP API, bearer token derived from APP_SECRET
  web/               React SPA (Vite, TanStack Router + Query, Mantine) — ADR 0008
packages/
  core/              pure domain logic shared by server and web (no I/O)
docs/                you are here
```

### Dependency rules

- `packages/core` has no runtime dependencies and no I/O. Domain rules live here so they can be
  tested exhaustively and reused by the web app (e.g. optimistic updates).
- `apps/web` talks to the server only via HTTP. It imports the server's **types** (`Api`) for a
  typed client, never runtime code.
- The updater runs nothing from a pulled image before `verify.ts` has accepted its digest
  (`Updater.#verifySignature`); the verifier is injected and faked in tests.
- The server only talks to the updater over HTTP (`system/updater-client.ts`) and imports its
  types and token derivation; it never touches Docker.
- Integrations (`integrations/*`, one directory per external service) take an injected `fetch`
  and know nothing about the database; routes or jobs orchestrate them.

## Runtime

- **No server build step.** Node ≥ 24 runs the TypeScript sources directly via type stripping.
  This requires erasable-only syntax (no `enum`, no parameter properties, no namespaces) and
  explicit `.ts` import extensions; `tsconfig.base.json` enforces both.
- **Migrations** run automatically on startup (`drizzle-orm` migrator, SQL files in
  `apps/server/drizzle`). Generate new ones with `pnpm --filter @leeroy/server db:generate`.
- **Background jobs** (ADR 0107): work after a request has been answered goes into the `jobs`
  table (`enqueueJob`, workspace-bound, optionally in the same transaction as its cause). A
  `JobWorker` in the server process claims due jobs with `FOR UPDATE SKIP LOCKED`, runs the
  handler registered for the job's `kind` (`worker.register(kind, { retry, concurrency, run })`)
  and renews a lease while it runs; a job whose lease expired (process died) is taken up again.
  Errors retry with exponential backoff per kind, then the job is `failed` and stays for the
  feature to handle; `done` jobs are deleted after the kind's retention. On shutdown the worker
  waits for running jobs and releases the rest. Backoff, lease and retention rules are pure
  (`packages/core/src/jobs.ts`); tests and the demo drive the worker with `tick()`/`drain()` and an
  injected clock. The queue knows nothing about its jobs. Recurring work
  registers a scheduler (`worker.every`) that enqueues what is due (ADR 0112).
- **Web app**: built by Vite into `apps/web/dist` and served by the server when `WEB_DIST` is set
  (always in the Docker image). Unknown `/api/*` paths return 404 JSON; all other paths fall back
  to `index.html` for client-side routing.
- **Configuration**: environment only for infrastructure (`APP_URL`, `DATABASE_URL`,
  `APP_SECRET`, …, see `.env.example`). Everything else — credentials for external services,
  schedules, monitoring URLs — is stored in the database and edited in the UI.
- **Secrets at rest**: credentials we must store (API keys of external services) are encrypted
  with AES-256-GCM using a key derived from `APP_SECRET` (`lib/secret-box.ts`), as are the TOTP
  secrets.

## Authentication and authorization

From the template ([ADR 0007](adr/0007-authentication-with-better-auth.md)):

- **better-auth's endpoints** under `/api/auth/*`: only the ones the web app calls answer
  (`AUTH_PATHS` in `auth/auth.ts`), the rest are 404, so a new better-auth version adds nothing
  unnoticed. A new call from the web app needs an entry there.
- **Authentication**: better-auth (email + password, optional TOTP second factor, cookie sessions
  in PostgreSQL) under
  `/api/auth/*`. The first account becomes the instance owner; afterwards sign-up needs an
  invitation. OIDC (Authelia, Authentik, Pocket ID …) is planned.
- **Two-factor authentication** (optional per user, [ADR 0021](adr/0021-two-factor-authentication-with-totp.md)):
  better-auth's `twoFactor` plugin (TOTP + backup codes). After the password, a user with 2FA gets
  no session until the code is verified, so `requireSession` never sees a half-authenticated
  request. Users manage it on `/account`; the admin recovers lost devices with
  `src/auth/disable-2fa-cli.ts`.
- **Sign-in backoff** ([ADR 0023](adr/0023-per-account-sign-in-backoff.md)): wrong passwords are
  counted per email in `sign_in_attempts` and block the account for 30 s … 15 min, whatever the IP.
- **Passwords** ([ADR 0022](adr/0022-password-rules-and-breach-check.md)): at least 12 characters
  (`MIN_PASSWORD_LENGTH` in `packages/core`) and not in Have I Been Pwned, enforced server-side on
  sign-up and `/change-password`. Invitation sign-up checks for breaches before opening its database
  transaction. Other password checks run in a better-auth `before` hook. Users change their password on
  `/account`, which signs out their other sessions.
- **Sessions and user management** ([ADR 0024](adr/0024-sessions-and-user-management.md)):
  users list and end their own sessions (`/api/account/sessions`, ids are opaque, tokens never
  leave the server); sessions idle out after 7 days and die at the latest 30 days after sign-in.
  The instance owner lists, disables, re-enables and deletes users (`/api/admin/users`). A
  disabled account (`users.disabled_at`) can't sign in on any path and `requireSession` rejects
  its sessions on the next request (the state is read from the database every time).
- **Request body limit** (`app.ts`): every request under `/api/*` is capped at 1 MiB
  (`MAX_API_BODY_BYTES`) by Hono's `bodyLimit`, ahead of the CSRF check, better-auth and the
  routes. Larger bodies get `413 payload_too_large`, with or without `Content-Length` (a chunked
  body is cut off as soon as it exceeds the limit), so unauthenticated requests cannot make the
  process buffer arbitrary amounts. The public intake keeps its own, smaller limit. A route that
  needs more (an upload) has to raise it for itself.
- **CSRF protection** ([ADR 0026](adr/0026-csrf-protection-by-origin.md), `lib/csrf.ts`):
  `SameSite=Lax` does not stop a request from a sibling subdomain (same site, other origin), so
  every request under `/api/*` except `GET`/`HEAD`/`OPTIONS` — better-auth's `/api/auth/*` and
  paths that don't exist included — passes one middleware first. `Origin`, if sent, must be exactly
  the origin of `APP_URL` (`Origin: null` and sibling subdomains are refused); `Sec-Fetch-Site`, if
  sent, must be `same-origin`; without both, a foreign `Referer` is refused. A request with none
  of these headers is accepted: browsers always send `Origin` on such requests, so it comes from
  curl, a script or a server (the e2e scripts, the updater flow), which holds no victim's cookie.
  A declared `Content-Type` must be `application/json`, and a body needs it, so a plain `<form>`
  (which sends a form content type even when empty) never reaches a route. Rejections answer 403
  `forbidden_origin` and are logged once per distinct origin. **`APP_URL` must be exactly the
  address users open**: with a wrong one every write fails (reads still work). `GET` is unchecked
  (an OAuth-style redirect back to the app is a cross-site GET; it must carry a secret `state`).
  Anything new that must accept cross-origin or non-JSON requests (an upload, a webhook) needs an
  explicit, reasoned exception in that middleware.
- **Every `/api/*` route needs a session**, except `/api/health`, `/api/auth/*`, `/api/setup` (is
  first-run setup pending?) and the public half of the invitation flow
  (`/api/invitations/:token`, `…/sign-up`). `/api/admin/*` additionally needs the **instance
  owner**.
- **Outgoing requests to user-supplied URLs** must not reach the local network unless the
  instance owner allowed it, checked when connecting, not before. Budget Budget's Healthchecks
  integration (`integrations/healthchecks/network-guard.ts` there) is the reference
  implementation to take over when an app needs one.
- **Workspace routes** (`/api/workspaces/:workspaceId/...`) use `requireWorkspaceRole(minimum)`
  from `auth/middleware.ts`: it resolves the workspace, checks `workspace_members.role` (`viewer` <
  `editor` < `owner`), answers 404 to non-members (indistinguishable from a missing workspace) and
  403 to members whose role is too low, and exposes `c.get("workspace")` and `c.get("role")`. All
  domain data goes through it and is scoped by that workspace id, and every id the client sends
  is checked against it ([ADR 0027](adr/0027-workspace-as-isolation-boundary.md)).
- **API tokens** ([ADR 0103](adr/0103-api-tokens-and-mcp.md),
  [ADR 0117](adr/0117-account-tokens-with-grants.md), `auth/tokens.ts`,
  [integrations/api.md](integrations/api.md)): the same workspace routes are also mounted under
  `/api/v1`, where `requireUser` accepts `Authorization: Bearer lrt_…` instead of a cookie. A token
  belongs to an account and has a grant per workspace. Grant, the workspace's ceiling, claims and
  area scope are checked in one place, `requireWorkspaceRole(minimum, api)`: a route reachable by
  tokens declares its claim there (and whether the token must cover the whole workspace); **a route
  that declares nothing refuses tokens** (403), so new routes are session-only until someone
  decides otherwise. Handlers narrow their queries by `c.get("areaScope")` (`null` = everything).
  Bearer requests skip the CSRF check (only on `/api/v1`, see `lib/csrf.ts`), and have their own
  per-token rate limit. Both read the header with `lib/bearer.ts`; a bearer header that can't be
  read is refused (401), never answered with the session cookie.
  `/api/v1/openapi.json` is generated from the declarations, so it can't drift from what is
  enforced.
- **Tests** exercise the real app through `app.request(...)` against PGlite with the real
  migrations (`src/test/harness.ts`), so SQL, constraints and the auth flow are covered without
  Docker.

## Background refresh

The work item lists in areas and filtered views, the board that shares the filtered query,
and the detail timeline (activity and comments together) refresh
every 30 seconds, including while the tab is hidden or the window is unfocused. They also
refresh when the tab becomes visible or the window regains focus. Browsers can throttle
background timers to about once a minute after a tab has been hidden for a while.

The authenticated list and timeline GET routes send an ETag with `Cache-Control: private, no-cache`.
The browser revalidates its HTTP cache and exposes the cached 200 response body to Fetch when
the server returns a bodyless 304. TanStack Query structurally shares unchanged data.
