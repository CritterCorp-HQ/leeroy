/** "Manage → Weight scales": ordered steps with a label and an optional number (LR-17). */
import { DragDropContext, Draggable, Droppable, type DropResult } from "@hello-pangea/dnd";
import {
  MAX_SCALE_NAME_LENGTH,
  MAX_STEP_LABEL_LENGTH,
  MAX_STEPS,
  MAX_UNIT_LENGTH,
  normalizeScaleName,
  normalizeUnit,
  SCALE_PRESETS,
  type ScalePreset,
  validateSteps,
} from "@leeroy/core";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Modal,
  NumberInput,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconGripVertical, IconPlus, IconTrash } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  errorMessage,
  formatStep,
  invalidateStructure,
  useAccess,
  useAreas,
  useWeightScales,
  useWorkItemTypes,
  type WeightScale,
} from "../structure/shared.tsx";
import { ConfirmDialog, MappingDialog, raw, type StepUse } from "./shared.tsx";

interface DraftStep {
  key: string;
  id?: string;
  label: string;
  value: number | string;
}

let keyCounter = 0;
const nextKey = () => `step-${++keyCounter}`;

/** Preset steps with labels in the UI language (only the size preset has words). */
function presetSteps(preset: ScalePreset, t: TFunction): DraftStep[] {
  const words = [t("scales.small"), t("scales.medium"), t("scales.large")];
  return preset.steps.map((step, index) => ({
    key: nextKey(),
    label: preset.id === "size" ? (words[index] ?? step.label) : step.label,
    value: step.value ?? "",
  }));
}

export function ScalesPage() {
  const { t } = useTranslation();
  const { isOwner } = useAccess();
  const scales = useWeightScales();
  const types = useWorkItemTypes();
  const areas = useAreas();
  const { locale } = useFormat();
  const [editing, setEditing] = useState<{ scale?: WeightScale } | null>(null);
  const [deleting, setDeleting] = useState<WeightScale | null>(null);

  const usageText = (scale: WeightScale) => {
    const parts = [scale.usage.types.map((x) => x.name).join(", ")].filter(Boolean);
    for (const override of scale.usage.overrides) {
      const type = types.data?.find((x) => x.id === override.typeId)?.name ?? "";
      const area = areas.data?.find((a) => a.id === override.areaId)?.name ?? "";
      parts.push(t("scales.overriddenFor", { type, area }));
    }
    return parts.length > 0 ? parts.join(" · ") : t("scales.unused");
  };

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={2}>{t("scales.title")}</Title>
        {isOwner && (
          <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing({})}>
            {t("scales.new")}
          </Button>
        )}
      </Group>
      <Text size="sm" c="dimmed">
        {t("scales.intro")}
      </Text>
      {scales.data?.map((scale) => (
        <Card key={scale.id} withBorder padding="md">
          <Stack gap="xs">
            <Group justify="space-between" wrap="nowrap">
              <Text fw={600}>
                {scale.name}
                {scale.unit && (
                  <Text span c="dimmed" fw={400}>
                    {" "}
                    ({scale.unit})
                  </Text>
                )}
              </Text>
              {isOwner && (
                <Group gap="xs">
                  <Button size="compact-sm" variant="default" onClick={() => setEditing({ scale })}>
                    {t("common.edit")}
                  </Button>
                  <ActionIcon
                    variant="subtle"
                    color="red"
                    aria-label={t("common.delete")}
                    onClick={() => setDeleting(scale)}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              )}
            </Group>
            <Group gap={6}>
              {scale.steps.map((step) => {
                const shown = formatStep(step, scale, locale);
                return (
                  <Badge key={step.id} variant="outline" color="gray" tt="none">
                    {shown.main}
                    {shown.detail && ` · ${shown.detail}`}
                  </Badge>
                );
              })}
            </Group>
            <Text size="xs" c="dimmed">
              {usageText(scale)}
            </Text>
          </Stack>
        </Card>
      ))}
      {editing && (
        <Modal
          opened
          onClose={() => setEditing(null)}
          size="lg"
          title={<Text fw={600}>{editing.scale ? t("scales.edit") : t("scales.new")}</Text>}
        >
          <ScaleForm
            {...(editing.scale && { scale: editing.scale })}
            onClose={() => setEditing(null)}
          />
        </Modal>
      )}
      {deleting && <DeleteScaleDialog scale={deleting} onClose={() => setDeleting(null)} />}
    </Stack>
  );
}

