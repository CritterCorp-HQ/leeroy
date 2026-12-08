/** What the structure and work item screens share: queries, roles, small visual parts. */
import { Badge, Group, Text } from "@mantine/core";
import { IconAlertCircle, IconCircleCheck, IconStack2, type TablerIcon } from "@tabler/icons-react";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { InferResponseType } from "hono/client";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useCurrentWorkspace, useWorkspaceId } from "../routes/workspaces.tsx";

type ListAreas = (typeof api.workspaces)[":workspaceId"]["areas"]["$get"];
export type Area = Extract<InferResponseType<ListAreas>, unknown[]>[number];
export type SubArea = Area["subAreas"][number];
type ListTypes = (typeof api.workspaces)[":workspaceId"]["work-item-types"]["$get"];
export type WorkItemType = Extract<InferResponseType<ListTypes>, unknown[]>[number];
export type Status = WorkItemType["statuses"][number];
type ListLabels = (typeof api.workspaces)[":workspaceId"]["labels"]["$get"];
export type Label = Extract<InferResponseType<ListLabels>, unknown[]>[number];
type ListItems = (typeof api.workspaces)[":workspaceId"]["work-items"]["$get"];
export type WorkItem = Extract<InferResponseType<ListItems>, unknown[]>[number];
type GetItem = (typeof api.workspaces)[":workspaceId"]["work-items"][":workItemId"]["$get"];
export type WorkItemDetail = Extract<InferResponseType<GetItem, 200>, { id: string }>;
type ListMembers = (typeof api.workspaces)[":workspaceId"]["members"]["$get"];
export type Member = Extract<InferResponseType<ListMembers>, unknown[]>[number];

/** The body of a successful call (error bodies carry `error`); throws a translated error otherwise. */
export async function ok<R extends { ok: boolean; status: number; json(): Promise<unknown> }>(
  res: R,
  t: TFunction,
): Promise<Exclude<Awaited<ReturnType<R["json"]>>, { error: string }>> {
  if (res.ok) return (await res.json()) as never;
  throw new Error(await errorMessage(res, t));
}
export async function okEmpty(
  res: { ok: boolean; status: number; json(): Promise<unknown> },
  t: TFunction,
): Promise<void> {
  if (!res.ok) throw new Error(await errorMessage(res, t));
}

/** A readable, translated message for a failed API response. */
export async function errorMessage(
  res: { status: number; json(): Promise<unknown> },
  t: TFunction,
): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  switch (body?.error) {
    case "name_taken":
      return t("errors.nameTaken");
    case "key_taken":
      return t("errors.keyTaken");
    case "area_archived":
      return t("errors.areaArchived");
    case "weight_not_allowed":
      return t("errors.weightNotAllowed");
    case "invalid_dates":
      return t("errors.invalidDates");
    default:
      return res.status === 403 ? t("errors.forbidden") : t("errors.generic");
  }
}

export const queryKeys = {
  areas: (workspaceId: string, archived = false) => ["workspaces", workspaceId, "areas", archived],
  area: (workspaceId: string, areaId: string) => ["workspaces", workspaceId, "area", areaId],
  types: (workspaceId: string) => ["workspaces", workspaceId, "work-item-types"],
  labels: (workspaceId: string) => ["workspaces", workspaceId, "labels"],
  members: (workspaceId: string) => ["workspaces", workspaceId, "members"],
  items: (workspaceId: string, areaId: string, subAreaId?: string) => [
    "workspaces",
    workspaceId,
    "work-items",
    "list",
    areaId,
    subAreaId ?? null,
  ],
  projects: (workspaceId: string, archived = false) => [
    "workspaces",
    workspaceId,
    "projects",
    "list",
    archived,
  ],
  project: (workspaceId: string, projectId: string) => [
    "workspaces",
    workspaceId,
    "projects",
    "one",
    projectId,
  ],
  projectItems: (workspaceId: string, projectId: string) => [
    "workspaces",
    workspaceId,
    "work-items",
    "project",
    projectId,
  ],
  item: (workspaceId: string, itemId: string) => ["workspaces", workspaceId, "work-items", itemId],
};

/** Everything that depends on areas, sub-areas or work items. */
export const invalidateStructure = (queryClient: QueryClient, workspaceId: string) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "areas"] }),
    queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "area"] }),
    queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "work-items"] }),
    queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "labels"] }),
    queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "projects"] }),
  ]);

