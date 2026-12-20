import "./density.css";
import { cssVariablesResolver, themeFor } from "@crittercorp/brand";
import { mergeThemeOverrides, Select } from "@mantine/core";
import { IconChevronDown } from "@tabler/icons-react";
import { createElement } from "react";

export const theme = mergeThemeOverrides(themeFor("leeroy"), {
  components: {
    // The same chevron as the in-place pickers (priority, assignee), so all dropdowns match.
    Select: Select.extend({
      defaultProps: { rightSection: createElement(IconChevronDown, { size: 14 }) },
    }),
  },
});

export const providerProps = { theme, cssVariablesResolver, forceColorScheme: "light" } as const;
