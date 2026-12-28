/** Dialogs for creating, editing and deleting areas and sub-areas. */
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_KEY_LENGTH,
  MAX_NAME_LENGTH,
  nameIdentity,
  normalizeAreaKey,
  normalizeName,
  suggestAreaKey,
} from "@leeroy/core";
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { MarkdownEditor } from "../editor/markdown-editor.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { MappingDialog, raw, type StepUse } from "../types/shared.tsx";
import { ColorInput, EmojiInput } from "./pickers.tsx";
import {
  type Area,
  errorMessage,
  invalidateStructure,
  ok,
  okEmpty,
  type SubArea,
  useAccess,
  useWeightScales,
  useWorkItemTypes,
} from "./shared.tsx";

/** Create (no `area`) or edit an area. */
export function AreaDialog({
  area,
  opened,
  onClose,
  onSaved,
}: {
  area?: Area;
  opened: boolean;
  onClose: () => void;
  onSaved?: (area: { id: string }) => void;
}) {
  // Remounts with fresh fields every time it opens.
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={<AreaDialogTitle edit={!!area} />}
      size="lg"
      keepMounted={false}
    >
      <AreaForm {...(area && { area })} onClose={onClose} {...(onSaved && { onSaved })} />
    </Modal>
  );
}

function AreaDialogTitle({ edit }: { edit: boolean }) {
  const { t } = useTranslation();
  return <Text fw={600}>{edit ? t("areas.edit") : t("areas.new")}</Text>;
}

