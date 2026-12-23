/** The display options of a view: layout, grouping, order, sub-work items, empty groups. */
import { GROUP_BYS, ORDER_BYS, SUB_ITEM_MODES, type ViewDisplay } from "@leeroy/core";
import { Button, Popover, SegmentedControl, Select, Stack, Switch, Text } from "@mantine/core";
import { IconAdjustmentsHorizontal, IconLayoutKanban, IconList } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import controls from "../theme.module.css";
import { quietBorder } from "../theme.ts";
import classes from "./view-page.module.css";

/** The display in another layout; a board knows neither "no grouping" nor nesting. */
export const withLayout = (
  display: ViewDisplay,
  layout: ViewDisplay["layout"],
  fallback: ViewDisplay["groupBy"] = "status_group",
): ViewDisplay => ({
  ...display,
  layout,
  ...(layout === "board" && display.groupBy === "none" && { groupBy: fallback }),
  ...(layout === "board" && display.subItems === "nested" && { subItems: "flat" }),
});

export function LayoutSwitch({
  value,
  onChange,
}: {
  value: ViewDisplay["layout"];
  onChange: (layout: ViewDisplay["layout"]) => void;
}) {
  const { t } = useTranslation();
  return (
    <SegmentedControl
      styles={{ root: { border: quietBorder }, indicator: { borderWidth: 1 } }}
      classNames={{ label: classes.layoutLabel }}
      size="xs"
      value={value}
      onChange={(next) => onChange(next as ViewDisplay["layout"])}
      data={[
        {
          value: "list",
          label: <IconList size={16} aria-label={t("views.layouts.list")} />,
        },
        {
          value: "board",
          label: <IconLayoutKanban size={16} aria-label={t("views.layouts.board")} />,
        },
      ]}
    />
  );
}

export function DisplayMenu({
  display,
  onChange,
  groupings = GROUP_BYS,
  onReset,
}: {
  display: ViewDisplay;
  onChange: (display: ViewDisplay) => void;
  /** The groupings the page offers; a project page leaves "project" out. */
  groupings?: readonly ViewDisplay["groupBy"][];
  /** Set while the display differs from the page's default: "Reset to default". */
  onReset?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const set = <K extends keyof ViewDisplay>(key: K, value: ViewDisplay[K]) =>
    onChange({ ...display, [key]: value });
  // A board needs columns; "none" makes no sense there.
  const groupBys = groupings.filter((g) => display.layout === "list" || g !== "none");
  return (
    <Popover position="bottom-end" width={280} withinPortal shadow="md">
      <Popover.Target>
        <Button
          className={controls.quiet}
          style={{ border: quietBorder }}
          variant="default"
          size="xs"
          leftSection={<IconAdjustmentsHorizontal size={14} />}
        >
          {t("views.display")}
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm">
          <Select
            variant="quiet"
            label={t("views.groupBy")}
            value={display.groupBy}
            onChange={(value) => value && set("groupBy", value as ViewDisplay["groupBy"])}
            data={groupBys.map((g) => ({ value: g, label: t(`views.groupBys.${g}`) }))}
            allowDeselect={false}
            comboboxProps={{ withinPortal: false }}
          />
          <Select
            variant="quiet"
            label={t("views.orderBy")}
            value={display.orderBy}
            onChange={(value) => value && set("orderBy", value as ViewDisplay["orderBy"])}
            data={ORDER_BYS.map((o) => ({ value: o, label: t(`views.orderBys.${o}`) }))}
            allowDeselect={false}
            comboboxProps={{ withinPortal: false }}
          />
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              {t("views.subItems")}
            </Text>
            <SegmentedControl
              size="xs"
              fullWidth
              value={display.subItems}
              onChange={(value) => set("subItems", value as ViewDisplay["subItems"])}
              data={SUB_ITEM_MODES.filter((m) => display.layout === "list" || m !== "nested").map(
                (m) => ({ value: m, label: t(`views.subItemModes.${m}`) }),
              )}
            />
          </Stack>
          <Switch
            label={t("views.showEmptyGroups")}
            checked={display.showEmptyGroups}
            onChange={(e) => set("showEmptyGroups", e.currentTarget.checked)}
          />
          {onReset && (
            <Button variant="subtle" size="xs" onClick={onReset}>
              {t("views.resetDisplay")}
            </Button>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
