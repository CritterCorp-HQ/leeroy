/** A view as a list: collapsible groups of rows, sub-work items nested where the display says. */
import { Box, Collapse, Group, Paper, Stack, Text, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorkItem } from "../structure/shared.tsx";
import listClasses from "../work-items/list.module.css";
import { WorkItemRow } from "../work-items/row.tsx";
import { GroupSums, type ItemGroup } from "./groups.tsx";
import type { ReferenceData } from "./shared.ts";

export function ViewList({
  groups,
  data,
  canWrite,
  onOpen,
}: {
  groups: ItemGroup[];
  data: ReferenceData;
  canWrite: boolean;
  onOpen: (item: WorkItem) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  // A single group needs no header to fold it away.
  const headers = groups.length > 1 || groups[0]?.key !== "";

  return (
    <Stack className={listClasses.groups} gap="xs">
      {groups.map((group) => {
        const expanded = open[group.key] ?? !group.collapsedByDefault;
        return (
          <Box key={group.key}>
            {headers && (
              <Group gap="xs" mb={4} wrap="nowrap">
                <UnstyledButton
                  onClick={() => setOpen((o) => ({ ...o, [group.key]: !expanded }))}
                  aria-expanded={expanded}
                  style={{ minWidth: 0 }}
                >
                  <Group gap={4} wrap="nowrap">
                    {expanded ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
                    {group.title}
                    <Text size="sm" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
                      {group.count}
                    </Text>
                  </Group>
                </UnstyledButton>
                <GroupSums sums={group.sums} total={group.count} data={data} />
              </Group>
            )}
            <Collapse expanded={expanded || !headers}>
              <Paper withBorder radius="md">
                {group.rows.map(({ item, depth }) => (
                  <WorkItemRow
                    key={item.id}
                    item={item}
                    depth={depth}
                    subAreas={data.subAreas}
                    writable={canWrite && !item.areaArchived}
                    onOpen={() => onOpen(item)}
                  />
                ))}
                {group.rows.length === 0 && (
                  <Text size="sm" c="dimmed" px="sm" py={4}>
                    {t("workItems.emptyGroup")}
                  </Text>
                )}
              </Paper>
            </Collapse>
          </Box>
        );
      })}
    </Stack>
  );
}
