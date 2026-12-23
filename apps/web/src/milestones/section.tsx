/** The milestones of an area or sub-area, above its list; finished and archived ones collapsed. */
import { isFinishedProjectStatus } from "@leeroy/core";
import {
  Box,
  Button,
  Collapse,
  Group,
  Paper,
  Stack,
  Text,
  Title,
  UnstyledButton,
} from "@mantine/core";
import { IconChevronDown, IconChevronRight, IconFlag, IconPlus } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ProgressBar, ProjectDates, ProjectStatusBadge } from "../projects/shared.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { type Area, useAccess } from "../structure/shared.tsx";
import classes from "../work-items/list.module.css";
import { MilestoneDialog } from "./dialogs.tsx";
import { type Milestone, useMilestones } from "./shared.tsx";

export function MilestoneSection({
  area,
  subAreaId,
}: {
  area: Area;
  subAreaId?: string | undefined;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const { canWrite } = useAccess();
  const milestones = useMilestones();
  const [creating, setCreating] = useState(false);
  const [showClosed, setShowClosed] = useState(false);

  const subArea = area.subAreas.find((s) => s.id === subAreaId);
  const writable = canWrite && !area.archivedAt && !subArea?.archivedAt;
  // The area page shows its sub-areas' milestones too, a sub-area page also the area's.
  const own = (milestones.data ?? []).filter(
    (m) =>
      m.areaId === area.id && (!subAreaId || m.subAreaId === null || m.subAreaId === subAreaId),
  );
  const isOpen = (m: Milestone) => m.archivedAt === null && !isFinishedProjectStatus(m.status);
  const open = own.filter(isOpen);
  const closed = own.filter((m) => !isOpen(m));

  if (!milestones.data || (own.length === 0 && !writable)) return null;

  const row = (milestone: Milestone) => {
    const sub = subAreaId
      ? undefined
      : area.subAreas.find((s) => s.id === milestone.subAreaId)?.name;
    return (
      <UnstyledButton
        key={milestone.id}
        px="sm"
        py={6}
        w="100%"
        onClick={() =>
          navigate({
            to: "/workspaces/$workspaceId/milestones/$milestoneId",
            params: { workspaceId, milestoneId: milestone.id },
          })
        }
      >
        <Group justify="space-between" gap="sm" wrap="wrap">
          <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flex: "1 1 200px" }}>
            <IconFlag size={14} style={{ flexShrink: 0 }} />
            <Text size="sm" fw={600} truncate>
              {milestone.name}
            </Text>
            {sub && (
              <Text size="xs" c="dimmed" truncate>
                {sub}
              </Text>
            )}
          </Group>
          <ProjectStatusBadge status={milestone.status} />
          {milestone.archivedAt && (
            <Text size="xs" c="dimmed">
              {t("projects.archived")}
            </Text>
          )}
          <ProjectDates project={milestone} />
          <Box style={{ flex: "0 1 260px", minWidth: 160 }}>
            <ProgressBar counts={milestone.counts} />
          </Box>
        </Group>
      </UnstyledButton>
    );
  };

  return (
    <Stack gap={4}>
      <Group justify="space-between">
        <Title order={3} size="h5">
          {t("milestones.title")}
        </Title>
        {writable && (
          <Button
            variant="subtle"
            size="compact-sm"
            leftSection={<IconPlus size={14} />}
            onClick={() => setCreating(true)}
          >
            {t("milestones.new")}
          </Button>
        )}
      </Group>
      {(open.length > 0 || closed.length > 0) && (
        <Paper withBorder radius="md">
          {open.map(row)}
          {closed.length > 0 && (
            <Box className={open.length ? classes.separator : undefined}>
              <UnstyledButton
                px="sm"
                py={2}
                c="dimmed"
                aria-expanded={showClosed}
                onClick={() => setShowClosed((s) => !s)}
              >
                <Group gap={4}>
                  {showClosed ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                  <Text size="sm">{t("milestones.closed", { count: closed.length })}</Text>
                </Group>
              </UnstyledButton>
              <Collapse expanded={showClosed}>
                <Box className={classes.separator}>{closed.map(row)}</Box>
              </Collapse>
            </Box>
          )}
        </Paper>
      )}
      {creating && (
        <MilestoneDialog area={area} subAreaId={subAreaId} onClose={() => setCreating(false)} />
      )}
    </Stack>
  );
}
