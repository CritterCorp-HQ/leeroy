/** One work item: title and description on the left, properties on the right. */
import {
  type Attribute,
  isDateOrderValid,
  MAX_TITLE_LENGTH,
  MAX_WORK_ITEM_DESCRIPTION_LENGTH,
  milestoneAccepts,
  missingRequired,
  normalizeTitle,
  type Priority,
} from "@leeroy/core";
import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Grid,
  Group,
  Loader,
  Menu,
  Modal,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconArchive,
  IconArchiveOff,
  IconCopy,
  IconDots,
  IconLink,
  IconTrash,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { MarkdownEditor } from "../editor/markdown-editor.tsx";
import { useFormat } from "../i18n/format.ts";
import { isAssignableMilestone, MilestoneLink, useMilestones } from "../milestones/shared.tsx";
import { notify } from "../notify.tsx";
import { ProjectIcon, useProjects } from "../projects/shared.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { MarkdownText } from "../structure/markdown.tsx";
import { LabelPicker } from "../structure/pickers.tsx";
import {
  type Area,
  AreaTitle,
  allowedTypesOf,
  effectiveScale,
  ok,
  queryKeys,
  StatusIcon,
  TypeIcon,
  useAccess,
  useAreas,
  useMembers,
  useWeightScales,
  useWorkItemTypes,
  type WorkItemDetail,
} from "../structure/shared.tsx";
import { ConfirmDialog } from "../types/shared.tsx";
import { ActivitySection } from "./activity.tsx";
import { ConversionDialog, type Target, useConversionPlan } from "./conversion.tsx";
import { CreateWorkItemModal } from "./create-modal.tsx";
import { useFieldDraft } from "./field-draft.ts";
import { AssigneeMenu, PriorityMenu } from "./inline.tsx";
import { useArchiveWorkItem, useDeleteWorkItem, useUpdateWorkItem } from "./mutations.ts";
import {
  BlockedNotice,
  ChildrenSection,
  ParentPath,
  ParentProperty,
  RelationsSection,
} from "./relations.tsx";

export function WorkItemDetailView({
  workItemId,
  onDeleted,
}: {
  workItemId: string;
  onDeleted: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const item = useQuery({
    queryKey: queryKeys.item(workspaceId, workItemId),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"][":workItemId"].$get({
          param: { workspaceId, workItemId },
        }),
        t,
      ) as Promise<WorkItemDetail>,
  });
  if (item.isPending) {
    return (
      <Group justify="center" p="xl">
        <Loader size="sm" />
      </Group>
    );
  }
  if (item.isLoadingError)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
        {t("workItems.notFound")}
      </Alert>
    );
  return <Loaded key={workItemId} item={item.data} onDeleted={onDeleted} />;
}

