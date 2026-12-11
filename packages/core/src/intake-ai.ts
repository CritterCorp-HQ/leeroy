/**
 * The AI evaluation of intake submissions (docs/domain/intake.md, ADR 0110): the options an
 * intake has and the strict check of what the model answers. The submission is untrusted input, so
 * the answer is only ever applied when it fits exactly what the intake allows; anything else counts
 * as a failed evaluation and nothing of it is applied. Pure.
 */
import { PRIORITIES, type Priority } from "./work-items.ts";

export const DUPLICATE_MODES = ["mark", "comment", "skip"] as const;
/** What happens when the AI finds a duplicate of an open work item. */
export type DuplicateMode = (typeof DUPLICATE_MODES)[number];

export const MAX_AI_LABELS = 5;
export const MAX_REASON_LENGTH = 200;
export const MAX_INTAKE_HINTS_LENGTH = 1_000;
export const DUPLICATE_CANDIDATES = 200;
export const CANDIDATE_TEXT_LENGTH = 300;
/** The job retries once after this long when the AI call failed; then it goes on without AI. */
export const AI_RETRY_DELAY_MS = 5 * 60_000;

/** What of the classification an intake lets the AI set. */
export interface ClassifyOptions {
  subArea: boolean;
  labels: boolean;
  priority: boolean;
  weight: boolean;
  dates: boolean;
}
export const CLASSIFY_KEYS = ["subArea", "labels", "priority", "weight", "dates"] as const;
export const NO_CLASSIFICATION: ClassifyOptions = {
  subArea: false,
  labels: false,
  priority: false,
  weight: false,
  dates: false,
};

/** Reads stored options defensively; anything unknown is off. */
export function parseClassifyOptions(value: unknown): ClassifyOptions {
  const source = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  return {
    subArea: source.subArea === true,
    labels: source.labels === true,
    priority: source.priority === true,
    weight: source.weight === true,
    dates: source.dates === true,
  };
}

export const hasAiOptions = (duplicate: DuplicateMode | null, classify: ClassifyOptions) =>
  duplicate !== null || CLASSIFY_KEYS.some((key) => classify[key]);

/** What the model may choose from for one submission: ids and identifiers that were offered. */
export interface Allowed {
  duplicate: boolean;
  /** Identifiers (`HL-7`) of the candidates that were sent. */
  candidates: readonly string[];
  /** `null`: the feature is off or not applicable. */
  subAreaIds: readonly string[] | null;
  labelIds: readonly string[] | null;
  weightStepIds: readonly string[] | null;
  priority: boolean;
  dates: boolean;
  /** `YYYY-MM-DD`, to drop dates in the past. */
  today: string;
}

export interface Reasoned<T> {
  value: T;
  reason: string;
}

/** What the model decided, already checked. */
export interface Evaluation {
  duplicate: Reasoned<string> | null;
  subArea: Reasoned<string> | null;
  labels: Reasoned<string>[];
  priority: Reasoned<Exclude<Priority, "none">> | null;
  weight: Reasoned<string> | null;
  startDate: Reasoned<string> | null;
  dueDate: Reasoned<string> | null;
}

export const emptyEvaluation = (): Evaluation => ({
  duplicate: null,
  subArea: null,
  labels: [],
  priority: null,
  weight: null,
  startDate: null,
  dueDate: null,
});

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function isCalendarDay(value: string) {
  if (!DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** A reason is free text of the model: one line, capped. */
export const cleanReason = (value: unknown) =>
  (typeof value === "string" ? value : "").replace(/\s+/g, " ").trim().slice(0, MAX_REASON_LENGTH);

/**
 * Checks the model's answer against what was offered. A feature that is off is ignored whatever
 * the model says (it may never set assignee, project, type, status or rewrite title and
 * description: those keys don't exist here). A feature that is on must answer with the right
 * shape, and every id must be one that was offered, otherwise the whole answer is refused.
 */
export function parseEvaluation(raw: unknown, allowed: Allowed): Parsed<Evaluation> {
  if (!isRecord(raw)) return { ok: false, error: "The answer is not an object." };
  const result = emptyEvaluation();

  /** `{ <key>: value | null, reason }` or absent; returns the value (null: nothing). */
  const reasoned = (key: string): Parsed<{ value: unknown; reason: string } | null> => {
    const entry = raw[key];
    if (entry === undefined || entry === null) return { ok: true, value: null };
    if (!isRecord(entry)) return { ok: false, error: `${key} has the wrong shape.` };
    return {
      ok: true,
      value: {
        value: entry.value ?? entry.id ?? entry.identifier ?? null,
        reason: cleanReason(entry.reason),
      },
    };
  };
  const oneOf = (key: string, offered: readonly string[]): Parsed<Reasoned<string> | null> => {
    const entry = reasoned(key);
    if (!entry.ok) return entry;
    if (entry.value === null || entry.value.value === null) return { ok: true, value: null };
    const value = entry.value.value;
    if (typeof value !== "string" || !offered.includes(value))
      return { ok: false, error: `${key} names something that was not offered.` };
    return { ok: true, value: { value, reason: entry.value.reason } };
  };

  if (allowed.duplicate) {
    const duplicate = oneOf("duplicate", allowed.candidates);
    if (!duplicate.ok) return duplicate;
    result.duplicate = duplicate.value;
  }
  if (allowed.subAreaIds) {
    const subArea = oneOf("subArea", allowed.subAreaIds);
    if (!subArea.ok) return subArea;
    result.subArea = subArea.value;
  }
  if (allowed.weightStepIds) {
    const weight = oneOf("weight", allowed.weightStepIds);
    if (!weight.ok) return weight;
    result.weight = weight.value;
  }
  if (allowed.labelIds) {
    const labels = raw.labels;
    if (labels !== undefined && labels !== null) {
      if (!Array.isArray(labels) || labels.length > MAX_AI_LABELS)
        return { ok: false, error: "labels has the wrong shape." };
      const seen = new Set<string>();
      for (const label of labels) {
        const id = isRecord(label) ? label.id : label;
        if (typeof id !== "string" || !allowed.labelIds.includes(id))
          return { ok: false, error: "labels names something that was not offered." };
        if (!seen.has(id)) {
          seen.add(id);
          result.labels.push({
            value: id,
            reason: isRecord(label) ? cleanReason(label.reason) : "",
          });
        }
      }
    }
  }
  if (allowed.priority) {
    const priority = reasoned("priority");
    if (!priority.ok) return priority;
    const value = priority.value?.value;
    if (value !== null && value !== undefined && value !== "none") {
      if (typeof value !== "string" || !(PRIORITIES as readonly string[]).includes(value))
        return { ok: false, error: "priority names something that was not offered." };
      result.priority = {
        value: value as Exclude<Priority, "none">,
        reason: priority.value?.reason ?? "",
      };
    }
  }
  if (allowed.dates) {
    for (const key of ["startDate", "dueDate"] as const) {
      const entry = reasoned(key);
      if (!entry.ok) return entry;
      const value = entry.value?.value;
      if (value === null || value === undefined) continue;
      if (typeof value !== "string" || !isCalendarDay(value))
        return { ok: false, error: `${key} is not a calendar day.` };
      // A date in the past is dropped, not an error: "bis letzten Freitag" tells nothing useful.
      if (value >= allowed.today) result[key] = { value, reason: entry.value?.reason ?? "" };
    }
    if (result.startDate && result.dueDate && result.startDate.value > result.dueDate.value) {
      result.startDate = null;
      result.dueDate = null;
    }
  }
  return { ok: true, value: result };
}
