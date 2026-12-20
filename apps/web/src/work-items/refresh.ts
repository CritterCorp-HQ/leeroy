import { useEffect } from "react";

const REFRESH_INTERVAL = 30_000;

export const backgroundRefresh = {
  refetchInterval: REFRESH_INTERVAL,
  refetchIntervalInBackground: true,
  refetchOnWindowFocus: "always",
} as const;

// TanStack Query handles visibility changes. A visible second-screen window can regain focus
// without emitting a visibilitychange.
export function useRefreshOnWindowFocus(refetch: (options: { cancelRefetch: false }) => unknown) {
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refetch]);
}
