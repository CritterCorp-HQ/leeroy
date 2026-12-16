import { createTheme, Select } from "@mantine/core";
import { IconChevronDown } from "@tabler/icons-react";
import { createElement } from "react";

// Blue is the primary color of Leeroy and part of the suite-wide color assignment (ADR 0104):
// every app of the software suite has its own, fixed primary color. Do not change it per app.
export const theme = createTheme({
  primaryColor: "blue",
  defaultRadius: "md",
  fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  components: {
    // The same chevron as the in-place pickers (priority, assignee), so all dropdowns match.
    Select: Select.extend({
      defaultProps: { rightSection: createElement(IconChevronDown, { size: 14 }) },
    }),
  },
});
