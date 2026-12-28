/** The create dialog with all fields ("C" on an area page). */
import {
  type Attribute,
  isDateOrderValid,
  MAX_WORK_ITEM_DESCRIPTION_LENGTH,
  milestoneAccepts,
  missingRequired,
  normalizeTitle,
  PRIORITIES,
  type Priority,
} from "@leeroy/core";
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Input,
  Modal,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { type KeyboardEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { MarkdownEditor } from "../editor/markdown-editor.tsx";
import { isAssignableMilestone, useMilestones } from "../milestones/shared.tsx";
import { notify } from "../notify.tsx";
import { useProjects } from "../projects/shared.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { LabelPicker } from "../structure/pickers.tsx";
import {
  type Area,
  allowedTypesOf,
  effectiveScale,
  useAreas,
  useMembers,
  useWeightScales,
  useWorkItemTypes,
} from "../structure/shared.tsx";
import { useCreateWorkItem } from "./mutations.ts";
import { WorkItemSearch } from "./relations.tsx";

/** What the dialog starts with, e.g. from the quick create input. */
export interface InitialValues {
  title?: string;
  typeId?: string;
  statusId?: string;
  areaId?: string;
  subAreaId?: string;
  projectId?: string;
  milestoneId?: string;
  assigneeId?: string;
  priority?: Priority;
  labelIds?: string[];
  dueDate?: string;
}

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
  milestoneId,
  parent,
  initial,
  opened,
  onClose,
}: {
  area?: Area | undefined;
  initial?: InitialValues | undefined;
  /** Preset on a sub-area page. */
  subAreaId?: string | undefined;
  /** Preset on a project page. */
  projectId?: string | undefined;
  /** Preset on a milestone page. */
  milestoneId?: string | undefined;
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
        milestoneId={milestoneId}
        parent={parent}
        initial={initial}
        onClose={onClose}
      />
    </Modal>
  );
}

