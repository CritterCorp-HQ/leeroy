/** Parent, sub-work items and relations in the work item detail, and the work item search. */

import { emptyGroupCounts, type RelationKind, type RelationView } from "@leeroy/core";
import {
  ActionIcon,
  Alert,
  Anchor,
  Box,
  Button,
  Group,
  Loader,
  Menu,
  Modal,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { IconAlertTriangle, IconBan, IconPlus, IconX } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { ProgressBar } from "../projects/shared.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  type Area,
  KeyBadge,
  ok,
  StatusLabel,
  TypeIcon,
  useAccess,
  useAreas,
  useMembers,
  useWorkItemTypes,
  type WorkItemDetail,
} from "../structure/shared.tsx";
import classes from "../theme.module.css";
import { quietBorder } from "../theme.ts";
import { AssigneeMenu, StatusMenu } from "./inline.tsx";
import { useRemoveRelation, useSetRelation, useUpdateWorkItem } from "./mutations.ts";

type Summary = NonNullable<WorkItemDetail["parent"]>;

/** Opens a work item in place: in the same drawer when the current one is one. */
export function useOpenItem() {
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const peek = useRouterState({ select: (state) => state.location.state.peek });
  return (workItemId: string) =>
    navigate({
      to: "/workspaces/$workspaceId/work-items/$workItemId",
      params: { workspaceId, workItemId },
      ...(peek && { state: { peek } as never }),
    });
}

function useAllAreas() {
  const active = useAreas();
  const archived = useAreas(true);
  return [...(active.data ?? []), ...(archived.data ?? [])];
}

/** A work item as a row: type icon, identifier, title, status and area. */
function ItemLine({
  item,
  onOpen,
  statusControl,
  children,
}: {
  item: Summary;
  onOpen: () => void;
  statusControl?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const types = useWorkItemTypes();
  const areas = useAllAreas();
  const type = types.data?.find((x) => x.id === item.typeId);
  const status = type?.statuses.find((s) => s.id === item.statusId);
  const area = areas.find((a) => a.id === item.areaId);
  return (
    <Group gap={6} px="sm" py={8}>
      <UnstyledButton onClick={onOpen} style={{ flex: "1 1 330px", minWidth: 0 }}>
        <Group gap="sm" wrap="nowrap">
          {type && <TypeIcon type={type} />}
          <Text size="xs" c="dimmed" style={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
            {item.identifier}
          </Text>
          <Text size="sm" style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
            {item.title}
          </Text>
        </Group>
      </UnstyledButton>
      <Group gap={8} ml="auto">
        {statusControl ?? (status && <StatusLabel status={status} />)}
        {area && <KeyBadge areaKey={area.key} color={area.color} />}
        {(item.areaArchived || item.archived) && (
          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
            {t("relations.archived")}
          </Text>
        )}
        {children}
      </Group>
    </Group>
  );
}

/** Search by identifier or title across the workspace; invalid targets are the server's to refuse. */
export function WorkItemSearch({
  opened,
  onClose,
  onPick,
  excludeId,
  title,
  error,
  pending,
}: {
  opened: boolean;
  onClose: () => void;
  onPick: (item: Summary) => void;
  excludeId?: string | undefined;
  title: string;
  error?: string | undefined;
  pending?: boolean;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const [text, setText] = useState("");
  const [q] = useDebouncedValue(text.trim(), 250);
  const results = useQuery({
    queryKey: ["workspaces", workspaceId, "work-items", "search", q, excludeId ?? null],
    enabled: opened && q !== "",
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: { q, ...(excludeId && { excludeId }) },
        }),
        t,
      ),
  });
  return (
    <Modal opened={opened} onClose={onClose} title={<Text fw={600}>{title}</Text>} size="lg">
      <Stack gap="sm">
        <TextInput
          data-autofocus
          placeholder={t("relations.searchPlaceholder")}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
        />
        {error && (
          <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
            {error}
          </Alert>
        )}
        {results.isFetching && <Loader size="xs" />}
        {q !== "" && results.data?.length === 0 && !results.isFetching && (
          <Text size="sm" c="dimmed">
            {t("relations.noResults")}
          </Text>
        )}
        {(results.data ?? []).map((hit) => (
          <SearchHit
            key={hit.id}
            hit={hit}
            disabled={!!pending}
            onPick={() => onPick(hit as unknown as Summary)}
          />
        ))}
      </Stack>
    </Modal>
  );
}

