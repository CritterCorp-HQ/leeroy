/**
 * Editing a filter: a drawer with one field per attribute, and the active filters as removable
 * chips above the list (docs/domain/views.md#filter).
 */
import {
  DATE_PRESETS,
  type DateFilter,
  type FilterKey,
  ME,
  PRIORITIES,
  STATUS_GROUP_COLORS,
  STATUS_GROUPS,
  type StatusGroup,
  type WorkItemFilter,
} from "@leeroy/core";
import {
  Button,
  CloseButton,
  Drawer,
  Group,
  MultiSelect,
  Pill,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { IconPlus } from "@tabler/icons-react";
import { useQueries } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ok, queryKeys, StatusIcon } from "../structure/shared.tsx";
import { quietBorder } from "../theme.ts";
import { WorkItemSearch } from "../work-items/relations.tsx";
import classes from "./filters.module.css";
import type { ReferenceData } from "./shared.ts";

/** How `null` ("none") travels through a select, which only knows strings. */
const NONE = "__none__";
const toSelect = (values: readonly (string | null)[] | undefined) =>
  (values ?? []).map((v) => v ?? NONE);
const fromSelect = (values: string[]) => values.map((v) => (v === NONE ? null : v));

type Option = { value: string; label: string };
type OptionGroup = { group: string; items: Option[] };

/** Sets one attribute of the filter; an empty value removes it. */
export function setFilterKey<K extends FilterKey>(
  filter: WorkItemFilter,
  key: K,
  value: WorkItemFilter[K] | undefined,
): WorkItemFilter {
  const next = { ...filter };
  const empty = value === undefined || (Array.isArray(value) && value.length === 0);
  if (empty) delete next[key];
  else next[key] = value;
  return next;
}

function useOptions(data: ReferenceData) {
  const { t } = useTranslation();
  const { locale } = useFormat();
  const none = (label: string): Option => ({ value: NONE, label });
  const archived = t("views.archivedGroup");
  const areas: OptionGroup[] = [
    { group: t("workspace.areas"), items: data.areas.map((a) => ({ value: a.id, label: a.name })) },
    { group: archived, items: data.archivedAreas.map((a) => ({ value: a.id, label: a.name })) },
  ];
  const subAreas: (Option | OptionGroup)[] = [
    none(t("views.noSubArea")),
    ...data.allAreas
      .filter((area) => area.subAreas.length > 0)
      .map((area) => ({
        group: area.name,
        items: area.subAreas.map((sub) => ({
          value: sub.id,
          label: sub.archivedAt ? `${sub.name} (${t("areas.archived")})` : sub.name,
        })),
      })),
  ];
  const projects: (Option | OptionGroup)[] = [
    none(t("views.noProject")),
    {
      group: t("workspace.projects"),
      items: data.projects.map((p) => ({ value: p.id, label: p.name })),
    },
    {
      group: archived,
      items: data.archivedProjects.map((p) => ({ value: p.id, label: p.name })),
    },
  ];
  const milestones: (Option | OptionGroup)[] = [
    none(t("views.noMilestone")),
    ...data.allAreas
      .map((area) => ({
        group: area.name,
        items: data.milestones
          .filter((m) => m.areaId === area.id)
          .map((m) => ({
            value: m.id,
            label: m.archivedAt ? t("projects.archivedMark", { name: m.name }) : m.name,
          })),
      }))
      .filter((group) => group.items.length > 0),
  ];
  const types = data.types.map((x) => ({ value: x.id, label: x.name }));
  const statuses = data.types.map((type) => ({
    group: type.name,
    items: type.statuses.map((s) => ({ value: s.id, label: s.name })),
  }));
  const statusGroups = STATUS_GROUPS.map((g) => ({ value: g, label: t(`statusGroups.${g}`) }));
  const assignees: Option[] = [
    { value: ME, label: t("views.me") },
    none(t("workItems.unassigned")),
    ...data.members.map((m) => ({
      value: m.userId,
      label: m.role === "viewer" ? `${m.name} (${t("roles.viewer")})` : m.name,
    })),
  ];
  const priorities = PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }));
  const labels: Option[] = [
    none(t("views.noLabel")),
    ...data.labels.map((l) => ({ value: l.id, label: l.name })),
  ];
  const intakes: Option[] = [
    none(t("views.noIntake")),
    ...data.intakes.map((intake) => ({ value: intake.id, label: intake.name })),
  ];
  const repositories: Option[] = [
    none(t("views.noRepository")),
    ...data.repositories.map((r) => ({ value: r.repoId, label: r.repository })),
  ];
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const weights: (Option | OptionGroup)[] = [
    none(t("views.noWeight")),
    ...data.scales.map((scale) => ({
      group: scale.name,
      items: scale.steps.map((step) => ({
        value: step.id,
        label:
          step.value === null || step.label === String(step.value)
            ? `${step.label}${step.value !== null && scale.unit ? ` ${scale.unit}` : ""}`
            : `${step.label} · ${number.format(step.value)}${scale.unit ? ` ${scale.unit}` : ""}`,
      })),
    })),
  ];
  return {
    areas,
    subAreas,
    projects,
    milestones,
    types,
    statuses,
    statusGroups,
    assignees,
    priorities,
    labels,
    weights,
    intakes,
    repositories,
  };
}

