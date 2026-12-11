/** Rules for weight scales: validation, the effective scale, mappings and sums (LR-17). Pure. */
import { normalizeName } from "./structure.ts";

export const MAX_SCALE_NAME_LENGTH = 50;
export const MAX_UNIT_LENGTH = 10;
export const MAX_STEP_LABEL_LENGTH = 20;
export const MIN_STEPS = 2;
export const MAX_STEPS = 20;

export const normalizeScaleName = (name: string) => normalizeName(name, MAX_SCALE_NAME_LENGTH);

/** Trims a unit; `null` if longer than 10 characters, `""` when absent. */
export function normalizeUnit(unit: string): string | null {
  const normalized = unit.trim();
  return [...normalized].length > MAX_UNIT_LENGTH ? null : normalized;
}

export interface StepInput {
  label: string;
  /** Up to two decimals, ≥ 0; every step has one or none does. */
  value: number | null;
}

export type StepsError =
  | "step_count"
  | "invalid_label"
  | "duplicate_label"
  | "mixed_values"
  | "invalid_value"
  | "values_not_ascending";

/** The number as stored: ≥ 0 with at most two decimals. */
export const isValidStepValue = (value: number) =>
  Number.isFinite(value) &&
  value >= 0 &&
  value < 1e8 &&
  Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

/** Checks the steps of a scale (in order); returns them with normalized labels. */
export function validateSteps(
  steps: readonly StepInput[],
): { ok: true; steps: StepInput[] } | { ok: false; error: StepsError } {
  if (steps.length < MIN_STEPS || steps.length > MAX_STEPS)
    return { ok: false, error: "step_count" };
  const normalized: StepInput[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    const label = normalizeName(step.label, MAX_STEP_LABEL_LENGTH);
    if (label === null) return { ok: false, error: "invalid_label" };
    if (seen.has(label.toLowerCase())) return { ok: false, error: "duplicate_label" };
    seen.add(label.toLowerCase());
    normalized.push({ label, value: step.value });
  }
  const numeric = normalized.filter((s) => s.value !== null).length;
  if (numeric !== 0 && numeric !== normalized.length) return { ok: false, error: "mixed_values" };
  if (numeric > 0) {
    let previous = -1;
    for (const step of normalized) {
      const value = step.value as number;
      if (!isValidStepValue(value)) return { ok: false, error: "invalid_value" };
      if (value <= previous) return { ok: false, error: "values_not_ascending" };
      previous = value;
    }
  }
  return { ok: true, steps: normalized };
}

/** The scale weights of a type in an area are chosen from: the area's override, else the type's. */
export const effectiveScaleId = (typeScaleId: string | null, overrideScaleId: string | null) =>
  typeScaleId === null ? null : (overrideScaleId ?? typeScaleId);

export interface MappableStep {
  id: string;
  label: string;
  value: number | null;
}

/**
 * Prefilled mapping old step → new step (or `null` = none): the step with the same label
 * (case-insensitive), then the same number, otherwise none.
 */
export function prefillStepMapping(
  oldSteps: readonly MappableStep[],
  newSteps: readonly MappableStep[],
): Record<string, string | null> {
  return Object.fromEntries(
    oldSteps.map((old) => {
      const byLabel = newSteps.find((s) => s.label.toLowerCase() === old.label.toLowerCase());
      const byValue = old.value === null ? undefined : newSteps.find((s) => s.value === old.value);
      return [old.id, (byLabel ?? byValue)?.id ?? null];
    }),
  );
}

/** Whether every old step in use has an entry in the mapping whose target is a step of the new scale. */
export function isCompleteMapping(
  usedStepIds: readonly string[],
  mapping: Readonly<Record<string, string | null>>,
  newStepIds: ReadonlySet<string>,
  allowNone: boolean,
): boolean {
  return usedStepIds.every((id) => {
    const target = mapping[id];
    if (target === undefined) return false;
    return target === null ? allowNone : newStepIds.has(target);
  });
}

export interface WeightedItem {
  scaleId: string;
  /** The step's number; `null` for a named scale or a step without one. */
  value: number | null;
}

export interface ScaleSum {
  scaleId: string;
  sum: number;
  /** Work items that contributed. */
  count: number;
}

/**
 * Sums of a group per numeric scale, scales with more work items first (ties by id). Named
 * scales and work items without weight don't count.
 */
export function sumsByScale(items: readonly (WeightedItem | null)[]): ScaleSum[] {
  const sums = new Map<string, ScaleSum>();
  for (const item of items) {
    if (item === null || item.value === null) continue;
    const entry = sums.get(item.scaleId) ?? { scaleId: item.scaleId, sum: 0, count: 0 };
    entry.sum = Math.round((entry.sum + item.value) * 100) / 100;
    entry.count += 1;
    sums.set(item.scaleId, entry);
  }
  return [...sums.values()].sort((a, b) => b.count - a.count || a.scaleId.localeCompare(b.scaleId));
}

export interface ScalePreset {
  id: "size" | "tshirt" | "fibonacci" | "hours" | "empty";
  unit: string;
  steps: StepInput[];
}

const numbered = (values: number[]): StepInput[] =>
  values.map((value) => ({ label: String(value), value }));

/** Presets only prefill the form; names and labels are translated by the UI. */
export const SCALE_PRESETS: readonly ScalePreset[] = [
  {
    id: "size",
    unit: "",
    steps: [
      { label: "S", value: 1 },
      { label: "M", value: 2 },
      { label: "L", value: 3 },
    ],
  },
  {
    id: "tshirt",
    unit: "",
    steps: ["XS", "S", "M", "L", "XL", "XXL"].map((label) => ({ label, value: null })),
  },
  { id: "fibonacci", unit: "SP", steps: numbered([1, 2, 3, 5, 8, 13, 21]) },
  { id: "hours", unit: "h", steps: numbered([1, 2, 4, 8, 16]) },
  { id: "empty", unit: "", steps: [] },
];
