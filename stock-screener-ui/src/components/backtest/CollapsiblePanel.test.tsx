// @vitest-environment happy-dom
import { Show, createSignal } from "solid-js";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import { afterEach, describe, expect, test } from "vitest";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { CollapsiblePanel } from "./CollapsiblePanel";

afterEach(cleanup);

describe("CollapsiblePanel body semantics", () => {
  test("the body is the scroll owner and adds no tab stop when it fits", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="config" title="Config" open onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const body = screen.getByTestId("panel-body-config");
    expect(body).toBeInTheDocument();
    expect(body).toHaveClass("overflow-y-auto", "overflow-x-hidden", "flex-1");
    expect(body.style.flex).toBe("");
    expect(body).not.toHaveAttribute("role");
    expect(body).not.toHaveAttribute("tabindex");
    expect(screen.queryByTestId("panel-scroll-cue-config")).not.toBeInTheDocument();
  });

  test("an overflowing body becomes a named region and drops the scroll hint at the bottom", async () => {
    // The overlay chevron cue was removed by the rail redesign; the surviving
    // overflow affordance is the region role/label on the body itself.
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="config" title="Config" open onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const body = screen.getByTestId("panel-body-config");
    Object.defineProperty(body, "scrollHeight", { configurable: true, value: 500 });
    Object.defineProperty(body, "clientHeight", { configurable: true, value: 100 });
    let scrollTop = 0;
    Object.defineProperty(body, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    window.dispatchEvent(new Event("resize"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(body).toHaveAttribute("role", "region");
    expect(body).toHaveAttribute("tabindex", "0");
    expect(body).toHaveAttribute("aria-label", "Config panel — scroll for more");

    scrollTop = 400;
    body.dispatchEvent(new Event("scroll"));
    expect(body).toHaveAttribute("aria-label", "Config panel");
  });

  test("an empty panel shows one muted 12px line", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="config" title="Config" open onToggle={() => {}}>
          <Show when={false}>hidden</Show>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const empty = screen.getByTestId("panel-empty-config");
    expect(empty).toHaveTextContent("No content");
    expect(empty).toHaveClass("text-ui-micro", "text-fin-text-muted", "px-2", "py-2");
  });
});

describe("CollapsiblePanel header semantics", () => {
  test("names the toggle from the title and describes the badge", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel
          id="results"
          title="Results"
          badge={
            <span>
              <span>12</span>
              <span role="img" aria-label="Results stale">
                ●
              </span>
            </span>
          }
          open
          onToggle={() => {}}
        >
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const toggle = screen.getByTestId("panel-toggle-results");
    expect(toggle).not.toHaveAttribute("aria-label");
    expect(toggle).toHaveAttribute("aria-labelledby", "panel-title-results");
    expect(toggle).toHaveAccessibleName("Results");
    expect(toggle).toHaveAttribute("aria-describedby", "panel-badge-desc-results");
    expect(toggle).toHaveAccessibleDescription("12 results. Results stale.");
    const badge = document.getElementById("panel-badge-results");
    expect(badge).toHaveTextContent("12");
    expect(badge).toHaveAttribute("aria-hidden", "true");
  });

  test("keeps the Expand state out of the name when collapsed", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="results" title="Results" open={false} onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const toggle = screen.getByTestId("panel-toggle-results");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAccessibleName("Results");
  });

  test("open header carries the accent edge plus a >= 3:1 boundary", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="results" title="Results" open onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const toggle = screen.getByTestId("panel-toggle-results");
    // SURFACE_ALT over SURFACE is only 1.16:1, so the open state also paints
    // the amber accent and a full-width control edge.
    expect(toggle.style.boxShadow).toContain("inset 2px 0");
    expect(toggle.style.boxShadow).toContain("inset 0 -1px");
  });

  test("names the toggle from the title when there is no badge", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="edge" title="Edge" open onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const toggle = screen.getByTestId("panel-toggle-edge");
    expect(toggle).toHaveAttribute("aria-labelledby", "panel-title-edge");
    expect(toggle).toHaveAccessibleName("Edge");
  });
});

describe("CollapsiblePanel body sizing", () => {
  const mountPanel = (
    props: Partial<{
      bodyHeight: string;
      bodyMaxHeight: string;
      open: boolean;
      subtitle: string;
    }> = {},
  ) =>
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

  test("legacy body sizing props are ignored: the body fills the rail", () => {
    mountPanel({ bodyHeight: "240px", bodyMaxHeight: "300px" });
    const body = screen.getByTestId("panel-body-results");
    expect(body.style.height).toBe("");
    expect(body.style.maxHeight).toBe("");
    expect(body).toHaveClass("flex-1");
    expect(screen.getByTestId("panel-results").style.flex).toMatch(/^1 1 0/);
  });

  test("collapsed panel parks at its row height and renders no body", () => {
    mountPanel({ open: false });
    const toggle = screen.getByTestId("panel-toggle-results");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).not.toHaveAttribute("aria-controls");
    expect(toggle).toHaveClass("h-7");
    expect(screen.getByTestId("panel-results").style.flex).toBe("0 0 auto");
    expect(screen.queryByTestId("panel-body-results")).not.toBeInTheDocument();
  });

  test("open panel points aria-controls at the mounted body", () => {
    mountPanel({ open: true });
    const toggle = screen.getByTestId("panel-toggle-results");
    const controls = toggle.getAttribute("aria-controls");
    expect(controls).toBe("panel-body-results");
    expect(document.getElementById(controls!)).toBe(screen.getByTestId("panel-body-results"));
  });

  test("header is one 28px row; subtitle is a description, not a second line", () => {
    mountPanel({ subtitle: "Run summary", open: true });
    const toggle = screen.getByTestId("panel-toggle-results");
    expect(toggle).toHaveClass("h-7");
    expect(toggle).toHaveAccessibleDescription("Run summary");
    cleanup();
    mountPanel({ open: true });
    expect(screen.getByTestId("panel-toggle-results")).toHaveClass("h-7");
  });
});

describe("CollapsiblePanel focus handling", () => {
  test("returns focus to the toggle when the body unmounts", async () => {
    const [open, setOpen] = createSignal(true);
    render(() => (
      <UIProvider>
        <CollapsiblePanel
          id="results"
          title="Results"
          open={open()}
          onToggle={() => setOpen(false)}
        >
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    const body = screen.getByTestId("panel-body-results");
    Object.defineProperty(body, "scrollHeight", { configurable: true, value: 500 });
    Object.defineProperty(body, "clientHeight", { configurable: true, value: 100 });
    window.dispatchEvent(new Event("resize"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(body).toHaveAttribute("tabindex", "0");
    body.focus();
    expect(document.activeElement).toBe(body);
    fireEvent.click(screen.getByTestId("panel-toggle-results"));
    expect(document.activeElement).toBe(screen.getByTestId("panel-toggle-results"));
  });
});
