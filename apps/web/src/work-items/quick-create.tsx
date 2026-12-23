/**
 * Quick creation: one line with a small syntax (docs/domain/work-items.md). The inline inputs and
 * the global modal share this input; the parser lives in `@leeroy/core`.
 */
import {
  EMPTY_VALUES,
  MAX_TITLE_LENGTH,
  mapStatusOnTypeChange,
  missingRequired,
  normalizeTitle,
  type Priority,
  parseQuickInput,
  type QuickCatalog,
  type QuickContext,
  type QuickResult,
  type QuickSuggestion,
  quickSuggestions,
  type StatusGroup,
} from "@leeroy/core";
import {
  Anchor,
  Badge,
  Button,
  Combobox,
  Group,
  Stack,
  Text,
  TextInput,
  useCombobox,
} from "@mantine/core";
import { IconAlertTriangle, IconCalendarEvent, IconForms } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useFormat } from "../i18n/format.ts";
import { isAssignableMilestone, useMilestones } from "../milestones/shared.tsx";
import { notify } from "../notify.tsx";
import { useProjects } from "../projects/shared.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  KeyBadge,
  useAreas,
  useLabels,
  useMembers,
  useWorkItemTypes,
} from "../structure/shared.tsx";
import { CreateWorkItemModal, type InitialValues } from "./create-modal.tsx";
import { MemberAvatar, PriorityIcon } from "./inline.tsx";
import { readLastArea } from "./last-area.ts";
import { useCreateWorkItem } from "./mutations.ts";

/** Where the input sits; what is typed wins over it. */
export interface QuickPlace {
  areaId?: string | undefined;
  subAreaId?: string | undefined;
  projectId?: string | undefined;
  milestoneId?: string | undefined;
  /** In an area list: the status group typed in. */
  statusGroup?: StatusGroup | undefined;
}

/** What can be named, or `undefined` while it loads. */
function useQuickCatalog() {
  const areas = useAreas();
  const types = useWorkItemTypes();
  const members = useMembers();
  const labels = useLabels();
  const projects = useProjects();
  const milestones = useMilestones();
  return useMemo((): QuickCatalog | undefined => {
    if (!areas.data || !types.data || !members.data || !labels.data || !projects.data) return;
    if (!milestones.data) return;
    return {
      types: types.data,
      areas: areas.data.map((area) => ({
        id: area.id,
        key: area.key,
        name: area.name,
        defaultTypeId: area.defaultTypeId,
        allowedTypeIds: area.allowedTypes.map((a) => a.typeId),
        subAreas: area.subAreas.filter((s) => !s.archivedAt),
      })),
      members: members.data
        .filter((m) => m.role !== "viewer")
        .map((m) => ({ id: m.userId, name: m.name })),
      labels: labels.data,
      projects: projects.data,
      milestones: milestones.data.filter(isAssignableMilestone),
    };
  }, [areas.data, types.data, members.data, labels.data, projects.data, milestones.data]);
}

const today = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

/** The create dialog for inputs that can't create on their own; render `dialog` beside them. */
export function useQuickDialog() {
  const [initial, setInitial] = useState<InitialValues | null>(null);
  return {
    openDialog: setInitial,
    dialog: initial && (
      <CreateWorkItemModal initial={initial} opened onClose={() => setInitial(null)} />
    ),
  };
}

