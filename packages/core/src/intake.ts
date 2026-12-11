/** Rules of the intake (docs/domain/intake.md, ADR 0110): form input, limits, link tokens. Pure. */
import { isSingleEmoji, normalizeName } from "./structure.ts";

export const INTAKE_KINDS = ["form"] as const;
export type IntakeKind = (typeof INTAKE_KINDS)[number];

export const FIELD_MODES = ["hidden", "optional", "required"] as const;
export type FieldMode = (typeof FIELD_MODES)[number];

export const MAX_INTAKES_PER_WORKSPACE = 20;
export const MAX_INTAKE_NAME_LENGTH = 80;
export const MAX_FORM_TITLE_LENGTH = 80;
export const MAX_FORM_EXPLANATION_LENGTH = 5_000;
export const MIN_DAILY_LIMIT = 1;
export const MAX_DAILY_LIMIT = 10_000;
export const DEFAULT_DAILY_LIMIT = 100;

export const MAX_SUBMISSION_TITLE_LENGTH = 255;
export const MAX_SUBMISSION_TEXT_LENGTH = 10_000;
export const MAX_SUBMITTER_NAME_LENGTH = 100;
export const MAX_SUBMITTER_EMAIL_LENGTH = 254;

/** Per source (client address) and intake: this many submissions per window. */
export const SOURCE_LIMIT = 3;
export const SOURCE_WINDOW_MS = 15 * 60_000;
export const DAILY_WINDOW_MS = 24 * 60 * 60_000;
/** Submissions not yet processed (including those waiting for an AI retry) per workspace. */
export const MAX_PENDING_SUBMISSIONS = 500;
/** Processed submissions are kept in the log this long. */
export const SUBMISSION_LOG_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** The token of an intake link is 32 random bytes as base64url. */
export const MAX_INTAKE_TOKEN_LENGTH = 200;

export const normalizeIntakeName = (name: string) => normalizeName(name, MAX_INTAKE_NAME_LENGTH);

/** A form title (≤ 80 characters, required). */
export const normalizeFormTitle = (title: string) => normalizeName(title, MAX_FORM_TITLE_LENGTH);

export const isFormEmoji = (value: string) => isSingleEmoji(value);

/** Whether `value` can be a link token (so a lookup is worth a query). */
export const isIntakeTokenShape = (value: string) =>
  value.length > 0 && value.length <= MAX_INTAKE_TOKEN_LENGTH && /^[A-Za-z0-9_-]+$/.test(value);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface FormConfig {
  nameMode: FieldMode;
  emailMode: FieldMode;
}

export interface SubmissionInput {
  title?: unknown;
  text?: unknown;
  name?: unknown;
  email?: unknown;
}

export interface Submission {
  title: string;
  text: string;
  name: string | null;
  email: string | null;
}

export type FieldErrors = Partial<Record<"title" | "text" | "name" | "email", string>>;

/**
 * Checks what the public form sent against the intake's field modes. A hidden field is ignored
 * (never stored), an optional one may be empty, a required one may not.
 */
export function validateSubmission(
  config: FormConfig,
  input: SubmissionInput,
): { ok: true; value: Submission } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const text = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : null);

  const rawTitle = text(input.title);
  const title = rawTitle === null ? "" : rawTitle.trim();
  if (rawTitle === null || title.length < 1 || [...title].length > MAX_SUBMISSION_TITLE_LENGTH)
    errors.title = "required_max_255";

  const rawText = text(input.text);
  if (rawText === null || [...rawText].length > MAX_SUBMISSION_TEXT_LENGTH)
    errors.text = "max_10000";

  const optional = (
    key: "name" | "email",
    mode: FieldMode,
    max: number,
    shape?: (value: string) => boolean,
  ): string | null => {
    if (mode === "hidden") return null;
    const raw = text(input[key]);
    const value = raw === null ? null : raw.trim();
    if (value === null || [...value].length > max || (value !== "" && shape && !shape(value))) {
      errors[key] = key === "email" ? "invalid_email" : "max_100";
      return null;
    }
    if (value === "") {
      if (mode === "required") errors[key] = "required";
      return null;
    }
    return value;
  };
  const name = optional("name", config.nameMode, MAX_SUBMITTER_NAME_LENGTH);
  const email = optional("email", config.emailMode, MAX_SUBMITTER_EMAIL_LENGTH, (v) =>
    EMAIL.test(v),
  );
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { title, text: (rawText ?? "").replace(/\r\n/g, "\n"), name, email } };
}

/**
 * Sliding window over event times: how many are inside the window at `now`, and when the next one
 * may happen if the limit is reached. Pure; the server keeps the times in memory.
 */
export function slidingWindow(
  times: readonly number[],
  now: number,
  windowMs: number,
  limit: number,
): { allowed: boolean; retryAfterMs: number; kept: number[] } {
  const kept = times.filter((t) => now - t < windowMs);
  if (kept.length < limit) return { allowed: true, retryAfterMs: 0, kept };
  const oldest = Math.min(...kept);
  return { allowed: false, retryAfterMs: Math.max(1, oldest + windowMs - now), kept };
}

/**
 * The part of a client address that limits count: the address itself for IPv4, the /64 prefix
 * for IPv6 (one subscriber usually gets a whole /64 and can use any address in it).
 */
export function sourceOf(address: string): string {
  const ip = address.trim().toLowerCase();
  if (!ip.includes(":")) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1] as string;
  const [head = "", tail] = ip.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups =
    tail === undefined
      ? front
      : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g || "0", 16).toString(16))
    .join(":")}::/64`;
}

/** Whether an address is private, loopback or link-local (a proxy in front of us shows up as one). */
export function isPrivateAddress(address: string): boolean {
  const ip = address.trim().toLowerCase();
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  return ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80:");
}
