/** A view as a list: collapsible groups of rows, sub-work items nested where the display says. */
import { Box, Collapse, Group, Paper, Stack, Text, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { type ComponentProps, type ReactNode, useState } from "react";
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
  alwaysHeaders = false,
  rowProps,
  renderHeader,
  renderFooter,
}: {
  groups: ItemGroup[];
  data: ReferenceData;
  canWrite: boolean;
  onOpen: (item: WorkItem) => void;
  /** A header for a single "no value" group too. */
  alwaysHeaders?: boolean;
  /** What a page adds to its rows, e.g. "Remove from project". */
  rowProps?: (item: WorkItem) => Partial<ComponentProps<typeof WorkItemRow>>;
  /** A header of the page's own for a group; `undefined` keeps the usual one. */
  renderHeader?: (group: ItemGroup, expanded: boolean, toggle: () => void) => ReactNode;
  /** Below a group's rows, e.g. quick entry. */
  renderFooter?: (group: ItemGroup) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [shownDone, setShownDone] = useState<Record<string, boolean>>({});
  // A single group needs no header to fold it away.
  const headers = alwaysHeaders || groups.length > 1 || groups[0]?.key !== "";

  const rows = (list: ItemGroup["rows"]) =>
    list.map(({ item, depth }) => (
      <WorkItemRow
        key={item.id}
        item={item}
        depth={depth}
        subAreas={data.subAreas}
        writable={canWrite && !item.areaArchived}
        onOpen={() => onOpen(item)}
        {...rowProps?.(item)}
      />
    ));

  return (
    <Stack className={listClasses.groups} gap="xs">
      {groups.map((group) => {
        const expanded = open[group.key] ?? !group.collapsedByDefault;
        const toggle = () => setOpen((o) => ({ ...o, [group.key]: !expanded }));
        const showDone = shownDone[group.key] ?? false;
        const footer = renderFooter?.(group);
        return (
          <Box key={group.key}>
            {headers &&
              (renderHeader?.(group, expanded, toggle) ?? (
                <Group gap="xs" mb={4} wrap="nowrap">
                  <UnstyledButton onClick={toggle} aria-expanded={expanded} style={{ minWidth: 0 }}>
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
              ))}
            <Collapse expanded={expanded || !headers}>
              <Paper withBorder radius="md">
                {rows(group.rows)}
                {group.done.length > 0 && (
                  <Box className={group.rows.length ? listClasses.separator : undefined}>
                    <UnstyledButton
                      px="sm"
                      py={2}
                      c="dimmed"
                      aria-expanded={showDone}
                      onClick={() => setShownDone((o) => ({ ...o, [group.key]: !showDone }))}
                    >
                      <Group gap={4}>
                        {showDone ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                        <Text size="sm" style={{ fontVariantNumeric: "tabular-nums" }}>
                          {t("projects.doneCount", { count: group.done.length })}
                        </Text>
                      </Group>
                    </UnstyledButton>
                    <Collapse expanded={showDone}>
                      <Box className={listClasses.separator}>{rows(group.done)}</Box>
                    </Collapse>
                  </Box>
                )}
                {group.count === 0 && (
                  <Text size="sm" c="dimmed" px="sm" py={4}>
                    {t("workItems.emptyGroup")}
                  </Text>
                )}
                {footer && (
                  <Box px="sm" py={2} className={listClasses.separator}>
                    {footer}
                  </Box>
                )}
              </Paper>
            </Collapse>
          </Box>
        );
      })}
    </Stack>
  );
}
