import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import { ActivitySection } from "./activity.tsx";
import { useFieldDraft } from "./field-draft.ts";

vi.mock("../routes/workspaces.tsx", () => ({ useWorkspaceId: () => "workspace" }));
vi.mock("../structure/shared.tsx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../structure/shared.tsx")>()),
  useAccess: () => ({ canWrite: true, isOwner: true }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
  localStorage.clear();
});

it("refreshes the timeline in the background and keeps the open comment draft", async () => {
  let served = 0;
  const request = vi.fn().mockImplementation(async (url: unknown) => {
    if (!String(url).includes("timeline")) return Response.json([]);
    return Response.json({ entries: [], nextBefore: served++ === 0 ? null : "older" });
  });
  vi.stubGlobal("fetch", request);
  Object.defineProperty(document, "fonts", { configurable: true, value: new EventTarget() });
  // The source view: a plain field the draft can be typed into.
  localStorage.setItem("leeroy.editorMode", "source");
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <MantineProvider {...providerProps}>
        <ActivitySection workItemId="item" areaArchived={false} />
      </MantineProvider>
    </QueryClientProvider>,
  );

  const draft = screen.getByRole("textbox");
  fireEvent.change(draft, { target: { value: "Mein Entwurf" } });
  const query = client.getQueryCache().getAll()[0];
  expect(query?.observers[0]?.options).toMatchObject({
    refetchInterval: 30_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
  });
  await waitFor(() => expect(query?.state.status).toBe("success"));
  await act(async () => {
    await client.refetchQueries();
  });
  // The comment field also loads the members, for mentions.
  const timelines = () => request.mock.calls.filter(([url]) => String(url).includes("timeline"));
  expect(timelines()).toHaveLength(2);
  await screen.findByRole("button", { name: "Ältere laden" });
  expect(screen.getByRole("textbox")).toBe(draft);
  expect((draft as HTMLTextAreaElement).value).toBe("Mein Entwurf");
});

it("follows refreshed values after a draft has been reflected by the server", () => {
  const { result, rerender } = renderHook(({ value }) => useFieldDraft(value), {
    initialProps: { value: "Original" },
  });
  act(() => result.current[1]("Draft"));
  rerender({ value: "Changed elsewhere" });
  expect(result.current[0]).toBe("Draft");
  rerender({ value: "Draft" });
  rerender({ value: "Changed again" });
  expect(result.current[0]).toBe("Changed again");
});
