/** "Manage → Labels": create, rename, recolor and delete the workspace's labels. */
import { MAX_LABEL_NAME_LENGTH, normalizeLabelName } from "@leeroy/core";
import {
  ActionIcon,
  Alert,
  Button,
  Card,
  Group,
  Modal,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconPencil, IconPlus, IconTrash } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ColorInput, LabelBadge } from "../structure/pickers.tsx";
import {
  invalidateStructure,
  type Label,
  ok,
  okEmpty,
  useAccess,
  useLabels,
} from "../structure/shared.tsx";

export function LabelsPage() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const { canWrite } = useAccess();
  const labels = useLabels();
  const [editing, setEditing] = useState<Label | "new" | null>(null);
  const [deleting, setDeleting] = useState<Label | null>(null);

  const remove = useMutation({
    mutationFn: async (label: Label) =>
      okEmpty(
        await api.workspaces[":workspaceId"].labels[":labelId"].$delete({
          param: { workspaceId, labelId: label.id },
        }),
        t,
      ),
    onSuccess: async () => {
      await invalidateStructure(queryClient, workspaceId);
      setDeleting(null);
    },
  });

  return (
    <Stack gap="lg">
      <Group justify="space-between">
        <Title order={2}>{t("labels.title")}</Title>
        {canWrite && (
          <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing("new")}>
            {t("labels.new")}
          </Button>
        )}
      </Group>
      {labels.data?.length === 0 && <Text c="dimmed">{t("labels.empty")}</Text>}
      {labels.data && labels.data.length > 0 && (
        <Card withBorder padding={0}>
          <Table verticalSpacing="sm">
            <Table.Tbody>
              {labels.data.map((label) => (
                <Table.Tr key={label.id}>
                  <Table.Td>
                    <LabelBadge label={label} />
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" c="dimmed" lineClamp={1}>
                      {label.description}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" c="dimmed">
                      {t("areas.workItemCount", { count: label.workItemCount })}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right">
                    {canWrite && (
                      <Group gap={4} justify="flex-end" wrap="nowrap">
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          aria-label={t("labels.edit")}
                          onClick={() => setEditing(label)}
                        >
                          <IconPencil size={16} />
                        </ActionIcon>
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={t("labels.delete")}
                          onClick={() => setDeleting(label)}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Group>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Card>
      )}

      {editing && (
        <LabelDialog
          label={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
      <Modal
        opened={deleting !== null}
        onClose={() => setDeleting(null)}
        title={<Text fw={600}>{t("labels.deleteTitle", { name: deleting?.name })}</Text>}
        onExitTransitionEnd={() => remove.reset()}
      >
        <Stack gap="md">
          <Text size="sm">{t("labels.deleteBody", { count: deleting?.workItemCount ?? 0 })}</Text>
          {remove.isError && (
            <Alert color="red" icon={<IconAlertTriangle size={16} />}>
              {remove.error.message}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDeleting(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              color="red"
              loading={remove.isPending}
              onClick={() => deleting && remove.mutate(deleting)}
            >
              {t("labels.delete")}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function LabelDialog({ label, onClose }: { label?: Label | undefined; onClose: () => void }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [name, setName] = useState(label?.name ?? "");
  const [color, setColor] = useState<string | null>(label?.color ?? null);
  const [description, setDescription] = useState(label?.description ?? "");
  const valid = normalizeLabelName(name) !== null;

  const save = useMutation({
    mutationFn: async () => {
      const json = { name, color: color as never, description };
      if (label) {
        return ok(
          await api.workspaces[":workspaceId"].labels[":labelId"].$patch({
            param: { workspaceId, labelId: label.id },
            json,
          }),
          t,
        );
      }
      return ok(
        await api.workspaces[":workspaceId"].labels.$post({ param: { workspaceId }, json }),
        t,
      );
    },
    onSuccess: async () => {
      await invalidateStructure(queryClient, workspaceId);
      onClose();
    },
  });

  return (
    <Modal
      opened
      onClose={onClose}
      title={<Text fw={600}>{label ? t("labels.edit") : t("labels.new")}</Text>}
    >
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
            maxLength={MAX_LABEL_NAME_LENGTH}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <ColorInput label={t("areas.color")} value={color} onChange={setColor} />
          <Textarea
            label={t("labels.description")}
            description={t("labels.descriptionHint")}
            autosize
            minRows={2}
            maxLength={255}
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
    </Modal>
  );
}
