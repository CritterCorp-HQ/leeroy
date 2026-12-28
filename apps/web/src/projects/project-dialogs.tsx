/** Dialogs for creating, editing and deleting projects. */
import {
  isProjectDateOrderValid,
  MAX_DESCRIPTION_LENGTH,
  MAX_NAME_LENGTH,
  normalizeName,
  PROJECT_STATUSES,
  type ProjectStatus,
} from "@leeroy/core";
import {
  Alert,
  Button,
  Group,
  Loader,
  Modal,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { MarkdownEditor } from "../editor/markdown-editor.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ColorInput, EmojiInput } from "../structure/pickers.tsx";
import { invalidateStructure, ok, okEmpty } from "../structure/shared.tsx";
import { type Project, useProject } from "./shared.tsx";

/** Create (no `project`) or edit a project. */
export function ProjectDialog({
  project,
  opened,
  onClose,
  onSaved,
}: {
  project?: Project;
  opened: boolean;
  onClose: () => void;
  onSaved?: (project: { id: string }) => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="lg"
      keepMounted={false}
      title={<Text fw={600}>{project ? t("projects.edit") : t("projects.new")}</Text>}
    >
      <ProjectForm {...(project && { project })} onClose={onClose} onSaved={onSaved} />
    </Modal>
  );
}

function ProjectForm({
  project,
  onClose,
  onSaved,
}: {
  project?: Project;
  onClose: () => void;
  onSaved: ((project: { id: string }) => void) | undefined;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [emoji, setEmoji] = useState<string | null>(project?.emoji ?? null);
  const [color, setColor] = useState<string | null>(project?.color ?? null);
  const [status, setStatus] = useState<ProjectStatus>(project?.status ?? "backlog");
  const [startDate, setStartDate] = useState(project?.startDate ?? "");
  const [targetDate, setTargetDate] = useState(project?.targetDate ?? "");

  const datesOk = isProjectDateOrderValid(startDate || null, targetDate || null);
  const valid =
    normalizeName(name) !== null && datesOk && description.length <= MAX_DESCRIPTION_LENGTH;

  const save = useMutation({
    mutationFn: async () => {
      const json = {
        name,
        description,
        emoji,
        color: color as never,
        status,
        startDate: startDate || null,
        targetDate: targetDate || null,
      };
      if (project) {
        return ok(
          await api.workspaces[":workspaceId"].projects[":projectId"].$patch({
            param: { workspaceId, projectId: project.id },
            json,
          }),
          t,
        );
      }
      return ok(
        await api.workspaces[":workspaceId"].projects.$post({ param: { workspaceId }, json }),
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
    if (valid) save.mutate();
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="md">
        <TextInput
          label={t("projects.name")}
          required
          data-autofocus
          maxLength={MAX_NAME_LENGTH}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <Group align="flex-start" gap="xl">
          <EmojiInput label={t("projects.emoji")} value={emoji} onChange={setEmoji} />
          <ColorInput label={t("projects.color")} value={color} onChange={setColor} />
        </Group>
        <SimpleGrid cols={{ base: 1, sm: 3 }}>
          <Select
            label={t("projects.status")}
            allowDeselect={false}
            data={PROJECT_STATUSES.map((value) => ({
              value,
              label: t(`projectStatus.${value}`),
            }))}
            value={status}
            onChange={(value) => value && setStatus(value as ProjectStatus)}
          />
          <TextInput
            type="date"
            label={t("projects.startDate")}
            value={startDate}
            onChange={(e) => setStartDate(e.currentTarget.value)}
          />
          <TextInput
            type="date"
            label={t("projects.targetDate")}
            value={targetDate}
            error={datesOk ? undefined : t("projects.invalidDates")}
            onChange={(e) => setTargetDate(e.currentTarget.value)}
          />
        </SimpleGrid>
        <MarkdownEditor
          references={{ workspaceId }}
          label={t("projects.description")}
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

/** Simple confirmation that names how many work items lose their project. */
export function DeleteProjectDialog({
  project,
  onClose,
  onDeleted,
}: {
  project: Project | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={project !== null}
      onClose={onClose}
      title={<Text fw={600}>{t("projects.deleteTitle", { name: project?.name ?? "" })}</Text>}
    >
      {project && <DeleteForm project={project} onClose={onClose} onDeleted={onDeleted} />}
    </Modal>
  );
}

function DeleteForm({
  project,
  onClose,
  onDeleted,
}: {
  project: Project;
  onClose: () => void;
  onDeleted: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const detail = useProject(project.id);
  const remove = useMutation({
    mutationFn: async () =>
      okEmpty(
        await api.workspaces[":workspaceId"].projects[":projectId"].$delete({
          param: { workspaceId, projectId: project.id },
        }),
        t,
      ),
    onSuccess: async () => {
      await invalidateStructure(queryClient, workspaceId);
      onClose();
      onDeleted?.();
    },
  });
  return (
    <Stack gap="md">
      {detail.isPending ? (
        <Loader size="sm" />
      ) : (
        <Text size="sm">
          {t("projects.deleteWarning", { count: detail.data?.workItemCount ?? 0 })}
        </Text>
      )}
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
          loading={remove.isPending}
          disabled={detail.isPending}
          onClick={() => remove.mutate()}
        >
          {t("projects.deleteConfirm")}
        </Button>
      </Group>
    </Stack>
  );
}
