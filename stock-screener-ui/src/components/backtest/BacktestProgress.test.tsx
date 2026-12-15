// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { describe, it, expect, afterEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { render, screen, cleanup } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestProgress, calcProgressPercent } from "./BacktestProgress";
import "@testing-library/jest-dom/vitest";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

describe("calcProgressPercent", () => {
  it("calculates percentage correctly", () => {
    expect(calcProgressPercent(5, 10)).toBe(50);
  });

  it("returns 0 when total is 0", () => {
    expect(calcProgressPercent(5, 0)).toBe(0);
  });

  it("returns 0 when current is 0", () => {
    expect(calcProgressPercent(0, 10)).toBe(0);
  });

  it("handles 100% completion", () => {
    expect(calcProgressPercent(10, 10)).toBe(100);
  });

  it("handles partial progress", () => {
    expect(calcProgressPercent(33, 100)).toBe(33);
  });

  it("handles fractional progress", () => {
    expect(calcProgressPercent(1, 3)).toBeCloseTo(33.33, 1);
    expect(calcProgressPercent(1, 7)).toBeCloseTo(14.29, 1);
  });

  it("handles progress exceeding 100%", () => {
    expect(calcProgressPercent(150, 100)).toBe(150);
  });

  it("handles negative current", () => {
    expect(calcProgressPercent(-10, 100)).toBe(-10);
  });

  it("handles negative total", () => {
    expect(calcProgressPercent(50, -100)).toBe(0);
  });
});

describe("BacktestProgress", () => {
  const defaultProgress = {
    current: 5,
    total: 10,
    message: "Processing...",
  };

  it("renders progress container with testid", () => {
    render(() => <BacktestProgress progress={defaultProgress} />, { wrapper: Wrapper });
    expect(screen.getByTestId("progress-container")).toBeInTheDocument();
  });

  it("carries its own surface (bg/border/shadow) so it never floats on the chart (D09)", () => {
    render(() => <BacktestProgress progress={defaultProgress} />, { wrapper: Wrapper });
    const el = screen.getByTestId("progress-container");
    expect(el.className).toContain("bg-fin-surface");
    expect(el.className).toContain("border-fin-border");
    expect(el.className).toContain("shadow-lg");
    expect(el.className).toContain("rounded-fin");
  });

  it("displays the counter correctly", () => {
    render(() => <BacktestProgress progress={defaultProgress} />, { wrapper: Wrapper });
    expect(screen.getByTestId("progress-counter")).toHaveTextContent("5/10");
  });

  it("displays the progress message", () => {
    render(() => <BacktestProgress progress={defaultProgress} />, { wrapper: Wrapper });
    expect(screen.getByTestId("progress-message")).toHaveTextContent("Processing...");
  });

  it("renders the progress bar reflecting current/total percent", () => {
    render(() => <BacktestProgress progress={defaultProgress} />, { wrapper: Wrapper });
    const fill = screen.getByTestId("progress-fill");
    expect(fill).toBeInTheDocument();
    expect(fill).toHaveAttribute("aria-valuenow", "50");
  });

  it("displays 'Running...' title", () => {
    render(() => <BacktestProgress progress={defaultProgress} />, { wrapper: Wrapper });
    expect(screen.getByText("Running...")).toBeInTheDocument();
  });

  it("renders with different progress values", () => {
    const progress = { current: 25, total: 100, message: "Analyzing stocks" };
    render(() => <BacktestProgress progress={progress} />, { wrapper: Wrapper });
    expect(screen.getByTestId("progress-counter")).toHaveTextContent("25/100");
    expect(screen.getByTestId("progress-message")).toHaveTextContent("Analyzing stocks");
  });

  it("updates the DOM when the progress prop signal changes", () => {
    const [progress, setProgress] = createSignal<{
      current: number;
      total: number;
      message: string;
    }>({ current: 5, total: 10, message: "Processing..." });
    render(() => <BacktestProgress progress={progress()} />, { wrapper: Wrapper });
    expect(screen.getByTestId("progress-counter")).toHaveTextContent("5/10");
    expect(screen.getByTestId("progress-message")).toHaveTextContent("Processing...");

    setProgress({ current: 25, total: 100, message: "Analyzing stocks" });
    expect(screen.getByTestId("progress-counter")).toHaveTextContent("25/100");
    expect(screen.getByTestId("progress-message")).toHaveTextContent("Analyzing stocks");
  });
});
