// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestToolbar } from "./BacktestToolbar";

const baseProps = {
  strategyLabel: "orb 2 symbols - 180d",
  symbolCount: 2,
  days: 180,
  isRunning: false,
  canRun: true,
  chartMode: "all" as const,
  onChartModeChange: vi.fn(),
  onRun: vi.fn(),
  onReset: vi.fn(),
};

function mount(overrides: Partial<typeof baseProps> = {}) {
  return render(() => (
    <UIProvider>
      <BacktestToolbar {...baseProps} {...overrides} />
    </UIProvider>
  ));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BacktestToolbar declared height (R23)", () => {
  it("uses the declared h-12 (48px) token height, not an ad-hoc min-height floor", () => {
    mount();
    const toolbar = screen.getByTestId("backtest-toolbar");
    expect(toolbar.className).toContain("h-12");
    expect(toolbar.className).not.toContain("min-h-12");
    expect(toolbar.style.minHeight).not.toBe("40px");
    expect(toolbar.style.height).not.toBe("40px");
  });
});

describe("BacktestToolbar responsive preset label", () => {
  it("keeps the full preset in a wrapping row with ellipsis and a title", () => {
    mount();
    const toolbar = screen.getByTestId("backtest-toolbar");
    expect(toolbar).toHaveClass("flex-wrap", "items-center", "min-w-0");

    const label = screen.getByTestId("backtest-preset-label");
    expect(label).toHaveTextContent("orb 2 symbols - 180d");
    expect(label).toHaveClass("min-w-0");
    expect(label.style.textOverflow).toBe("ellipsis");
    expect(label).toHaveAttribute(
      "title",
      "orb 2 symbols - 180d · 2 symbols · 180d",
    );
  });

  it("never reduces the preset to the bare symbol count when the strategy is unset", () => {
    mount({ strategyLabel: "" });
    expect(screen.getByTestId("backtest-preset-label")).toHaveTextContent("No strategy");
  });

  it("uses icon-only Reset and a compact Run at narrow widths", () => {
    mount();
    const reset = screen.getByTestId("toolbar-reset-layout");
    expect(reset).toHaveAttribute("aria-label", "Reset layout");
    const resetSpans = Array.from(reset.querySelectorAll("span"));
    expect(resetSpans.some((span) => span.className.includes("hidden sm:inline"))).toBe(true);

    const run = screen.getByTestId("toolbar-run-btn");
    expect(run).toHaveAttribute("aria-label", "Run backtest");
    expect(run).toHaveTextContent("Run");
    const runSpans = Array.from(run.querySelectorAll("span"));
    expect(runSpans.some((span) => span.className.includes("hidden sm:inline-flex"))).toBe(true);
  });

  it("keeps the Run label text while running (spinner + 'Running…', not icon-only — D09)", () => {
    mount({ isRunning: true });
    const run = screen.getByTestId("toolbar-run-btn");
    expect(run).toHaveTextContent("Running…");
  });

  it("keeps the actions and mode controls wired", () => {
    mount();
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    fireEvent.click(screen.getByTestId("toolbar-reset-layout"));
    fireEvent.click(screen.getByTestId("chart-mode-trades"));
    expect(baseProps.onRun).toHaveBeenCalledTimes(1);
    expect(baseProps.onReset).toHaveBeenCalledTimes(1);
    expect(baseProps.onChartModeChange).toHaveBeenCalledWith("trades");
  });
});

describe("BacktestToolbar run and chart-mode state", () => {
  it("disables Run when canRun is false and explains why", () => {
    mount({ canRun: false });
    const run = screen.getByTestId("toolbar-run-btn");
    expect(run).toBeDisabled();
    expect(run).toHaveAttribute("aria-description", "Select at least one symbol to run");
    expect(run).toHaveAttribute("title", "Select at least one symbol to run");
    fireEvent.click(run);
    expect(baseProps.onRun).not.toHaveBeenCalled();
  });

  it("disables Run while a run is in progress", () => {
    mount({ isRunning: true });
    const run = screen.getByTestId("toolbar-run-btn");
    expect(run).toBeDisabled();
    expect(run).toHaveTextContent("Running…");
    fireEvent.click(run);
    expect(baseProps.onRun).not.toHaveBeenCalled();
  });

  it("reflects the active chart mode through aria-pressed", () => {
    const first = mount({ chartMode: "all" });
    expect(screen.getByTestId("chart-mode-all")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("chart-mode-trades")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("chart-mode-all")).toHaveAttribute("data-state", "active");
    expect(screen.getByTestId("chart-mode-trades")).toHaveAttribute("data-state", "inactive");
    first.unmount();

    mount({ chartMode: "trades" });
    expect(screen.getByTestId("chart-mode-all")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("chart-mode-trades")).toHaveAttribute("aria-pressed", "true");
  });

  it("requests both chart-mode values from the toggle", () => {
    mount();
    fireEvent.click(screen.getByTestId("chart-mode-trades"));
    expect(baseProps.onChartModeChange).toHaveBeenLastCalledWith("trades");
    fireEvent.click(screen.getByTestId("chart-mode-all"));
    expect(baseProps.onChartModeChange).toHaveBeenLastCalledWith("all");
  });

  it("keeps the run shortcut advertised on the Run control in every state", () => {
    const first = mount();
    expect(screen.getByTestId("toolbar-run-btn")).toHaveAttribute(
      "aria-keyshortcuts",
      "Control+Enter Meta+Enter",
    );
    first.unmount();

    mount({ canRun: false, isRunning: true });
    expect(screen.getByTestId("toolbar-run-btn")).toHaveAttribute(
      "aria-keyshortcuts",
      "Control+Enter Meta+Enter",
    );
  });

  it("runs on Meta+Enter as well as Ctrl+Enter", () => {
    mount();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true }));
    expect(baseProps.onRun).toHaveBeenCalledTimes(1);
  });
});

describe("BacktestToolbar run shortcut", () => {
  // The toolbar is mounted whether or not the Config panel is collapsed, so
  // mounting it alone is the collapsed-Config case.
  it("runs on Ctrl+Enter when the Config panel is collapsed", () => {
    mount();
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(event);
    expect(baseProps.onRun).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("does not run on Ctrl+Enter inside an open dialog", () => {
    mount();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const inner = document.createElement("button");
    dialog.appendChild(inner);
    document.body.appendChild(dialog);
    try {
      fireEvent.keyDown(inner, { key: "Enter", ctrlKey: true });
      expect(baseProps.onRun).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
  });

  it("runs once per keypress even when both modifiers are set (no double-run)", () => {
    mount();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, metaKey: true }),
    );
    expect(baseProps.onRun).toHaveBeenCalledTimes(1);
  });

  it("ignores IME composition", () => {
    mount();
    const event = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true });
    Object.defineProperty(event, "isComposing", { value: true });
    document.dispatchEvent(event);
    expect(baseProps.onRun).not.toHaveBeenCalled();
  });

  it("does not run when canRun is false or a run is already in progress", () => {
    const blocked = mount({ canRun: false });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }));
    expect(baseProps.onRun).not.toHaveBeenCalled();
    blocked.unmount();

    mount({ isRunning: true });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }));
    expect(baseProps.onRun).not.toHaveBeenCalled();
  });

  it("advertises the shortcut on the Run control", () => {
    mount();
    expect(screen.getByTestId("toolbar-run-btn")).toHaveAttribute(
      "aria-keyshortcuts",
      "Control+Enter Meta+Enter",
    );
  });
});
