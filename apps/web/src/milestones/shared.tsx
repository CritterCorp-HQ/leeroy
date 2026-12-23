/** What the milestone screens share: the query, types and small parts. */
import { compareMilestones } from "@leeroy/core";
import { Anchor } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { InferResponseType } from "hono/client";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ok, queryKeys } from "../structure/shared.tsx";

type ListMilestones = (typeof api.workspaces)[":workspaceId"]["milestones"]["$get"];
export type Milestone = Extract<InferResponseType<ListMilestones>, unknown[]>[number];

/** Every milestone of the workspace, archived ones included, by target date and name. */
export function useMilestones() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: queryKeys.milestones(workspaceId),
    queryFn: async () => {
      const found = (await ok(
        await api.workspaces[":workspaceId"].milestones.$get({
          param: { workspaceId },
          query: { archived: "all" },
        }),
        t,
      )) as Milestone[];
      return found.sort(compareMilestones);
    },
  });
}

/** Whether work items can newly be put into it. */
export const isAssignableMilestone = (milestone: Milestone) =>
  milestone.archivedAt === null && !milestone.readOnly;

/** "Open milestone" below the field of a work item. */
export function MilestoneLink({ milestone }: { milestone: Pick<Milestone, "id"> }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return (
    <Anchor
      size="xs"
      renderRoot={(props) => (
        <Link
          {...props}
          to="/workspaces/$workspaceId/milestones/$milestoneId"
          params={{ workspaceId, milestoneId: milestone.id }}
        />
      )}
    >
      {t("milestones.open")}
    </Anchor>
  );
}
