// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { DockPanelContext, DockPanelSpec } from "../dock/types";
import { Window } from "./Window";
import { STACKED_WINDOW_HEIGHT } from "./layout";
import type { WindowState } from "./types";

const STUB_SPEC: DockPanelSpec = {
  id: "stub",
  page: "report",
  title: "STUB",
  size: 1,
  minWidth: 0,
  singleton: false,
  requires: [],
  mount: () => <div data-testid="panel-stub" />,
};

function renderWindow(title: string, stacked = false): HTMLElement {
  const state: WindowState = {
    id: "a",
    type: "stub",
    title,
    x: 0,
    y: 0,
    w: 320,
    h: 472,
    z: 1,
  };
  render(() => (
    <UIProvider>
      <Window
        state={state}
        canvas={() => ({ w: 320, h: 472 })}
        spec={STUB_SPEC}
        context={() => ({}) as DockPanelContext}
        focused={false}
        locked={false}
        stacked={stacked}
        onFocus={vi.fn()}
        onRectChange={vi.fn()}
        onMinimize={vi.fn()}
        onMaximize={vi.fn()}
        onClose={vi.fn()}
        onPopOut={vi.fn()}
      />
    </UIProvider>
  ));
  return screen.getByTestId("window-title-a") as HTMLElement;
}

afterEach(cleanup);

describe("Window — truncated title hover affordance", () => {
  it.each(["OPTIONS ANALYTICS", "OPTION-CHAIN OPEN INTEREST & GREEKS"])(
    "exposes the full title '%s' as a native tooltip on the truncated span",
    (title) => {
      const bar = renderWindow(title);
      const spans = bar.querySelectorAll("span.truncate");
      expect(spans).toHaveLength(1);
      const span = spans[0] as HTMLElement;
      expect(span).toHaveTextContent(title);
      expect(span).toHaveAttribute("title", title);
      // The tooltip lives on the existing text node: no extra title element,
      // no focusable/selectable-text change.
      expect(span).not.toHaveAttribute("tabindex");
      expect(span.tagName).toBe("SPAN");
    },
  );
});

describe("Window — title-bar controls and stacked height", () => {
  it("pop-out control is labelled as a snapshot (aria-label and title agree)", () => {
    renderWindow("OPTIONS CHAIN");
    const popout = screen.getByTestId("window-popout-a");
    expect(popout).toHaveAttribute("aria-label", "Pop out snapshot OPTIONS CHAIN");
    expect(popout).toHaveAttribute("title", "Pop out snapshot OPTIONS CHAIN");
  });

  it("every title-bar control is at least a 24px target (h-6 w-6)", () => {
    renderWindow("OPTIONS CHAIN");

    for (const action of ["popout", "minimize", "maximize", "close"]) {
      const button = screen.getByTestId(`window-${action}-a`);
      expect(button.className, `${action} hit target`).toContain("h-6");
      expect(button.className, `${action} hit target`).toContain("w-6");
      expect(button.className, `${action} hit target`).not.toContain("h-[18px]");
      expect(button.className, `${action} hit target`).not.toContain("w-[18px]");
    }
  });

  it("a stacked pane is capped well below the old 520px slab height", () => {
    renderWindow("MARKET HEATMAP", true);

    expect(STACKED_WINDOW_HEIGHT).toBeLessThanOrEqual(360);
    const frame = screen.getByTestId("window-a") as HTMLElement;
    expect(frame.style.height).toBe(`${STACKED_WINDOW_HEIGHT}px`);
  });
});