const flatten = (options: (Option | OptionGroup)[]): Option[] =>
  options.flatMap((o) => ("group" in o ? o.items : [o]));

export function FilterDrawer({
  opened,
  onClose,
  filter,
  onChange,
  data,
}: {
  opened: boolean;
  onClose: () => void;
  filter: WorkItemFilter;
  onChange: (filter: WorkItemFilter) => void;
  data: ReferenceData;
}) {
  const { t } = useTranslation();
  const options = useOptions(data);
  const [pickParent, setPickParent] = useState(false);
  const set = <K extends FilterKey>(key: K, value: WorkItemFilter[K] | undefined) =>
    onChange(setFilterKey(filter, key, value));

  const multi = (
    key:
      | "areaIds"
      | "subAreaIds"
      | "projectIds"
      | "milestoneIds"
      | "typeIds"
      | "statusIds"
      | "statusGroups"
      | "assigneeIds"
      | "priorities"
      | "labelIds"
      | "weightStepIds"
      | "intakeIds"
      | "githubRepoIds",
    label: string,
    data: (Option | OptionGroup)[],
    icon?: (value: string) => ReactNode,
  ) => (
    <MultiSelect
      variant="quiet"
      {...(icon && {
        renderOption: ({ option }: { option: { value: string; label: string } }) => (
          <Group gap={6} wrap="nowrap">
            {icon(option.value)}
            <span>{option.label}</span>
          </Group>
        ),
      })}
      label={label}
      data={data}
      value={toSelect(filter[key])}
      onChange={(values) => set(key, fromSelect(values) as never)}
      searchable
      clearable
      hidePickedOptions
      comboboxProps={{ withinPortal: true }}
    />
  );

  const yesNo = (
    key: "blocked" | "blocking" | "hasParent" | "hasChildren" | "fromIntake" | "fromGithub",
    label: string,
  ) => (
    <Stack gap={4}>
      <Text size="sm" fw={500}>
        {label}
      </Text>
      <SegmentedControl
        size="xs"
        fullWidth
        value={filter[key] === undefined ? "any" : filter[key] ? "yes" : "no"}
        onChange={(value) => set(key, value === "any" ? undefined : value === "yes")}
        data={[
          { value: "any", label: t("views.any") },
          { value: "yes", label: t("views.yes") },
          { value: "no", label: t("views.no") },
        ]}
      />
    </Stack>
  );

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="right"
      size="min(440px, 100vw)"
      title={<Text fw={600}>{t("views.filter")}</Text>}
    >
      <Stack gap="md">
        {multi("areaIds", t("workItems.area"), options.areas)}
        {multi("subAreaIds", t("workItems.subArea"), options.subAreas)}
        {multi("projectIds", t("workItems.project"), options.projects)}
        {multi("milestoneIds", t("workItems.milestone"), options.milestones)}
        {multi("typeIds", t("workItems.type"), options.types)}
        {multi("statusGroups", t("views.statusGroup"), options.statusGroups, (group) => (
          <StatusIcon
            status={{
              group: group as StatusGroup,
              color: STATUS_GROUP_COLORS[group as StatusGroup],
            }}
          />
        ))}
        {multi("statusIds", t("workItems.status"), options.statuses, (id) => {
          const status = data.types.flatMap((x) => x.statuses).find((x) => x.id === id);
          return status ? <StatusIcon status={status} /> : null;
        })}
        {multi("assigneeIds", t("workItems.assignee"), options.assignees)}
        {multi("priorities", t("workItems.priority"), options.priorities)}
        {multi("labelIds", t("workItems.labels"), options.labels)}
        {multi("weightStepIds", t("workItems.weight"), options.weights)}
        {yesNo("fromIntake", t("views.fromIntake"))}
        {multi("intakeIds", t("views.intake"), options.intakes)}
        {yesNo("fromGithub", t("views.fromGithub"))}
        {multi("githubRepoIds", t("views.repository"), options.repositories)}
        <DateField
          label={t("workItems.startDate")}
          value={filter.startDate}
          onChange={(value) => set("startDate", value)}
        />
        <DateField
          label={t("workItems.dueDate")}
          value={filter.dueDate}
          onChange={(value) => set("dueDate", value)}
        />
        <SimpleGrid cols={2}>
          {yesNo("blocked", t("views.blocked"))}
          {yesNo("blocking", t("views.blocking"))}
          {yesNo("hasParent", t("views.hasParent"))}
          {yesNo("hasChildren", t("views.hasChildren"))}
        </SimpleGrid>
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            {t("views.parent")}
          </Text>
          <Group className={classes.chips} gap={6}>
            {(filter.parentIds ?? []).map((id) => (
              <ParentPill
                key={id}
                id={id}
                onRemove={() =>
                  set(
                    "parentIds",
                    filter.parentIds?.filter((p) => p !== id),
                  )
                }
              />
            ))}
            <Button
              size="compact-sm"
              variant="light"
              leftSection={<IconPlus size={14} />}
              onClick={() => setPickParent(true)}
            >
              {t("views.chooseParent")}
            </Button>
          </Group>
        </Stack>
        <Group justify="space-between" mt="md">
          <Button variant="subtle" onClick={() => onChange({})}>
            {t("views.clearFilters")}
          </Button>
          <Button onClick={onClose}>{t("views.done")}</Button>
        </Group>
      </Stack>
      <WorkItemSearch
        opened={pickParent}
        onClose={() => setPickParent(false)}
        title={t("views.chooseParent")}
        onPick={(item) => {
          set("parentIds", [...new Set([...(filter.parentIds ?? []), item.id])]);
          setPickParent(false);
        }}
      />
    </Drawer>
  );
}

