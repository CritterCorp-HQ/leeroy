/** The stream of a work item: what changed, when and by whom (docs/domain/activity.md). */
import {
  Anchor,
  Avatar,
  Badge,
  Box,
  Button,
  Group,
  Loader,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import {
  IconInbox,
  IconKey,
  IconPlayerPlay,
  IconRobot,
  IconSettings,
  IconStack2,
} from "@tabler/icons-react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Trans, useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ok } from "../structure/shared.tsx";
import { MemberAvatar } from "./inline.tsx";

interface Actor {
  kind: "member" | "intake" | "ai" | "system";
  name: string;
  userId: string | null;
  viaToken: string | null;
  intakeId: string | null;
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
}

const PAGE = 100;

function useTimeline(workItemId: string) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useInfiniteQuery({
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
}

function ActorAvatar({ actor }: { actor: Actor }) {
  const icon = {
    intake: <IconInbox size={14} />,
    ai: <IconRobot size={14} />,
    system: <IconSettings size={14} />,
  } as const;
  const avatar =
    actor.kind === "member" ? (
      <MemberAvatar member={{ name: actor.name }} size={24} />
    ) : (
      <Avatar size={24} radius="xl" variant="light" color="gray">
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
  if (actor.kind === "system") return <b>{actor.name}</b>;
  if (actor.kind === "intake")
    return (
      <b>
        {actor.intakeId
          ? t("activity.actor.intake", { name: actor.name })
          : t("activity.actor.deletedIntake")}
      </b>
    );
  return (
    <>
      <b>{actor.name}</b>
      {!actor.userId && (
        <Text span c="dimmed">
          {" "}
          ({t("activity.actor.deletedAccount")})
        </Text>
      )}
      {actor.viaToken && (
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
  if (entry.kind === "comment_deleted") return <>{t("activity.commentDeleted")}</>;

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
              <Badge size="xs" variant="light" color="gray" leftSection={<IconStack2 size={10} />}>
                {t("activity.cascaded")}
              </Badge>
            </Tooltip>
          )}
        </Group>
      </Stack>
    </Group>
  );
}

export function ActivitySection({ workItemId }: { workItemId: string }) {
  const { t } = useTranslation();
  const timeline = useTimeline(workItemId);
  // Pages arrive newest first; the stream reads oldest first.
  const entries = (timeline.data?.pages ?? []).flatMap((page) => page.entries).reverse();
  return (
    <Stack gap="sm">
      <Text fw={600}>{t("activity.title")}</Text>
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
      {entries.map((entry) => (
        <EntryRow key={entry.id} entry={entry} />
      ))}
    </Stack>
  );
}
