// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { ResultsView, type ResultsViewModel } from "./ResultsView";

vi.mock("@/components/patterns/narrowLayout", () => ({
  usePatternsNarrow: () => () => false,
}));

vi.mock("@/components/patterns/PatternGrid", () => ({ PatternGrid: () => null }));
vi.mock("@/components/patterns/PatternListView", () => ({ PatternListView: () => null }));
vi.mock("@/components/patterns/PatternNarrowResults", () => ({ PatternNarrowResults: () => null }));
vi.mock("@/components/patterns/PatternSymbolMatrix", () => ({
  PatternSymbolMatrix: () => <div data-testid="patterns-symbol-matrix" />,
}));
vi.mock("@/components/patterns/PatternFullscreenView", () => ({
  PatternFullscreenView: () => null,
}));

function makeHit(timeframe: string) {
  return {
    id: timeframe === "5m" ? 51 : 52,
    symbol: "IRCON",
    name: "IRCON International",
    timeframe,
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    direction: "bullish",
    status: "confirmed",
  };
}

function makeModel(overrides: Partial<ResultsViewModel> = {}): ResultsViewModel {
  const row5m = { symbol: "IRCON", name: "IRCON International", hits: [makeHit("5m")], best: makeHit("5m"), hit_count: 1 };
  const row1d = { symbol: "IRCON", name: "IRCON International", hits: [makeHit("1D")], best: makeHit("1D"), hit_count: 1 };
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
      { timeframe: "5m", label: "5m", count: 1, rows: [row5m], loading: false, error: null },
      { timeframe: "1D", label: "1D", count: 1, rows: [row1d], loading: false, error: null },
    ],
    ...overrides,
  } as unknown as ResultsViewModel;
}

describe("ResultsView Matrix-All TF-columns dock wiring", () => {
  afterEach(() => cleanup());

  test("one union row carries one chip per timeframe column", async () => {
    render(() => <ResultsView model={makeModel()} />);

    // The matrix is a lazy() import; the first render in this file must await it.
    expect(await screen.findByTestId("patterns-tfcol-row-IRCON")).toBeInTheDocument();
    expect(screen.getAllByTestId("patterns-tfcol-row-IRCON")).toHaveLength(1);
    expect(
      within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"),
    ).toBeInTheDocument();
  });

  test("clicking the 5m chip opens that hit at 5m; the 1D chip at 1D", () => {
    const openChartHit = vi.fn();
    render(() => <ResultsView model={makeModel({ openChartHit })} />);

    fireEvent.click(within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"));
    expect(openChartHit).toHaveBeenCalledTimes(1);
    expect(openChartHit.mock.calls[0][0].timeframe).toBe("5m");
    expect(openChartHit.mock.calls[0][0].symbol).toBe("IRCON");

    fireEvent.click(within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"));
    expect(openChartHit).toHaveBeenCalledTimes(2);
    expect(openChartHit.mock.calls[1][0].timeframe).toBe("1D");
  });
});
