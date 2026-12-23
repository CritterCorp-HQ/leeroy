/** What the view screens share: queries and mutations, the URL state, reference data. */
import {
  DEFAULT_DISPLAY,
  parseDisplay,
  parseFilter,
  type ViewDisplay,
  type WorkItemFilter,
} from "@leeroy/core";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useMilestones } from "../milestones/shared.tsx";
import { notify } from "../notify.tsx";
import { useProjects } from "../projects/shared.tsx";
import { useGitHubConnections } from "../routes/github.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  type Area,
  ok,
  okEmpty,
  useAreas,
  useLabels,
  useMembers,
  useWeightScales,
  useWorkItemTypes,
  type WorkItem,
} from "../structure/shared.tsx";
import { backgroundRefresh, useRefreshOnWindowFocus } from "../work-items/refresh.ts";

type ListViews = (typeof api.workspaces)[":workspaceId"]["views"]["$get"];
export type SavedView = Extract<InferResponseType<ListViews>, unknown[]>[number];

/** What the URL holds: the filter and display shown, when they differ from the saved view. */
export interface ViewSearch {
  filter?: WorkItemFilter;
  display?: ViewDisplay;
}

/** Search params from the URL; whatever doesn't parse is dropped. */
export function validateViewSearch(search: Record<string, unknown>): ViewSearch {
  const filter = search.filter === undefined ? null : parseFilter(search.filter);
  return {
    ...(filter?.ok && { filter: filter.value }),
    ...(search.display !== undefined && { display: parseDisplay(search.display) }),
  };
}

export const viewKeys = {
  list: (workspaceId: string) => ["workspaces", workspaceId, "views"],
  items: (workspaceId: string, filter: WorkItemFilter) => [
    "workspaces",
    workspaceId,
    "work-items",
    "filter",
    JSON.stringify(filter),
  ],
};

export function useViews() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: viewKeys.list(workspaceId),
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].views.$get({ param: { workspaceId } }), t),
  });
}

/** The work items a filter matches; the previous result stays while a changed filter loads. */
export function useFilteredItems(filter: WorkItemFilter) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const items = useQuery({
    ...backgroundRefresh,
    queryKey: viewKeys.items(workspaceId, filter),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          // The server parses the JSON; the client type shows the parsed shape.
          query: { filter: JSON.stringify(filter) } as never,
        }),
        t,
      ) as Promise<WorkItem[]>,
    placeholderData: keepPreviousData,
  });
  useRefreshOnWindowFocus(items.refetch);
  return items;
}

export function useSaveView() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      ...json
    }: {
      id?: string;
      name?: string;
      filter?: WorkItemFilter;
      display?: ViewDisplay;
    }) =>
      id
        ? ok(
            await api.workspaces[":workspaceId"].views[":viewId"].$patch({
              param: { workspaceId, viewId: id },
              json,
            }),
            t,
          )
        : ok(
            await api.workspaces[":workspaceId"].views.$post({
              param: { workspaceId },
              json: { name: json.name ?? "", ...json },
            }),
            t,
          ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: viewKeys.list(workspaceId) }),
  });
}

export function useDeleteView() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      okEmpty(
        await api.workspaces[":workspaceId"].views[":viewId"].$delete({
          param: { workspaceId, viewId: id },
        }),
        t,
      ),
    onError: (error) => notify({ color: "danger", message: error.message }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: viewKeys.list(workspaceId) }),
  });
}

/** Filter and display a page shows: the URL's, else the saved view's, else the defaults. */
export function effectiveState(search: ViewSearch, view: SavedView | undefined) {
  const filter = search.filter ?? (view ? (parseFilter(view.filter).ok ? view.filter : {}) : {});
  const display = search.display ?? (view ? parseDisplay(view.display) : DEFAULT_DISPLAY);
  const changed =
    view !== undefined &&
    ((search.filter !== undefined &&
      JSON.stringify(search.filter) !== JSON.stringify(view.filter)) ||
      (search.display !== undefined &&
        JSON.stringify(search.display) !== JSON.stringify(parseDisplay(view.display))));
  return { filter: filter as WorkItemFilter, display, changed };
}

/** Everything the filter, the groups and the rows look up: types, areas, members, … */
export function useReferenceData() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const intakes = useQuery({
    queryKey: ["workspaces", workspaceId, "intakes"],
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].intakes.$get({ param: { workspaceId } }), t),
  });
  const repositories = useGitHubConnections();
  const types = useWorkItemTypes();
  const areas = useAreas();
  const archivedAreas = useAreas(true);
  const projects = useProjects();
  const milestones = useMilestones();
  const archivedProjects = useProjects(true);
  const labels = useLabels();
  const members = useMembers();
  const scales = useWeightScales();
  return useMemo(() => {
    const allAreas: Area[] = [...(areas.data ?? []), ...(archivedAreas.data ?? [])];
    const typeList = types.data ?? [];
    return {
      ready: types.isSuccess && areas.isSuccess && members.isSuccess,
      types: typeList,
      areas: areas.data ?? [],
      archivedAreas: archivedAreas.data ?? [],
      allAreas,
      subAreas: allAreas.flatMap((area) => area.subAreas.map((sub) => ({ ...sub, area }))),
      projects: projects.data ?? [],
      archivedProjects: archivedProjects.data ?? [],
      labels: labels.data ?? [],
      milestones: milestones.data ?? [],
      members: members.data ?? [],
      intakes: intakes.data ?? [],
      repositories: repositories.data ?? [],
      scales: scales.data ?? [],
      statusById: new Map(
        typeList.flatMap((type) => type.statuses.map((status) => [status.id, { status, type }])),
      ),
    };
  }, [
    types.data,
    types.isSuccess,
    areas.data,
    areas.isSuccess,
    archivedAreas.data,
    projects.data,
    archivedProjects.data,
    milestones.data,
    labels.data,
    members.data,
    members.isSuccess,
    intakes.data,
    repositories.data,
    scales.data,
  ]);
}
export type ReferenceData = ReturnType<typeof useReferenceData>;
