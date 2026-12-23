/** How the signed-in member's page of a project shows its work items; stored on the server. */
import { PROJECT_DEFAULT_DISPLAY, parseDisplay, type ViewDisplay } from "@leeroy/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { notify } from "../notify.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ok, okEmpty } from "../structure/shared.tsx";

const same = (a: ViewDisplay, b: ViewDisplay) =>
  (Object.keys(b) as (keyof ViewDisplay)[]).every((key) => a[key] === b[key]);

export function useProjectDisplay(projectId: string) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const queryKey = ["workspaces", workspaceId, "projects", projectId, "display"];
  const param = { workspaceId, projectId };
  const stored = useQuery({
    queryKey,
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].projects[":projectId"].display.$get({ param }), t),
  });
  const write = useMutation({
    // One after the other, so that the last change is the one that stays.
    scope: { id: `project-display:${projectId}` },
    mutationFn: async (display: ViewDisplay | null) => {
      const route = api.workspaces[":workspaceId"].projects[":projectId"].display;
      return okEmpty(
        display ? await route.$put({ param, json: { display } }) : await route.$delete({ param }),
        t,
      );
    },
    onError: (error) => {
      notify({ color: "danger", message: error.message });
      return queryClient.invalidateQueries({ queryKey });
    },
  });
  /** Shown at once, saved in the background. */
  const change = (display: ViewDisplay | null) => {
    queryClient.setQueryData(queryKey, { display });
    write.mutate(display);
  };
  const value = stored.data?.display;
  const display = value ? parseDisplay(value) : PROJECT_DEFAULT_DISPLAY;
  return {
    display,
    /** Whether the stored setting is known (or can't be: then the default shows). */
    ready: !stored.isPending,
    changed: !same(display, PROJECT_DEFAULT_DISPLAY),
    save: (next: ViewDisplay) => change(next),
    reset: () => change(null),
  };
}
