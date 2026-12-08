/** One type: general settings, statuses, attribute rules and the areas that allow it. */
import { DragDropContext, Draggable, Droppable, type DropResult } from "@hello-pangea/dnd";
import {
  ATTRIBUTE_RULES,
  ATTRIBUTES,
  type Attribute,
  type AttributeRule,
  MAX_STATUS_NAME_LENGTH,
  MAX_STATUSES_PER_TYPE,
  MAX_TYPE_DESCRIPTION_LENGTH,
  MAX_TYPE_NAME_LENGTH,
  normalizeStatusName,
  normalizeTypeName,
  STATUS_GROUP_COLORS,
  STATUS_GROUPS,
  type StatusGroup,
  suggestReplacementStatus,
} from "@leeroy/core";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Loader,
  Menu,
  Modal,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconDots,
  IconGripVertical,
  IconPencil,
  IconPlus,
  IconStar,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  type Area,
  errorMessage,
  invalidateStructure,
  ok,
  queryKeys,
  type Status,
  useAccess,
  useAreas,
  useWeightScales,
  useWorkItemTypes,
  type WorkItemType,
} from "../structure/shared.tsx";
import {
  ConfirmDialog,
  GroupIcon,
  IconPicker,
  MappingDialog,
  type Raw,
  raw,
  type StepUse,
  TypeColorInput,
} from "./shared.tsx";

interface Usage {
  workItemCount: number;
  byStatus: { statusId: string; count: number }[];
  byArea: { areaId: string; count: number }[];
  attributes: Record<string, { withValue: number; missing: number }>;
}

export function TypePage({ typeId }: { typeId: string }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const types = useWorkItemTypes();
  const usage = useQuery({
    queryKey: queryKeys.typeUsage(workspaceId, typeId),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-item-types"][":typeId"].usage.$get({
          param: { workspaceId, typeId },
        }),
        t,
      ) as Promise<Usage>,
  });
  const type = types.data?.find((x) => x.id === typeId);
  if (types.isPending) {
    return (
      <Group justify="center" p="xl">
        <Loader size="sm" />
      </Group>
    );
  }
  if (!type) return <Alert color="red">{t("types.notFound")}</Alert>;
  return (
    <Stack gap="lg">
      <GeneralSection type={type} />
      <StatusSection type={type} usage={usage.data} />
      <AttributeSection type={type} usage={usage.data} />
      <AreaSection type={type} />
    </Stack>
  );
}

/** Reloads what a change of a type can touch. */
function useRefresh() {
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      invalidateStructure(queryClient, workspaceId),
      queryClient.invalidateQueries({ queryKey: [...queryKeys.types(workspaceId), "usage"] }),
    ]);
}

// --- General -----------------------------------------------------------------------------------

function GeneralSection({ type }: { type: WorkItemType }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const refresh = useRefresh();
  const { isOwner } = useAccess();
  const [name, setName] = useState(type.name);
  const [icon, setIcon] = useState(type.icon);
  const [color, setColor] = useState(type.color);
  const [description, setDescription] = useState(type.description);
  const [deleting, setDeleting] = useState(false);

  const save = useMutation({
    mutationFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-item-types"][":typeId"].$patch({
          param: { workspaceId, typeId: type.id },
          json: { name, icon, color, description } as never,
        }),
        t,
      ),
    onSuccess: refresh,
  });
  const changed =
    name !== type.name ||
    icon !== type.icon ||
    color !== type.color ||
    description !== type.description;

  return (
    <Card withBorder padding="lg">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (isOwner && normalizeTypeName(name)) save.mutate();
        }}
      >
        <Stack gap="md">
          <Title order={3}>{t("types.general")}</Title>
          <TextInput
            label={t("types.name")}
            required
            disabled={!isOwner}
            maxLength={MAX_TYPE_NAME_LENGTH}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          {isOwner ? (
            <>
              <IconPicker label={t("types.icon")} value={icon} onChange={setIcon} color={color} />
              <TypeColorInput label={t("types.color")} value={color} onChange={setColor} />
            </>
          ) : null}
          <Textarea
            label={t("types.description")}
            description={t("types.descriptionHint")}
            disabled={!isOwner}
            autosize
            minRows={2}
            maxLength={MAX_TYPE_DESCRIPTION_LENGTH}
            value={description}
            onChange={(e) => setDescription(e.currentTarget.value)}
          />
          {save.isError && (
            <Alert color="red" icon={<IconAlertTriangle size={16} />}>
              {save.error.message}
            </Alert>
          )}
          {isOwner && (
            <Group justify="space-between">
              <Button
                color="red"
                variant="subtle"
                leftSection={<IconTrash size={16} />}
                onClick={() => setDeleting(true)}
              >
                {t("types.delete")}
              </Button>
              <Button
                type="submit"
                loading={save.isPending}
                disabled={!changed || !normalizeTypeName(name)}
              >
                {t("common.save")}
              </Button>
            </Group>
          )}
        </Stack>
      </form>
      {isOwner && (
        <DeleteTypeDialog type={type} opened={deleting} onClose={() => setDeleting(false)} />
      )}
    </Card>
  );
}

