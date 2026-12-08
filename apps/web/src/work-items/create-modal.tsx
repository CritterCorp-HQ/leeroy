/** The create dialog with all fields ("C" on an area page). */
import {
  isDateOrderValid,
  MAX_WORK_ITEM_DESCRIPTION_LENGTH,
  normalizeTitle,
  PRIORITIES,
  type Priority,
} from "@leeroy/core";
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconAlertTriangle } from "@tabler/icons-react";
import { type KeyboardEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useProjects } from "../projects/shared.tsx";
import { MarkdownEditor } from "../structure/markdown.tsx";
import { LabelPicker } from "../structure/pickers.tsx";
import { type Area, useAreas, useMembers, useWorkItemTypes } from "../structure/shared.tsx";
import { useCreateWorkItem } from "./mutations.ts";
import { WorkItemSearch } from "./relations.tsx";

export interface ParentRef {
  id: string;
  identifier: string;
  title: string;
}

/**
 * On an area page the area is preset; on a project page the project is, and the area is chosen in
 * the dialog.
 */
export function CreateWorkItemModal({
  area,
  subAreaId,
  projectId,
  parent,
  opened,
  onClose,
}: {
  area?: Area | undefined;
  /** Preset on a sub-area page. */
  subAreaId?: string | undefined;
  /** Preset on a project page. */
  projectId?: string | undefined;
  /** Preset when creating a sub-work item. */
  parent?: ParentRef | undefined;
  opened: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const projects = useProjects();
  const project = projects.data?.find((p) => p.id === projectId);
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="lg"
      keepMounted={false}
      title={
        <Text fw={600}>
          {area
            ? t("workItems.createTitle", { area: area.name })
            : project
              ? t("workItems.createTitleProject", { project: project.name })
              : t("workItems.new")}
        </Text>
      }
    >
      <CreateForm
        area={area}
        subAreaId={subAreaId}
        projectId={projectId}
        parent={parent}
        onClose={onClose}
      />
    </Modal>
  );
}

