/** What the structure and work item screens share: queries, roles, small visual parts. */

import type { Attribute } from "@leeroy/core";
import { Badge, Group, Text } from "@mantine/core";
import {
  IconAlertCircle,
  IconBolt,
  IconBookmark,
  IconBug,
  IconBulb,
  IconCalendarEvent,
  IconCar,
  IconCircleCheck,
  IconClipboardList,
  IconCode,
  IconFileText,
  IconFlag,
  IconHeart,
  IconHome,
  IconMessage,
  IconMoneybag,
  IconPackage,
  IconPhone,
  IconPlant,
  IconQuestionMark,
  IconRocket,
  IconServer,
  IconSettings,
  IconShieldCheck,
  IconShoppingCart,
  IconStack2,
  IconStar,
  IconTarget,
  IconTool,
  IconTruckDelivery,
  type TablerIcon,
} from "@tabler/icons-react";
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
type ListScales = (typeof api.workspaces)[":workspaceId"]["weight-scales"]["$get"];
export type WeightScale = Extract<InferResponseType<ListScales>, unknown[]>[number];
export type WeightStep = WeightScale["steps"][number];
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
    case "limit_reached":
      return t("errors.limitReached");
    case "last_type":
      return t("errors.lastType");
    case "last_status":
      return t("errors.lastStatus");
    case "default_status":
      return t("errors.defaultStatus");
    case "default_required":
      return t("errors.defaultRequired");
    case "type_not_allowed":
      return t("errors.typeNotAllowed");
    case "attribute_forbidden":
      return t("errors.attributeForbidden");
    case "missing_required":
      return t("errors.missingRequired", {
        fields: ((body as { missing?: string[] }).missing ?? [])
          .map((a) => t(`attributes.${a as Attribute}`))
          .join(", "),
      });
    case "invalid_steps":
      return t("errors.invalidSteps");
    case "scale_in_use":
      return t("errors.scaleInUse");
    case "no_scale":
      return t("errors.noScale");
    case "invalid_dates":
      return t("errors.invalidDates");
    case "already_connected":
      return t("github.errors.alreadyConnected");
    case "access_in_use":
      return t("github.errors.accessInUse");
    case "github_issues_disabled":
      return t("github.errors.issuesDisabled");
    case "github_unauthorized":
    case "github_forbidden":
    case "github_not_found":
    case "github_rate_limited":
    case "github_unreachable":
    case "github_invalid_response":
      return t(
        `github.syncErrors.${body.error.slice("github_".length) as "unauthorized" | "forbidden" | "not_found" | "rate_limited" | "unreachable" | "invalid_response"}`,
      );
    default:
      return res.status === 403 ? t("errors.forbidden") : t("errors.generic");
  }
}

export const queryKeys = {
  areas: (workspaceId: string, archived = false) => ["workspaces", workspaceId, "areas", archived],
  area: (workspaceId: string, areaId: string) => ["workspaces", workspaceId, "area", areaId],
  types: (workspaceId: string) => ["workspaces", workspaceId, "work-item-types"],
  scales: (workspaceId: string) => ["workspaces", workspaceId, "weight-scales"],
  typeUsage: (workspaceId: string, typeId: string) => [
    "workspaces",
    workspaceId,
    "work-item-types",
    "usage",
    typeId,
  ],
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
  milestones: (workspaceId: string) => ["workspaces", workspaceId, "milestones"],
  milestoneItems: (workspaceId: string, milestoneId: string, archived = false) => [
    "workspaces",
    workspaceId,
    "work-items",
    "milestone",
    milestoneId,
    archived,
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
    queryClient.invalidateQueries({ queryKey: queryKeys.milestones(workspaceId) }),
    invalidateConfig(queryClient, workspaceId),
  ]);

/** Types, statuses, attribute rules and weight scales (and what depends on them). */
export const invalidateConfig = (queryClient: QueryClient, workspaceId: string) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.types(workspaceId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.scales(workspaceId) }),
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

export function useWeightScales() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: queryKeys.scales(workspaceId),
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"]["weight-scales"].$get({ param: { workspaceId } }), t),
    staleTime: 60_000,
  });
}

export interface ScaleView {
  id: string;
  name: string;
  unit: string;
  steps: { id: string; label: string; value: number | null }[];
}

/** The scale weights of `type` are chosen from in `area`: the area's override, else the type's. */
export function effectiveScale(
  area: Pick<Area, "allowedTypes"> | undefined,
  type: Pick<WorkItemType, "id" | "weightScale"> | undefined,
  scales: readonly ScaleView[] | undefined,
): ScaleView | null {
  if (!type?.weightScale) return null;
  const override = area?.allowedTypes.find((a) => a.typeId === type.id)?.weightScaleId;
  return (override && scales?.find((s) => s.id === override)) || type.weightScale;
}

