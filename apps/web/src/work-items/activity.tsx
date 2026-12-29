import { MAX_COMMENT_LENGTH } from "@leeroy/core";
/** The stream of a work item: what changed, when and by whom (docs/domain/activity.md). */
import {
  ActionIcon,
  Anchor,
  Avatar,
  Badge,
  Box,
  Button,
  Group,
  Loader,
  Menu,
  SegmentedControl,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import {
  IconBrandGithub,
  IconDots,
  IconInbox,
  IconKey,
  IconPlayerPlay,
  IconRobot,
  IconSettings,
  IconStack2,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { type Identity, IdentityAvatar } from "../account/identity-avatar.tsx";
import { api } from "../api.ts";
import { MarkdownEditor } from "../editor/markdown-editor.tsx";
import { useFormat } from "../i18n/format.ts";
import { notify } from "../notify.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { MarkdownText } from "../structure/markdown.tsx";
import { ok, okEmpty, useAccess } from "../structure/shared.tsx";
import { MemberAvatar } from "./inline.tsx";
import { backgroundRefresh, useRefreshOnWindowFocus } from "./refresh.ts";

interface Actor {
  kind: "member" | "intake" | "ai" | "system" | "github";
  name: string;
  userId: string | null;
  viaToken: string | null;
  intakeId: string | null;
  image?: string;
  /** The identity the API token acted under. */
  identity?: Identity | null;
}
interface ItemValue {
  id: string;
  identifier: string;
  title: string;
  deleted: boolean;
}
interface Named {
  id: string;
  name: string;
  identifier?: string;
}
interface Entry {
  id: string;
  kind: string;
  at: string;
  actor: Actor;
  cascaded: boolean;
  cause?: { kind: string; name: string | null };
  field?: string;
  from?: unknown;
  to?: unknown;
  /** Comments */
  mine?: boolean;
  edited?: boolean;
  editedAt?: string;
  body?: string;
  /** Comments from GitHub: where they were written. */
  sourceUrl?: string;
  system?: { key: string; params: Record<string, unknown> };
}

const FILTERS = ["all", "comments", "activity"] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_KEY = "leeroy.activityFilter";

function readFilter(): Filter {
  try {
    const stored = localStorage.getItem(FILTER_KEY);
    return FILTERS.find((f) => f === stored) ?? "all";
  } catch {
    return "all";
  }
}

const PAGE = 100;

/** Whether a comment may be saved as it is. */
const savable = (body: string) => body.trim() !== "" && body.length <= MAX_COMMENT_LENGTH;

function useTimeline(workItemId: string) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const timeline = useInfiniteQuery({
    ...backgroundRefresh,
    queryKey: ["workspaces", workspaceId, "work-items", "timeline", workItemId],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"][":workItemId"].timeline.$get({
          param: { workspaceId, workItemId },
          query: { limit: String(PAGE), ...(pageParam && { before: pageParam }) },
        }),
        t,
      ) as Promise<{ entries: Entry[]; nextBefore: string | null }>,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
  useRefreshOnWindowFocus(timeline.refetch);
  return timeline;
}

function ActorAvatar({ actor }: { actor: Actor }) {
  const icon = {
    intake: <IconInbox size={14} />,
    ai: <IconRobot size={14} />,
    system: <IconSettings size={14} />,
    github: <IconBrandGithub size={14} />,
  } as const;
  const avatar = actor.identity ? (
    <IdentityAvatar identity={actor.identity} size={24} />
  ) : actor.kind === "member" ? (
    <MemberAvatar
      member={{ name: actor.name, userId: actor.userId, image: actor.image }}
      size={24}
    />
  ) : (
    <Avatar size={24} radius="xl" variant="light">
      {icon[actor.kind]}
    </Avatar>
  );
  if (!actor.viaToken && actor.viaToken !== "") return avatar;
  return (
    <Box pos="relative" style={{ lineHeight: 0 }}>
      {avatar}
      <Box pos="absolute" right={-4} bottom={-4} style={{ lineHeight: 0 }}>
        <IconKey size={12} />
      </Box>
    </Box>
  );
}

