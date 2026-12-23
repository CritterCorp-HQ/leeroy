/** The area last created in, per workspace and browser; quick create falls back to it. */
const key = (workspaceId: string) => `app.lastArea.${workspaceId}`;

export function readLastArea(workspaceId: string): string | undefined {
  try {
    return localStorage.getItem(key(workspaceId)) ?? undefined;
  } catch {
    return undefined;
  }
}

export function rememberArea(workspaceId: string, areaId: string) {
  try {
    localStorage.setItem(key(workspaceId), areaId);
  } catch {
    // Not essential: without it the dialog asks for the area.
  }
}