function SearchHit({
  hit,
  onPick,
  disabled,
}: {
  hit: { identifier: string; title: string; typeId: string; statusId: string; areaId: string };
  onPick: () => void;
  disabled: boolean;
}) {
  const types = useWorkItemTypes();
  const areas = useAllAreas();
  const type = types.data?.find((x) => x.id === hit.typeId);
  const status = type?.statuses.find((s) => s.id === hit.statusId);
  const area = areas.find((a) => a.id === hit.areaId);
  return (
    <UnstyledButton onClick={onPick} disabled={disabled}>
      <Group gap="sm" wrap="nowrap">
        {type && <TypeIcon type={type} />}
        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
          {hit.identifier}
        </Text>
        <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>
          {hit.title}
        </Text>
        {status && <StatusLabel status={status} />}
        {area && <KeyBadge areaKey={area.key} color={area.color} />}
      </Group>
    </UnstyledButton>
  );
}

/** The path line above the title: the parent's identifier and title. */
export function ParentPath({ item }: { item: WorkItemDetail }) {
  const open = useOpenItem();
  if (!item.parent) return null;
  const parent = item.parent;
  return (
    <Text size="sm" c="dimmed" truncate>
      <Anchor component="button" type="button" size="sm" onClick={() => open(parent.id)}>
        {parent.identifier} {parent.title}
      </Anchor>
      {" ›"}
    </Text>
  );
}

/** "Blocked by HL-7 Title, HA-3 Title": the open blockers only, each a link to the blocker. */
export function BlockedNotice({ item }: { item: WorkItemDetail }) {
  const { t } = useTranslation();
  const openItem = useOpenItem();
  if (!item.blocked) return null;
  const open = (summary: Summary) => !["completed", "cancelled"].includes(summary.statusGroup);
  const blockers = item.relations.filter((r) => r.kind === "blocked_by" && open(r.item));
  return (
    <Alert color="warning" icon={<IconBan size={16} />}>
      {t("relations.blockedBy")}{" "}
      {blockers.map((r, index) => (
        <span key={r.item.id}>
          {index > 0 && ", "}
          <Anchor component="button" type="button" size="sm" onClick={() => openItem(r.item.id)}>
            {r.item.identifier} {r.item.title}
          </Anchor>
        </span>
      ))}
    </Alert>
  );
}

/** The parent as a property: set, change, remove. */
export function ParentProperty({ item, readOnly }: { item: WorkItemDetail; readOnly: boolean }) {
  const { t } = useTranslation();
  const open = useOpenItem();
  const update = useUpdateWorkItem();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string>();
  const setParent = (parentId: string | null) =>
    update.mutate(
      { id: item.id, patch: { parentId } },
      {
        onSuccess: () => {
          setSearching(false);
          setError(undefined);
        },
        onError: (e) => setError(e.message),
      },
    );
  return (
    <>
      {item.parent ? (
        <Group gap={4} wrap="nowrap">
          <Anchor
            component="button"
            type="button"
            size="sm"
            truncate
            onClick={() => open(item.parent?.id as string)}
          >
            {item.parent.identifier} {item.parent.title}
          </Anchor>
          {!readOnly && (
            <>
              <Button size="compact-xs" variant="subtle" onClick={() => setSearching(true)}>
                {t("relations.change")}
              </Button>
              <ActionIcon
                size="sm"
                variant="subtle"
                aria-label={t("relations.removeParent")}
                onClick={() => setParent(null)}
              >
                <IconX size={14} />
              </ActionIcon>
            </>
          )}
        </Group>
      ) : readOnly ? (
        <Text size="sm">–</Text>
      ) : (
        <Button
          size="sm"
          variant="default"
          fullWidth
          className={classes.quiet}
          style={{ border: quietBorder, fontWeight: 500, fontFamily: "inherit" }}
          onClick={() => setSearching(true)}
        >
          {t("relations.setParent")}
        </Button>
      )}
      <WorkItemSearch
        opened={searching}
        onClose={() => {
          setSearching(false);
          setError(undefined);
        }}
        title={t("relations.parentTitle")}
        excludeId={item.id}
        error={error}
        pending={update.isPending}
        onPick={(picked) => setParent(picked.id)}
      />
    </>
  );
}

