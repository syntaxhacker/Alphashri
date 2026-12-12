// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { For } from "solid-js";
import { ResultsView, type ResultsViewModel } from "./ResultsView";

vi.mock("@/components/patterns/narrowLayout", () => ({
  usePatternsNarrow: () => () => false,
}));

vi.mock("@/components/patterns/PatternGrid", () => ({ PatternGrid: () => null }));
vi.mock("@/components/patterns/PatternListView", () => ({ PatternListView: () => null }));
vi.mock("@/components/patterns/PatternNarrowResults", () => ({ PatternNarrowResults: () => null }));

// Matrix stub exposing the exact wiring ResultsView hands it: per-row chart
// icon (onSymbolOpen) and hover prefetch (onChartPrefetch).
vi.mock("@/components/patterns/PatternSymbolMatrix", () => ({
  PatternSymbolMatrix: (props: any) => (
    <div data-testid="patterns-symbol-matrix">
      <For each={props.rows as any[]}>
        {(row: any) => (
          <>
            <button
              type="button"
              data-testid={`matrix-chart-${row.symbol}`}
              onClick={() => props.onSymbolOpen?.(row.symbol)}
              onMouseEnter={() => props.onChartPrefetch?.(row.symbol)}
            >
              chart
            </button>
          </>
        )}
      </For>
    </div>
  ),
}));

vi.mock("@/components/patterns/PatternFullscreenView", () => ({
  PatternFullscreenView: () => null,
}));

function makeModel(overrides: Partial<ResultsViewModel> = {}): ResultsViewModel {
  const row = { symbol: "IRCON", best: null, hits: [], hit_count: 1 };
  return {
    view: () => "matrix",
    filters: () => ({ sort: "confidence" }),
    openFromCard: vi.fn(),
    filteredMatrixRows: () => [],
    matrixVisibleTimeframes: () => [],
    openChartHit: vi.fn(),
    changeMembers: vi.fn(),
    fullscreen: () => null,
    setMatrixOrder: vi.fn(),
    setListOrder: vi.fn(),
    filteredLatest: () => [],
    openSymbolPinned: vi.fn(),
    prefetchSymbolChart: vi.fn(),
    showRefresh: () => false,
    isDesktop: () => true,
    activeTab: () => "scan",
    chartMaximized: () => false,
    chartViewProps: {},
    pinFullscreen: vi.fn(),
    stepChart: vi.fn(),
    activeIndex: () => -1,
    dockSequence: () => [],
    closeChart: vi.fn(),
    setChartMaximized: vi.fn(),
    changeFullscreenAsOf: vi.fn(),
    matrixAllActive: () => true,
    matrixAllSections: () => [
      { timeframe: "5m", label: "5m", count: 1, rows: [row], loading: false, error: null },
      { timeframe: "1D", label: "1D", count: 1, rows: [row], loading: false, error: null },
    ],
    ...overrides,
  } as unknown as ResultsViewModel;
}

describe("ResultsView Matrix-All dock wiring", () => {
  afterEach(() => cleanup());

  test("chart icon in a timeframe section opens the dock at that section's timeframe", async () => {
    const openSymbolPinned = vi.fn();
    const prefetchSymbolChart = vi.fn();
    render(() => (
      <ResultsView model={makeModel({ openSymbolPinned, prefetchSymbolChart })} />
    ));

    const section5m = screen.getByTestId("patterns-matrix-all-section-5m");
    const chart5m = section5m.querySelector('[data-testid="matrix-chart-IRCON"]') as HTMLElement;
    expect(chart5m).not.toBeNull();

    // Hover warms the section frame, not the page primary frame.
    fireEvent.mouseEnter(chart5m);
    expect(prefetchSymbolChart).toHaveBeenCalledWith("IRCON", undefined, "5m");

    fireEvent.click(chart5m);
    expect(openSymbolPinned).toHaveBeenCalledWith("IRCON", "5m");
    expect(openSymbolPinned).not.toHaveBeenCalledWith("IRCON");
  });

  test("the 1D section still opens at 1D", async () => {
    const openSymbolPinned = vi.fn();
    render(() => <ResultsView model={makeModel({ openSymbolPinned })} />);

    const section1D = screen.getByTestId("patterns-matrix-all-section-1D");
    const chart1D = section1D.querySelector('[data-testid="matrix-chart-IRCON"]') as HTMLElement;
    fireEvent.click(chart1D);
    expect(openSymbolPinned).toHaveBeenCalledWith("IRCON", "1D");
  });
});