function ActorName({ actor }: { actor: Actor }) {
  const { t } = useTranslation();
  if (actor.kind === "ai") return <b>{t("activity.actor.ai")}</b>;
  if (actor.kind === "system" || actor.kind === "github") return <b>{actor.name}</b>;
  if (actor.kind === "intake")
    return (
      <b>
        {actor.intakeId
          ? t("activity.actor.intake", { name: actor.name })
          : t("activity.actor.deletedIntake")}
      </b>
    );
  // The member is always named with an identity, so nobody can pose as someone else.
  return (
    <>
      <b
        title={actor.viaToken ? t("activity.actor.viaToken", { name: actor.viaToken }) : undefined}
      >
        {actor.identity
          ? t("activity.actor.identity", { identity: actor.identity.name, name: actor.name })
          : actor.name}
      </b>
      {!actor.userId && (
        <Text span c="dimmed">
          {" "}
          ({t("activity.actor.deletedAccount")})
        </Text>
      )}
      {actor.viaToken && !actor.identity && (
        <Text span c="dimmed">
          {" "}
          {t("activity.actor.viaToken", { name: actor.viaToken })}
        </Text>
      )}
    </>
  );
}

function ItemLink({ value, children }: { value: ItemValue | null; children?: React.ReactNode }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const peek = useRouterState({ select: (state) => state.location.state.peek });
  if (!value)
    return (
      <Text span c="dimmed">
        {t("activity.hiddenItem")}
      </Text>
    );
  if (value.deleted)
    return (
      <Tooltip label={value.title}>
        <Text span td="line-through">
          {value.identifier} ({t("activity.deleted")})
        </Text>
      </Tooltip>
    );
  return (
    <Tooltip label={value.title}>
      <Anchor
        component="button"
        type="button"
        fz="inherit"
        onClick={() =>
          navigate({
            to: "/workspaces/$workspaceId/work-items/$workItemId",
            params: { workspaceId, workItemId: value.id },
            ...(peek && { state: { peek } as never }),
          })
        }
      >
        {children ?? value.identifier}
      </Anchor>
    </Tooltip>
  );
}

const FIELDS = [
  "title",
  "description",
  "priority",
  "startDate",
  "dueDate",
  "type",
  "status",
  "assignee",
  "weight",
  "project",
  "milestone",
  "subArea",
  "area",
] as const;

/** The sentence of one entry, after the actor's name. */
function Sentence({ entry }: { entry: Entry }) {
  const { t } = useTranslation();
  const { calendarDate } = useFormat();
  const field = entry.field;
  const text = (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    if (field === "priority") return t(`priority.${value as "none"}`);
    if (field === "startDate" || field === "dueDate") return calendarDate(String(value));
    if (field === "area") {
      const area = value as Named;
      return `${area.name} (${area.identifier})`;
    }
    if (typeof value === "object") return (value as Named).name;
    return String(value);
  };
  if (entry.kind === "created") return <>{t("activity.created")}</>;
  if (entry.kind === "archived") return <>{t("activity.archived")}</>;
  if (entry.kind === "restored") return <>{t("activity.restored")}</>;
  if (entry.kind === "comment_deleted") {
    const whose = (entry.to as { whose: "own" | "other" | "system" } | null)?.whose ?? "own";
    return <>{t(`activity.commentDeleted.${whose}`)}</>;
  }

  if (field === "labels") {
    const to = entry.to as { added: Named[]; removed: Named[] };
    const names = (list: Named[]) => list.map((l) => l.name).join(", ");
    return (
      <>
        {to.added.length > 0 && t("activity.labelsAdded", { labels: names(to.added) })}
        {to.added.length > 0 && to.removed.length > 0 && " · "}
        {to.removed.length > 0 && t("activity.labelsRemoved", { labels: names(to.removed) })}
      </>
    );
  }
  if (field === "parent") {
    const from = (entry.from as { item: ItemValue | null } | null)?.item;
    const to = (entry.to as { item: ItemValue | null } | null)?.item;
    if (entry.from === null)
      return (
        <Trans
          i18nKey="activity.parentSet"
          values={{ item: to?.identifier }}
          components={{ item: <ItemLink value={to ?? null} /> }}
        />
      );
    if (entry.to === null)
      return (
        <Trans
          i18nKey="activity.parentRemoved"
          values={{ item: from?.identifier }}
          components={{ item: <ItemLink value={from ?? null} /> }}
        />
      );
    return (
      <Trans
        i18nKey="activity.parentChanged"
        values={{ from: from?.identifier, to: to?.identifier }}
        components={{
          from: <ItemLink value={from ?? null} />,
          to: <ItemLink value={to ?? null} />,
        }}
      />
    );
  }
  if (field === "child") {
    const added = entry.to !== null;
    const item = ((added ? entry.to : entry.from) as { item: ItemValue | null }).item;
    return (
      <Trans
        i18nKey={added ? "activity.childAdded" : "activity.childRemoved"}
        values={{ item: item?.identifier }}
        components={{ item: <ItemLink value={item} /> }}
      />
    );
  }
  if (field === "relation") {
    const added = entry.to !== null;
    const value = (added ? entry.to : entry.from) as { view: string; item: ItemValue | null };
    return (
      <Trans
        i18nKey={added ? "activity.relationAdded" : "activity.relationRemoved"}
        values={{
          kind: t(`relations.kinds.${value.view as "blocks"}`),
          item: value.item?.identifier,
        }}
        components={{ item: <ItemLink value={value.item} /> }}
      />
    );
  }
  if (field === "description") return <>{t("activity.descriptionChanged")}</>;
  if (!field || !(FIELDS as readonly string[]).includes(field)) return null;

  const label = t(`activity.fields.${field as (typeof FIELDS)[number]}`);
  const from = text(entry.from);
  const to = text(entry.to);
  if (from === null && to !== null) return <>{t("activity.set", { field: label, to })}</>;
  if (to === null && from !== null) return <>{t("activity.cleared", { field: label, from })}</>;
  return <>{t("activity.changed", { field: label, from, to })}</>;
}