export function QuickCreateInput({
  place,
  global,
  loading,
  onOpenDialog,
  onCancel,
}: {
  place: QuickPlace;
  /** The global modal: always shows the area and offers all fields. */
  global?: boolean;
  /** The place isn't known yet. */
  loading?: boolean;
  onOpenDialog: (initial: InitialValues) => void;
  /** Inline inputs: Esc, or leaving the empty input. */
  onCancel?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const catalog = useQuickCatalog();
  const create = useCreateWorkItem();
  const types = useWorkItemTypes().data ?? [];
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  // Starts true: the input focuses itself, and React drops the event of `autoFocus`.
  const [focused, setFocused] = useState(true);
  const [dismissed, setDismissed] = useState(false);
  /** The highlighted suggestion was picked with the arrow keys. */
  const [navigated, setNavigated] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const nextCaret = useRef<number | null>(null);

  const context: QuickContext = {
    areaId: place.areaId,
    subAreaId: place.subAreaId,
    projectId: place.projectId,
    milestoneId: place.milestoneId,
    lastAreaId: readLastArea(workspaceId),
    today: today(),
  };
  const ready = catalog && !loading;
  const result = ready ? parseQuickInput(text, catalog, context) : null;
  const language = i18n.language === "en" ? "en" : "de";
  const suggestions =
    ready && focused && !dismissed
      ? quickSuggestions(text, caret, catalog, context, language)
      : null;
  const open = suggestions !== null;
  const recognised = result?.tokens.some((x) => x.start === suggestions?.start && x.applied);

  const combobox = useCombobox({ opened: open });
  const offered = suggestions?.items.map((i) => i.insert).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list starts at its top
  useEffect(() => {
    setNavigated(false);
    if (offered) combobox.selectFirstOption();
  }, [offered]);

  useEffect(() => {
    if (nextCaret.current === null) return;
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });

  const accept = (insert: string) => {
    if (!suggestions) return;
    const rest = text.slice(suggestions.end);
    const next = `${text.slice(0, suggestions.start)}${insert}${/^\s/.test(rest) ? "" : " "}${rest}`;
    const position = suggestions.start + insert.length + 1;
    setText(next);
    setCaret(position);
    nextCaret.current = position;
  };

  /** Everything recognised, for the dialog. */
  const initialValues = (parsed: QuickResult): InitialValues => {
    const statuses = types.find((x) => x.id === parsed.typeId)?.statuses;
    const statusId =
      place.statusGroup && statuses ? mapStatusOnTypeChange(place.statusGroup, statuses) : null;
    return {
      title: parsed.title,
      ...(parsed.areaId && { areaId: parsed.areaId }),
      ...(parsed.subAreaId && { subAreaId: parsed.subAreaId }),
      ...(parsed.typeId && { typeId: parsed.typeId }),
      ...(statusId && { statusId }),
      ...(parsed.projectId && { projectId: parsed.projectId }),
      ...(parsed.milestoneId && { milestoneId: parsed.milestoneId }),
      ...(parsed.assigneeId && { assigneeId: parsed.assigneeId }),
      ...(parsed.priority && { priority: parsed.priority }),
      ...(parsed.labelIds.length > 0 && { labelIds: parsed.labelIds }),
      ...(parsed.dueDate && { dueDate: parsed.dueDate }),
    };
  };
  const submit = () => {
    if (!result || create.isPending) return;
    const title = normalizeTitle(result.title);
    if (title === null) return;
    const initial = initialValues(result);
    const type = types.find((x) => x.id === result.typeId);
    const statusId = initial.statusId ?? type?.statuses.find((s) => s.isDefault)?.id;
    const missing = type
      ? missingRequired(type.attributes, {
          ...EMPTY_VALUES,
          assigneeId: result.assigneeId,
          priority: result.priority ?? "none",
          labelIds: result.labelIds,
          dueDate: result.dueDate,
        })
      : [];
    if (!result.areaId || !type || !statusId || missing.length > 0) {
      onOpenDialog(initial);
      setText("");
      return;
    }
    create.mutate(
      { ...initial, title, areaId: result.areaId, typeId: type.id, statusId },
      {
        onSuccess: (item) => {
          setText("");
          setCaret(0);
          const to = {
            to: "/workspaces/$workspaceId/work-items/$workItemId",
            params: { workspaceId, workItemId: item.id },
          } as const;
          notify({
            color: "success",
            message: (
              <Trans
                i18nKey="quickCreate.created"
                values={{ identifier: item.identifier }}
                components={{
                  item: (
                    <Anchor
                      href={`/workspaces/${workspaceId}/work-items/${item.id}`}
                      inherit
                      underline="always"
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey) return;
                        event.preventDefault();
                        void navigate(to);
                      }}
                    />
                  ),
                }}
              />
            ),
          });
        },
        onError: (error) => notify({ color: "danger", message: error.message }),
      },
    );
  };

  return (
    <Stack gap={6}>
      {/* On narrow screens "All fields" goes below the input. */}
      <Group gap="xs">
        <Combobox store={combobox} onOptionSubmit={accept} position="bottom-start" width={300}>
          <Combobox.Target withKeyboardNavigation={false}>
            <TextInput
              ref={input}
              style={{ flex: "1 1 240px", minWidth: 0 }}
              variant={global ? "default" : "quiet"}
              size={global ? "md" : "sm"}
              autoFocus
              data-autofocus
              autoComplete="off"
              // Keeps Esc from closing the surrounding modal while it closes the list.
              data-mantine-stop-propagation={open}
              placeholder={t(global ? "quickCreate.placeholder" : "workItems.quickPlaceholder")}
              aria-label={t(global ? "quickCreate.title" : "workItems.quickPlaceholder")}
              value={text}
              readOnly={create.isPending}
              onChange={(e) => {
                setText(e.currentTarget.value);
                setCaret(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
                setDismissed(false);
              }}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
              onFocus={() => setFocused(true)}
              onBlur={() => {
                setFocused(false);
                if (!text.trim()) onCancel?.();
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                  e.preventDefault();
                  setNavigated(true);
                  if (e.key === "ArrowDown") combobox.selectNextOption();
                  else combobox.selectPreviousOption();
                } else if (open && e.key === "Tab" && !e.shiftKey) {
                  e.preventDefault();
                  combobox.clickSelectedOption();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (open && (navigated || !recognised)) combobox.clickSelectedOption();
                  else submit();
                } else if (e.key === "Escape") {
                  if (open) {
                    e.stopPropagation();
                    setDismissed(true);
                  } else if (onCancel) {
                    e.stopPropagation();
                    setText("");
                    onCancel();
                  }
                }
              }}
            />
          </Combobox.Target>
          <Combobox.Dropdown hidden={!open}>
            <Combobox.Options mah={260} style={{ overflowY: "auto" }}>
              {suggestions?.items.map((item) => (
                <Combobox.Option value={item.insert} key={item.insert}>
                  <SuggestionLabel attribute={suggestions.attribute} item={item} />
                </Combobox.Option>
              ))}
            </Combobox.Options>
          </Combobox.Dropdown>
        </Combobox>
        {global && (
          <Button
            variant="default"
            size="md"
            px="sm"
            leftSection={<IconForms size={16} />}
            disabled={!result}
            onClick={() => result && onOpenDialog(initialValues(result))}
          >
            {t("quickCreate.allFields")}
          </Button>
        )}
      </Group>
      {text.trim() === "" ? (
        <>
          {global && result?.areaId && <Preview result={result} catalog={catalog} global />}
          <Text size="xs" c="dimmed">
            {t("quickCreate.hint")}
          </Text>
        </>
      ) : (
        result && <Preview result={result} catalog={catalog} global={global} />
      )}
    </Stack>
  );
}