function DeleteTypeDialog({
  type,
  opened,
  onClose,
}: {
  type: WorkItemType;
  opened: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const refresh = useRefresh();
  const types = useWorkItemTypes();
  const others = (types.data ?? []).filter((x) => x.id !== type.id);
  const [target, setTarget] = useState<string | null>(null);
  const targetId = target ?? others[0]?.id ?? null;
  const last = others.length === 0;

  const remove = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"]["work-item-types"][":typeId"].$delete({
        param: { workspaceId, typeId: type.id },
        ...(type.workItemCount > 0 && targetId && { query: { targetTypeId: targetId } }),
      } as never);
      if (!res.ok) throw new Error(await errorMessage(res, t));
    },
    onSuccess: async () => {
      await refresh();
      onClose();
      await navigate({ to: "/workspaces/$workspaceId/types", params: { workspaceId } });
    },
  });

  return (
    <ConfirmDialog
      opened={opened}
      title={t("types.deleteTitle", { name: type.name })}
      confirmLabel={t("types.delete")}
      pending={remove.isPending}
      error={remove.isError ? remove.error.message : undefined}
      onClose={onClose}
      onConfirm={() => !last && remove.mutate()}
    >
      {last ? (
        <Alert color="yellow">{t("errors.lastType")}</Alert>
      ) : (
        <>
          <Text size="sm">{t("types.deleteBody")}</Text>
          {type.workItemCount > 0 && (
            <>
              <Text size="sm" fw={500}>
                {t("types.deleteConvert", { count: type.workItemCount })}
              </Text>
              <Select
                label={t("types.targetType")}
                allowDeselect={false}
                data={others.map((x) => ({ value: x.id, label: x.name }))}
                value={targetId}
                onChange={setTarget}
              />
              <Text size="xs" c="dimmed">
                {t("types.convertHint")}
              </Text>
            </>
          )}
        </>
      )}
    </ConfirmDialog>
  );
}

// --- Statuses ----------------------------------------------------------------------------------