function EntryRow({ entry }: { entry: Entry }) {
  const { t } = useTranslation();
  const { relativeTime, dateTime } = useFormat();
  const cause = entry.cause
    ? t(`activity.causes.${entry.cause.kind as "label_deleted"}`, {
        name: entry.cause.name ?? "",
        defaultValue: "",
      })
    : "";
  return (
    <Group gap="sm" wrap="nowrap" align="flex-start">
      <ActorAvatar actor={entry.actor} />
      <Stack gap={2} style={{ minWidth: 0 }}>
        <Text size="sm">
          <ActorName actor={entry.actor} /> <Sentence entry={entry} />
        </Text>
        <Group gap="xs">
          <Tooltip label={dateTime(entry.at)}>
            <Text size="xs" c="dimmed">
              {relativeTime(entry.at)}
            </Text>
          </Tooltip>
          {entry.cascaded && (
            <Tooltip label={cause || t("activity.cascadedHint")}>
              <Badge size="xs" variant="light" leftSection={<IconStack2 size={10} />}>
                {t("activity.cascaded")}
              </Badge>
            </Tooltip>
          )}
        </Group>
      </Stack>
    </Group>
  );
}

function useCommentMutations(workItemId: string) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ["workspaces", workspaceId, "work-items", "timeline", workItemId],
    });
  const onError = (error: Error) => notify({ color: "danger", message: error.message });
  return {
    create: useMutation({
      mutationFn: async (body: string) =>
        ok(
          await api.workspaces[":workspaceId"]["work-items"][":workItemId"].comments.$post({
            param: { workspaceId, workItemId },
            json: { body },
          }),
          t,
        ),
      onError,
      onSettled: refresh,
    }),
    edit: useMutation({
      mutationFn: async ({ id, body }: { id: string; body: string }) =>
        ok(
          await api.workspaces[":workspaceId"].comments[":commentId"].$patch({
            param: { workspaceId, commentId: id },
            json: { body },
          }),
          t,
        ),
      onError,
      onSettled: refresh,
    }),
    remove: useMutation({
      mutationFn: async (id: string) =>
        okEmpty(
          await api.workspaces[":workspaceId"].comments[":commentId"].$delete({
            param: { workspaceId, commentId: id },
          }),
          t,
        ),
      onError,
      onSettled: refresh,
    }),
  };
}