/** Sub-work items with their progress, and "+ Sub-work item". */
export function ChildrenSection({
  item,
  readOnly,
  onCreate,
}: {
  item: WorkItemDetail;
  readOnly: boolean;
  onCreate: () => void;
}) {
  const { t } = useTranslation();
  const open = useOpenItem();
  const types = useWorkItemTypes();
  const members = useMembers();
  const update = useUpdateWorkItem();
  const { canWrite } = useAccess();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string>();
  if (item.children.length === 0 && readOnly) return null;
  const total = item.childCount;
  const done = item.childCompletedCount;
  const childCounts = emptyGroupCounts();
  for (const child of item.children) {
    const type = types.data?.find((x) => x.id === child.typeId);
    const group = type?.statuses.find((x) => x.id === child.statusId)?.group ?? "unstarted";
    childCounts[group] += 1;
  }
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text fw={600}>{t("relations.children")}</Text>
        {total > 0 && (
          <Text size="sm" c="dimmed">
            {done}/{total}
          </Text>
        )}
      </Group>
      {total > 0 && <ProgressBar counts={childCounts} withText={false} />}
      {item.children.length > 0 && (
        <Stack
          gap={0}
          style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 4 }}
        >
          {item.children.map((child, index) => {
            const type = types.data?.find((x) => x.id === child.typeId);
            const rowWritable = canWrite && !child.areaArchived && !child.archived && !readOnly;
            return (
              <Box
                key={child.id}
                style={{
                  borderTop:
                    index === 0 ? undefined : "1px solid var(--mantine-color-default-border)",
                }}
              >
                <ItemLine
                  item={child}
                  onOpen={() => open(child.id)}
                  statusControl={
                    type && rowWritable ? (
                      <StatusMenu
                        statuses={type.statuses}
                        value={child.statusId}
                        onChange={(statusId) =>
                          update.mutate({ id: child.id, patch: { statusId } })
                        }
                      />
                    ) : null
                  }
                >
                  <AssigneeMenu
                    members={members.data ?? []}
                    value={child.assigneeId}
                    disabled={!rowWritable}
                    onChange={(assigneeId) =>
                      update.mutate({ id: child.id, patch: { assigneeId } })
                    }
                  />
                  {rowWritable && (
                    <ActionIcon
                      variant="subtle"
                      size="sm"
                      aria-label={t("relations.removeParent")}
                      title={t("relations.removeParent")}
                      onClick={() => update.mutate({ id: child.id, patch: { parentId: null } })}
                    >
                      <IconX size={14} />
                    </ActionIcon>
                  )}
                </ItemLine>
              </Box>
            );
          })}
        </Stack>
      )}
      {!readOnly && (
        <Group>
          <Menu withinPortal position="bottom-start">
            <Menu.Target>
              <Button size="compact-sm" variant="subtle" leftSection={<IconPlus size={14} />}>
                {t("relations.addChild")}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={onCreate}>{t("relations.childNew")}</Menu.Item>
              <Menu.Item onClick={() => setSearching(true)}>
                {t("relations.childExisting")}
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>
      )}
      <WorkItemSearch
        opened={searching}
        onClose={() => {
          setSearching(false);
          setError(undefined);
        }}
        title={t("relations.childExistingTitle")}
        excludeId={item.id}
        error={error}
        pending={update.isPending}
        onPick={(picked) =>
          update.mutate(
            { id: picked.id, patch: { parentId: item.id } },
            {
              onSuccess: () => {
                setSearching(false);
                setError(undefined);
              },
              onError: (e) => setError(e.message),
            },
          )
        }
      />
    </Stack>
  );
}

