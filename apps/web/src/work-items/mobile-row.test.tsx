// @vitest-environment jsdom

import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import "../i18n/index.ts";
import type { Label, Member, Status, WorkItem, WorkItemType } from "../structure/shared.tsx";
import { MobileRowContent } from "./mobile-row.tsx";

vi.setConfig({ testTimeout: 20_000 });
afterEach(cleanup);

const status = {
  id: "s1",
  name: "In Arbeit",
  color: "blue",
  group: "started",
} as unknown as Status;
const type = {
  id: "t1",
  name: "Aufgabe",
  icon: "checkbox",
  statuses: [status],
} as unknown as WorkItemType;
const label = (n: number) =>
  ({ id: `l${n}`, name: `Label ${n}`, color: "teal" }) as unknown as Label;
const item = (patch: Partial<WorkItem> = {}) =>
  ({
    id: "i1",
    identifier: "LR-12",
    title: "Deliver the thing",
    priority: "high",
    blocked: false,
    ...patch,
  }) as unknown as WorkItem;
const assignee = { userId: "u1", name: "Pia Beispiel", role: "owner" } as unknown as Member;

function renderRow(i: WorkItem, labels: Label[]) {
  render(
    <MantineProvider {...providerProps}>
      <MobileRowContent item={i} type={type} status={status} labels={labels} assignee={assignee} />
    </MantineProvider>,
  );
}

describe("MobileRowContent", () => {
  it("shows title, identifier, status as icon with its name, and the assignee", () => {
    renderRow(item(), [label(1)]);
    expect(screen.getByText("Deliver the thing")).toBeTruthy();
    const identifier = screen.getByText("LR-");
    expect(identifier.textContent).toBe("LR-12");
    expect(identifier.querySelector("span")?.style.fontVariantNumeric).toBe("tabular-nums");
    expect(screen.getByRole("img", { name: "In Arbeit" })).toBeTruthy();
    expect(screen.queryByText("In Arbeit")).toBeNull();
    expect(screen.getByText("Label 1")).toBeTruthy();
    expect(screen.getByText("PB")).toBeTruthy();
    expect(screen.queryByText(/^\+/)).toBeNull();
  });

  it("collapses labels beyond two into a +n badge", () => {
    renderRow(item(), [label(1), label(2), label(3), label(4)]);
    expect(screen.getByText("Label 2")).toBeTruthy();
    expect(screen.queryByText("Label 3")).toBeNull();
    expect(screen.getByText("+2")).toBeTruthy();
  });
});