/** The evaluation of an intake's AI: every change with its reason, and the duplicate decision. */
function EvaluationText({ params }: { params: Record<string, unknown> }) {
  const { t } = useTranslation();
  const changes = (params.changes ?? []) as { field: string; value: string; reason: string }[];
  const duplicate = (params.duplicateItem as { item?: ItemValue | null } | undefined)?.item;
  const mode = params.duplicateMode === "mark" ? "marked" : "possible";
  const value = (change: { field: string; value: string }) =>
    change.field === "priority" ? t(`priority.${change.value as "none"}`) : change.value;
  return (
    <Stack gap={2}>
      <Text size="sm" fw={500}>
        {t("systemComments.evaluation")}
      </Text>
      {changes.map((change) => (
        <Text size="sm" key={`${change.field}:${change.value}`}>
          • <b>{t(`systemComments.fields.${change.field as "priority"}`)}</b> → {value(change)}
          {change.reason && (
            <Text span c="dimmed">
              : {change.reason}
            </Text>
          )}
        </Text>
      ))}
      {duplicate !== undefined && (
        <Text size="sm">
          •{" "}
          <Trans
            i18nKey={`systemComments.duplicate.${mode}`}
            values={{ item: duplicate?.identifier }}
            components={{ item: <ItemLink value={duplicate ?? null} /> }}
          />
          {Boolean(params.duplicateReason) && (
            <Text span c="dimmed">
              : {String(params.duplicateReason)}
            </Text>
          )}
        </Text>
      )}
    </Stack>
  );
}

/** A system comment: its message from key and parameters, in the viewer's language. */
function SystemText({ system }: { system: NonNullable<Entry["system"]> }) {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  if (system.key === "intake.evaluation" || system.key === "github.evaluation")
    return <EvaluationText params={system.params} />;
  const params: Record<string, string> = {};
  const items: ItemValue[] = [];
  for (const [name, value] of Object.entries(system.params)) {
    const item = (value as { item?: ItemValue | null } | null)?.item;
    if (value !== null && typeof value === "object" && "item" in value) {
      params[name] = item?.identifier ?? t("activity.hiddenItem");
      if (item) items.push(item);
    } else if (name === "time" && typeof value === "string") params[name] = dateTime(value);
    else params[name] = String(value ?? "");
  }
  return (
    <>
      <MarkdownText references>
        {t(`systemComments.${system.key}` as never, { ...params, defaultValue: system.key })}
      </MarkdownText>
      {items.length > 0 && (
        <Group gap="xs">
          {items.map((item) => (
            <Text key={item.id} size="sm">
              <ItemLink value={item} />
            </Text>
          ))}
        </Group>
      )}
    </>
  );
}

