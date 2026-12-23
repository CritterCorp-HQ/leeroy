/**
 * What happens to a work item that gets another type or area: the status maps by group, values
 * the target type forbids are cleared, the weight stays only on the same scale (docs/domain/
 * work-items.md#changing-a-work-items-type). The dialog announces it beforehand.
 */
import {
  type Attribute,
  type AttributeValues,
  forbiddenWithValue,
  mapStatusOnTypeChange,
  type Priority,
} from "@leeroy/core";
import { Select, Stack, Text } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMilestones } from "../milestones/shared.tsx";
import {
  type Area,
  allowedTypesOf,
  effectiveScale,
  useAreas,
  useWeightScales,
  useWorkItemTypes,
  type WorkItemDetail,
} from "../structure/shared.tsx";
import { ConfirmDialog } from "../types/shared.tsx";

export interface Target {
  areaId: string;
  typeId: string;
}

const valuesOf = (item: WorkItemDetail): AttributeValues => ({
  description: item.description,
  assigneeId: item.assigneeId,
  startDate: item.startDate,
  dueDate: item.dueDate,
  priority: item.priority as Priority,
  labelIds: item.labelIds,
  weightStepId: item.weightStepId,
});

/** What converting `item` to `target` changes, or `null` when it needs no announcement. */
export function useConversionPlan(item: WorkItemDetail) {
  const types = useWorkItemTypes();
  const areas = useAreas();
  const archivedAreas = useAreas(true);
  const scales = useWeightScales();
  const milestones = useMilestones();
  const all: Area[] = [...(areas.data ?? []), ...(archivedAreas.data ?? [])];
  return (target: Target) => {
    const from = types.data?.find((x) => x.id === item.typeId);
    const to = types.data?.find((x) => x.id === target.typeId);
    const fromArea = all.find((a) => a.id === item.areaId);
    const toArea = all.find((a) => a.id === target.areaId);
    if (!from || !to || !toArea) return null;
    const cleared: Attribute[] = forbiddenWithValue(to.attributes, valuesOf(item));
    const fromScale = effectiveScale(fromArea, from, scales.data);
    const toScale = effectiveScale(toArea, to, scales.data);
    const weightLost = item.weightStepId !== null && (!toScale || fromScale?.id !== toScale.id);
    const allowed = toArea.allowedTypes.some((a) => a.typeId === to.id);
    if (weightLost && !cleared.includes("weight")) cleared.push("weight");
    // Another area always leaves the milestone behind (it also clears the sub-area).
    const milestone = milestones.data?.find((m) => m.id === item.milestoneId);
    const milestoneLost =
      milestone && target.areaId !== item.areaId ? milestone.name : (null as string | null);
    return {
      milestoneLost,
      cleared,
      weightLost,
      allowed,
      toScale,
      to,
      toArea,
      announce: !allowed || cleared.length > 0 || milestoneLost !== null,
    };
  };
}

export function ConversionDialog({
  item,
  target,
  pending,
  onClose,
  onConfirm,
}: {
  item: WorkItemDetail;
  target: Target;
  pending: boolean;
  onClose: () => void;
  onConfirm: (patch: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  const types = useWorkItemTypes();
  const areas = useAreas();
  const plan = useConversionPlan(item);
  const [chosen, setChosen] = useState<string | null>(null);
  const [weightStepId, setWeightStepId] = useState<string | null>(null);

  const base = plan(target);
  if (!base) return null;
  // A type the area doesn't allow has to be replaced in the same step.
  const typeId = base.allowed
    ? target.typeId
    : (chosen ?? base.toArea.defaultTypeId ?? target.typeId);
  const final = plan({ areaId: target.areaId, typeId });
  if (!final) return null;
  const currentType = types.data?.find((x) => x.id === item.typeId);
  const status = currentType?.statuses.find((s) => s.id === item.statusId);
  const nextStatus = final.to.statuses.find(
    (s) => s.id === mapStatusOnTypeChange(status?.group ?? "backlog", final.to.statuses),
  );
  const needsWeight =
    final.to.attributes.weight === "required" && final.weightLost && !!final.toScale;
  const typeChanged = typeId !== item.typeId;
  const areaChanged = target.areaId !== item.areaId;
  const areaName = areas.data?.find((a) => a.id === target.areaId)?.name ?? "";

  return (
    <ConfirmDialog
      opened
      color="ink"
      title={t("conversion.title")}
      confirmLabel={t("conversion.confirm")}
      pending={pending}
      onClose={onClose}
      onConfirm={() =>
        (!needsWeight || weightStepId) &&
        onConfirm({
          ...(areaChanged && { areaId: target.areaId }),
          ...((typeChanged || !base.allowed) && { typeId }),
          ...(needsWeight && { weightStepId }),
        })
      }
    >
      <Stack gap="xs">
        {!base.allowed && (
          <>
            <Text size="sm">{t("conversion.typeNotAllowed", { area: areaName })}</Text>
            <Select
              label={t("conversion.newType")}
              allowDeselect={false}
              data={allowedTypesOf(base.toArea, types.data).map((x) => ({
                value: x.id,
                label: x.name,
              }))}
              value={typeId}
              onChange={setChosen}
            />
          </>
        )}
        {typeChanged && nextStatus && (
          <Text size="sm">{t("conversion.status", { status: nextStatus.name })}</Text>
        )}
        {final.cleared.length > 0 ? (
          <>
            <Text size="sm">{t("conversion.cleared")}</Text>
            {final.cleared.map((attribute) => (
              <Text size="sm" key={attribute}>
                • {t(`attributes.${attribute}`)}
              </Text>
            ))}
          </>
        ) : (
          !final.milestoneLost && <Text size="sm">{t("conversion.nothingCleared")}</Text>
        )}
        {final.milestoneLost && (
          <Text size="sm">{t("milestones.lost", { name: final.milestoneLost })}</Text>
        )}
        {needsWeight && final.toScale && (
          <Select
            label={t("conversion.newWeight")}
            required
            data={final.toScale.steps.map((s) => ({ value: s.id, label: s.label }))}
            value={weightStepId}
            onChange={setWeightStepId}
          />
        )}
      </Stack>
    </ConfirmDialog>
  );
}