function ScaleForm({ scale, onClose }: { scale?: WeightScale; onClose: () => void }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [name, setName] = useState(scale?.name ?? "");
  const [unit, setUnit] = useState(scale?.unit ?? "");
  const [numbers, setNumbers] = useState(scale ? scale.steps.some((s) => s.value !== null) : true);
  const [steps, setSteps] = useState<DraftStep[]>(() =>
    scale
      ? scale.steps.map((s) => ({ key: nextKey(), id: s.id, label: s.label, value: s.value ?? "" }))
      : presetSteps(SCALE_PRESETS[0] as ScalePreset, t),
  );
  const [mapping, setMapping] = useState<StepUse[] | null>(null);

  const payload = () => ({
    name,
    unit,
    steps: steps.map((s) => ({
      ...(s.id && { id: s.id }),
      label: s.label,
      value: numbers && s.value !== "" ? Number(s.value) : null,
    })),
  });
  const checked = validateSteps(payload().steps);
  const valid = normalizeScaleName(name) !== null && normalizeUnit(unit) !== null && checked.ok;

  const save = useMutation({
    mutationFn: async (stepMapping?: Record<string, string | null>) => {
      const json = { ...payload(), ...(stepMapping && { stepMapping }) } as never;
      const result = scale
        ? await raw(
            await api.workspaces[":workspaceId"]["weight-scales"][":weightScaleId"].$patch({
              param: { workspaceId, weightScaleId: scale.id },
              json,
            }),
          )
        : await raw(
            await api.workspaces[":workspaceId"]["weight-scales"].$post({
              param: { workspaceId },
              json,
            }),
          );
      if (result.body.error === "mapping_required" && !stepMapping) {
        setMapping(result.body.steps as StepUse[]);
        return;
      }
      if (!result.ok)
        throw new Error(
          await errorMessage({ status: result.status, json: async () => result.body }, t),
        );
      await invalidateStructure(queryClient, workspaceId);
      onClose();
    },
  });

  const onDragEnd = (result: DropResult) => {
    const { source, destination } = result;
    if (!destination || destination.index === source.index) return;
    const next = [...steps];
    const [moved] = next.splice(source.index, 1);
    if (moved) next.splice(destination.index, 0, moved);
    setSteps(next);
  };

  const reason = checked.ok ? null : checked.error;
  const kept = steps.filter((s) => s.id);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate(undefined);
      }}
    >
      <Stack gap="md">
        {!scale && (
          <Select
            label={t("scales.preset")}
            description={t("scales.presetHint")}
            placeholder={t("scales.choosePreset")}
            data={SCALE_PRESETS.map((p) => ({ value: p.id, label: t(`scales.presets.${p.id}`) }))}
            onChange={(value) => {
              const preset = SCALE_PRESETS.find((p) => p.id === value);
              if (!preset) return;
              setSteps(presetSteps(preset, t));
              setUnit(preset.unit);
              setNumbers(preset.steps.some((s) => s.value !== null) || preset.id === "empty");
              if (!name && preset.id !== "empty") setName(t(`scales.presets.${preset.id}`));
            }}
          />
        )}
        <Group align="flex-start" grow>
          <TextInput
            label={t("scales.name")}
            required
            data-autofocus
            maxLength={MAX_SCALE_NAME_LENGTH}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <TextInput
            label={t("scales.unit")}
            description={t("scales.unitHint")}
            maxLength={MAX_UNIT_LENGTH}
            value={unit}
            onChange={(e) => setUnit(e.currentTarget.value)}
          />
        </Group>
        <Checkbox
          label={t("scales.withNumbers")}
          description={t("scales.withNumbersHint")}
          checked={numbers}
          onChange={(e) => setNumbers(e.currentTarget.checked)}
        />
        <DragDropContext onDragEnd={onDragEnd}>
          <Droppable droppableId="steps">
            {(provided) => (
              <Stack gap="xs" ref={provided.innerRef} {...provided.droppableProps}>
                {steps.map((step, index) => (
                  <Draggable key={step.key} draggableId={step.key} index={index}>
                    {(drag) => (
                      <Group
                        ref={drag.innerRef}
                        {...drag.draggableProps}
                        wrap="nowrap"
                        gap="xs"
                        style={{
                          ...drag.draggableProps.style,
                          background: "var(--mantine-color-body)",
                        }}
                      >
                        <span {...drag.dragHandleProps} style={{ display: "flex", cursor: "grab" }}>
                          <IconGripVertical size={16} />
                        </span>
                        <TextInput
                          aria-label={t("scales.stepLabel")}
                          placeholder={t("scales.stepLabel")}
                          maxLength={MAX_STEP_LABEL_LENGTH}
                          value={step.label}
                          onChange={(e) => {
                            const label = e.currentTarget.value;
                            setSteps((list) =>
                              list.map((s) => (s.key === step.key ? { ...s, label } : s)),
                            );
                          }}
                          style={{ flex: 1 }}
                        />
                        {numbers && (
                          <NumberInput
                            aria-label={t("scales.stepNumber")}
                            placeholder={t("scales.stepNumber")}
                            min={0}
                            decimalScale={2}
                            hideControls
                            value={step.value}
                            onChange={(value) =>
                              setSteps((list) =>
                                list.map((s) => (s.key === step.key ? { ...s, value } : s)),
                              )
                            }
                            w={110}
                          />
                        )}
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={t("common.delete")}
                          onClick={() => setSteps((list) => list.filter((s) => s.key !== step.key))}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Group>
                    )}
                  </Draggable>
                ))}
                {provided.placeholder}
              </Stack>
            )}
          </Droppable>
        </DragDropContext>
        <Group>
          <Button
            size="compact-sm"
            variant="default"
            leftSection={<IconPlus size={14} />}
            disabled={steps.length >= MAX_STEPS}
            onClick={() => setSteps((list) => [...list, { key: nextKey(), label: "", value: "" }])}
          >
            {t("scales.newStep")}
          </Button>
        </Group>
        {reason && steps.length > 0 && (
          <Text size="sm" c="red">
            {t(`scales.errors.${reason}`)}
          </Text>
        )}
        {save.isError && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
            {save.error.message}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" loading={save.isPending && !mapping} disabled={!valid}>
            {t("common.save")}
          </Button>
        </Group>
      </Stack>
      {mapping && scale && (
        <MappingDialog
          opened
          title={t("scales.deleteStepsTitle")}
          body={t("scales.deleteStepsBody")}
          uses={mapping}
          oldSteps={scale.steps}
          newSteps={kept.map((s) => ({
            id: s.id as string,
            label: s.label,
            value: numbers && s.value !== "" ? Number(s.value) : null,
          }))}
          pending={save.isPending}
          error={save.isError ? save.error.message : undefined}
          confirmLabel={t("scales.applyMapping")}
          onClose={() => setMapping(null)}
          onConfirm={(stepMapping) => save.mutate(stepMapping)}
        />
      )}
    </form>
  );
}