export function areasQuery(workspaceId: string, archived: boolean, t: TFunction) {
  return queryOptions({
    queryKey: queryKeys.areas(workspaceId, archived),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"].areas.$get({
          param: { workspaceId },
          query: archived ? { archived: "true" } : {},
        }),
        t,
      ) as Promise<Area[]>,
  });
}

export function useAreas(archived = false) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery(areasQuery(workspaceId, archived, t));
}

export function useArea(areaId: string) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: queryKeys.area(workspaceId, areaId),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"].areas[":areaId"].$get({
          param: { workspaceId, areaId },
        }),
        t,
      ) as Promise<Area>,
  });
}

export function useWorkItemTypes() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: queryKeys.types(workspaceId),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-item-types"].$get({ param: { workspaceId } }),
        t,
      ),
    staleTime: 60_000,
  });
}

export function useLabels() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: queryKeys.labels(workspaceId),
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].labels.$get({ param: { workspaceId } }), t),
  });
}

export function useMembers() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: queryKeys.members(workspaceId),
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].members.$get({ param: { workspaceId } }), t),
  });
}

/** What the signed-in member may do in the current workspace. */
export function useAccess() {
  const role = useCurrentWorkspace()?.role;
  return { canWrite: role === "owner" || role === "editor", isOwner: role === "owner" };
}

/** CSS color for a Mantine color name; none = gray. */
export const colorVar = (color: string | null | undefined, shade = 6) =>
  `var(--mantine-color-${color ?? "gray"}-${shade})`;

/** Emoji, otherwise a dot in the area's color. */
export function AreaIcon({
  area,
  size = 18,
}: {
  area: Pick<Area, "emoji" | "color">;
  size?: number;
}) {
  if (area.emoji) {
    return (
      <Text
        component="span"
        lh={1}
        style={{ fontSize: size, width: size + 2, textAlign: "center" }}
      >
        {area.emoji}
      </Text>
    );
  }
  return (
    <span
      style={{
        width: size * 0.6,
        height: size * 0.6,
        margin: size * 0.2,
        borderRadius: "50%",
        background: colorVar(area.color),
        display: "inline-block",
        flexShrink: 0,
      }}
    />
  );
}

/** The key of an area in its color (`HL`). */
export function KeyBadge({ areaKey, color }: { areaKey: string; color: string | null }) {
  return (
    <Badge variant="light" color={color ?? "gray"} radius="sm" style={{ flexShrink: 0 }}>
      {areaKey}
    </Badge>
  );
}

/** A link to an area's page that looks like its children, not like a link. */
export function AreaLink({
  areaId,
  children,
  subAreaId,
}: {
  areaId: string;
  children: ReactNode;
  subAreaId?: string;
}) {
  const workspaceId = useWorkspaceId();
  const style = {
    color: "inherit",
    textDecoration: "none",
    display: "block",
    minWidth: 0,
  } as const;
  return subAreaId ? (
    <Link
      to="/workspaces/$workspaceId/areas/$areaId/sub-areas/$subAreaId"
      params={{ workspaceId, areaId, subAreaId }}
      style={style}
    >
      {children}
    </Link>
  ) : (
    <Link
      to="/workspaces/$workspaceId/areas/$areaId"
      params={{ workspaceId, areaId }}
      style={style}
    >
      {children}
    </Link>
  );
}

export function AreaTitle({ area }: { area: Area }) {
  return (
    <Group gap="xs" wrap="nowrap">
      <AreaIcon area={area} />
      <span>{area.name}</span>
    </Group>
  );
}

const TYPE_ICONS: Record<string, TablerIcon> = {
  IconCircleCheck,
  IconAlertCircle,
  IconStack2,
};

export function TypeIcon({
  type,
  size = 16,
}: {
  type: Pick<WorkItemType, "icon" | "color">;
  size?: number;
}) {
  const Icon = TYPE_ICONS[type.icon] ?? IconCircleCheck;
  return <Icon size={size} stroke={1.75} color={colorVar(type.color)} style={{ flexShrink: 0 }} />;
}

/** A status as a colored dot with its name. */
export function StatusLabel({ status }: { status: Pick<Status, "name" | "color"> }) {
  return (
    <Group gap={6} wrap="nowrap">
      <span
        style={{
          width: 10,
          height: 10,
          borderRadius: "50%",
          background: colorVar(status.color, 5),
          flexShrink: 0,
        }}
      />
      <Text span size="sm" lineClamp={1}>
        {status.name}
      </Text>
    </Group>
  );
}
