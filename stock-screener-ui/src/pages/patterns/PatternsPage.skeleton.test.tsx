// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { For } from "solid-js";
import { UIProvider } from "@/ui";
import type { PatternHitDTO } from "@/types/chartPatterns";

// Resolves on a microtask: a synchronous render still suspends (cold-load
// test), but an awaited render mounts the real page (selection test).
vi.mock("@/components/patterns/ScanStats", async () => {
  const { lazy } = await import("solid-js");
  return {
    ScanStats: lazy(async () => ({
      default: () => <div data-testid="patterns-stats" />,
    })),
  };
});

vi.mock("@/components/patterns/IndexMembersDrawer", () => ({
  IndexMembersDrawer: () => null,
}));
vi.mock("@/hooks/useECharts", () => ({
  useECharts: () => ({
    chartRef: { current: null },
    chartInstance: { current: null },
    setChartOption: vi.fn(),
  }),
}));
const fetchSymbolChart = vi.fn();
const fetchPatternMatrix = vi.fn();
const fetchPatternHit = vi.fn();
vi.mock("@/api/chartPatterns", () => ({
  fetchSymbolChart: (...args: unknown[]) => fetchSymbolChart(...args),
  fetchPatternMatrix: (...args: unknown[]) => fetchPatternMatrix(...args),
  fetchPatternHit: (...args: unknown[]) => fetchPatternHit(...args),
}));
vi.mock("@/api/patternImages", () => ({ fetchPatternImages: vi.fn(async () => ({})) }));

// The docked chart reads its LevelBook through a Solid resource; leaving the
// fetch pending is what used to suspend the whole page on row selection.
const fetchLevelBook = vi.fn();
vi.mock("@/api/levels", () => ({
  fetchLevelBook: (...args: unknown[]) => fetchLevelBook(...args),
  fetchWeek52Range: vi.fn(async () => null),
}));
vi.mock("@/api/marketScreener", () => ({ fetchQuotes: vi.fn(async () => []) }));
vi.mock("@/hooks/useImpliedMove", () => ({ useImpliedMove: () => ({ data: () => null }) }));

vi.mock("@/components/patterns/PatternTradingViewChart", () => ({
  PatternTradingViewChart: (props: { candles?: unknown[] }) => (
    <div
      data-testid="patterns-tv-chart"
      data-candle-count={String((props.candles as unknown[] | undefined)?.length ?? 0)}
    />
  ),
}));

vi.mock("@/components/patterns/PatternListView", () => ({
  PatternListView: (props: any) => (
    <div data-testid="patterns-list">
      <For each={props.hits as any[]}>
        {(hit: any) => (
          <button
            type="button"
            data-testid={`patterns-list-row-${hit.symbol}-${hit.pattern_id}`}
            onClick={() => props.onSelect?.(hit)}
          >
            {hit.symbol} {hit.pattern_name}
          </button>
        )}
      </For>
    </div>
  ),
}));

const { PatternsPage } = await import("./PatternsPage");
type PageProps = import("./PatternsPage").PatternsPageProps;

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "IRCON",
    name: "IRCON International Ltd.",
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 78.4,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 129.8,
    end_price: 112.6,
    breakout_level: 112.6,
    target: 129.6,
    stop: 102.5,
    rr: 1.7,
    bars_ago: 1,
    volume_confirmed: true,
    trendlines: [],
    notes: "Higher lows into a falling wedge.",
    ...overrides,
  };
}

const dockMatchMedia = (query: string) => ({
  matches: query.includes("1200px"),
  media: query,
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
});

function makeProps(overrides: Partial<PageProps> = {}): PageProps {
  return {
    timeframes: [],
    universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
    patterns: [],
    timeframe: "1D",
    setTimeframe: vi.fn(),
    selectedTimeframes: ["1D"],
    setSelectedTimeframes: vi.fn(),
    lookbackBars: null,
    setLookbackBars: vi.fn(),
    universe: "nifty500",
    setUniverse: vi.fn(),
    filters: {
      family: [],
      pattern_id: [],
      direction: [],
      status: [],
      quality: null,
      formed_within_bars: null,
      volume_confirmed: null,
      min_rr: null,
      symbol: null,
      symbols: [],
      q: "",
      min_base_days: null,
      max_range_pct: null,
      sort: "confidence",
    },
    setFilter: vi.fn(),
    resetFilters: vi.fn(),
    applyFilters: vi.fn(),
    customUniverse: "custom",
    selectSymbols: vi.fn(),
    job: null,
    scanning: false,
    queuePosition: null,
    summary: null,
    results: [],
    total: 0,
    loading: true,
    error: null,
    scan: vi.fn(),
    refresh: vi.fn(),
    forceRefresh: vi.fn(),
    defaultView: "list",
    ...overrides,
  };
}

describe("PatternsPage cold load", () => {
  afterEach(() => cleanup());

  test("a suspended page tree shows the layout-matched skeleton", () => {
    render(() => (
      <UIProvider>
        <PatternsPage {...makeProps()} />
      </UIProvider>
    ));
    expect(screen.getByTestId("patterns-skeleton")).toBeInTheDocument();
    expect(screen.getAllByTestId(/^patterns-skeleton-card-/)).toHaveLength(8);
    expect(screen.queryByTestId("patterns-page")).not.toBeInTheDocument();
  });

  test("selecting rows one after another keeps the page mounted and confines loading to the chart", async () => {
    vi.stubGlobal("matchMedia", dockMatchMedia);
    try {
      // Chart fetch and the LevelBook resource both stay pending, as on a
      // slow network: the report was the full-page skeleton flashing here.
      fetchSymbolChart.mockImplementation(() => new Promise(() => {}));
      fetchLevelBook.mockImplementation(() => new Promise(() => {}));
      const second = makeHit({
        id: 22,
        symbol: "RELIANCE",
        pattern_id: "rising_wedge",
        pattern_name: "Rising Wedge",
      });
      fetchPatternHit.mockResolvedValue(second);
      render(() => (
        <UIProvider>
          <PatternsPage
            {...makeProps({ loading: false, results: [makeHit(), second], total: 2 })}
          />
        </UIProvider>
      ));
      expect(await screen.findByTestId("patterns-list")).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("patterns-list-row-RELIANCE-rising_wedge"));
      expect(await screen.findByTestId("patterns-chart-loading")).toBeInTheDocument();
      expect(screen.queryByTestId("patterns-skeleton")).not.toBeInTheDocument();
      expect(screen.queryByTestId("patterns-skeleton-label")).not.toBeInTheDocument();
      expect(screen.getByTestId("patterns-page")).toBeInTheDocument();
      expect(screen.getByTestId("patterns-page-header")).toBeInTheDocument();
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();

      // Rapid A→B→C: the intermediate selection must not remount the page.
      fireEvent.click(screen.getByTestId("patterns-list-row-IRCON-falling_wedge"));
      expect(screen.queryByTestId("patterns-skeleton")).not.toBeInTheDocument();
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();
      expect(screen.getByTestId("patterns-chart-loading")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
