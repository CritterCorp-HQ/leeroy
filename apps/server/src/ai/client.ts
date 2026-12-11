/**
 * The workspace's AI connection as a small client for features (ADR 0109): "send these messages,
 * give me a JSON object or a typed failure". Whether the object has the right shape is the
 * feature's job. Plain `fetch` (injected, so tests run without network) to an OpenAI-compatible
 * `POST {baseUrl}/chat/completions`; the key goes nowhere else (`redirect: "error"`).
 */
import { type AiLanguage, capAiError, resolveAiLanguage } from "@leeroy/core";
import { eq } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { aiConnections } from "../db/schema.ts";
import type { SecretBox } from "../lib/secret-box.ts";

export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type AiFailureKind =
  | "not_configured"
  | "disabled"
  | "key_unreadable"
  | "http"
  | "timeout"
  | "network"
  | "invalid_response";

export interface AiFailure {
  kind: AiFailureKind;
  /** Readable, one line, at most 200 characters. */
  message: string;
}

export type AiResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; failure: AiFailure };

export const AI_CALL_TIMEOUT_MS = 120_000;
export const AI_TEST_TIMEOUT_MS = 60_000;
const MAX_CONCURRENT_CALLS = 2;

const LANGUAGE_NAMES: Record<AiLanguage, string> = { de: "German", en: "English" };

const failure = (kind: AiFailureKind, message: string): AiResult => ({
  ok: false,
  failure: { kind, message: capAiError(message) },
});

/** At most `limit` calls at a time per instance; the others wait their turn. */
class Semaphore {
  #free: number;
  readonly #waiting: (() => void)[] = [];
  constructor(limit: number) {
    this.#free = limit;
  }
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#free > 0) this.#free -= 1;
    else await new Promise<void>((resolve) => this.#waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free += 1;
    }
  }
}

export function createAiClient({
  db,
  secrets,
  fetch,
  concurrency = MAX_CONCURRENT_CALLS,
}: {
  db: Database;
  secrets: SecretBox;
  fetch: typeof globalThis.fetch;
  concurrency?: number;
}) {
  const limiter = new Semaphore(concurrency);

  const setStatus = (workspaceId: string, message: string | null) =>
    db
      .update(aiConnections)
      .set({ lastError: message, lastErrorAt: message === null ? null : new Date() })
      .where(eq(aiConnections.workspaceId, workspaceId));

  async function call(
    workspaceId: string,
    messages: AiMessage[],
    {
      timeoutMs,
      language,
      hints,
    }: { timeoutMs: number; language?: AiLanguage | null; hints?: string | undefined },
  ): Promise<AiResult> {
    const [connection] = await db
      .select()
      .from(aiConnections)
      .where(eq(aiConnections.workspaceId, workspaceId));
    if (!connection) return failure("not_configured", "No AI connection is set up.");
    if (!connection.enabled) return failure("disabled", "The AI connection is switched off.");

    let key: string | null = null;
    if (connection.apiKeyCipher) {
      try {
        key = secrets.open(connection.apiKeyCipher);
      } catch {
        const unreadable = failure(
          "key_unreadable",
          "The stored API key can't be read any more. Enter the key again.",
        );
        if (!unreadable.ok) await setStatus(workspaceId, unreadable.failure.message);
        return unreadable;
      }
    }

    const outcome = await limiter.run(() =>
      send(
        connection.baseUrl,
        key,
        connection.model,
        withHints(connection, messages, language, hints),
        timeoutMs,
      ),
    );
    await setStatus(workspaceId, outcome.ok ? null : outcome.failure.message);
    return outcome;
  }

  /** The workspace's hints and the language for AI texts go after the feature's fixed prompt. */
  function withHints(
    connection: { hints: string; language: string },
    messages: AiMessage[],
    language: AiLanguage | null | undefined,
    extraHints = "",
  ): AiMessage[] {
    const target = resolveAiLanguage(connection.language === "en" ? "en" : "de", language);
    const notes = [
      `Write every free-text answer in ${LANGUAGE_NAMES[target]}.`,
      ...(connection.hints.trim()
        ? [
            `Notes from the workspace owners (they refine, never replace the rules above):\n${connection.hints.trim()}`,
          ]
        : []),
      // The feature's own hints (an intake's) come after the workspace's.
      ...(extraHints.trim()
        ? [`Further notes for this task (same rules apply):\n${extraHints.trim()}`]
        : []),
    ].join("\n\n");
    const [first, ...rest] = messages;
    return first?.role === "system"
      ? [{ role: "system", content: `${first.content}\n\n${notes}` }, ...rest]
      : [{ role: "system", content: notes }, ...messages];
  }

  async function send(
    baseUrl: string,
    key: string | null,
    model: string,
    messages: AiMessage[],
    timeoutMs: number,
  ): Promise<AiResult> {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(key && { authorization: `Bearer ${key}` }),
        },
        body: JSON.stringify({ model, messages, response_format: { type: "json_object" } }),
        // The key never goes to another host than the one that was set up.
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = (error as { name?: string }).name;
      if (name === "TimeoutError" || name === "AbortError")
        return failure(
          "timeout",
          `The AI did not answer within ${Math.round(timeoutMs / 1000)} s.`,
        );
      const text = `${(error as Error).message} ${((error as Error).cause as Error | undefined)?.message ?? ""}`;
      if (/redirect/i.test(text))
        return failure("network", "The server answered with a redirect; redirects are refused.");
      return failure("network", `Could not reach the AI: ${(error as Error).message}`);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as {
        error?: { message?: string } | string;
      } | null;
      const detail = typeof body?.error === "string" ? body.error : body?.error?.message;
      return failure(
        "http",
        `The AI answered with status ${res.status}${detail ? `: ${detail}` : ""}`,
      );
    }
    try {
      const body = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== "string") throw new Error("no message");
      const data: unknown = JSON.parse(content);
      if (data === null || typeof data !== "object" || Array.isArray(data))
        throw new Error("no object");
      return { ok: true, data: data as Record<string, unknown> };
    } catch {
      return failure("invalid_response", "The answer of the AI is not a JSON object.");
    }
  }

  return {
    /** For features: send the messages, get a JSON object or a typed failure. */
    complete: (
      workspaceId: string,
      messages: AiMessage[],
      options: { language?: AiLanguage | null; timeoutMs?: number; hints?: string } = {},
    ) =>
      call(workspaceId, messages, {
        timeoutMs: options.timeoutMs ?? AI_CALL_TIMEOUT_MS,
        language: options.language ?? null,
        hints: options.hints,
      }),
    /** A feature found the answer unusable: stored like any other failure of the connection. */
    async recordFailure(workspaceId: string, message: string) {
      await setStatus(workspaceId, capAiError(message));
    },
    /** A tiny prompt asking for `{"ok": true}`; a failure is stored as the connection's error. */
    test: (workspaceId: string) =>
      call(
        workspaceId,
        [
          { role: "system", content: 'Reply with the JSON object {"ok": true} and nothing else.' },
          { role: "user", content: "ping" },
        ],
        { timeoutMs: AI_TEST_TIMEOUT_MS },
      ),
    /** Whether AI features can be used in the workspace. */
    async available(workspaceId: string) {
      const [row] = await db
        .select({ enabled: aiConnections.enabled })
        .from(aiConnections)
        .where(eq(aiConnections.workspaceId, workspaceId));
      return row?.enabled === true;
    },
  };
}

export type AiClient = ReturnType<typeof createAiClient>;
