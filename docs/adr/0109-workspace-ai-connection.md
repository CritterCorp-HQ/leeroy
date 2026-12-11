# 0109 — The workspace's AI connection

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

The intake (LR-4) lets an AI evaluate submissions: look for duplicates, classify. Leeroy has no
connection to a language model yet. The connection should be set up once per workspace and be
usable by later AI features instead of being built into the intake. The platform runs self-hosted
(vision principle 5): there is no hosted model; people bring their own provider or a local model.

## Decision

- **One connection per workspace** to an **OpenAI-compatible API** (`POST {baseUrl}/chat/completions`
  with `response_format: json_object`), stored in `ai_connections` (workspace is the primary key,
  cascading delete, ADR 0027). Owners manage it, **sessions only** (no token claim, no MCP tool):
  an API token can't read or change how the instance reaches an external service.
- **Private and loopback addresses are allowed on purpose**: local models (Ollama, llama.cpp) are
  a main use case. The base URL must be http(s), without user info, query string or fragment, at
  most 500 characters. This is not a server-side request forgery surface the way a user-supplied
  URL of an arbitrary member would be: only owners set it, and the request is a fixed POST with
  JSON built by the server; the response is only read as a JSON object, never shown.
- **The API key is write-only**, optional, sealed with `SecretBox` (AES-256-GCM, key derived from
  `APP_SECRET` by HKDF, as for other stored credentials). Responses only say `hasApiKey`. A save
  without `apiKey` keeps it, `null` or empty removes it. If `APP_SECRET` changed, calls fail with
  "enter the key again" instead of sending garbage.
- **What is sent where:** only to the base URL's `…/chat/completions`, with `Authorization:
  Bearer` only when a key is set. `redirect: "error"`: the key never follows a redirect to another
  host. 120 s timeout (60 s for the test), at most two calls at a time per instance. What a
  feature puts into the messages is that feature's decision and documented there (for the intake:
  never the submitter's name and e-mail).
- **Hints and language:** owners can add hints (≤ 1,000 characters) that are appended to the
  fixed prompts of every feature; they can't replace those prompts. The **language for AI texts**
  (`de` or `en`, default `de`) is a default: the client resolves the language per call, so an area
  or intake can override it later.
- **A small client for features:** "send these messages, get a JSON object or a typed failure"
  (`not_configured`, `disabled`, `key_unreadable`, `http`, `timeout`, `network`,
  `invalid_response`). Checking the shape of the answer is the feature's job. `fetch` is injected;
  tests never touch the network.
- **Status:** `lastError`/`lastErrorAt` hold the last failure (readable, ≤ 200 characters); the
  next successful call, test or settings change clears them. Pausing (`enabled = false`) keeps the
  settings.

## Consequences

- Prompts and answers go to whichever provider the owner chooses; the owner is responsible for
  that choice. The UI says so and the intake ADR lists what each feature sends.
- A provider that ignores `response_format` and answers with prose makes a call fail with
  `invalid_response`; there is no repair of malformed JSON.
- Features share the two-call limit of the instance; a burst of submissions queues.