function StatusSection({ type, usage }: { type: WorkItemType; usage: Usage | undefined }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const refresh = useRefresh();
  const { isOwner } = useAccess();
  const [editing, setEditing] = useState<{ status?: Status; group: StatusGroup } | null>(null);
  const [deleting, setDeleting] = useState<Status | null>(null);

  const base = { param: { workspaceId, typeId: type.id } };
  const setDefault = useMutation({
    mutationFn: async (statusId: string) =>
      ok(
        await api.workspaces[":workspaceId"]["work-item-types"][":typeId"].statuses[
          ":statusId"
        ].$patch({
          param: { ...base.param, statusId },
          json: { isDefault: true },
        }),
        t,
      ),
    onSuccess: refresh,
  });
  const rename = useMutation({
    mutationFn: async ({ statusId, name }: { statusId: string; name: string }) =>
      ok(
        await api.workspaces[":workspaceId"]["work-item-types"][":typeId"].statuses[
          ":statusId"
        ].$patch({ param: { ...base.param, statusId }, json: { name } }),
        t,
      ),
    onSuccess: refresh,
  });
  const reorder = useMutation({
    mutationFn: async (ids: string[]) =>
      ok(
        await api.workspaces[":workspaceId"]["work-item-types"][":typeId"]["status-order"].$put({
          ...base,
          json: { ids },
        }),
        t,
      ),
    onSettled: refresh,
  });

  const onDragEnd = (result: DropResult) => {
    const { source, destination } = result;
    if (!destination || source.droppableId !== destination.droppableId) return;
    if (destination.index === source.index) return;
    const group = source.droppableId as StatusGroup;
    const inGroup = type.statuses.filter((s) => s.group === group);
    const [moved] = inGroup.splice(source.index, 1);
    if (!moved) return;
    inGroup.splice(destination.index, 0, moved);
    const ids = STATUS_GROUPS.flatMap((g) =>
      (g === group ? inGroup : type.statuses.filter((s) => s.group === g)).map((s) => s.id),
    );
    // Shows the new order at once, then stores it.
    queryClient.setQueryData(queryKeys.types(workspaceId), (current: WorkItemType[] | undefined) =>
      current?.map((x) =>
        x.id === type.id
          ? { ...x, statuses: ids.map((id) => type.statuses.find((s) => s.id === id) as Status) }
          : x,
      ),
    );
    reorder.mutate(ids);
  };

  const full = type.statuses.length >= MAX_STATUSES_PER_TYPE;
  return (
    <Card withBorder padding="lg">
      <Stack gap="md">
        <Title order={3}>{t("types.statuses")}</Title>
        <Text size="sm" c="dimmed">
          {t("types.statusesHint")}
        </Text>
        <DragDropContext onDragEnd={onDragEnd}>
          {STATUS_GROUPS.map((group) => {
            const list = type.statuses.filter((s) => s.group === group);
            return (
              <Stack key={group} gap={4}>
                <Group justify="space-between">
                  <Group gap={6}>
                    <GroupIcon group={group} color={STATUS_GROUP_COLORS[group]} />
                    <Text fw={600} size="sm">
                      {t(`statusGroups.${group}`)}
                    </Text>
                  </Group>
                  {isOwner && (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      leftSection={<IconPlus size={12} />}
                      disabled={full}
                      onClick={() => setEditing({ group })}
                    >
                      {t("types.newStatus")}
                    </Button>
                  )}
                </Group>
                <Droppable droppableId={group}>
                  {(provided) => (
                    <div
                      ref={provided.innerRef}
                      {...provided.droppableProps}
                      style={{ minHeight: 4 }}
                    >
                      {list.map((status, index) => (
                        <Draggable
                          key={status.id}
                          draggableId={status.id}
                          index={index}
                          isDragDisabled={!isOwner}
                        >
                          {(drag) => (
                            <div
                              ref={drag.innerRef}
                              {...drag.draggableProps}
                              style={{
                                ...drag.draggableProps.style,
                                background: "var(--mantine-color-body)",
                              }}
                            >
                              <Group
                                wrap="nowrap"
                                gap="xs"
                                py={4}
                                style={{
                                  borderBottom: "1px solid var(--mantine-color-default-border)",
                                }}
                              >
                                {isOwner && (
                                  <span
                                    {...drag.dragHandleProps}
                                    style={{ display: "flex", cursor: "grab" }}
                                  >
                                    <IconGripVertical size={14} />
                                  </span>
                                )}
                                <GroupIcon group={status.group} color={status.color} />
                                {isOwner ? (
                                  <InlineName
                                    value={status.name}
                                    onSave={(name) => rename.mutate({ statusId: status.id, name })}
                                  />
                                ) : (
                                  <Text size="sm" style={{ flex: 1 }}>
                                    {status.name}
                                  </Text>
                                )}
                                {status.isDefault && (
                                  <Badge variant="light" size="sm">
                                    {t("types.default")}
                                  </Badge>
                                )}
                                {usage && (
                                  <Text size="xs" c="dimmed">
                                    {usage.byStatus.find((s) => s.statusId === status.id)?.count ??
                                      0}
                                  </Text>
                                )}
                                {isOwner && (
                                  <Menu position="bottom-end" withinPortal>
                                    <Menu.Target>
                                      <ActionIcon
                                        variant="subtle"
                                        color="gray"
                                        size="sm"
                                        aria-label={t("areas.actions")}
                                      >
                                        <IconDots size={16} />
                                      </ActionIcon>
                                    </Menu.Target>
                                    <Menu.Dropdown>
                                      <Menu.Item
                                        leftSection={<IconPencil size={14} />}
                                        onClick={() => setEditing({ status, group: status.group })}
                                      >
                                        {t("common.edit")}
                                      </Menu.Item>
                                      {!status.isDefault && (
                                        <Menu.Item
                                          leftSection={<IconStar size={14} />}
                                          onClick={() => setDefault.mutate(status.id)}
                                        >
                                          {t("types.setDefault")}
                                        </Menu.Item>
                                      )}
                                      <Menu.Item
                                        color="red"
                                        leftSection={<IconTrash size={14} />}
                                        disabled={status.isDefault || type.statuses.length <= 1}
                                        onClick={() => setDeleting(status)}
                                      >
                                        {t("common.delete")}
                                      </Menu.Item>
                                    </Menu.Dropdown>
                                  </Menu>
                                )}
                              </Group>
                            </div>
                          )}
                        </Draggable>
                      ))}
                      {provided.placeholder}
                    </div>
                  )}
                </Droppable>
                {list.length === 0 && (
                  <Text size="xs" c="dimmed">
                    {t("types.noStatusInGroup")}
                  </Text>
                )}
              </Stack>
            );
          })}
        </DragDropContext>
        {(setDefault.isError || rename.isError || reorder.isError) && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
            {(setDefault.error ?? rename.error ?? reorder.error)?.message}
          </Alert>
        )}
        {full && <Text size="sm">{t("errors.limitReached")}</Text>}
      </Stack>
      {editing && (
        <StatusDialog
          type={type}
          {...(editing.status && { status: editing.status })}
          group={editing.group}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <DeleteStatusDialog
          type={type}
          status={deleting}
          count={usage?.byStatus.find((s) => s.statusId === deleting.id)?.count ?? 0}
          onClose={() => setDeleting(null)}
        />
      )}
    </Card>
  );
}