function CreateForm({
  area: presetArea,
  subAreaId: presetSubArea,
  projectId: presetProject,
  parent: presetParent,
  onClose,
}: {
  area: Area | undefined;
  subAreaId: string | undefined;
  projectId: string | undefined;
  parent: ParentRef | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const areas = useAreas();
  const projects = useProjects();
  const [areaId, setAreaId] = useState<string | null>(null);
  const area = presetArea ?? areas.data?.find((a) => a.id === areaId);
  const [projectId, setProjectId] = useState<string | null>(presetProject ?? null);
  const types = useWorkItemTypes();
  const members = useMembers();
  const create = useCreateWorkItem();

  const typeList = types.data ?? [];
  const [typeId, setTypeId] = useState<string | null>(null);
  const type = typeList.find((x) => x.id === typeId) ?? typeList[0];
  const [statusId, setStatusId] = useState<string | null>(null);
  const status =
    type?.statuses.find((s) => s.id === statusId) ?? type?.statuses.find((s) => s.isDefault);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [subAreaId, setSubAreaId] = useState<string | null>(presetSubArea ?? null);
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [priority, setPriority] = useState<Priority>("none");
  const [weightStepId, setWeightStepId] = useState<string | null>(null);
  const [startDate, setStartDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [createMore, setCreateMore] = useState(false);
  const [parent, setParent] = useState<ParentRef | null>(presetParent ?? null);
  const [pickingParent, setPickingParent] = useState(false);

  const datesOk = isDateOrderValid(startDate || null, dueDate || null);
  const valid = normalizeTitle(title) !== null && datesOk && !!type && !!status && !!area;

  const submit = () => {
    if (!valid || !type || !status || !area) return;
    create.mutate(
      {
        areaId: area.id,
        projectId,
        title,
        description,
        typeId: type.id,
        statusId: status.id,
        subAreaId,
        assigneeId,
        priority,
        weightStepId: type.weightScale ? weightStepId : null,
        startDate: startDate || null,
        dueDate: dueDate || null,
        labelIds,
        parentId: parent?.id ?? null,
      },
      {
        onSuccess: (item) => {
          if (createMore) {
            notifications.show({
              color: "teal",
              message: t("workItems.created", { identifier: item.identifier }),
            });
            setTitle("");
            setDescription("");
          } else {
            onClose();
          }
        },
      },
    );
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl/Cmd+Enter saves from any field
    <div onKeyDown={onKeyDown}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Stack gap="md">
          <TextInput
            label={t("workItems.title")}
            required
            data-autofocus
            maxLength={255}
            value={title}
            onChange={(e) => setTitle(e.currentTarget.value)}
          />
          <MarkdownEditor
            label={t("workItems.description")}
            value={description}
            onChange={setDescription}
            maxLength={MAX_WORK_ITEM_DESCRIPTION_LENGTH}
            minRows={4}
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            {!presetArea && (
              <Select
                label={t("workItems.area")}
                placeholder={t("workItems.chooseArea")}
                required
                allowDeselect={false}
                data={(areas.data ?? []).map((a) => ({
                  value: a.id,
                  label: `${a.emoji ?? ""} ${a.name}`.trim(),
                }))}
                value={areaId}
                onChange={(value) => {
                  setAreaId(value);
                  setSubAreaId(null);
                }}
              />
            )}
            <Select
              label={t("workItems.project")}
              clearable
              data={(projects.data ?? []).map((p) => ({ value: p.id, label: p.name }))}
              value={projectId}
              onChange={setProjectId}
            />
            <Select
              label={t("workItems.type")}
              allowDeselect={false}
              data={typeList.map((x) => ({ value: x.id, label: x.name }))}
              value={type?.id ?? null}
              onChange={(value) => {
                setTypeId(value);
                setStatusId(null);
                setWeightStepId(null);
              }}
            />
            <Select
              label={t("workItems.status")}
              allowDeselect={false}
              data={(type?.statuses ?? []).map((s) => ({ value: s.id, label: s.name }))}
              value={status?.id ?? null}
              onChange={setStatusId}
            />
            <Select
              label={t("workItems.subArea")}
              clearable
              data={(area?.subAreas ?? [])
                .filter((s) => !s.archivedAt)
                .map((s) => ({ value: s.id, label: s.name }))}
              value={subAreaId}
              onChange={setSubAreaId}
            />
            <Select
              label={t("workItems.assignee")}
              clearable
              data={(members.data ?? [])
                .filter((m) => m.role !== "viewer")
                .map((m) => ({ value: m.userId, label: m.name }))}
              value={assigneeId}
              onChange={setAssigneeId}
            />
            <Select
              label={t("workItems.priority")}
              allowDeselect={false}
              data={PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }))}
              value={priority}
              onChange={(value) => value && setPriority(value as Priority)}
            />
            {type?.weightScale && (
              <Select
                label={t("workItems.weight")}
                clearable
                data={type.weightScale.steps.map((s) => ({ value: s.id, label: s.label }))}
                value={weightStepId}
                onChange={setWeightStepId}
              />
            )}
            <TextInput
              type="date"
              label={t("workItems.startDate")}
              value={startDate}
              onChange={(e) => setStartDate(e.currentTarget.value)}
            />
            <TextInput
              type="date"
              label={t("workItems.dueDate")}
              value={dueDate}
              error={datesOk ? undefined : t("errors.invalidDates")}
              onChange={(e) => setDueDate(e.currentTarget.value)}
            />
          </SimpleGrid>
          <div>
            <Text size="sm" fw={500} mb={4}>
              {t("relations.parent")}
            </Text>
            <Group gap="xs">
              <Button size="compact-sm" variant="default" onClick={() => setPickingParent(true)}>
                {parent ? `${parent.identifier} ${parent.title}` : t("relations.setParent")}
              </Button>
              {parent && (
                <Button size="compact-sm" variant="subtle" onClick={() => setParent(null)}>
                  {t("relations.removeParent")}
                </Button>
              )}
            </Group>
            <WorkItemSearch
              opened={pickingParent}
              onClose={() => setPickingParent(false)}
              title={t("relations.parentTitle")}
              onPick={(picked) => {
                setParent({ id: picked.id, identifier: picked.identifier, title: picked.title });
                setPickingParent(false);
              }}
            />
          </div>
          <div>
            <Text size="sm" fw={500} mb={4}>
              {t("workItems.labels")}
            </Text>
            <LabelPicker value={labelIds} onChange={setLabelIds} />
          </div>
          {create.isError && (
            <Alert color="red" icon={<IconAlertTriangle size={16} />}>
              {create.error.message}
            </Alert>
          )}
          <Group justify="space-between">
            <Checkbox
              label={t("workItems.createMore")}
              checked={createMore}
              onChange={(e) => setCreateMore(e.currentTarget.checked)}
            />
            <Group>
              <Button variant="default" onClick={onClose}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" loading={create.isPending} disabled={!valid}>
                {t("workItems.create")}
              </Button>
            </Group>
          </Group>
          <Text size="xs" c="dimmed">
            {t("workItems.submitHint")}
          </Text>
        </Stack>
      </form>
    </div>
  );
}