function DeleteScaleDialog({ scale, onClose }: { scale: WeightScale; onClose: () => void }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const types = useWorkItemTypes();
  const areas = useAreas();
  const inUse = scale.usage.types.length > 0 || scale.usage.overrides.length > 0;
  const remove = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"]["weight-scales"][":weightScaleId"].$delete({
        param: { workspaceId, weightScaleId: scale.id },
      });
      if (!res.ok) throw new Error(await errorMessage(res, t));
    },
    onSuccess: async () => {
      await invalidateStructure(queryClient, workspaceId);
      onClose();
    },
  });
  return (
    <ConfirmDialog
      opened
      title={t("scales.deleteTitle", { name: scale.name })}
      confirmLabel={t("common.delete")}
      pending={remove.isPending}
      error={remove.isError ? remove.error.message : undefined}
      onClose={onClose}
      onConfirm={() => !inUse && remove.mutate()}
    >
      {inUse ? (
        <>
          <Text size="sm">{t("scales.deleteInUse")}</Text>
          <Stack gap={2}>
            {scale.usage.types.map((x) => (
              <Text size="sm" key={x.id}>
                • {x.name}
              </Text>
            ))}
            {scale.usage.overrides.map((o) => (
              <Text size="sm" key={`${o.areaId}-${o.typeId}`}>
                •{" "}
                {t("scales.overriddenFor", {
                  type: types.data?.find((x) => x.id === o.typeId)?.name ?? "",
                  area: areas.data?.find((a) => a.id === o.areaId)?.name ?? "",
                })}
              </Text>
            ))}
          </Stack>
        </>
      ) : (
        <Text size="sm">{t("scales.deleteBody")}</Text>
      )}
    </ConfirmDialog>
  );
}
