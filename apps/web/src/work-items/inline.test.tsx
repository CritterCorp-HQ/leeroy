// @vitest-environment jsdom
import { PRIORITIES } from "@leeroy/core";
import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import "../i18n/index.ts";
import { PriorityMenu } from "./inline.tsx";

vi.setConfig({ testTimeout: 20_000 });
afterEach(cleanup);

describe("PriorityMenu", () => {
  it("opens on click and reports the chosen priority without clicking through", async () => {
    const onChange = vi.fn();
    const onRowClick = vi.fn();
    render(
      <MantineProvider {...providerProps}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: stands in for a clickable row */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: stands in for a clickable row */}
        <div onClick={onRowClick}>
          <PriorityMenu value={PRIORITIES[0]} onChange={onChange} withLabel />
        </div>
      </MantineProvider>,
    );
    await userEvent.click(screen.getByRole("button"));
    const items = await screen.findAllByRole("menuitem");
    expect(items.length).toBeGreaterThan(1);
    await userEvent.click(items[1] as HTMLElement);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });
});