function CommentRow({
  entry,
  canWrite,
  isOwner,
  areaArchived,
  workItemId,
}: {
  entry: Entry;
  canWrite: boolean;
  isOwner: boolean;
  areaArchived: boolean;
  workItemId: string;
}) {
  const { t } = useTranslation();
  const { relativeTime, dateTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const mutations = useCommentMutations(workItemId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.body ?? "");
  const system = entry.system;
  const save = () => {
    if (!savable(draft) || mutations.edit.isPending) return;
    mutations.edit.mutate({ id: entry.id, body: draft }, { onSuccess: () => setEditing(false) });
  };
  const canEdit = canWrite && !areaArchived && !!entry.mine && !system;
  // Owners delete any comment, also in an archived area; authors delete their own.
  const canDelete = isOwner || (canWrite && !areaArchived && !!entry.mine && !system);
  return (
    <Group gap="sm" wrap="nowrap" align="flex-start">
      <ActorAvatar actor={entry.actor} />
      <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
        <Group gap="xs" justify="space-between" wrap="nowrap">
          <Text size="sm">
            <ActorName actor={entry.actor} />{" "}
            <Tooltip label={dateTime(entry.at)}>
              <Text span size="xs" c="dimmed">
                {relativeTime(entry.at)}
              </Text>
            </Tooltip>
            {entry.edited && entry.editedAt && (
              <Tooltip label={dateTime(entry.editedAt)}>
                <Text span size="xs" c="dimmed">
                  {" "}
                  ({t("activity.edited")})
                </Text>
              </Tooltip>
            )}
            {system && (
              <Badge ml="xs" size="xs" variant="light">
                {t("activity.systemComment")}
              </Badge>
            )}
          </Text>
          {(canEdit || canDelete) && (
            <Menu position="bottom-end">
              <Menu.Target>
                <ActionIcon variant="subtle" size="sm" aria-label={t("activity.actions")}>
                  <IconDots size={14} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                {canEdit && (
                  <Menu.Item
                    onClick={() => {
                      setDraft(entry.body ?? "");
                      setEditing(true);
                    }}
                  >
                    {t("common.edit")}
                  </Menu.Item>
                )}
                {canDelete && (
                  <Menu.Item onClick={() => mutations.remove.mutate(entry.id)}>
                    {t("common.delete")}
                  </Menu.Item>
                )}
              </Menu.Dropdown>
            </Menu>
          )}
        </Group>
        {editing ? (
          <>
            <MarkdownEditor
              references={{ workspaceId, excludeId: workItemId }}
              compact
              hideLabel
              autoFocus
              label={t("activity.commentField")}
              value={draft}
              onChange={setDraft}
              onSubmit={save}
              maxLength={MAX_COMMENT_LENGTH}
              minRows={2}
            />
            <Group gap="xs">
              <Button
                size="compact-sm"
                loading={mutations.edit.isPending}
                disabled={!savable(draft)}
                onClick={save}
              >
                {t("common.save")}
              </Button>
              <Button size="compact-sm" variant="default" onClick={() => setEditing(false)}>
                {t("common.cancel")}
              </Button>
            </Group>
          </>
        ) : system ? (
          <SystemText system={system} />
        ) : (
          <MarkdownText references>{entry.body ?? ""}</MarkdownText>
        )}
        {entry.sourceUrl && (
          <Anchor
            href={entry.sourceUrl}
            target="_blank"
            rel="noopener noreferrer nofollow"
            size="xs"
          >
            {t("activity.onGitHub")}
          </Anchor>
        )}
      </Stack>
    </Group>
  );
}

function CommentForm({ workItemId }: { workItemId: string }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const mutations = useCommentMutations(workItemId);
  const [body, setBody] = useState("");
  const send = () => {
    if (!savable(body) || mutations.create.isPending) return;
    mutations.create.mutate(body, { onSuccess: () => setBody("") });
  };
  return (
    <Stack gap="xs">
      <MarkdownEditor
        references={{ workspaceId, excludeId: workItemId }}
        compact
        hideLabel
        label={t("activity.commentField")}
        placeholder={t("activity.commentPlaceholder")}
        value={body}
        onChange={setBody}
        onSubmit={send}
        maxLength={MAX_COMMENT_LENGTH}
        minRows={2}
      />
      <Group>
        <Button
          size="compact-sm"
          loading={mutations.create.isPending}
          disabled={!savable(body)}
          onClick={send}
        >
          {t("activity.comment")}
        </Button>
      </Group>
    </Stack>
  );
}

export function ActivitySection({
  workItemId,
  areaArchived,
}: {
  workItemId: string;
  areaArchived: boolean;
}) {
  const { t } = useTranslation();
  const { canWrite, isOwner } = useAccess();
  const timeline = useTimeline(workItemId);
  const [filter, setFilter] = useState<Filter>(readFilter);
  const choose = (value: string) => {
    const next = FILTERS.find((f) => f === value) ?? "all";
    setFilter(next);
    try {
      localStorage.setItem(FILTER_KEY, next);
    } catch {
      // The filter is a convenience; it works without storage.
    }
  };
  // Pages arrive newest first; the stream reads oldest first. Cascaded entries are activity.
  const entries = (timeline.data?.pages ?? [])
    .flatMap((page) => page.entries)
    .reverse()
    .filter((entry) =>
      filter === "all" ? true : (entry.kind === "comment") === (filter === "comments"),
    );
  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Text fw={600}>{t("activity.title")}</Text>
        <SegmentedControl
          styles={{
            root: { border: "1px solid var(--mantine-color-gray-4)" },
            indicator: { border: "none" },
          }}
          size="xs"
          value={filter}
          onChange={choose}
          data={FILTERS.map((f) => ({ value: f, label: t(`activity.filter.${f}`) }))}
        />
      </Group>
      {timeline.isPending && <Loader size="sm" />}
      {timeline.hasNextPage && (
        <Button
          variant="subtle"
          size="compact-sm"
          leftSection={<IconPlayerPlay size={12} style={{ transform: "rotate(-90deg)" }} />}
          loading={timeline.isFetchingNextPage}
          onClick={() => timeline.fetchNextPage()}
        >
          {t("activity.loadOlder")}
        </Button>
      )}
      {entries.map((entry) =>
        entry.kind === "comment" ? (
          <CommentRow
            key={entry.id}
            entry={entry}
            canWrite={canWrite}
            isOwner={isOwner}
            areaArchived={areaArchived}
            workItemId={workItemId}
          />
        ) : (
          <EntryRow key={entry.id} entry={entry} />
        ),
      )}
      {canWrite && !areaArchived && <CommentForm workItemId={workItemId} />}
    </Stack>
  );
}
