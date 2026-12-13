// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@solidjs/testing-library";
import { ResultsView, type ResultsViewModel } from "./ResultsView";

vi.mock("@/components/patterns/narrowLayout", () => ({
  usePatternsNarrow: () => () => false,
}));

vi.mock("@/components/patterns/PatternGrid", () => ({
  PatternGrid: () => <div data-testid="mock-grid" />,
}));
vi.mock("@/components/patterns/PatternListView", () => ({
  PatternListView: () => <div data-testid="mock-list" />,
}));
vi.mock("@/components/patterns/PatternNarrowResults", () => ({ PatternNarrowResults: () => null }));
vi.mock("@/components/patterns/PatternFullscreenView", () => ({ PatternFullscreenView: () => null }));
vi.mock("@/components/patterns/PatternSymbolMatrix", () => ({
  PatternSymbolMatrix: (props: { rows: unknown[]; timeframes: string[] }) => (
    <div
      data-testid="mock-matrix"
      data-tfs={props.timeframes.join(",")}
      data-rows={String(props.rows.length)}
    />
  ),
}));

function makeHit(symbol: string, timeframe: string) {
  return {
    id: timeframe.length,
    symbol,
    name: `${symbol} Corp`,
    timeframe,
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    direction: "bullish",
    status: "confirmed",
  } as never;
}

function makeRow(symbol: string, timeframe: string) {
  const hit = makeHit(symbol, timeframe);
  return { symbol, name: `${symbol} Corp`, hits: [hit], best: hit, hit_count: 1 } as never;
}

function section(timeframe: string, rows: unknown[], extra: Record<string, unknown> = {}) {
  return {
    timeframe,
    label: timeframe,
    rows,
    count: rows.length,
    loading: false,
    error: null,
    ...extra,
  } as never;
}

function makeModel(sections: unknown[], overrides: Partial<ResultsViewModel> = {}): ResultsViewModel {
  return {
    view: () => "matrix",
    filters: () => ({ sort: "confidence" }),
    openFromCard: vi.fn(),
    filteredMatrixRows: () => [],
    matrixVisibleTimeframes: () => ["5m"],
    openChartHit: vi.fn(),
    changeMembers: vi.fn(),
    fullscreen: () => ({ hit: null }),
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
    matrixAllSections: () => sections,
    ...overrides,
  } as unknown as ResultsViewModel;
}

describe("ResultsView matrix-All TF columns", () => {
  afterEach(() => cleanup());

  test("renders one TF-columns matrix immediately (no stacked sections, no lazy placeholders)", () => {
    render(() => (
      <ResultsView
        model={makeModel([
          section("5m", [makeRow("AAA", "5m")]),
          section("1D", [makeRow("AAA", "1D"), makeRow("BBB", "1D")]),
        ])}
      />
    ));

    expect(screen.getByTestId("patterns-tfcol-5m")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcol-1D")).toBeInTheDocument();
    expect(screen.queryAllByTestId(/^patterns-matrix-all-section-/)).toHaveLength(0);
    expect(screen.queryAllByTestId(/^patterns-matrix-all-lazy-/)).toHaveLength(0);
    expect(screen.queryAllByTestId("mock-matrix")).toHaveLength(0);
    // Union rows: AAA first (5m), then BBB (only on 1D).
    expect(screen.getByTestId("patterns-tfcol-row-AAA")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcol-row-BBB")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("patterns-tfcell-AAA-5m")).getByRole("button"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcell-BBB-5m")).toHaveTextContent("·");
    expect(
      within(screen.getByTestId("patterns-tfcell-BBB-1D")).getByRole("button"),
    ).toBeInTheDocument();
  });

  test("All active in List view renders TF-columns in place, not the list surface", () => {
    render(() => (
      <ResultsView
        model={makeModel([section("5m", [makeRow("AAA", "5m")])], {
          view: () => "list",
        })}
      />
    ));

    expect(screen.getByTestId("patterns-tfcol-5m")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-list")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mock-grid")).not.toBeInTheDocument();
  });

  test("All active in Grid view renders TF-columns in place, not the grid surface", () => {
    render(() => (
      <ResultsView
        model={makeModel([section("5m", [makeRow("AAA", "5m")])], {
          view: () => "grid",
        })}
      />
    ));

    expect(screen.getByTestId("patterns-tfcol-5m")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-grid")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mock-list")).not.toBeInTheDocument();
  });

  test("a concrete pick in List view (All inactive) returns the list surface", () => {
    render(() => (
      <ResultsView
        model={makeModel([section("5m", [makeRow("AAA", "5m")])], {
          view: () => "list",
          matrixAllActive: () => false,
        })}
      />
    ));

    expect(screen.getByTestId("mock-list")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcol-5m")).not.toBeInTheDocument();
  });

  test("empty sections render the existing empty copy without a matrix", () => {
    render(() => <ResultsView model={makeModel([section("15m", [])])} />);

    expect(screen.getByTestId("patterns-matrix-all-empty")).toHaveTextContent(
      "No patterns match the current filters.",
    );
    expect(screen.queryByTestId("patterns-tfcol-15m")).not.toBeInTheDocument();
  });

  test("loading sections render the skeleton, not a blank matrix", () => {
    render(() => <ResultsView model={makeModel([section("5m", [], { loading: true })])} />);

    expect(screen.getByTestId("patterns-matrix-all-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcol-5m")).not.toBeInTheDocument();
  });
});
