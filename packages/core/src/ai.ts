/** Rules for the workspace's AI connection (docs/domain/ai.md, ADR 0109). Pure. */

export const AI_LANGUAGES = ["de", "en"] as const;
export type AiLanguage = (typeof AI_LANGUAGES)[number];
export const DEFAULT_AI_LANGUAGE: AiLanguage = "de";

export const MAX_AI_BASE_URL_LENGTH = 500;
export const MAX_AI_API_KEY_LENGTH = 500;
export const MAX_AI_MODEL_LENGTH = 200;
export const MAX_AI_HINTS_LENGTH = 1_000;
export const MAX_AI_ERROR_LENGTH = 200;

/**
 * The base URL as it is stored: http(s), no user info, no query string or fragment, at most 500
 * characters, without trailing slashes. Private and loopback addresses are allowed on purpose
 * (local models). `null` when it isn't acceptable.
 */
export function normalizeAiBaseUrl(input: string): string | null {
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_AI_BASE_URL_LENGTH) return null;
  // scheme://host[:port][/path]: no user info, query string or fragment.
  const match =
    /^(https?):\/\/((?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*)|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?((?:\/[^\s?#@]*)?)$/.exec(
      text,
    );
  if (!match) return null;
  const [, scheme, host, port = "", path = ""] = match;
  const normalized = `${scheme}://${(host as string).toLowerCase()}${port}${path.replace(/\/+$/, "")}`;
  return normalized.length <= MAX_AI_BASE_URL_LENGTH ? normalized : null;
}

/** A message that can be shown to a person: one line, at most 200 characters. */
export function capAiError(message: string): string {
  const line = message.replace(/\s+/g, " ").trim();
  return line.length <= MAX_AI_ERROR_LENGTH ? line : `${line.slice(0, MAX_AI_ERROR_LENGTH - 1)}…`;
}

/**
 * The language of AI-written texts for one call. The workspace has a default; the call can name
 * another (later: an area or an intake that overrides it).
 */
export const resolveAiLanguage = (
  workspaceLanguage: AiLanguage,
  override?: AiLanguage | null,
): AiLanguage => override ?? workspaceLanguage;
