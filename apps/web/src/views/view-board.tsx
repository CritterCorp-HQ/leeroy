/**
 * A view as a board: one column per group, cards dragged between columns change the grouped
 * attribute (status, status group, priority, assignee). Columns scroll sideways; on a phone one
 * column fills most of the screen and snaps.
 */
import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  useDraggable,
  useDroppable,
} from "@dnd-kit/core";
import { isClosedGroup } from "@leeroy/core";
import { Box, Group, Paper, ScrollArea, Stack, Text } from "@mantine/core";
import { IconBan } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DragHandle, useDragAccessibility, useDragSensors } from "../dnd.tsx";
import { useFormat } from "../i18n/format.ts";
import { todayDate } from "../projects/shared.tsx";
import { LabelBadge } from "../structure/pickers.tsx";
import { TypeIcon, type WorkItem } from "../structure/shared.tsx";
import { MemberAvatar, PriorityIcon } from "../work-items/inline.tsx";
import { GroupSums, type ItemGroup } from "./groups.tsx";
import type { ReferenceData } from "./shared.ts";

export function ViewBoard({
  groups,
  data,
  canWrite,
  onOpen,
  onMove,
}: {
  groups: ItemGroup[];
  data: ReferenceData;
  canWrite: boolean;
  onOpen: (item: WorkItem) => void;
  /** Called with the changes a drop makes; the caller saves them. */
  onMove: (item: WorkItem, patch: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  const sensors = useDragSensors();
  const [active, setActive] = useState<WorkItem | null>(null);
  const itemById = new Map(groups.flatMap((g) => g.rows.map(({ item }) => [item.id, item])));
  const groupByKey = new Map(groups.map((g) => [g.key, g]));
  const draggable = canWrite && groups.some((g) => g.dropPatch !== null);

  const accessibility = useDragAccessibility((activeId, overId) => {
    const item = itemById.get(String(activeId));
    if (!item) return null;
    const over = overId === null ? undefined : groupByKey.get(String(overId));
    return { name: `${item.identifier} ${item.title}`, target: over?.name ?? "" };
  });

  const onDragStart = (event: DragStartEvent) =>
    setActive(itemById.get(String(event.active.id)) ?? null);
  const onDragEnd = (event: DragEndEvent) => {
    setActive(null);
    const item = itemById.get(String(event.active.id));
    const group = event.over ? groupByKey.get(String(event.over.id)) : undefined;
    const patch = item && group?.dropPatch?.(item);
    if (item && patch && Object.keys(patch).length > 0) onMove(item, patch);
  };

  return (
    <DndContext
      sensors={sensors}
      accessibility={accessibility}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setActive(null)}
    >
      <ScrollArea type="auto" offsetScrollbars scrollbars="x">
        <Group
          gap="sm"
          align="flex-start"
          wrap="nowrap"
          pb="sm"
          style={{ scrollSnapType: "x mandatory" }}
        >
          {groups.map((group) => (
            <Column
              key={group.key}
              group={group}
              data={data}
              accepts={active ? group.dropPatch?.(active) != null : true}
              dragging={active !== null}
            >
              {group.rows.map(({ item }) => (
                <Card
                  key={item.id}
                  item={item}
                  data={data}
                  draggable={draggable && !item.areaArchived}
                  onOpen={() => onOpen(item)}
                />
              ))}
              {group.rows.length === 0 && (
                <Text size="sm" c="dimmed" ta="center" py="md">
                  {t("views.emptyColumn")}
                </Text>
              )}
            </Column>
          ))}
        </Group>
      </ScrollArea>
      <DragOverlay>
        {active ? <CardBody item={active} data={data} handle={null} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function Column({
  group,
  data,
  accepts,
  dragging,
  children,
}: {
  group: ItemGroup;
  data: ReferenceData;
  accepts: boolean;
  dragging: boolean;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: group.key,
    disabled: !group.dropPatch || !accepts,
  });
  return (
    <Paper
      ref={setNodeRef}
      withBorder
      radius="md"
      p="xs"
      w="min(85vw, 300px)"
      aria-label={group.name}
      role="region"
      style={{
        flexShrink: 0,
        border: "1px solid var(--mantine-color-gray-4)",
        scrollSnapAlign: "start",
        background: isOver ? "var(--house-accent)" : "var(--mantine-color-gray-0)",
        opacity: dragging && !accepts ? 0.5 : 1,
        transition: "opacity 120ms, background 120ms",
      }}
    >
      <Stack gap={2} mb="xs" px={4}>
        <Group gap={6} wrap="nowrap" justify="space-between">
          <Box style={{ minWidth: 0 }}>{group.title}</Box>
          <Text style={{ fontVariantNumeric: "tabular-nums" }} size="sm" c="dimmed">
            {group.count}
          </Text>
        </Group>
        <GroupSums sums={group.sums} total={group.count} data={data} />
      </Stack>
      <Stack gap="xs">{children}</Stack>
    </Paper>
  );
}

function Card({
  item,
  data,
  draggable,
  onOpen,
}: {
  item: WorkItem;
  data: ReferenceData;
  draggable: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const drag = useDraggable({ id: item.id, disabled: !draggable });
  return (
    <Box ref={drag.setNodeRef} style={{ opacity: drag.isDragging ? 0.35 : 1 }}>
      <CardBody
        item={item}
        data={data}
        onOpen={onOpen}
        handle={
          draggable ? (
            <DragHandle
              handle={drag}
              label={t("views.dragCard", { identifier: item.identifier })}
            />
          ) : null
        }
      />
    </Box>
  );
}

function CardBody({
  item,
  data,
  handle,
  onOpen,
}: {
  item: WorkItem;
  data: ReferenceData;
  handle: React.ReactNode;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const { calendarDate } = useFormat();
  const entry = data.statusById.get(item.statusId);
  const type = data.types.find((x) => x.id === item.typeId);
  const assignee = data.members.find((m) => m.userId === item.assigneeId);
  const labels = item.labelIds
    .map((id) => data.labels.find((l) => l.id === id))
    .filter((l) => l !== undefined);
  const overdue =
    item.dueDate !== null &&
    item.dueDate < todayDate() &&
    entry !== undefined &&
    !isClosedGroup(entry.status.group);

  return (
    <Paper
      withBorder
      radius="sm"
      p="xs"
      shadow="xs"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (onOpen && e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen();
        }
      }}
      style={{ cursor: onOpen ? "pointer" : "grabbing" }}
    >
      <Group gap={6} wrap="nowrap" justify="space-between" mb={4}>
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          {type && <TypeIcon type={type} />}
          <Text size="xs" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
            {item.identifier}
          </Text>
          {item.blocked && (
            <IconBan size={14} color="var(--cc-ink)" aria-label={t("relations.blockedIcon")}>
              <title>{t("relations.blockedIcon")}</title>
            </IconBan>
          )}
        </Group>
        {handle}
      </Group>
      <Text size="sm" lineClamp={3} mb={6}>
        {item.title}
      </Text>
      <Group gap={6} wrap="wrap" justify="space-between">
        <Group gap={6} wrap="wrap" style={{ minWidth: 0 }}>
          <PriorityIcon priority={item.priority} size={14} />
          {labels.slice(0, 2).map((label) => (
            <LabelBadge compact key={label.id} label={label} />
          ))}
          {item.childCount > 0 && (
            <Text style={{ fontVariantNumeric: "tabular-nums" }} size="xs" c="dimmed">
              {item.childCompletedCount}/{item.childCount}
            </Text>
          )}
          {item.dueDate && (
            <Text
              size="xs"
              style={{ fontVariantNumeric: "tabular-nums" }}
              c={overdue ? "black" : "dimmed"}
              bg={overdue ? "warning" : "transparent"}
              fw={overdue ? 600 : undefined}
            >
              {calendarDate(item.dueDate)}
            </Text>
          )}
        </Group>
        {item.assigneeId && <MemberAvatar member={assignee} size={20} />}
      </Group>
    </Paper>
  );
}