function Loaded({ item, onDeleted }: { item: WorkItemDetail; onDeleted: () => void }) {
  const { t } = useTranslation();
  const { date, calendarDate, dateTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const { canWrite } = useAccess();
  const types = useWorkItemTypes();
  const members = useMembers();
  const areas = useAreas();
  const archivedAreas = useAreas(true);
  const projects = useProjects();
  const archivedProjects = useProjects(true);
  const milestones = useMilestones();
  const [leaving, setLeaving] = useState<{ subAreaId: string | null; name: string } | null>(null);
  const update = useUpdateWorkItem();
  const remove = useDeleteWorkItem();
  const archive = useArchiveWorkItem();
  const scales = useWeightScales();
  const plan = useConversionPlan(item);
  const [converting, setConverting] = useState<Target | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [creatingChild, setCreatingChild] = useState(false);

  // An archived work item is read-only like one of an archived area, but can still be deleted.
  const locked = !canWrite || item.areaArchived;
  const archived = item.archivedAt !== null;
  const readOnly = locked || archived;
  const patch = (fields: Record<string, unknown>) => update.mutate({ id: item.id, patch: fields });

  // Title and description are edited locally and saved on blur or "Save".
  const [title, setTitle] = useFieldDraft(item.title);
  const [description, setDescription] = useFieldDraft(item.description);
  const normalizedTitle = normalizeTitle(title);
  const titleValid = normalizedTitle !== null;
  const saveTitle = () => {
    if (readOnly) return;
    if (normalizedTitle === null || normalizedTitle === item.title) {
      setTitle(null);
    } else {
      setTitle(normalizedTitle);
      patch({ title: normalizedTitle });
    }
  };
  const saveDescription = () => {
    // Too long stays a draft in the field, with the error shown there.
    if (description.length > MAX_WORK_ITEM_DESCRIPTION_LENGTH) return;
    if (!readOnly && description !== item.description) patch({ description });
  };

  const [startDate, setStartDate] = useFieldDraft(item.startDate ?? "");
  const [dueDate, setDueDate] = useFieldDraft(item.dueDate ?? "");
  const datesOk = isDateOrderValid(startDate || null, dueDate || null);
  const saveDate = (field: "startDate" | "dueDate", value: string) => {
    if (!datesOk || value === (item[field] ?? "")) return;
    patch({ [field]: value || null });
  };

  const type = types.data?.find((x) => x.id === item.typeId);
  const status = type?.statuses.find((x) => x.id === item.statusId);
  const allProjects = [...(projects.data ?? []), ...(archivedProjects.data ?? [])];
  const project = allProjects.find((x) => x.id === item.projectId);
  const milestone = milestones.data?.find((m) => m.id === item.milestoneId);
  /** A sub-area outside the milestone's scope takes it away: announced first. */
  const moveToSubArea = (subAreaId: string | null) => {
    if (milestone && !milestoneAccepts(milestone, { areaId: item.areaId, subAreaId }))
      setLeaving({ subAreaId, name: milestone.name });
    else patch({ subAreaId });
  };
  const allAreas: Area[] = [...(areas.data ?? []), ...(archivedAreas.data ?? [])];
  const area = allAreas.find((a) => a.id === item.areaId);
  const scale = effectiveScale(area, type, scales.data);
  // The type's rules: forbidden fields are hidden, required ones without a value are flagged.
  const rules = type?.attributes;
  const shows = (attribute: Attribute) => rules?.[attribute] !== "forbidden";
  const missing = rules
    ? missingRequired(rules, {
        description: item.description,
        assigneeId: item.assigneeId,
        startDate: item.startDate,
        dueDate: item.dueDate,
        priority: item.priority as Priority,
        labelIds: item.labelIds,
        weightStepId: item.weightStepId,
      })
    : [];
  const flag = (attribute: Attribute) =>
    missing.includes(attribute) ? (
      <Text size="xs" mt={2}>
        {t("workItems.requiredMissing")}
      </Text>
    ) : null;
  /** A new type or area: announced first if values would be cleared or the type must change. */
  const convert = (target: Target) => {
    const result = plan(target);
    if (!result) return;
    if (result.announce) setConverting(target);
    else
      patch({
        ...(target.areaId !== item.areaId && { areaId: target.areaId }),
        ...(target.typeId !== item.typeId && { typeId: target.typeId }),
      });
  };
  const group = status?.group;
  const archivable = group === "completed" || group === "cancelled";
  const copy = (text: string) => {
    navigator.clipboard?.writeText(text);
    notify({ color: "success", message: t("workItems.copied") });
  };

  return (
    <Stack gap="md">
      {item.areaArchived && (
        <Alert color="info" icon={<IconAlertTriangle size={16} />}>
          {t("workItems.areaArchived")}
        </Alert>
      )}
      {item.archivedAt !== null && (
        <Alert
          color="info"
          icon={<IconArchive size={16} />}
          title={t("workItems.archivedBanner", { date: dateTime(item.archivedAt) })}
        >
          <Group justify="space-between">
            <Text size="sm">{t("workItems.archivedBannerBody")}</Text>
            {!locked && (
              <Button
                size="compact-sm"
                variant="default"
                leftSection={<IconArchiveOff size={14} />}
                loading={archive.isPending}
                onClick={() => archive.mutate({ id: item.id, archive: false })}
              >
                {t("workItems.restore")}
              </Button>
            )}
          </Group>
        </Alert>
      )}
      <BlockedNotice item={item} />
      <ParentPath item={item} />
      <Group justify="space-between" wrap="nowrap">
        <Group gap="xs" wrap="nowrap">
          {type && <TypeIcon type={type} size={18} />}
          <Badge variant="light" size="lg" style={{ fontVariantNumeric: "tabular-nums" }}>
            {item.identifier}
          </Badge>
          <Tooltip label={t("workItems.copyIdentifier")}>
            <ActionIcon
              variant="subtle"
              size="sm"
              aria-label={t("workItems.copyIdentifier")}
              onClick={() => copy(item.identifier)}
            >
              <IconCopy size={14} />
            </ActionIcon>
          </Tooltip>
        </Group>
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon variant="subtle" aria-label={t("areas.actions")}>
              <IconDots size={18} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<IconCopy size={14} />} onClick={() => copy(item.identifier)}>
              {t("workItems.copyIdentifier")}
            </Menu.Item>
            <Menu.Item
              leftSection={<IconLink size={14} />}
              onClick={() =>
                copy(`${location.origin}/workspaces/${workspaceId}/work-items/${item.id}`)
              }
            >
              {t("workItems.copyLink")}
            </Menu.Item>
            {!locked &&
              (archived ? (
                <Menu.Item
                  leftSection={<IconArchiveOff size={14} />}
                  onClick={() => archive.mutate({ id: item.id, archive: false })}
                >
                  {t("workItems.restore")}
                </Menu.Item>
              ) : (
                <>
                  <Menu.Item
                    leftSection={<IconArchive size={14} />}
                    disabled={!archivable}
                    onClick={() => archive.mutate({ id: item.id, archive: true })}
                  >
                    {t("workItems.archive")}
                  </Menu.Item>
                  {!archivable && (
                    <Text size="xs" c="dimmed" px="sm" py={4} maw={260}>
                      {t("workItems.archiveDisabled")}
                    </Text>
                  )}
                </>
              ))}
            {!locked && (
              <Menu.Item
                leftSection={<IconTrash size={14} />}
                onClick={() => setConfirmDelete(true)}
              >
                {t("workItems.delete")}
              </Menu.Item>
            )}
          </Menu.Dropdown>
        </Menu>
      </Group>

      <Grid gap="xl">
        <Grid.Col span={{ base: 12, md: 8 }}>
          <Stack gap="md">
            {readOnly ? (
              <Title order={3}>{item.title}</Title>
            ) : (
              <Textarea
                ml={-5}
                variant="quiet"
                autosize
                minRows={1}
                maxRows={4}
                maxLength={MAX_TITLE_LENGTH}
                aria-label={t("workItems.title")}
                value={title}
                error={titleValid ? undefined : t("workItems.titleRequired")}
                styles={{
                  input: {
                    fontSize: "var(--mantine-h3-font-size)",
                    fontWeight: 900,
                    fontFamily: "var(--mantine-font-family-headings)",
                    borderColor: "var(--quiet-stroke, transparent)",
                    paddingInline: 4,
                  },
                }}
                onChange={(e) => setTitle(e.currentTarget.value.replace(/\n/g, " "))}
                onBlur={saveTitle}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }}
              />
            )}
            {shows("description") && readOnly && (
              <Box>
                <Text size="sm" fw={500} mb={4}>
                  {t("workItems.description")}
                </Text>
                {description.trim() ? (
                  <MarkdownText references>{description}</MarkdownText>
                ) : (
                  <Text size="sm" c="dimmed">
                    {t("markdown.empty")}
                  </Text>
                )}
              </Box>
            )}
            {shows("description") && !readOnly && (
              <MarkdownEditor
                references={{ workspaceId, excludeId: item.id }}
                label={t("workItems.description")}
                value={description}
                onChange={setDescription}
                onBlur={saveDescription}
                onSubmit={() => {
                  saveTitle();
                  saveDescription();
                }}
                maxLength={MAX_WORK_ITEM_DESCRIPTION_LENGTH}
                required={rules?.description === "required"}
                warning={
                  missing.includes("description") && description.trim() === ""
                    ? t("workItems.requiredMissing")
                    : undefined
                }
              />
            )}
            {!readOnly && (
              <Group>
                <Button
                  size="compact-sm"
                  variant="default"
                  disabled={description === item.description && title.trim() === item.title}
                  loading={update.isPending}
                  onClick={() => {
                    saveTitle();
                    saveDescription();
                  }}
                >
                  {t("common.save")}
                </Button>
              </Group>
            )}
            {item.origin && (
              <Text size="sm" c="dimmed">
                {item.origin.intakeId
                  ? t("workItems.origin", { name: item.origin.intakeName })
                  : t("workItems.originDeleted")}
                {(item.origin.submitterName || item.origin.submitterEmail) &&
                  ` ${t("workItems.originBy", {
                    who: [item.origin.submitterName, item.origin.submitterEmail]
                      .filter(Boolean)
                      .join(" "),
                  })}`}
                {item.origin.submittedAt && ` · ${dateTime(item.origin.submittedAt)}`}
              </Text>
            )}
            {item.github && (
              <Text size="sm" c="dimmed">
                {t("workItems.github.label")}{" "}
                <Anchor
                  href={item.github.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  fz="inherit"
                >
                  {item.github.repository}#{item.github.number}
                </Anchor>{" "}
                {t("workItems.originBy", { who: `@${item.github.authorLogin}` })}
                {` · ${t(`workItems.github.${item.github.gone ?? item.github.state}`)}`}
              </Text>
            )}
            <ChildrenSection
              item={item}
              readOnly={readOnly}
              onCreate={() => setCreatingChild(true)}
            />
            <RelationsSection item={item} readOnly={readOnly} />
            {/* An archived work item is as read-only for comments as one of an archived area. */}
            <ActivitySection workItemId={item.id} areaArchived={item.areaArchived || archived} />
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 4 }}>
          <Stack gap="sm">
            <Property label={t("workItems.status")}>
              <Select
                variant="quiet"
                allowDeselect={false}
                disabled={readOnly}
                leftSection={status && <StatusIcon status={status} />}
                renderOption={({ option }) => {
                  const s = type?.statuses.find((x) => x.id === option.value);
                  return (
                    <Group gap="xs" wrap="nowrap">
                      {s && <StatusIcon status={s} />}
                      <span>{option.label}</span>
                    </Group>
                  );
                }}
                data={(type?.statuses ?? []).map((s) => ({ value: s.id, label: s.name }))}
                value={item.statusId}
                onChange={(statusId) =>
                  statusId && statusId !== item.statusId && patch({ statusId })
                }
              />
            </Property>
            <Property label={t("workItems.type")}>
              <Select
                variant="quiet"
                allowDeselect={false}
                disabled={readOnly}
                leftSection={type && <TypeIcon type={type} />}
                renderOption={({ option }) => {
                  const x = types.data?.find((y) => y.id === option.value);
                  return (
                    <Group gap="xs" wrap="nowrap">
                      {x && <TypeIcon type={x} />}
                      <span>{option.label}</span>
                    </Group>
                  );
                }}
                data={allowedTypesOf(area, types.data).map((x) => ({ value: x.id, label: x.name }))}
                value={item.typeId}
                onChange={(typeId) =>
                  typeId && typeId !== item.typeId && convert({ areaId: item.areaId, typeId })
                }
              />
            </Property>
            {shows("priority") && (
              <Property label={t("workItems.priority")}>
                <PriorityMenu
                  withLabel
                  value={item.priority}
                  disabled={readOnly}
                  onChange={(priority) => patch({ priority })}
                />
                {flag("priority")}
              </Property>
            )}
            {shows("assignee") && (
              <Property label={t("workItems.assignee")}>
                <AssigneeMenu
                  withName
                  members={members.data ?? []}
                  value={item.assigneeId}
                  disabled={readOnly}
                  onChange={(assigneeId) => patch({ assigneeId })}
                />
                {flag("assignee")}
              </Property>
            )}
            <Property label={t("relations.parent")}>
              <ParentProperty item={item} readOnly={readOnly} />
            </Property>
            <Property label={t("workItems.area")}>
              {readOnly ? (
                <Text size="sm" component="div">
                  {area ? <AreaTitle area={area} /> : null}
                </Text>
              ) : (
                <Select
                  variant="quiet"
                  allowDeselect={false}
                  data={(areas.data ?? []).map((a) => ({
                    value: a.id,
                    label: `${a.emoji ?? ""} ${a.name}`.trim(),
                  }))}
                  value={item.areaId}
                  onChange={(areaId) =>
                    areaId && areaId !== item.areaId && convert({ areaId, typeId: item.typeId })
                  }
                />
              )}
            </Property>
            <Property label={t("workItems.project")}>
              <Select
                variant="quiet"
                clearable
                disabled={readOnly}
                leftSection={project && <ProjectIcon area={project} size={16} />}
                renderOption={({ option }) => {
                  const p = allProjects.find((x) => x.id === option.value);
                  return (
                    <Group gap="xs" wrap="nowrap">
                      {p && <ProjectIcon area={p} size={16} />}
                      <span>{option.label}</span>
                    </Group>
                  );
                }}
                data={allProjects
                  .filter((p) => !p.archivedAt || p.id === item.projectId)
                  .map((p) => ({
                    value: p.id,
                    label: p.archivedAt ? t("projects.archivedMark", { name: p.name }) : p.name,
                  }))}
                value={item.projectId}
                onChange={(projectId) => projectId !== item.projectId && patch({ projectId })}
              />
            </Property>
            <Property label={t("workItems.subArea")}>
              <Select
                variant="quiet"
                clearable
                disabled={readOnly}
                data={(area?.subAreas ?? [])
                  .filter((s) => !s.archivedAt || s.id === item.subAreaId)
                  .map((s) => ({
                    value: s.id,
                    label: s.archivedAt ? `${s.name} (${t("areas.archived")})` : s.name,
                  }))}
                value={item.subAreaId}
                onChange={moveToSubArea}
              />
            </Property>
            <Property label={t("workItems.milestone")}>
              <Select
                variant="quiet"
                clearable
                disabled={readOnly}
                data={(milestones.data ?? [])
                  .filter(
                    (m) =>
                      m.id === item.milestoneId ||
                      (isAssignableMilestone(m) && milestoneAccepts(m, item)),
                  )
                  .map((m) => ({
                    value: m.id,
                    label: m.archivedAt ? t("projects.archivedMark", { name: m.name }) : m.name,
                  }))}
                value={item.milestoneId}
                onChange={(milestoneId) =>
                  milestoneId !== item.milestoneId && patch({ milestoneId })
                }
              />
              {milestone && <MilestoneLink milestone={milestone} />}
            </Property>
            {scale && shows("weight") && (
              <Property label={t("workItems.weight")}>
                <Select
                  variant="quiet"
                  clearable={rules?.weight !== "required"}
                  disabled={readOnly}
                  data={scale.steps.map((s) => ({ value: s.id, label: s.label }))}
                  value={item.weightStepId}
                  onChange={(weightStepId) => patch({ weightStepId })}
                />
                {flag("weight")}
              </Property>
            )}
            {shows("startDate") && (
              <Property label={t("workItems.startDate")}>
                {readOnly ? (
                  <Text size="sm">{item.startDate ? calendarDate(item.startDate) : "–"}</Text>
                ) : (
                  <TextInput
                    variant="quiet"
                    type="date"
                    value={startDate}
                    onChange={(e) => {
                      setStartDate(e.currentTarget.value);
                    }}
                    onBlur={() => saveDate("startDate", startDate)}
                  />
                )}
                {flag("startDate")}
              </Property>
            )}
            {shows("dueDate") && (
              <Property label={t("workItems.dueDate")}>
                {readOnly ? (
                  <Text size="sm">{item.dueDate ? calendarDate(item.dueDate) : "–"}</Text>
                ) : (
                  <TextInput
                    variant="quiet"
                    type="date"
                    value={dueDate}
                    error={datesOk ? undefined : t("errors.invalidDates")}
                    onChange={(e) => setDueDate(e.currentTarget.value)}
                    onBlur={() => saveDate("dueDate", dueDate)}
                  />
                )}
                {flag("dueDate")}
              </Property>
            )}
            {shows("labels") && (
              <Property label={t("workItems.labels")}>
                <LabelPicker
                  quiet
                  value={item.labelIds}
                  disabled={readOnly}
                  onChange={(labelIds) => patch({ labelIds })}
                />
                {flag("labels")}
              </Property>
            )}
            <Text size="xs" c="dimmed" mt="sm">
              {t("workItems.createdBy", {
                name: item.createdByIdentity
                  ? t("activity.actor.identity", {
                      identity: item.createdByIdentity.name,
                      name: members.data?.find((m) => m.userId === item.createdBy)?.name ?? "–",
                    })
                  : (members.data?.find((m) => m.userId === item.createdBy)?.name ??
                    (item.createdBy === null && item.github ? "GitHub" : "–")),
                date: date(item.createdAt),
              })}
            </Text>
          </Stack>
        </Grid.Col>
      </Grid>

      <ConfirmDialog
        opened={leaving !== null}
        color="ink"
        title={t("milestones.leaveTitle")}
        confirmLabel={t("milestones.leaveConfirm")}
        onClose={() => setLeaving(null)}
        onConfirm={() => {
          if (leaving) patch({ subAreaId: leaving.subAreaId });
          setLeaving(null);
        }}
      >
        <Text size="sm">{t("milestones.lost", { name: leaving?.name ?? "" })}</Text>
      </ConfirmDialog>
      {converting && (
        <ConversionDialog
          item={item}
          target={converting}
          pending={update.isPending}
          onClose={() => setConverting(null)}
          onConfirm={(fields) => {
            update.mutate({ id: item.id, patch: fields }, { onSuccess: () => setConverting(null) });
          }}
        />
      )}

      {area && (
        <CreateWorkItemModal
          area={area}
          subAreaId={item.subAreaId ?? undefined}
          parent={{ id: item.id, identifier: item.identifier, title: item.title }}
          opened={creatingChild}
          onClose={() => setCreatingChild(false)}
        />
      )}

      <Modal
        opened={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={<Text fw={600}>{t("workItems.deleteTitle", { identifier: item.identifier })}</Text>}
      >
        <Stack gap="md">
          <Text size="sm">{t("workItems.deleteBody")}</Text>
          {item.children.length > 0 && (
            <Text size="sm">{t("relations.deleteChildren", { count: item.children.length })}</Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirmDelete(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              color="danger"
              loading={remove.isPending}
              onClick={() =>
                remove.mutate(item.id, {
                  onSuccess: () => {
                    setConfirmDelete(false);
                    onDeleted();
                  },
                })
              }
            >
              {t("workItems.delete")}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function Property({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <Text size="xs" fw={600} c="dimmed" tt="uppercase" mb={2}>
        {label}
      </Text>
      {children}
    </div>
  );
}
