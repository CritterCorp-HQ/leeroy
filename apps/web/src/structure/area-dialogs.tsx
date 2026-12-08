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
import { Alert, Button, Group, Modal, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ColorInput, EmojiInput } from "./pickers.tsx";
import { type Area, invalidateStructure, ok, okEmpty, type SubArea } from "./shared.tsx";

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

  const save = useMutation({
    mutationFn: async () => {
      const json = {
        name: name,
        key: key,
        description,
        emoji,
        color: color as never,
      };
      if (area) {
        return ok(
          await api.workspaces[":workspaceId"].areas[":areaId"].$patch({
            param: { workspaceId, areaId: area.id },
            json,
          }),
          t,
        );
      }
      return ok(
        await api.workspaces[":workspaceId"].areas.$post({ param: { workspaceId }, json }),
        t,
      );
    },
    onSuccess: async (saved) => {
      await invalidateStructure(queryClient, workspaceId);
      onClose();
      onSaved?.(saved);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (normalizedName && normalizedKey) save.mutate();
  };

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
        {keyChanged && (
          <Alert color="yellow" icon={<IconAlertTriangle size={16} />}>
            {t("areas.keyChangeWarning", { old: area?.key, next: normalizedKey })}
          </Alert>
        )}
        <Group align="flex-start" gap="xl">
          <EmojiInput label={t("areas.emoji")} value={emoji} onChange={setEmoji} />
          <ColorInput label={t("areas.color")} value={color} onChange={setColor} />
        </Group>
        <Textarea
          label={t("areas.description")}
          description={t("areas.descriptionHint")}
          autosize
          minRows={3}
          maxRows={12}
          maxLength={MAX_DESCRIPTION_LENGTH}
          value={description}
          onChange={(e) => setDescription(e.currentTarget.value)}
        />
        {save.isError && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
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
            disabled={!normalizedName || !normalizedKey}
          >
            {t("common.save")}
          </Button>
        </Group>
      </Stack>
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
  const valid = normalizeName(name) !== null;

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
        <Textarea
          label={t("areas.description")}
          description={t("areas.descriptionHint")}
          autosize
          minRows={3}
          maxRows={12}
          maxLength={MAX_DESCRIPTION_LENGTH}
          value={description}
          onChange={(e) => setDescription(e.currentTarget.value)}
        />
        {save.isError && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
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
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
            {t("areas.deleteWarning", {
              count: area.workItemCount,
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
            <Alert color="red" icon={<IconAlertTriangle size={16} />}>
              {remove.error.message}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              color="red"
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
        <Text size="sm">{t("subAreas.deleteBody", { count: subArea?.workItemCount ?? 0 })}</Text>
        {remove.isError && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
            {remove.error.message}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button color="red" loading={remove.isPending} onClick={() => remove.mutate()}>
            {t("subAreas.deleteConfirm")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
