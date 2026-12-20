/** "Manage → Types": the workspace's work item types in their order; owners create and reorder. */
import { DragDropContext, Draggable, Droppable, type DropResult } from "@hello-pangea/dnd";
import {
  MAX_TYPE_DESCRIPTION_LENGTH,
  MAX_TYPE_NAME_LENGTH,
  MAX_TYPES_PER_WORKSPACE,
  normalizeTypeName,
} from "@leeroy/core";
import {
  Alert,
  Anchor,
  Button,
  Group,
  Modal,
  Paper,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconGripVertical, IconPlus } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  invalidateConfig,
  ok,
  queryKeys,
  TypeIcon,
  useAccess,
  useWeightScales,
  useWorkItemTypes,
  type WorkItemType,
} from "../structure/shared.tsx";
import { IconPicker, TypeColorInput } from "./shared.tsx";

export function TypesPage() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const { isOwner } = useAccess();
  const types = useWorkItemTypes();
  const [creating, setCreating] = useState(false);

  const reorder = useMutation({
    mutationFn: async (ids: string[]) =>
      ok(
        await api.workspaces[":workspaceId"]["work-item-type-order"].$put({
          param: { workspaceId },
          json: { ids },
        }),
        t,
      ),
    onSettled: () => invalidateConfig(queryClient, workspaceId),
  });

  const onDragEnd = (result: DropResult) => {
    const { source, destination } = result;
    if (!destination || destination.index === source.index || !types.data) return;
    const next = [...types.data];
    const [moved] = next.splice(source.index, 1);
    if (!moved) return;
    next.splice(destination.index, 0, moved);
    // Shows the new order at once, then stores it.
    queryClient.setQueryData(queryKeys.types(workspaceId), next);
    reorder.mutate(next.map((x) => x.id));
  };

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={2}>{t("types.title")}</Title>
        {isOwner && (
          <Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)}>
            {t("types.new")}
          </Button>
        )}
      </Group>
      <Text size="sm" c="dimmed">
        {isOwner ? t("types.intro") : t("types.introReadOnly")}
      </Text>
      <DragDropContext onDragEnd={onDragEnd}>
        <Droppable droppableId="types">
          {(provided) => (
            <Stack gap="xs" ref={provided.innerRef} {...provided.droppableProps}>
              {types.data?.map((type, index) => (
                <Draggable
                  key={type.id}
                  draggableId={type.id}
                  index={index}
                  isDragDisabled={!isOwner}
                >
                  {(drag) => (
                    <Paper
                      withBorder
                      p="sm"
                      radius="md"
                      ref={drag.innerRef}
                      {...drag.draggableProps}
                    >
                      <Group wrap="nowrap" gap="sm">
                        {isOwner && (
                          <span
                            {...drag.dragHandleProps}
                            style={{ display: "flex", cursor: "grab" }}
                          >
                            <IconGripVertical size={16} />
                          </span>
                        )}
                        <TypeIcon type={type} size={20} />
                        <Anchor
                          renderRoot={(props) => (
                            <Link
                              to="/workspaces/$workspaceId/types/$typeId"
                              params={{ workspaceId, typeId: type.id }}
                              {...props}
                            />
                          )}
                          fw={600}
                          style={{ flex: 1, minWidth: 0 }}
                          truncate
                        >
                          {type.name}
                        </Anchor>
                        <Text size="sm" c="dimmed" visibleFrom="xs">
                          {t("types.statusCount", { count: type.statuses.length })}
                        </Text>
                        <Text size="sm" c="dimmed">
                          {t("types.itemCount", { count: type.workItemCount })}
                        </Text>
                      </Group>
                    </Paper>
                  )}
                </Draggable>
              ))}
              {provided.placeholder}
            </Stack>
          )}
        </Droppable>
      </DragDropContext>
      {isOwner && (
        <CreateTypeDialog
          opened={creating}
          count={types.data?.length ?? 0}
          types={types.data ?? []}
          onClose={() => setCreating(false)}
        />
      )}
    </Stack>
  );
}

function CreateTypeDialog({
  opened,
  count,
  types,
  onClose,
}: {
  opened: boolean;
  count: number;
  types: WorkItemType[];
  onClose: () => void;
}) {
  return (
    <TypeModal opened={opened} onClose={onClose}>
      <CreateTypeForm count={count} types={types} onClose={onClose} />
    </TypeModal>
  );
}

function TypeModal({
  opened,
  onClose,
  children,
}: {
  opened: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="lg"
      keepMounted={false}
      title={<Text fw={600}>{t("types.new")}</Text>}
    >
      {children}
    </Modal>
  );
}

function CreateTypeForm({
  count,
  types,
  onClose,
}: {
  count: number;
  types: WorkItemType[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const scales = useWeightScales();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("IconCircleCheck");
  const [color, setColor] = useState("blue");
  const [description, setDescription] = useState("");
  const [copyFrom, setCopyFrom] = useState("standard");
  const [scaleId, setScaleId] = useState<string | null>(null);
  const limitReached = count >= MAX_TYPES_PER_WORKSPACE;

  const save = useMutation({
    mutationFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-item-types"].$post({
          param: { workspaceId },
          json: {
            name,
            icon,
            color,
            description,
            copyStatusesFrom: copyFrom,
            weightScaleId: scaleId,
          } as never,
        }),
        t,
      ) as Promise<{ id: string }>,
    onSuccess: async (created) => {
      await invalidateConfig(queryClient, workspaceId);
      onClose();
      await navigate({
        to: "/workspaces/$workspaceId/types/$typeId",
        params: { workspaceId, typeId: created.id },
      });
    },
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (normalizeTypeName(name) && !limitReached) save.mutate();
      }}
    >
      <Stack gap="md">
        <TextInput
          label={t("types.name")}
          required
          data-autofocus
          maxLength={MAX_TYPE_NAME_LENGTH}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <IconPicker label={t("types.icon")} value={icon} onChange={setIcon} color={color} />
        <TypeColorInput label={t("types.color")} value={color} onChange={setColor} />
        <Textarea
          label={t("types.description")}
          description={t("types.descriptionHint")}
          autosize
          minRows={2}
          maxLength={MAX_TYPE_DESCRIPTION_LENGTH}
          value={description}
          onChange={(e) => setDescription(e.currentTarget.value)}
        />
        <Select
          label={t("types.copyStatuses")}
          description={t("types.copyStatusesHint")}
          allowDeselect={false}
          data={[
            { value: "standard", label: t("types.standardStatuses") },
            ...types.map((x) => ({ value: x.id, label: x.name })),
          ]}
          value={copyFrom}
          onChange={(value) => value && setCopyFrom(value)}
        />
        <Select
          label={t("types.weightScale")}
          clearable
          placeholder={t("types.noScale")}
          data={(scales.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
          value={scaleId}
          onChange={setScaleId}
        />
        {limitReached && (
          <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
            {t("errors.limitReached")}
          </Alert>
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
            disabled={!normalizeTypeName(name) || limitReached}
          >
            {t("common.save")}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