function AreaForm({
  area,
  onClose,
  onSaved,
}: {
  area?: Area;
  onClose: () => void;
  onSaved?: ((area: { id: string }) => void) | undefined;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [name, setName] = useState(area?.name ?? "");
  const [key, setKey] = useState(area?.key ?? "");
  const [keyTouched, setKeyTouched] = useState(false);
  const [emoji, setEmoji] = useState<string | null>(area?.emoji ?? null);
  const [color, setColor] = useState<string | null>(area?.color ?? null);
  const [description, setDescription] = useState(area?.description ?? "");

  const normalizedName = normalizeName(name);
  const normalizedKey = normalizeAreaKey(key);
  const keyChanged = !!area && normalizedKey !== null && normalizedKey !== area.key;

  const formerKeys = useQuery({
    queryKey: ["workspaces", workspaceId, "former-area-keys", area?.id ?? null],
    staleTime: 0,
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["former-area-keys"].$get({
          param: { workspaceId },
          query: area ? { areaId: area.id } : {},
        }),
        t,
      ),
  });

  // Allowed types, default type and scale overrides (editing only; a new area allows all types).
  const { isOwner } = useAccess();
  const types = useWorkItemTypes();
  const scales = useWeightScales();
  const initialAllowed = area?.allowedTypes.map((a) => a.typeId) ?? [];
  const [allowed, setAllowed] = useState<string[]>(initialAllowed);
  const [defaultTypeId, setDefaultTypeId] = useState<string | null>(area?.defaultTypeId ?? null);
  const [overrides, setOverrides] = useState<Record<string, string | null>>(
    Object.fromEntries((area?.allowedTypes ?? []).map((a) => [a.typeId, a.weightScaleId])),
  );
  const [migrations, setMigrations] = useState<Record<string, string>>({});
  const [needMigration, setNeedMigration] = useState<{ typeId: string; count: number }[] | null>(
    null,
  );
  const [needMapping, setNeedMapping] = useState<StepUse[] | null>(null);
  const allowedChanged =
    !!area &&
    (allowed.length !== initialAllowed.length ||
      allowed.some((id) => !initialAllowed.includes(id)));
  const defaultChanged = !!area && defaultTypeId !== (area.defaultTypeId ?? null);
  const overridesChanged =
    !!area &&
    allowed.some(
      (id) =>
        (overrides[id] ?? null) !==
        (area.allowedTypes.find((a) => a.typeId === id)?.weightScaleId ?? null),
    );
  const typesChanged = allowedChanged || defaultChanged || overridesChanged;
  const effectiveDefault =
    defaultTypeId && allowed.includes(defaultTypeId)
      ? defaultTypeId
      : ((types.data ?? []).find((x) => allowed.includes(x.id))?.id ?? null);

  const save = useMutation({
    mutationFn: async (stepMapping?: Record<string, string | null>) => {
      const json = {
        name: name,
        key: key,
        description,
        emoji,
        color: color as never,
      };
      if (area) {
        const result = await raw(
          await api.workspaces[":workspaceId"].areas[":areaId"].$patch({
            param: { workspaceId, areaId: area.id },
            json: {
              ...json,
              ...(typesChanged && {
                allowedTypeIds: allowed,
                ...(effectiveDefault && { defaultTypeId: effectiveDefault }),
                ...(overridesChanged &&
                  isOwner && {
                    weightScaleOverrides: Object.fromEntries(
                      allowed.map((id) => [id, overrides[id] ?? null]),
                    ),
                  }),
                typeMigrations: migrations,
                ...(stepMapping && { stepMapping }),
              }),
            } as never,
          }),
        );
        if (result.body.error === "migration_required") {
          setNeedMigration(result.body.types as { typeId: string; count: number }[]);
          return result.body as never;
        }
        if (result.body.error === "mapping_required") {
          setNeedMapping(result.body.steps as StepUse[]);
          return result.body as never;
        }
        if (!result.ok)
          throw new Error(
            await errorMessage({ status: result.status, json: async () => result.body }, t),
          );
        return result.body as { id: string };
      }
      return ok(
        await api.workspaces[":workspaceId"].areas.$post({ param: { workspaceId }, json }),
        t,
      );
    },
    onSuccess: async (saved) => {
      // A conflict (types to convert, weights to map) leaves the dialog open for the decision.
      if (typeof saved.id !== "string") return;
      await invalidateStructure(queryClient, workspaceId);
      onClose();
      onSaved?.(saved);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (normalizedName && normalizedKey && description.length <= MAX_DESCRIPTION_LENGTH)
      save.mutate(undefined);
  };
  const allowedTypes = (types.data ?? []).filter((x) => allowed.includes(x.id));
  const migrationReady =
    !needMigration || needMigration.every((m) => migrations[m.typeId] !== undefined);
  // Steps of the scales in play, for mapping weights when an override changes.
  const scaleSteps = (scales.data ?? []).flatMap((s) => s.steps);
  const effectiveScaleIds = new Set(
    allowedTypes.flatMap((x) => {
      const id = overrides[x.id] ?? x.weightScale?.id;
      return id ? [id] : [];
    }),
  );
  const newSteps = (scales.data ?? [])
    .filter((s) => effectiveScaleIds.has(s.id))
    .flatMap((s) => s.steps);

  return (
    <form onSubmit={submit}>
      <Stack gap="md">
        <TextInput
          label={t("areas.name")}
          required
          data-autofocus
          maxLength={MAX_NAME_LENGTH}
          value={name}
          onChange={(e) => {
            const next = e.currentTarget.value;
            setName(next);
            if (!area && !keyTouched) setKey(suggestAreaKey(next));
          }}
        />
        <TextInput
          label={t("areas.key")}
          description={t("areas.keyHint", { max: MAX_KEY_LENGTH })}
          required
          maxLength={MAX_KEY_LENGTH}
          value={key}
          error={key !== "" && normalizedKey === null ? t("areas.keyInvalid") : undefined}
          onChange={(e) => {
            setKeyTouched(true);
            setKey(e.currentTarget.value.toUpperCase());
          }}
        />
        {formerKeys.data?.includes(normalizedKey ?? "") && normalizedKey !== area?.key && (
          <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
            {t("areas.keyUsedBefore", { key: normalizedKey })}
          </Alert>
        )}
        {keyChanged && (
          <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
            {t("areas.keyChangeWarning", { old: area?.key, next: normalizedKey })}
          </Alert>
        )}
        <Group align="flex-start" gap="xl">
          <EmojiInput label={t("areas.emoji")} value={emoji} onChange={setEmoji} />
          <ColorInput label={t("areas.color")} value={color} onChange={setColor} />
        </Group>
        <MarkdownEditor
          references={{ workspaceId }}
          label={t("areas.description")}
          value={description}
          onChange={setDescription}
          maxLength={MAX_DESCRIPTION_LENGTH}
          minRows={3}
        />
        {area && (
          <Stack gap="xs">
            <Text size="sm" fw={500}>
              {t("areas.allowedTypes")}
            </Text>
            <Text size="xs" c="dimmed">
              {t("areas.allowedTypesHint")}
            </Text>
            {(types.data ?? []).map((type) => {
              const isAllowed = allowed.includes(type.id);
              const scale = scales.data?.find((s) => s.id === type.weightScale?.id);
              return (
                <Group key={type.id} gap="md" wrap="wrap" align="flex-end">
                  <Checkbox
                    label={type.name}
                    checked={isAllowed}
                    disabled={isAllowed && allowed.length === 1}
                    onChange={(e) => {
                      const checked = e.currentTarget.checked;
                      setAllowed((list) =>
                        checked ? [...list, type.id] : list.filter((id) => id !== type.id),
                      );
                    }}
                    style={{ minWidth: 140 }}
                  />
                  {isAllowed && type.weightScale && (
                    <Select
                      size="xs"
                      aria-label={t("areas.scaleFor", { type: type.name })}
                      disabled={!isOwner}
                      allowDeselect={false}
                      data={[
                        {
                          value: "",
                          label: t("areas.scaleAsType", {
                            name: scale?.name ?? type.weightScale.name,
                          }),
                        },
                        ...(scales.data ?? [])
                          .filter((s) => s.id !== type.weightScale?.id)
                          .map((s) => ({ value: s.id, label: s.name })),
                      ]}
                      value={overrides[type.id] ?? ""}
                      onChange={(value) =>
                        setOverrides((o) => ({ ...o, [type.id]: value ? value : null }))
                      }
                    />
                  )}
                </Group>
              );
            })}
            <Select
              label={t("areas.defaultType")}
              allowDeselect={false}
              data={allowedTypes.map((x) => ({ value: x.id, label: x.name }))}
              value={effectiveDefault}
              onChange={setDefaultTypeId}
            />
            {needMigration && (
              <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
                <Stack gap="xs">
                  <Text size="sm">{t("areas.migrationBody")}</Text>
                  {needMigration.map((m) => (
                    <Select
                      key={m.typeId}
                      label={t("areas.migrationFor", {
                        type: types.data?.find((x) => x.id === m.typeId)?.name ?? "",
                        count: m.count,
                      })}
                      allowDeselect={false}
                      data={allowedTypes.map((x) => ({ value: x.id, label: x.name }))}
                      value={migrations[m.typeId] ?? null}
                      onChange={(value) =>
                        value && setMigrations((current) => ({ ...current, [m.typeId]: value }))
                      }
                    />
                  ))}
                  <Text size="xs" c="dimmed">
                    {t("types.convertHint")}
                  </Text>
                </Stack>
              </Alert>
            )}
          </Stack>
        )}
        {save.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {save.error.message}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            loading={save.isPending}
            disabled={
              !normalizedName ||
              !normalizedKey ||
              !migrationReady ||
              description.length > MAX_DESCRIPTION_LENGTH
            }
          >
            {t("common.save")}
          </Button>
        </Group>
      </Stack>
      {needMapping && (
        <MappingDialog
          opened
          title={t("scales.mappingTitle")}
          body={t("scales.mappingBodyArea")}
          uses={needMapping}
          oldSteps={scaleSteps}
          newSteps={newSteps}
          pending={save.isPending}
          error={save.isError ? save.error.message : undefined}
          confirmLabel={t("scales.applyMapping")}
          onClose={() => setNeedMapping(null)}
          onConfirm={(stepMapping) => save.mutate(stepMapping)}
        />
      )}
    </form>
  );
}

/** Create (no `subArea`) or edit a sub-area of `area`. */
export function SubAreaDialog({
  area,
  subArea,
  opened,
  onClose,
}: {
  area: Pick<Area, "id" | "name">;
  subArea?: SubArea;
  opened: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={
        <Text fw={600}>
          {subArea ? t("subAreas.edit") : t("subAreas.new", { area: area.name })}
        </Text>
      }
    >
      <SubAreaForm area={area} subArea={subArea} onClose={onClose} />
    </Modal>
  );
}

function SubAreaForm({
  area,
  subArea,
  onClose,
}: {
  area: Pick<Area, "id">;
  subArea?: SubArea | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [name, setName] = useState(subArea?.name ?? "");
  const [description, setDescription] = useState(subArea?.description ?? "");
  const valid = normalizeName(name) !== null && description.length <= MAX_DESCRIPTION_LENGTH;

  const save = useMutation({
    mutationFn: async () => {
      const param = { workspaceId, areaId: area.id };
      if (subArea) {
        return ok(
          await api.workspaces[":workspaceId"].areas[":areaId"]["sub-areas"][":subAreaId"].$patch({
            param: { ...param, subAreaId: subArea.id },
            json: { name, description },
          }),
          t,
        );
      }
      return ok(
        await api.workspaces[":workspaceId"].areas[":areaId"]["sub-areas"].$post({
          param,
          json: { name, description },
        }),
        t,
      );
    },
    onSuccess: async () => {
      await invalidateStructure(queryClient, workspaceId);
      onClose();
    },
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <Stack gap="md">
        <TextInput
          label={t("areas.name")}
          required
          data-autofocus
          maxLength={MAX_NAME_LENGTH}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <MarkdownEditor
          references={{ workspaceId }}
          label={t("areas.description")}
          value={description}
          onChange={setDescription}
          maxLength={MAX_DESCRIPTION_LENGTH}
          minRows={3}
        />
        {save.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {save.error.message}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" loading={save.isPending} disabled={!valid}>
            {t("common.save")}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/** Permanent: asks for the area's name and shows how many work items go with it. */
export function DeleteAreaDialog({
  area,
  onClose,
  onDeleted,
}: {
  area: Area | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: async (target: Area) =>
      okEmpty(
        await api.workspaces[":workspaceId"].areas[":areaId"].$delete({
          param: { workspaceId, areaId: target.id },
        }),
        t,
      ),
    onSuccess: async () => {
      await invalidateStructure(queryClient, workspaceId);
      onClose();
      onDeleted?.();
    },
  });
  const matches = area !== null && nameIdentity(typed) === nameIdentity(area.name);

  return (
    <Modal
      opened={area !== null}
      onClose={onClose}
      title={<Text fw={600}>{t("areas.deleteTitle", { name: area?.name })}</Text>}
      onExitTransitionEnd={() => {
        setTyped("");
        remove.reset();
      }}
    >
      {area && (
        <Stack gap="md">
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {t("areas.deleteWarning", {
              count: area.workItemCount + area.archivedWorkItemCount,
              subAreas: area.subAreas.length,
            })}
          </Alert>
          <TextInput
            label={t("areas.deleteType", { name: area.name })}
            value={typed}
            onChange={(e) => setTyped(e.currentTarget.value)}
            data-autofocus
          />
          {remove.isError && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {remove.error.message}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              color="danger"
              disabled={!matches}
              loading={remove.isPending}
              onClick={() => remove.mutate(area)}
            >
              {t("areas.deleteConfirm")}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

export function DeleteSubAreaDialog({
  area,
  subArea,
  onClose,
  onDeleted,
}: {
  area: Pick<Area, "id"> | null;
  subArea: SubArea | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: async () => {
      if (!area || !subArea) return;
      await okEmpty(
        await api.workspaces[":workspaceId"].areas[":areaId"]["sub-areas"][":subAreaId"].$delete({
          param: { workspaceId, areaId: area.id, subAreaId: subArea.id },
        }),
        t,
      );
    },
    onSuccess: async () => {
      await invalidateStructure(queryClient, workspaceId);
      onClose();
      onDeleted?.();
    },
  });
  return (
    <Modal
      opened={subArea !== null}
      onClose={onClose}
      title={<Text fw={600}>{t("subAreas.deleteTitle", { name: subArea?.name })}</Text>}
      onExitTransitionEnd={() => remove.reset()}
    >
      <Stack gap="md">
        <Text size="sm">
          {t("subAreas.deleteBody", {
            count: (subArea?.workItemCount ?? 0) + (subArea?.archivedWorkItemCount ?? 0),
          })}
        </Text>
        {remove.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {remove.error.message}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button color="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            {t("subAreas.deleteConfirm")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
