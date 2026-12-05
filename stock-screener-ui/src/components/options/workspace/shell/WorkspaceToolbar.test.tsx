// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { WorkspaceToolbar } from "./WorkspaceToolbar";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Pin only Date so waitFor/timers keep running normally. */
function pinNow(iso: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
}

describe("WorkspaceToolbar", () => {
  it("shows underlying metadata with tabular numerals and a labelled status", () => {
    pinNow("2026-11-27T10:00:00+05:30");
    const onRefresh = vi.fn();
    renderWithProviders(() => (
      <WorkspaceToolbar
        symbol="NIFTY"
        spot={24850.5}
        asOf="2026-11-27T09:15:00+05:30"
        expiry="2026-11-27"
        status="delayed"
        onRefresh={onRefresh}
      >
        <button data-testid="toolbar-extra">Underlying</button>
      </WorkspaceToolbar>
    ));

    expect(screen.getByTestId("options-toolbar-symbol")).toHaveTextContent("NIFTY");
    expect(screen.getByTestId("options-toolbar-spot")).toHaveTextContent("24,850.5");
    expect(screen.getByTestId("options-toolbar-spot").className).toContain("font-mono");
    expect(screen.getByTestId("options-toolbar-spot").className).toContain("tabular-nums");
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveTextContent("Today, 09:15 AM IST");
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveAttribute(
      "title",
      "2026-11-27T09:15:00+05:30",
    );
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("2026-11-27");
    expect(screen.getByTestId("options-toolbar-status")).toHaveAttribute("data-status", "delayed");
    expect(screen.getByTestId("options-toolbar-status")).toHaveTextContent("delayed");
    expect(screen.getByTestId("toolbar-extra")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("options-toolbar-refresh"));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("omits the refresh control when no callback is supplied", () => {
    renderWithProviders(() => <WorkspaceToolbar symbol="BANKNIFTY" />);

    expect(screen.queryByTestId("options-toolbar-refresh")).not.toBeInTheDocument();
    expect(screen.getByTestId("options-toolbar-spot")).toHaveTextContent("—");
    expect(screen.getByTestId("options-toolbar-status")).toHaveAttribute("data-status", "snapshot");
    expect(screen.getByTestId("options-toolbar-status")).toHaveTextContent("snapshot");
  });

  it("stacks metadata above the selector row at 390 without clipping the expiry", () => {
    pinNow("2026-12-05T10:00:00+05:30");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    renderWithProviders(() => (
      <WorkspaceToolbar
        symbol="NIFTY"
        spot={24850.5}
        asOf="2026-11-27T09:15:00+05:30"
        expiry="2026-11-27"
        status="live"
        onRefresh={() => undefined}
      >
        <button data-testid="toolbar-extra">Underlying</button>
      </WorkspaceToolbar>
    ));

    const toolbar = screen.getByTestId("options-toolbar");
    const toolbarClasses = toolbar.className.split(/\s+/);
    expect(toolbarClasses).toContain("flex-wrap");
    expect(toolbarClasses).toContain("lg:flex-nowrap");
    expect(toolbarClasses).not.toContain("overflow-hidden");

    const meta = screen.getByTestId("options-toolbar-meta");
    const metaClasses = meta.className.split(/\s+/);
    expect(metaClasses).toContain("flex-wrap");
    expect(metaClasses).toContain("lg:flex-nowrap");
    expect(metaClasses).not.toContain("hidden");
    expect(meta).toContainElement(screen.getByTestId("options-toolbar-as-of"));
    expect(meta).toContainElement(screen.getByTestId("options-toolbar-expiry"));
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveTextContent("27 Nov 2026, 09:15 AM IST");
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("2026-11-27");

    const selectors = screen.getByTestId("options-toolbar-selectors");
    const selectorClasses = selectors.className.split(/\s+/);
    expect(selectorClasses).toContain("w-full");
    expect(selectorClasses).toContain("lg:w-auto");
    expect(selectorClasses).toContain("min-w-0");
    expect(selectors).toContainElement(screen.getByTestId("toolbar-extra"));
    expect(Array.from(toolbar.children).indexOf(meta)).toBeLessThan(
      Array.from(toolbar.children).indexOf(selectors),
    );

    for (const node of Array.from(toolbar.querySelectorAll("*"))) {
      expect(node.style.overflow, `<${node.tagName}>`).not.toBe("hidden");
      expect((node.getAttribute("class") ?? "").split(/\s+/)).not.toContain("truncate");
    }
  });

  it("keeps one toolbar row at 1600 with the selectors inline", () => {
    pinNow("2026-12-05T10:00:00+05:30");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
    renderWithProviders(() => (
      <WorkspaceToolbar symbol="NIFTY" spot={24850.5} asOf="2026-11-27T09:15:00+05:30" expiry="2026-11-27">
        <button data-testid="toolbar-extra">Underlying</button>
      </WorkspaceToolbar>
    ));

    expect(screen.getByTestId("options-toolbar").className.split(/\s+/)).toContain("lg:flex-nowrap");
    expect(screen.getByTestId("options-toolbar-meta").className.split(/\s+/)).toContain("lg:flex-nowrap");
    const selectorClasses = screen.getByTestId("options-toolbar-selectors").className.split(/\s+/);
    expect(selectorClasses).toContain("lg:w-auto");
    expect(selectorClasses).toContain("lg:shrink-0");
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("2026-11-27");
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveTextContent("27 Nov 2026, 09:15 AM IST");
    expect(screen.queryByTestId("options-toolbar-refresh")).not.toBeInTheDocument();
  });
});