function CreateForm({
  area: presetArea,
  subAreaId: presetSubArea,
  projectId: presetProject,
  milestoneId: presetMilestone,
  parent: presetParent,
  initial,
  onClose,
}: {
  initial: InitialValues | undefined;
  area: Area | undefined;
  subAreaId: string | undefined;
  projectId: string | undefined;
  milestoneId: string | undefined;
  parent: ParentRef | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const areas = useAreas();
  const projects = useProjects();
  const [areaId, setAreaId] = useState<string | null>(initial?.areaId ?? null);
  const area = presetArea ?? areas.data?.find((a) => a.id === areaId);
  const [projectId, setProjectId] = useState<string | null>(
    initial?.projectId ?? presetProject ?? null,
  );
  const milestones = useMilestones();
  const [milestoneId, setMilestoneId] = useState<string | null>(
    initial?.milestoneId ?? presetMilestone ?? null,
  );
  const types = useWorkItemTypes();
  const scales = useWeightScales();
  const members = useMembers();
  const create = useCreateWorkItem();

  // Only the types the area allows; its default type comes first unless one was chosen.
  const typeList = area ? allowedTypesOf(area, types.data) : (types.data ?? []);
  const [typeId, setTypeId] = useState<string | null>(initial?.typeId ?? null);
  const type =
    typeList.find((x) => x.id === typeId) ??
    typeList.find((x) => x.id === area?.defaultTypeId) ??
    typeList[0];
  const [statusId, setStatusId] = useState<string | null>(initial?.statusId ?? null);
  const status =
    type?.statuses.find((s) => s.id === statusId) ?? type?.statuses.find((s) => s.isDefault);
  const scale = effectiveScale(area, type, scales.data);
  const rules = type?.attributes;
  const shows = (attribute: Attribute) => rules?.[attribute] !== "forbidden";
  const isRequired = (attribute: Attribute) => rules?.[attribute] === "required";

  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState("");
  const [subAreaId, setSubAreaId] = useState<string | null>(
    initial?.subAreaId ?? presetSubArea ?? null,
  );
  const [assigneeId, setAssigneeId] = useState<string | null>(initial?.assigneeId ?? null);
  const [priority, setPriority] = useState<Priority>(initial?.priority ?? "none");
  const [weightStepId, setWeightStepId] = useState<string | null>(null);
  const [startDate, setStartDate] = useState("");
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? "");
  const [labelIds, setLabelIds] = useState<string[]>(initial?.labelIds ?? []);
  const [createMore, setCreateMore] = useState(false);
  const [parent, setParent] = useState<ParentRef | null>(presetParent ?? null);
  const [pickingParent, setPickingParent] = useState(false);

  // Only those that take a work item at the chosen place; a choice that no longer fits is dropped.
  const fitting = (milestones.data ?? []).filter(
    (m) => area && isAssignableMilestone(m) && milestoneAccepts(m, { areaId: area.id, subAreaId }),
  );
  const milestone = fitting.find((m) => m.id === milestoneId);

  const datesOk = isDateOrderValid(startDate || null, dueDate || null);
  // Required attributes without a value are marked; the dialog opened from quick create shows them at once.
  const missing = rules
    ? missingRequired(rules, {
        description,
        assigneeId,
        startDate: startDate || null,
        dueDate: dueDate || null,
        priority,
        labelIds,
        weightStepId,
      })
    : [];
  const mark = (attribute: Attribute) =>
    missing.includes(attribute) ? t("workItems.requiredMissing") : undefined;
  const valid =
    normalizeTitle(title) !== null &&
    description.length <= MAX_WORK_ITEM_DESCRIPTION_LENGTH &&
    datesOk &&
    !!type &&
    !!status &&
    !!area &&
    missing.length === 0;

  const submit = () => {
    if (!valid || !type || !status || !area) return;
    create.mutate(
      {
        areaId: area.id,
        projectId,
        milestoneId: milestone?.id ?? null,
        title,
        ...(shows("description") && { description }),
        typeId: type.id,
        statusId: status.id,
        subAreaId,
        assigneeId: shows("assignee") ? assigneeId : null,
        ...(shows("priority") && { priority }),
        weightStepId: scale && shows("weight") ? weightStepId : null,
        startDate: shows("startDate") ? startDate || null : null,
        dueDate: shows("dueDate") ? dueDate || null : null,
        ...(shows("labels") && { labelIds }),
        parentId: parent?.id ?? null,
      },
      {
        onSuccess: (item) => {
          if (createMore) {
            notify({
              color: "success",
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
          {shows("description") && (
            <MarkdownEditor
              references={{ workspaceId }}
              onSubmit={submit}
              label={t("workItems.description")}
              value={description}
              onChange={setDescription}
              maxLength={MAX_WORK_ITEM_DESCRIPTION_LENGTH}
              minRows={4}
              required={isRequired("description")}
              error={mark("description")}
            />
          )}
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
              label={t("workItems.milestone")}
              clearable
              data={fitting.map((m) => ({ value: m.id, label: m.name }))}
              value={milestone?.id ?? null}
              onChange={setMilestoneId}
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
            {shows("assignee") && (
              <Select
                label={t("workItems.assignee")}
                clearable
                required={isRequired("assignee")}
                error={mark("assignee")}
                data={(members.data ?? [])
                  .filter((m) => m.role !== "viewer")
                  .map((m) => ({ value: m.userId, label: m.name }))}
                value={assigneeId}
                onChange={setAssigneeId}
              />
            )}
            {shows("priority") && (
              <Select
                label={t("workItems.priority")}
                allowDeselect={false}
                required={isRequired("priority")}
                error={mark("priority")}
                data={PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }))}
                value={priority}
                onChange={(value) => value && setPriority(value as Priority)}
              />
            )}
            {scale && shows("weight") && (
              <Select
                label={t("workItems.weight")}
                clearable
                required={isRequired("weight")}
                error={mark("weight")}
                data={scale.steps.map((s) => ({ value: s.id, label: s.label }))}
                value={weightStepId}
                onChange={setWeightStepId}
              />
            )}
            {shows("startDate") && (
              <TextInput
                type="date"
                label={t("workItems.startDate")}
                required={isRequired("startDate")}
                error={mark("startDate")}
                value={startDate}
                onChange={(e) => setStartDate(e.currentTarget.value)}
              />
            )}
            {shows("dueDate") && (
              <TextInput
                type="date"
                label={t("workItems.dueDate")}
                required={isRequired("dueDate")}
                value={dueDate}
                error={datesOk ? mark("dueDate") : t("errors.invalidDates")}
                onChange={(e) => setDueDate(e.currentTarget.value)}
              />
            )}
          </SimpleGrid>
          <div>
            <Text size="sm" fw={500} mb={4}>
              {t("relations.parent")}
            </Text>
            <Group gap="xs">
              <Input
                component="button"
                type="button"
                w="100%"
                styles={{
                  input: {
                    textAlign: "left",
                    height: "auto",
                    whiteSpace: "normal",
                    overflowWrap: "anywhere",
                  },
                }}
                onClick={() => setPickingParent(true)}
              >
                {parent ? `${parent.identifier} ${parent.title}` : t("relations.setParent")}
              </Input>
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
          {shows("labels") && (
            <div>
              <Text size="sm" fw={500} mb={4}>
                {t("workItems.labels")}
                {isRequired("labels") && " *"}
              </Text>
              <LabelPicker value={labelIds} onChange={setLabelIds} />
              {mark("labels") && (
                <Text size="xs" mt={4}>
                  {mark("labels")}
                </Text>
              )}
            </div>
          )}
          {create.isError && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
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