/** A name that is edited in place and saved on Enter or blur. */
function InlineName({ value, onSave }: { value: string; onSave: (name: string) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState(value);
  const [editedFrom, setEditedFrom] = useState(value);
  if (editedFrom !== value) {
    setEditedFrom(value);
    setText(value);
  }
  const commit = () => {
    const next = normalizeStatusName(text);
    if (next && next !== value) onSave(next);
    else setText(value);
  };
  return (
    <TextInput
      variant="unstyled"
      size="sm"
      aria-label={t("types.statusName")}
      maxLength={MAX_STATUS_NAME_LENGTH}
      value={text}
      onChange={(e) => setText(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      style={{ flex: 1 }}
    />
  );
}

function StatusDialog({
  type,
  status,
  group: initialGroup,
  onClose,
}: {
  type: WorkItemType;
  status?: Status;
  group: StatusGroup;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const refresh = useRefresh();
  const [name, setName] = useState(status?.name ?? "");
  const [group, setGroup] = useState<StatusGroup>(initialGroup);
  const [color, setColor] = useState(status?.color ?? STATUS_GROUP_COLORS[initialGroup]);
  const [colorTouched, setColorTouched] = useState(!!status);

  const save = useMutation({
    mutationFn: async () => {
      const param = { workspaceId, typeId: type.id };
      const json = { name, group, color } as never;
      return status
        ? ok(
            await api.workspaces[":workspaceId"]["work-item-types"][":typeId"].statuses[
              ":statusId"
            ].$patch({ param: { ...param, statusId: status.id }, json }),
            t,
          )
        : ok(
            await api.workspaces[":workspaceId"]["work-item-types"][":typeId"].statuses.$post({
              param,
              json,
            }),
            t,
          );
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  return (
    <Modal
      opened
      onClose={onClose}
      title={<Text fw={600}>{status ? t("types.editStatus") : t("types.newStatus")}</Text>}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (normalizeStatusName(name)) save.mutate();
        }}
      >
        <Stack gap="md">
          <TextInput
            label={t("types.statusName")}
            required
            data-autofocus
            maxLength={MAX_STATUS_NAME_LENGTH}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <Select
            label={t("types.statusGroup")}
            allowDeselect={false}
            data={STATUS_GROUPS.map((g) => ({ value: g, label: t(`statusGroups.${g}`) }))}
            value={group}
            onChange={(value) => {
              if (!value) return;
              setGroup(value as StatusGroup);
              if (!colorTouched) setColor(STATUS_GROUP_COLORS[value as StatusGroup]);
            }}
          />
          <TypeColorInput
            label={t("types.color")}
            value={color}
            extra={["gray", "dark"]}
            onChange={(next) => {
              setColor(next);
              setColorTouched(true);
            }}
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
            <Button type="submit" loading={save.isPending} disabled={!normalizeStatusName(name)}>
              {t("common.save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

function DeleteStatusDialog({
  type,
  status,
  count,
  onClose,
}: {
  type: WorkItemType;
  status: Status;
  count: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const refresh = useRefresh();
  const suggested = suggestReplacementStatus(
    status,
    type.statuses.map((s, position) => ({ ...s, position })),
  );
  const [target, setTarget] = useState<string | null>(suggested);

  const remove = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"]["work-item-types"][":typeId"].statuses[
        ":statusId"
      ].$delete({
        param: { workspaceId, typeId: type.id, statusId: status.id },
        ...(count > 0 && target && { query: { targetStatusId: target } }),
      } as never);
      if (!res.ok) throw new Error(await errorMessage(res, t));
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  return (
    <ConfirmDialog
      opened
      title={t("types.deleteStatusTitle", { name: status.name })}
      confirmLabel={t("common.delete")}
      pending={remove.isPending}
      error={remove.isError ? remove.error.message : undefined}
      onClose={onClose}
      onConfirm={() => remove.mutate()}
    >
      {count > 0 ? (
        <>
          <Text size="sm">{t("types.deleteStatusMove", { count })}</Text>
          <Select
            label={t("types.targetStatus")}
            allowDeselect={false}
            data={type.statuses
              .filter((s) => s.id !== status.id)
              .map((s) => ({ value: s.id, label: `${s.name} (${t(`statusGroups.${s.group}`)})` }))}
            value={target}
            onChange={setTarget}
          />
        </>
      ) : (
        <Text size="sm">{t("types.deleteStatusEmpty")}</Text>
      )}
    </ConfirmDialog>
  );
}

// --- Attributes --------------------------------------------------------------------------------

type Pending =
  | { kind: "required"; attribute: Attribute; count: number }
  | { kind: "clear"; body: Record<string, unknown>; affected: Record<string, number> }
  | {
      kind: "mapping";
      body: Record<string, unknown>;
      uses: StepUse[];
      newScaleId: string;
    };

function AttributeSection({ type, usage }: { type: WorkItemType; usage: Usage | undefined }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const refresh = useRefresh();
  const { isOwner } = useAccess();
  const scales = useWeightScales();
  const [pending, setPending] = useState<Pending | null>(null);

  /** Sends a change; answers that need a decision open the matching dialog. */
  const patch = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      const result: Raw = await raw(
        await api.workspaces[":workspaceId"]["work-item-types"][":typeId"].$patch({
          param: { workspaceId, typeId: type.id },
          json: body as never,
        }),
      );
      if (result.status === 409 && result.body.error === "confirmation_required") {
        setPending({
          kind: "clear",
          body,
          affected: result.body.affected as Record<string, number>,
        });
        return;
      }
      if (result.body.error === "mapping_required") {
        setPending({
          kind: "mapping",
          body,
          uses: result.body.steps as StepUse[],
          newScaleId: body.weightScaleId as string,
        });
        return;
      }
      if (!result.ok)
        throw new Error(
          await errorMessage({ status: result.status, json: async () => result.body }, t),
        );
      setPending(null);
      await refresh();
    },
  });

  const rule = (attribute: Attribute) => type.attributes[attribute];
  const change = (attribute: Attribute, next: AttributeRule) => {
    if (next === rule(attribute)) return;
    const missing = usage?.attributes[attribute]?.missing ?? 0;
    if (next === "required" && missing > 0 && attribute !== "weight") {
      setPending({ kind: "required", attribute, count: missing });
      return;
    }
    patch.mutate({ attributes: { [attribute]: next } });
  };
  const newScale =
    pending?.kind === "mapping" ? scales.data?.find((s) => s.id === pending.newScaleId) : undefined;

  return (
    <Card withBorder padding="lg">
      <Stack gap="md">
        <Title order={3}>{t("types.attributes")}</Title>
        <Text size="sm" c="dimmed">
          {t("types.attributesHint")}
        </Text>
        <Select
          label={t("types.weightScale")}
          description={t("types.weightScaleHint")}
          clearable
          disabled={!isOwner}
          placeholder={t("types.noScale")}
          data={(scales.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
          value={type.weightScale?.id ?? null}
          onChange={(value) => patch.mutate({ weightScaleId: value })}
        />
        <Table.ScrollContainer minWidth={320}>
          <Table verticalSpacing="xs">
            <Table.Tbody>
              {ATTRIBUTES.map((attribute) => {
                const missing = usage?.attributes[attribute]?.missing ?? 0;
                const noScale = attribute === "weight" && !type.weightScale;
                return (
                  <Table.Tr key={attribute}>
                    <Table.Td>
                      <Text size="sm">{t(`attributes.${attribute}`)}</Text>
                      {rule(attribute) === "required" && missing > 0 && (
                        <Text size="xs" c="orange">
                          {t("types.missingCount", { count: missing })}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <SegmentedControl
                        size="xs"
                        disabled={!isOwner || noScale}
                        value={rule(attribute)}
                        onChange={(value) => change(attribute, value as AttributeRule)}
                        data={ATTRIBUTE_RULES.filter(
                          (r) => attribute !== "weight" || r !== "forbidden" || !!type.weightScale,
                        ).map((r) => ({ value: r, label: t(`types.rule.${r}`) }))}
                      />
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {patch.isError && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
            {patch.error.message}
          </Alert>
        )}
      </Stack>

      {pending?.kind === "required" && (
        <ConfirmDialog
          opened
          color="blue"
          title={t("types.requiredTitle", { attribute: t(`attributes.${pending.attribute}`) })}
          confirmLabel={t("types.makeRequired")}
          pending={patch.isPending}
          onClose={() => setPending(null)}
          onConfirm={() => {
            patch.mutate({ attributes: { [pending.attribute]: "required" } });
            setPending(null);
          }}
        >
          <Text size="sm">{t("types.requiredBody", { count: pending.count })}</Text>
        </ConfirmDialog>
      )}
      {pending?.kind === "clear" && (
        <ConfirmDialog
          opened
          title={t("types.clearTitle")}
          confirmLabel={t("types.clearConfirm")}
          pending={patch.isPending}
          error={patch.isError ? patch.error.message : undefined}
          onClose={() => setPending(null)}
          onConfirm={() => patch.mutate({ ...pending.body, confirmClear: true })}
        >
          <Text size="sm">{t("types.clearBody")}</Text>
          <Stack gap={2}>
            {Object.entries(pending.affected).map(([attribute, count]) => (
              <Text size="sm" key={attribute}>
                {t(`attributes.${attribute as Attribute}`)}: {t("types.itemCount", { count })}
              </Text>
            ))}
          </Stack>
        </ConfirmDialog>
      )}
      {pending?.kind === "mapping" && type.weightScale && newScale && (
        <MappingDialog
          opened
          title={t("scales.mappingTitle")}
          body={t("scales.mappingBodyType", { type: type.name })}
          uses={pending.uses}
          oldSteps={type.weightScale.steps}
          newSteps={newScale.steps}
          pending={patch.isPending}
          error={patch.isError ? patch.error.message : undefined}
          confirmLabel={t("scales.applyMapping")}
          onClose={() => setPending(null)}
          onConfirm={(stepMapping) => patch.mutate({ ...pending.body, stepMapping })}
        />
      )}
    </Card>
  );
}

// --- Areas -------------------------------------------------------------------------------------

function AreaSection({ type }: { type: WorkItemType }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const refresh = useRefresh();
  const { canWrite } = useAccess();
  const areas = useAreas();
  const types = useWorkItemTypes();
  const [removing, setRemoving] = useState<{ area: Area; counts: number } | null>(null);
  const [target, setTarget] = useState<string | null>(null);

  const patch = useMutation({
    mutationFn: async ({
      area,
      allowed,
      migrations,
    }: {
      area: Area;
      allowed: boolean;
      migrations?: Record<string, string>;
    }) => {
      const ids = area.allowedTypes.map((a) => a.typeId).filter((id) => id !== type.id);
      const result = await raw(
        await api.workspaces[":workspaceId"].areas[":areaId"].$patch({
          param: { workspaceId, areaId: area.id },
          json: {
            allowedTypeIds: allowed ? [...ids, type.id] : ids,
            ...(migrations && { typeMigrations: migrations }),
          } as never,
        }),
      );
      if (result.body.error === "migration_required") {
        const count = (result.body.types as { count: number }[]).reduce((n, x) => n + x.count, 0);
        setTarget(null);
        setRemoving({ area, counts: count });
        return;
      }
      if (!result.ok)
        throw new Error(
          await errorMessage({ status: result.status, json: async () => result.body }, t),
        );
      setRemoving(null);
      await refresh();
    },
  });

  const remaining = removing
    ? (types.data ?? []).filter(
        (x) => x.id !== type.id && removing.area.allowedTypes.some((a) => a.typeId === x.id),
      )
    : [];

  return (
    <Card withBorder padding="lg">
      <Stack gap="sm">
        <Title order={3}>{t("types.areas")}</Title>
        <Text size="sm" c="dimmed">
          {t("types.areasHint")}
        </Text>
        {areas.data?.map((area) => {
          const allowed = area.allowedTypes.some((a) => a.typeId === type.id);
          return (
            <Checkbox
              key={area.id}
              label={`${area.emoji ?? ""} ${area.name}`.trim()}
              checked={allowed}
              disabled={!canWrite || patch.isPending || (allowed && area.allowedTypes.length === 1)}
              onChange={(e) => patch.mutate({ area, allowed: e.currentTarget.checked })}
            />
          );
        })}
        {patch.isError && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
            {patch.error.message}
          </Alert>
        )}
      </Stack>
      {removing && (
        <ConfirmDialog
          opened
          color="blue"
          title={t("types.removeFromAreaTitle", { type: type.name, area: removing.area.name })}
          confirmLabel={t("types.removeFromArea")}
          pending={patch.isPending}
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            const to = target ?? remaining[0]?.id;
            if (to)
              patch.mutate({ area: removing.area, allowed: false, migrations: { [type.id]: to } });
          }}
        >
          <Text size="sm">{t("types.removeFromAreaBody", { count: removing.counts })}</Text>
          <Select
            label={t("types.targetType")}
            allowDeselect={false}
            data={remaining.map((x) => ({ value: x.id, label: x.name }))}
            value={target ?? remaining[0]?.id ?? null}
            onChange={setTarget}
          />
          <Text size="xs" c="dimmed">
            {t("types.convertHint")}
          </Text>
        </ConfirmDialog>
      )}
    </Card>
  );
}