/** A date filter: a relative preset or a range of days. */
function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: DateFilter | undefined;
  onChange: (value: DateFilter | undefined) => void;
}) {
  const { t } = useTranslation();
  const [custom, setCustom] = useState(value !== undefined && !("preset" in value));
  const mode = value && "preset" in value ? value.preset : custom ? "custom" : "";
  const range = value && !("preset" in value) ? value : {};
  const setRange = (from: string, to: string) =>
    onChange(from || to ? { ...(from && { from }), ...(to && { to }) } : undefined);
  return (
    <Stack gap={4}>
      <Select
        variant="quiet"
        label={label}
        placeholder={t("views.any")}
        clearable
        value={mode || null}
        onChange={(next) => {
          setCustom(next === "custom");
          if (!next || next === "custom") onChange(undefined);
          else onChange({ preset: next as DateFilter extends { preset: infer P } ? P : never });
        }}
        data={[
          ...DATE_PRESETS.map((preset) => ({ value: preset, label: t(`views.dates.${preset}`) })),
          { value: "custom", label: t("views.dates.custom") },
        ]}
        comboboxProps={{ withinPortal: true }}
      />
      {mode === "custom" && (
        <SimpleGrid cols={2}>
          <TextInput
            variant="quiet"
            type="date"
            aria-label={t("views.dates.from")}
            placeholder={t("views.dates.from")}
            value={range.from ?? ""}
            max={range.to}
            onChange={(e) => setRange(e.currentTarget.value, range.to ?? "")}
          />
          <TextInput
            variant="quiet"
            type="date"
            aria-label={t("views.dates.to")}
            placeholder={t("views.dates.to")}
            value={range.to ?? ""}
            min={range.from}
            onChange={(e) => setRange(range.from ?? "", e.currentTarget.value)}
          />
        </SimpleGrid>
      )}
    </Stack>
  );
}

/** The identifiers of parent work items named in a filter (they may be outside the list). */
function useParentNames(ids: readonly string[]) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: queryKeys.item(workspaceId, id),
      queryFn: async () =>
        ok(
          await api.workspaces[":workspaceId"]["work-items"][":workItemId"].$get({
            param: { workspaceId, workItemId: id },
          }),
          t,
        ),
      retry: false,
    })),
  });
  return new Map(
    ids.map((id, index) => {
      const data = results[index]?.data;
      return [id, data ? `${data.identifier} ${data.title}` : t("views.deletedValue")];
    }),
  );
}

function ParentPill({ id, onRemove }: { id: string; onRemove: () => void }) {
  const names = useParentNames([id]);
  return (
    <Pill
      classNames={{ root: classes.pill, remove: classes.remove }}
      styles={{ root: { border: quietBorder } }}
      withRemoveButton
      onRemove={onRemove}
    >
      {names.get(id)}
    </Pill>
  );
}