/** The types an area allows, in workspace order. */
export const allowedTypesOf = (
  area: Pick<Area, "allowedTypes"> | undefined,
  types: readonly WorkItemType[] | undefined,
) => (types ?? []).filter((x) => area?.allowedTypes.some((a) => a.typeId === x.id));

/** A step for display: "M · 2" (label, number and unit in gray), or "5 SP" when label is the number. */
export function formatStep(
  step: { label: string; value: number | null },
  scale: Pick<ScaleView, "unit">,
  locale: string,
): { main: string; detail: string } {
  if (step.value === null) return { main: step.label, detail: "" };
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(step.value);
  const unit = scale.unit ? ` ${scale.unit}` : "";
  return step.label === String(step.value)
    ? { main: `${number}${unit}`, detail: "" }
    : { main: step.label, detail: `${number}${unit}` };
}

/** The scale of `type` in the area of a work item (areas incl. archived ones), or none. */
export function useEffectiveScaleOf(areaId: string, type: WorkItemType | undefined) {
  const areas = useAreas();
  const archived = useAreas(true);
  const scales = useWeightScales();
  const area = [...(areas.data ?? []), ...(archived.data ?? [])].find((a) => a.id === areaId);
  return effectiveScale(area, type, scales.data);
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
    <Badge variant="light" bg={colorVar(color, 2)} radius="sm" style={{ flexShrink: 0 }}>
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

/** The icons a type can use (`TYPE_ICONS` in `@leeroy/core` lists the names). */
export const TYPE_ICON_COMPONENTS: Record<string, TablerIcon> = {
  IconCircleCheck,
  IconAlertCircle,
  IconStack2,
  IconBug,
  IconBulb,
  IconRocket,
  IconFlag,
  IconStar,
  IconHeart,
  IconBookmark,
  IconTool,
  IconHome,
  IconShoppingCart,
  IconCalendarEvent,
  IconClipboardList,
  IconFileText,
  IconMessage,
  IconQuestionMark,
  IconShieldCheck,
  IconSettings,
  IconServer,
  IconCode,
  IconPackage,
  IconTruckDelivery,
  IconMoneybag,
  IconPlant,
  IconCar,
  IconPhone,
  IconBolt,
  IconTarget,
};

export function TypeIcon({
  type,
  size = 16,
}: {
  type: Pick<WorkItemType, "icon" | "color">;
  size?: number;
}) {
  const Icon = TYPE_ICON_COMPONENTS[type.icon] ?? IconCircleCheck;
  return (
    <Icon size={size} stroke={1.75} color={colorVar(type.color, 8)} style={{ flexShrink: 0 }} />
  );
}

/**
 * A status as an icon: the shape follows the status group (Plane: dashed circle, circle, half
 * circle, check, x), the color is the status' own. Color never carries the meaning alone.
 */
export function StatusIcon({
  status,
  size = 12,
}: {
  status: Pick<Status, "color" | "group">;
  size?: number;
}) {
  const color = colorVar(status.color, 7);
  const ring = { cx: 6, cy: 6, r: 5, fill: "none", stroke: color, strokeWidth: 1.5 };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
      style={{ flexShrink: 0, display: "block" }}
    >
      {status.group === "backlog" && <circle {...ring} strokeDasharray="2 1.75" />}
      {status.group === "unstarted" && <circle {...ring} />}
      {status.group === "started" && (
        <>
          <circle {...ring} />
          <path d="M6 3 A3 3 0 0 1 6 9 Z" fill={color} />
        </>
      )}
      {status.group === "completed" && (
        <>
          <circle cx="6" cy="6" r="6" fill={color} />
          <path
            d="M3.4 6.2 5.2 8 8.6 4.2"
            fill="none"
            stroke="var(--cc-paper, #fff)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {status.group === "cancelled" && (
        <>
          <circle {...ring} />
          <path
            d="M4.1 4.1 7.9 7.9M7.9 4.1 4.1 7.9"
            fill="none"
            stroke={color}
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}

/** A status as a colored dot with its name. */
export function StatusLabel({ status }: { status: Pick<Status, "name" | "color" | "group"> }) {
  return (
    <Group gap={6} wrap="nowrap">
      <StatusIcon status={status} />
      <Text span size="sm" lineClamp={1}>
        {status.name}
      </Text>
    </Group>
  );
}