const VIEW_ORDER: RelationView[] = [
  "blocked_by",
  "blocks",
  "relates_to",
  "duplicate_of",
  "duplicated_by",
];
const KIND_CHOICES: { kind: RelationKind; direction: "out" | "in"; label: RelationView }[] = [
  { kind: "blocks", direction: "out", label: "blocks" },
  { kind: "blocks", direction: "in", label: "blocked_by" },
  { kind: "relates_to", direction: "out", label: "relates_to" },
  { kind: "duplicate_of", direction: "out", label: "duplicate_of" },
  { kind: "duplicate_of", direction: "in", label: "duplicated_by" },
];

/** Relations grouped by kind, and "+ Relation". */
export function RelationsSection({ item, readOnly }: { item: WorkItemDetail; readOnly: boolean }) {
  const { t } = useTranslation();
  const open = useOpenItem();
  const setRelation = useSetRelation();
  const remove = useRemoveRelation();
  const [choice, setChoice] = useState<(typeof KIND_CHOICES)[number] | null>(null);
  const [error, setError] = useState<string>();
  if (item.relations.length === 0 && readOnly) return null;
  const close = () => {
    setChoice(null);
    setError(undefined);
  };
  return (
    <Stack gap="xs">
      <Text fw={600}>{t("relations.title")}</Text>
      {VIEW_ORDER.map((view) => {
        const rows = item.relations.filter((r) => r.kind === view);
        if (rows.length === 0) return null;
        return (
          <Stack key={view} gap={2}>
            <Text size="xs" fw={600} c="dimmed" tt="uppercase">
              {t(`relations.kinds.${view}`)}
            </Text>
            <Stack
              gap={0}
              style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 4 }}
            >
              {rows.map(({ item: other }, index) => (
                <Box
                  key={other.id}
                  style={{
                    borderTop:
                      index === 0 ? undefined : "1px solid var(--mantine-color-default-border)",
                  }}
                >
                  <ItemLine item={other} onOpen={() => open(other.id)}>
                    {!readOnly && !other.areaArchived && !other.archived && (
                      <ActionIcon
                        variant="subtle"
                        size="sm"
                        aria-label={t("relations.remove")}
                        title={t("relations.remove")}
                        onClick={() => remove.mutate({ id: item.id, otherId: other.id })}
                      >
                        <IconX size={14} />
                      </ActionIcon>
                    )}
                  </ItemLine>
                </Box>
              ))}
            </Stack>
          </Stack>
        );
      })}
      {!readOnly && (
        <Group>
          <Menu withinPortal position="bottom-start">
            <Menu.Target>
              <Button size="compact-sm" variant="subtle" leftSection={<IconPlus size={14} />}>
                {t("relations.add")}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              {KIND_CHOICES.map((entry) => (
                <Menu.Item key={entry.label} onClick={() => setChoice(entry)}>
                  {t(`relations.kinds.${entry.label}`)}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        </Group>
      )}
      <WorkItemSearch
        opened={choice !== null}
        onClose={close}
        title={choice ? t(`relations.kinds.${choice.label}`) : ""}
        excludeId={item.id}
        error={error}
        pending={setRelation.isPending}
        onPick={(picked) => {
          if (!choice) return;
          const [id, otherId] =
            choice.direction === "out" ? [item.id, picked.id] : [picked.id, item.id];
          // The relation is stored from `id` to `otherId`; the URL names the first work item.
          setRelation.mutate(
            { id, otherId, kind: choice.kind },
            { onSuccess: close, onError: (e) => setError(e.message) },
          );
        }}
      />
    </Stack>
  );
}

export type { Area };
