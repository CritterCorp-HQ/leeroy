# AI connection

A workspace-wide connection to an OpenAI-compatible API (LR-24,
[ADR 0109](../adr/0109-workspace-ai-connection.md)). It is set up once by an owner and used by AI
features (the evaluation of intake submissions, LR-4, and of [GitHub issues](github.md#ai-evaluation)); features don't have their own connections.

## Settings

Owners, session only, under `/api/workspaces/:workspaceId/ai/settings` (`GET`, `PUT`, `DELETE`);
one row per workspace. In the UI: a card on the workspace settings page (owners only).

| Field    | Rule                                                                                                                                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Base URL | http(s), no user info, no query string, ≤ 500 characters, trailing slash removed. Private and loopback addresses are allowed (local models).                                                                             |
| API key  | Optional, ≤ 500 characters, encrypted with `APP_SECRET`, **write-only**: responses say `hasApiKey`. Left out on save: kept; `null` or empty: removed. After `APP_SECRET` changed, calls fail with "enter the key again". |
| Model    | ≤ 200 characters.                                                                                                                                                                                                        |
| Enabled  | Off pauses all AI use without losing the settings.                                                                                                                                                                       |
| Hints    | ≤ 1,000 characters, appended to the fixed prompts of every feature. Owners can't replace those prompts.                                                                                                                  |
| Language | `de` (default) or `en`: the language AI-written texts (e.g. reasons in system comments) are written in. A default: a call can name another language, so areas or intakes can override it later.                          |
| Status   | `lastError`, `lastErrorAt`; cleared by the next successful call, test or settings change.                                                                                                                                |

`PUT` replaces the settings and clears the status; `DELETE` disconnects.

## Calls

`POST {baseUrl}/chat/completions` with `model`, `messages` and `response_format: { type:
"json_object" }`, `Authorization: Bearer` only when a key is set, `redirect: "error"` (the key never
goes to another host), 120 s timeout, at most two calls at a time per instance. The workspace hints
and the language are added to the feature's system prompt. The answer must be a JSON object;
checking its shape is the feature's job. Failures are typed (`not_configured`, `disabled`,
`key_unreadable`, `http`, `timeout`, `network`, `invalid_response`) with a readable message of at most
200 characters.

Features use `createAiClient(…).complete(workspaceId, messages, { language? })`.

## Test and availability

- `POST …/ai/test` (owners) asks the model for `{"ok": true}` (timeout 60 s) and stores a failure as
  `lastError`.
- `GET …/ai` (editors and owners, session only) answers `{ available }`: configured and enabled. Features
  show whether AI can be used from it.
