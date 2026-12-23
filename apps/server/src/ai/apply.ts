/**
 * What the AI decided goes onto the new work item as ordinary activity of "AI", plus one system
 * comment that lists every change with its reason. A failed or unavailable AI leaves a system
 * comment and nothing else.
 */
import type { DuplicateMode, Evaluation } from "@leeroy/core";
import { eq } from "drizzle-orm";
import { aiActor, systemActor } from "../activity/actor.ts";
import { recordSystemComment, trackChanges } from "../activity/record.ts";
import type { Database } from "../db/client.ts";
import { workItemLabels, workItemRelations, workItems } from "../db/schema.ts";
import type { EvaluationContext, EvaluationOutcome } from "./evaluation.ts";

export interface Evaluated {
  outcome: EvaluationOutcome;
  context: EvaluationContext;
}

export interface ApplyOptions {
  workspaceId: string;
  duplicate: DuplicateMode | null;
  /** The message of the system comment that lists the changes. */
  commentKey: "intake.evaluation" | "github.evaluation";
}

/** What the system comment of an evaluation lists. */
interface ChangeNote {
  field: "subArea" | "labels" | "priority" | "weight" | "startDate" | "dueDate";
  value: string;
  reason: string;
}

const display = (evaluation: Evaluation, context: EvaluationContext): ChangeNote[] => {
  const notes: ChangeNote[] = [];
  const name = <T extends { id: string }>(list: T[], id: string, pick: (x: T) => string) =>
    pick(list.find((x) => x.id === id) as T);
  if (evaluation.subArea)
    notes.push({
      field: "subArea",
      value: name(context.subAreas, evaluation.subArea.value, (x) => x.name),
      reason: evaluation.subArea.reason,
    });
  for (const label of evaluation.labels)
    notes.push({
      field: "labels",
      value: name(context.labels, label.value, (x) => x.name),
      reason: label.reason,
    });
  if (evaluation.priority)
    notes.push({
      field: "priority",
      value: evaluation.priority.value,
      reason: evaluation.priority.reason,
    });
  if (evaluation.weight)
    notes.push({
      field: "weight",
      value: name(context.weightSteps, evaluation.weight.value, (x) => x.label),
      reason: evaluation.weight.reason,
    });
  if (evaluation.startDate)
    notes.push({
      field: "startDate",
      value: evaluation.startDate.value,
      reason: evaluation.startDate.reason,
    });
  if (evaluation.dueDate)
    notes.push({
      field: "dueDate",
      value: evaluation.dueDate.value,
      reason: evaluation.dueDate.reason,
    });
  return notes;
};

/**
 * Applies an outcome; call it in a transaction. Only empty fields are filled: what a person set in
 * the meantime stays.
 */
export async function applyEvaluation(
  tx: Database,
  { workspaceId, duplicate: mode, commentKey }: ApplyOptions,
  itemId: string,
  { outcome, context }: Evaluated,
  at: Date,
) {
  if (outcome.kind === "unavailable") {
    await recordSystemComment(tx, workspaceId, itemId, systemActor(), "ai.unavailable");
    return;
  }
  if (outcome.kind === "failed") {
    await recordSystemComment(tx, workspaceId, itemId, systemActor(), "ai.failed", {
      error: outcome.error,
    });
    return;
  }
  if (outcome.kind !== "evaluated") return;

  const [current] = await tx.select().from(workItems).where(eq(workItems.id, itemId));
  if (!current) return;
  const found = outcome.evaluation;
  const evaluation: Evaluation = {
    ...found,
    subArea: current.subAreaId === null ? found.subArea : null,
    priority: current.priority === "none" ? found.priority : null,
    weight: current.weightStepId === null ? found.weight : null,
    startDate: current.startDate === null && current.dueDate === null ? found.startDate : null,
    dueDate: current.dueDate === null && current.startDate === null ? found.dueDate : null,
  };

  const duplicate = evaluation.duplicate
    ? context.candidates.find((c) => c.identifier === evaluation.duplicate?.value)
    : undefined;
  const duplicateStillThere = duplicate
    ? (await tx.select({ id: workItems.id }).from(workItems).where(eq(workItems.id, duplicate.id)))
        .length > 0
    : false;

  const notes = display(evaluation, context);
  await trackChanges(
    tx,
    workspaceId,
    aiActor(),
    [itemId, duplicateStillThere ? duplicate?.id : null],
    async () => {
      const set: Partial<typeof workItems.$inferInsert> = {};
      if (evaluation.subArea) set.subAreaId = evaluation.subArea.value;
      if (evaluation.priority) set.priority = evaluation.priority.value;
      if (evaluation.weight) set.weightStepId = evaluation.weight.value;
      if (evaluation.startDate) set.startDate = evaluation.startDate.value;
      if (evaluation.dueDate) set.dueDate = evaluation.dueDate.value;
      if (Object.keys(set).length > 0)
        await tx.update(workItems).set(set).where(eq(workItems.id, itemId));
      if (evaluation.labels.length > 0)
        await tx
          .insert(workItemLabels)
          .values(
            evaluation.labels.map((label) => ({
              workspaceId,
              workItemId: itemId,
              labelId: label.value,
            })),
          )
          .onConflictDoNothing();
      if (duplicateStillThere && duplicate && mode === "mark")
        await tx
          .insert(workItemRelations)
          .values({ workspaceId, sourceId: itemId, targetId: duplicate.id, kind: "duplicate_of" })
          .onConflictDoNothing();
    },
    { now: new Date(at.getTime() + 1) },
  );

  const mentionsDuplicate =
    duplicateStillThere && duplicate && (mode === "mark" || mode === "comment");
  if (notes.length > 0 || mentionsDuplicate)
    await recordSystemComment(tx, workspaceId, itemId, aiActor(), commentKey, {
      changes: notes,
      ...(mentionsDuplicate && {
        duplicateItem: {
          item: { id: duplicate.id, identifier: duplicate.identifier, title: duplicate.title },
        },
        duplicateReason: evaluation.duplicate?.reason ?? "",
        duplicateMode: mode,
      }),
    });
}