/** "Label: value, value" for each attribute the filter sets. */
function describe(
  filter: WorkItemFilter,
  options: ReturnType<typeof useOptions>,
  t: TFunction,
  calendarDate: (value: string) => string,
  parentNames: Map<string, string>,
): { key: FilterKey; label: string; values: string }[] {
  const names = (values: readonly (string | null)[], list: (Option | OptionGroup)[]) => {
    const all = flatten(list);
    return values
      .map((v) => all.find((o) => o.value === (v ?? NONE))?.label ?? t("views.deletedValue"))
      .join(", ");
  };
  const date = (value: DateFilter) =>
    "preset" in value
      ? t(`views.dates.${value.preset}`)
      : value.from && value.to
        ? `${calendarDate(value.from)} – ${calendarDate(value.to)}`
        : value.from
          ? t("views.dates.since", { date: calendarDate(value.from) })
          : t("views.dates.until", { date: calendarDate(value.to ?? "") });
  const yes = (value: boolean) => (value ? t("views.yes") : t("views.no"));
  const out: { key: FilterKey; label: string; values: string }[] = [];
  const add = (key: FilterKey, label: string, values: string) => out.push({ key, label, values });
  if (filter.text) add("text", t("views.text"), `“${filter.text}”`);
  if (filter.areaIds) add("areaIds", t("workItems.area"), names(filter.areaIds, options.areas));
  if (filter.subAreaIds)
    add("subAreaIds", t("workItems.subArea"), names(filter.subAreaIds, options.subAreas));
  if (filter.projectIds)
    add("projectIds", t("workItems.project"), names(filter.projectIds, options.projects));
  if (filter.milestoneIds)
    add("milestoneIds", t("workItems.milestone"), names(filter.milestoneIds, options.milestones));
  if (filter.typeIds) add("typeIds", t("workItems.type"), names(filter.typeIds, options.types));
  if (filter.statusGroups)
    add("statusGroups", t("views.statusGroup"), names(filter.statusGroups, options.statusGroups));
  if (filter.statusIds)
    add("statusIds", t("workItems.status"), names(filter.statusIds, options.statuses));
  if (filter.assigneeIds)
    add("assigneeIds", t("workItems.assignee"), names(filter.assigneeIds, options.assignees));
  if (filter.priorities)
    add("priorities", t("workItems.priority"), names(filter.priorities, options.priorities));
  if (filter.labelIds)
    add("labelIds", t("workItems.labels"), names(filter.labelIds, options.labels));
  if (filter.weightStepIds)
    add("weightStepIds", t("workItems.weight"), names(filter.weightStepIds, options.weights));
  if (filter.startDate) add("startDate", t("workItems.startDate"), date(filter.startDate));
  if (filter.dueDate) add("dueDate", t("workItems.dueDate"), date(filter.dueDate));
  if (filter.blocked !== undefined) add("blocked", t("views.blocked"), yes(filter.blocked));
  if (filter.blocking !== undefined) add("blocking", t("views.blocking"), yes(filter.blocking));
  if (filter.hasParent !== undefined) add("hasParent", t("views.hasParent"), yes(filter.hasParent));
  if (filter.parentIds)
    add(
      "parentIds",
      t("views.parent"),
      filter.parentIds.map((id) => parentNames.get(id) ?? "").join(", "),
    );
  if (filter.hasChildren !== undefined)
    add("hasChildren", t("views.hasChildren"), yes(filter.hasChildren));
  if (filter.fromIntake !== undefined)
    add("fromIntake", t("views.fromIntake"), yes(filter.fromIntake));
  if (filter.intakeIds)
    add("intakeIds", t("views.intake"), names(filter.intakeIds, options.intakes));
  if (filter.fromGithub !== undefined)
    add("fromGithub", t("views.fromGithub"), yes(filter.fromGithub));
  if (filter.githubRepoIds)
    add("githubRepoIds", t("views.repository"), names(filter.githubRepoIds, options.repositories));
  return out;
}

/** The active filters as chips; each one can be removed. */
export function FilterChips({
  filter,
  onChange,
  data,
}: {
  filter: WorkItemFilter;
  onChange: (filter: WorkItemFilter) => void;
  data: ReferenceData;
}) {
  const { t } = useTranslation();
  const { calendarDate } = useFormat();
  const options = useOptions(data);
  const parentNames = useParentNames(filter.parentIds ?? []);
  const chips = describe(filter, options, t, calendarDate, parentNames);
  if (chips.length === 0) return null;
  return (
    <Group className={classes.chips} gap={6}>
      {chips.map((chip) => (
        <Pill
          classNames={{ root: classes.pill, remove: classes.remove }}
          styles={{ root: { border: quietBorder } }}
          key={chip.key}
          size="md"
          withRemoveButton
          removeButtonProps={{ "aria-label": t("views.removeFilter", { name: chip.label }) }}
          onRemove={() => onChange(setFilterKey(filter, chip.key, undefined))}
        >
          <Text span size="sm" c="dimmed">
            {chip.label}:
          </Text>{" "}
          {chip.values}
        </Pill>
      ))}
      {chips.length > 1 && (
        <CloseButton
          size="sm"
          aria-label={t("views.clearFilters")}
          title={t("views.clearFilters")}
          onClick={() => onChange({})}
        />
      )}
    </Group>
  );
}
