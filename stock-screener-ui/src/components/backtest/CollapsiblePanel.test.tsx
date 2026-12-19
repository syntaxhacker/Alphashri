// @vitest-environment happy-dom
import { render, screen, cleanup } from "@solidjs/testing-library";
import { afterEach, describe, expect, test } from "vitest";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { CollapsiblePanel, panelScrollCueVisible } from "./CollapsiblePanel";

afterEach(cleanup);

describe("panelScrollCueVisible (R13 predicate)", () => {
  test("shows only when overflowing and not at bottom", () => {
    expect(panelScrollCueVisible(true, false)).toBe(true);
    expect(panelScrollCueVisible(true, true)).toBe(false);
    expect(panelScrollCueVisible(false, false)).toBe(false);
    expect(panelScrollCueVisible(false, true)).toBe(false);
  });
});

describe("CollapsiblePanel scroll cue (R13)", () => {
  test("renders no cue when the body fits (jsdom has no overflow)", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="config" title="Config" open onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const body = screen.getByTestId("panel-body-config");
    expect(body).toBeInTheDocument();
    expect(body).toHaveClass("overflow-y-auto", "overflow-x-hidden");
    expect(body.style.containerType).toBe("");
    expect(body).not.toHaveAttribute("role");
    expect(body).not.toHaveAttribute("tabindex");
    expect(screen.queryByTestId("panel-scroll-cue-config")).not.toBeInTheDocument();
  });
});

describe("CollapsiblePanel header semantics", () => {
  test("keeps badge text in the toggle's accessible name", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="results" title="Results" badge={<span>12 stale</span>} open onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const toggle = screen.getByTestId("panel-toggle-results");
    expect(toggle).not.toHaveAttribute("aria-label");
    expect(toggle).toHaveAttribute(
      "aria-labelledby",
      "panel-action-results panel-title-results panel-badge-results",
    );
    expect(toggle).toHaveAccessibleName("Collapse Results 12 stale");
    expect(document.getElementById("panel-title-results")).toHaveTextContent("Results");
    expect(document.getElementById("panel-badge-results")).toHaveTextContent("12 stale");
  });

  test("keeps the Expand action word when collapsed", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="results" title="Results" badge={<span>12 stale</span>} open={false} onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    expect(screen.getByTestId("panel-toggle-results")).toHaveAccessibleName("Expand Results 12 stale");
  });

  test("names the toggle from the action and title when there is no badge", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="edge" title="Edge" open onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const toggle = screen.getByTestId("panel-toggle-edge");
    expect(toggle).toHaveAttribute("aria-labelledby", "panel-action-edge panel-title-edge");
    expect(toggle).toHaveAccessibleName("Collapse Edge");
  });
});

describe("CollapsiblePanel body sizing modes", () => {
  const mountPanel = (props: Partial<{ bodyHeight: string; bodyMaxHeight: string; open: boolean; subtitle: string }> = {}) =>
    render(() => (
      <UIProvider>
        <CollapsiblePanel
          id="results"
          title="Results"
          subtitle={props.subtitle}
          open={props.open ?? true}
          bodyHeight={props.bodyHeight}
          bodyMaxHeight={props.bodyMaxHeight}
          onToggle={() => {}}
        >
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));

  test("fixed mode sets an exact body height and lets the panel stack scroll", () => {
    mountPanel({ bodyHeight: "240px" });
    const body = screen.getByTestId("panel-body-results");
    expect(body.style.height).toBe("240px");
    expect(body.style.maxHeight).toBe("");
    expect(body.style.flex).toBe("0 0 auto");
    expect(screen.getByTestId("panel-results").style.flex).toBe("0 0 auto");
  });

  test("content-fit mode caps with max-height instead of a fixed height", () => {
    mountPanel({ bodyMaxHeight: "300px" });
    const body = screen.getByTestId("panel-body-results");
    expect(body.style.height).toBe("");
    expect(body.style.maxHeight).toBe("300px");
    expect(body.style.flex).toBe("0 0 auto");
  });

  test("collapsed panel renders no body and no dangling aria-controls", () => {
    mountPanel({ open: false });
    const toggle = screen.getByTestId("panel-toggle-results");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).not.toHaveAttribute("aria-controls");
    expect(screen.queryByTestId("panel-body-results")).not.toBeInTheDocument();
  });

  test("open panel points aria-controls at the mounted body", () => {
    mountPanel({ open: true });
    const toggle = screen.getByTestId("panel-toggle-results");
    const controls = toggle.getAttribute("aria-controls");
    expect(controls).toBe("panel-body-results");
    expect(document.getElementById(controls!)).toBe(screen.getByTestId("panel-body-results"));
  });

  test("header height follows the subtitle row", () => {
    mountPanel({ subtitle: "Run summary", open: true });
    expect(screen.getByTestId("panel-toggle-results").style.height).toBe("44px");
    cleanup();
    mountPanel({ open: true });
    expect(screen.getByTestId("panel-toggle-results").style.height).toBe("38px");
  });
});
