import type { Attribute } from "@leeroy/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { notify } from "../notify.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { invalidateStructure, ok, okEmpty } from "../structure/shared.tsx";
import { rememberArea } from "./last-area.ts";

/** Changes fields of a work item; only what is given is sent. */
export function useUpdateWorkItem() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"][":workItemId"].$patch({
          param: { workspaceId, workItemId: id },
          json: patch as never,
        }),
        t,
      ),
    onSuccess: (item) => {
      const cleared = ("clearedAttributes" in item ? item.clearedAttributes : []) as Attribute[];
      if (cleared.length > 0) {
        notify({
          color: "warning",
          message: t("workItems.cleared", {
            fields: cleared.map((a) => t(`attributes.${a}`)).join(", "),
          }),
        });
      }
    },
    onError: (error) => notify({ color: "danger", message: error.message }),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });
}

export function useCreateWorkItem() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (json: Record<string, unknown>) =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$post({
          param: { workspaceId },
          json: json as never,
        }),
        t,
      ),
    onSuccess: (item) => rememberArea(workspaceId, item.areaId),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });
}

/** Archives a completed or cancelled work item, or restores an archived one. */
export function useArchiveWorkItem() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, archive }: { id: string; archive: boolean }) => {
      const route = api.workspaces[":workspaceId"]["work-items"][":workItemId"];
      const param = { workspaceId, workItemId: id };
      return ok(
        archive ? await route.archive.$post({ param }) : await route.restore.$post({ param }),
        t,
      );
    },
    onError: (error) => notify({ color: "danger", message: error.message }),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });
}

export function useDeleteWorkItem() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      okEmpty(
        await api.workspaces[":workspaceId"]["work-items"][":workItemId"].$delete({
          param: { workspaceId, workItemId: id },
        }),
        t,
      ),
    onError: (error) => notify({ color: "danger", message: error.message }),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });
}

/** Adds or replaces the relation between two work items. */
export function useSetRelation() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      otherId,
      kind,
    }: {
      id: string;
      otherId: string;
      kind: "blocks" | "relates_to" | "duplicate_of";
    }) =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"][":workItemId"].relations[
          ":otherWorkItemId"
        ].$put({
          param: { workspaceId, workItemId: id, otherWorkItemId: otherId },
          json: { kind },
        }),
        t,
      ),
    onError: (error) => notify({ color: "danger", message: error.message }),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });
}

export function useRemoveRelation() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, otherId }: { id: string; otherId: string }) =>
      okEmpty(
        await api.workspaces[":workspaceId"]["work-items"][":workItemId"].relations[
          ":otherWorkItemId"
        ].$delete({ param: { workspaceId, workItemId: id, otherWorkItemId: otherId } }),
        t,
      ),
    onError: (error) => notify({ color: "danger", message: error.message }),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });
}
