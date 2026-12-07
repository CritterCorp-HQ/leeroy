import { createTheme } from "@mantine/core";

// Blue is the primary color of Leeroy and part of the suite-wide color assignment (ADR 0104):
// every app of the software suite has its own, fixed primary color. Do not change it per app.
export const theme = createTheme({
  primaryColor: "blue",
  defaultRadius: "md",
  fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
});