function SuggestionLabel({ attribute, item }: { attribute: string; item: QuickSuggestion }) {
  const { t } = useTranslation();
  const { calendarDate } = useFormat();
  if (attribute === "priority") {
    const priority = item.value as Priority;
    return (
      <Group gap="xs" wrap="nowrap">
        <PriorityIcon priority={priority} />
        <Text size="sm">{t(`priority.${priority}`)}</Text>
        <Text size="sm" c="dimmed" ml="auto">
          {item.insert}
        </Text>
      </Group>
    );
  }
  return (
    <Group gap="xs" wrap="nowrap" justify="space-between">
      <Text size="sm" truncate>
        {item.name}
      </Text>
      {attribute === "dueDate" && (
        <Text size="sm" c="dimmed">
          {calendarDate(item.value)}
        </Text>
      )}
    </Group>
  );
}

/** What was recognised, and why some words stay in the title. */
function Preview({
  result,
  catalog,
  global,
}: {
  result: QuickResult;
  catalog: QuickCatalog | undefined;
  global: boolean | undefined;
}) {
  const { t } = useTranslation();
  const { calendarDate } = useFormat();
  const members = useMembers();
  if (!catalog) return null;
  const typed = new Set(result.tokens.filter((x) => x.applied).map((x) => x.attribute));
  const area = catalog.areas.find((a) => a.id === result.areaId);
  const subArea = area?.subAreas.find((s) => s.id === result.subAreaId);
  const type = catalog.types.find((x) => x.id === result.typeId);
  const project = catalog.projects.find((p) => p.id === result.projectId);
  const milestone = catalog.milestones.find((m) => m.id === result.milestoneId);
  const member = members.data?.find((m) => m.userId === result.assigneeId);
  const labels = catalog.labels.filter((l) => result.labelIds.includes(l.id));
  const issues = result.tokens.filter((x) => x.reason);
  const chip = {
    variant: "compact",
    bg: "transparent",
    size: "lg",
    radius: "sm",
    tt: "none",
    fw: 500,
  } as const;

  return (
    <Stack gap={4}>
      <Group gap={6} role="group" aria-label={t("quickCreate.preview")}>
        {(global || typed.has("place")) &&
          (area ? (
            <Badge {...chip} leftSection={<KeyBadge areaKey={area.key} color={null} />}>
              {subArea ? `${area.name} / ${subArea.name}` : area.name}
            </Badge>
          ) : (
            <Badge {...chip}>{t("quickCreate.noArea")}</Badge>
          ))}
        {typed.has("type") && type && <Badge {...chip}>{type.name}</Badge>}
        {result.priority && (
          <Badge {...chip} leftSection={<PriorityIcon priority={result.priority} size={14} />}>
            {t(`priority.${result.priority}`)}
          </Badge>
        )}
        {member && (
          <Badge {...chip} leftSection={<MemberAvatar member={member} size={18} />}>
            {member.name}
          </Badge>
        )}
        {labels.map((label) => (
          <Badge {...chip} key={label.id}>
            #{label.name}
          </Badge>
        ))}
        {typed.has("project") && project && <Badge {...chip}>+{project.name}</Badge>}
        {typed.has("milestone") && milestone && <Badge {...chip}>%{milestone.name}</Badge>}
        {result.dueDate && (
          <Badge {...chip} leftSection={<IconCalendarEvent size={14} />}>
            {calendarDate(result.dueDate)}
          </Badge>
        )}
      </Group>
      {issues.map((token) => (
        <Group key={token.start} gap={4} wrap="nowrap" align="flex-start">
          <IconAlertTriangle size={14} color="var(--mantine-color-warning-filled)" />
          <Text size="xs">
            {t(`quickCreate.reason.${token.reason ?? "unknown"}`, { text: token.text })}
          </Text>
        </Group>
      ))}
      {[...result.title].length > MAX_TITLE_LENGTH && (
        <Group gap={4} wrap="nowrap">
          <IconAlertTriangle size={14} color="var(--mantine-color-danger-filled)" />
          <Text size="xs">{t("quickCreate.titleTooLong", { max: MAX_TITLE_LENGTH })}</Text>
        </Group>
      )}
    </Stack>
  );
}
