/** Dialogs for creating, editing, completing and deleting milestones. */
import {
  isClosedGroup,
  isDateOrderValid,
  isFinishedProjectStatus,
  MAX_DESCRIPTION_LENGTH,
  MAX_NAME_LENGTH,
  milestoneAccepts,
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
  Radio,
  Select,
  SimpleGrid,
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
import {
  type Area,
  invalidateStructure,
  ok,
  okEmpty,
  queryKeys,
  useWorkItemTypes,
} from "../structure/shared.tsx";
import { isAssignableMilestone, type Milestone, useMilestones } from "./shared.tsx";

/** Create (on `area`, fixed) or edit a milestone. */
export function MilestoneDialog({
  area,
  subAreaId,
  milestone,
  onClose,
  onSaved,
}: {
  area: Area;
  /** The sub-area preset when creating. */
  subAreaId?: string | undefined;
  milestone?: Milestone;
  onClose: () => void;
  onSaved?: (milestone: { id: string }) => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [name, setName] = useState(milestone?.name ?? "");
  const [place, setPlace] = useState<string>(subAreaId ?? "");
  const [description, setDescription] = useState(milestone?.description ?? "");
  const [status, setStatus] = useState<ProjectStatus>(milestone?.status ?? "backlog");
  const [startDate, setStartDate] = useState(milestone?.startDate ?? "");
  const [targetDate, setTargetDate] = useState(milestone?.targetDate ?? "");
  /** Saved as finished with open work items: what happens to them is asked next. */
  const [completing, setCompleting] = useState(false);

  const datesOk = isDateOrderValid(startDate || null, targetDate || null);
  const valid =
    normalizeName(name) !== null && datesOk && description.length <= MAX_DESCRIPTION_LENGTH;
  const open = milestone
    ? milestone.counts.backlog + milestone.counts.unstarted + milestone.counts.started
    : 0;

  const save = useMutation({
    mutationFn: async () => {
      const json = {
        name,
        description,
        status,
        startDate: startDate || null,
        targetDate: targetDate || null,
      };
      if (milestone) {
        return ok(
          await api.workspaces[":workspaceId"].milestones[":milestoneId"].$patch({
            param: { workspaceId, milestoneId: milestone.id },
            json,
          }),
          t,
        );
      }
      return ok(
        await api.workspaces[":workspaceId"].milestones.$post({
          param: { workspaceId },
          json: { ...json, areaId: area.id, subAreaId: place || null },
        }),
        t,
      );
    },
    onSuccess: async (saved) => {
      await invalidateStructure(queryClient, workspaceId);
      if (
        milestone &&
        open > 0 &&
        isFinishedProjectStatus(status) &&
        !isFinishedProjectStatus(milestone.status)
      ) {
        setCompleting(true);
        return;
      }
      onClose();
      onSaved?.(saved);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) save.mutate();
  };

  if (milestone && completing) return <OpenItemsDialog milestone={milestone} onClose={onClose} />;

  const subAreas = area.subAreas.filter((s) => !s.archivedAt);
  return (
    <Modal
      opened
      onClose={onClose}
      size="lg"
      title={<Text fw={600}>{milestone ? t("milestones.edit") : t("milestones.new")}</Text>}
    >
      <form onSubmit={submit}>
        <Stack gap="md">
          <TextInput
            label={t("milestones.name")}
            required
            data-autofocus
            maxLength={MAX_NAME_LENGTH}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          {!milestone && subAreas.length > 0 && (
            <Select
              label={t("workItems.subArea")}
              description={t("milestones.placeHint")}
              allowDeselect={false}
              data={[
                { value: "", label: t("milestones.wholeArea", { area: area.name }) },
                ...subAreas.map((s) => ({ value: s.id, label: s.name })),
              ]}
              value={place}
              onChange={(value) => setPlace(value ?? "")}
            />
          )}
          <SimpleGrid cols={{ base: 1, sm: 3 }}>
            <Select
              label={t("milestones.status")}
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
              label={t("milestones.startDate")}
              value={startDate}
              onChange={(e) => setStartDate(e.currentTarget.value)}
            />
            <TextInput
              type="date"
              label={t("milestones.targetDate")}
              value={targetDate}
              error={datesOk ? undefined : t("projects.invalidDates")}
              onChange={(e) => setTargetDate(e.currentTarget.value)}
            />
          </SimpleGrid>
          <MarkdownEditor
            references={{ workspaceId }}
            label={t("milestones.description")}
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
    </Modal>
  );
}

/** Keep the open work items (preselected), take them out, or move them elsewhere. */
function OpenItemsDialog({ milestone, onClose }: { milestone: Milestone; onClose: () => void }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const milestones = useMilestones();
  const types = useWorkItemTypes();
  const [action, setAction] = useState<"keep" | "remove" | "move">("keep");
  const [targetId, setTargetId] = useState<string | null>(null);
  const items = useQuery({
    queryKey: queryKeys.milestoneItems(workspaceId, milestone.id),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: { milestoneId: milestone.id },
        }),
        t,
      ),
  });
  const groups = new Map(
    (types.data ?? []).flatMap((type) => type.statuses.map((s) => [s.id, s.group])),
  );
  const open = (items.data ?? []).filter(
    (item) => !isClosedGroup(groups.get(item.statusId) ?? "backlog"),
  );
  // Only milestones that can take every one of them.
  const targets = (milestones.data ?? []).filter(
    (m) =>
      m.id !== milestone.id &&
      isAssignableMilestone(m) &&
      !isFinishedProjectStatus(m.status) &&
      open.every((item) => milestoneAccepts(m, item)),
  );

  const apply = useMutation({
    mutationFn: async () => {
      if (action === "keep") return;
      await okEmpty(
        await api.workspaces[":workspaceId"].milestones[":milestoneId"]["open-work-items"].$post({
          param: { workspaceId, milestoneId: milestone.id },
          json: action === "move" ? { action, targetId: targetId ?? "" } : { action },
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
    <Modal opened onClose={onClose} title={<Text fw={600}>{t("milestones.openTitle")}</Text>}>
      {items.isPending || milestones.isPending || types.isPending ? (
        <Loader size="sm" />
      ) : (
        <Stack gap="md">
          <Radio.Group
            label={t("milestones.openQuestion", { count: open.length })}
            value={action}
            onChange={(value) => setAction(value as typeof action)}
          >
            <Stack gap="xs" mt="xs">
              <Radio value="keep" label={t("milestones.openKeep")} />
              <Radio value="remove" label={t("milestones.openRemove")} />
              <Radio value="move" label={t("milestones.openMove")} disabled={!targets.length} />
            </Stack>
          </Radio.Group>
          {action === "move" && (
            <Select
              label={t("milestones.moveTo")}
              data={targets.map((m) => ({ value: m.id, label: m.name }))}
              value={targetId}
              onChange={setTargetId}
            />
          )}
          {apply.isError && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {apply.error.message}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button
              loading={apply.isPending}
              disabled={action === "move" && !targetId}
              onClick={() => apply.mutate()}
            >
              {t("milestones.apply")}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

export function DeleteMilestoneDialog({
  milestone,
  onClose,
  onDeleted,
}: {
  milestone: Milestone;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: async () =>
      okEmpty(
        await api.workspaces[":workspaceId"].milestones[":milestoneId"].$delete({
          param: { workspaceId, milestoneId: milestone.id },
        }),
        t,
      ),
    onSuccess: async () => {
      // First away from the page, which has nothing to show once the list is refetched.
      onDeleted();
      await invalidateStructure(queryClient, workspaceId);
    },
  });
  return (
    <Modal
      opened
      onClose={onClose}
      title={<Text fw={600}>{t("milestones.deleteTitle", { name: milestone.name })}</Text>}
    >
      <Stack gap="md">
        <Text size="sm">{t("milestones.deleteWarning", { count: milestone.workItemCount })}</Text>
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
            {t("projects.deleteConfirm")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
