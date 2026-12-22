// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { PatternHitDTO, PatternSummary, TFSpec } from "@/types/chartPatterns";
import type { JSX } from "solid-js";
import { PatternsPage, type PatternsPageProps } from "./PatternsPage";
import { __resetFullscreenChartCacheForTests } from "./patternsFullscreen";

vi.mock("@/components/patterns/IndexMembersDrawer", () => ({
  IndexMembersDrawer: () => null,
}));

const fetchSymbolChart = vi.fn();
const fetchPatternMatrix = vi.fn();
const fetchPatternHit = vi.fn();
vi.mock("@/api/chartPatterns", () => ({
  fetchSymbolChart: (...args: unknown[]) => fetchSymbolChart(...args),
  fetchPatternMatrix: (...args: unknown[]) => fetchPatternMatrix(...args),
  fetchPatternHit: (...args: unknown[]) => fetchPatternHit(...args),
  fetchWatch: vi.fn(async () => ({ items: [], updated_at: null })),
  fetchWatchSetups: vi.fn(async () => []),
  fetchMarketStatus: vi.fn(async () => ({ open: false })),
  streamWatch: vi.fn(async () => {}),
  fetchIndexMembers: vi.fn(async () => ({ label: "Index", count: 0, symbols: [] })),
}));

const fetchPatternImages = vi.fn();
vi.mock("@/api/patternImages", () => ({
  fetchPatternImages: (...args: unknown[]) => fetchPatternImages(...args),
}));

vi.mock("@/api/marketScreener", () => ({
  fetchQuotes: vi.fn(async () => []),
}));

vi.mock("@/api/levels", () => ({
  fetchLevelBook: vi.fn(async () => null),
  fetchWeek52Range: vi.fn(async () => null),
}));

vi.mock("@/hooks/useImpliedMove", () => ({
  useImpliedMove: () => ({ data: () => null }),
}));

// Only the canvas chart is stubbed; the list view, symbol link, dock and
// fullscreen state machine are the real compositions under test here.
vi.mock("@/components/patterns/PatternTradingViewChart", () => ({
  PatternTradingViewChart: (props: { candles?: unknown[] }) => (
    <div
      data-testid="patterns-tv-chart"
      data-candle-count={String((props.candles as unknown[] | undefined)?.length ?? 0)}
    />
  ),
}));

const TFS: TFSpec[] = [
  {
    id: "1D",
    label: "1D",
    minutes: 1440,
    native: "days/1",
    source_tf: null,
    max_lookback_days: 730,
    min_bars: 60,
  },
];

const CANDLE = { t: "2026-09-26T09:15:00+05:30", o: 100, h: 115, l: 98, c: 112, v: 1000 };

const desktopMatchMedia = (query: string) => ({
  matches: query.includes("1200px"),
  media: query,
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
});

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
    notes: "",
    ...overrides,
  };
}

const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  bullish: 7,
  bearish: 3,
  data_through: "2026-09-30",
};

function makeProps(overrides: Partial<PatternsPageProps> = {}): PatternsPageProps {
  return {
    timeframes: TFS,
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
    summary: SUMMARY,
    results: [makeHit()],
    total: 1,
    loading: false,
    error: null,
    scan: vi.fn(),
    refresh: vi.fn(),
    forceRefresh: vi.fn(),
    defaultView: "list",
    ...overrides,
  };
}

function r(jsx: () => JSX.Element) {
  return render(() => <UIProvider>{jsx()}</UIProvider>);
}

describe("PatternsPage chart-icon hover prefetch (real list view)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetFullscreenChartCacheForTests();
    fetchPatternImages.mockResolvedValue({});
    fetchPatternHit.mockResolvedValue(undefined as never);
    fetchPatternMatrix.mockResolvedValue({ rows: [], timeframes: ["1D"] });
    fetchSymbolChart.mockImplementation(async (symbol: string) => ({
      symbol,
      timeframe: "1D",
      candles: [CANDLE],
      overlays: [],
      hits: [makeHit({ symbol })],
    }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("hovering the symbol wrap is a noop, hovering the chart icon warms the cache, and clicking opens without a refetch", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    const hit = makeHit({ id: 11, symbol: "IRCON" });
    r(() => <PatternsPage {...makeProps({ results: [hit], total: 1 })} />);

    expect(await screen.findByTestId("patterns-list")).toBeInTheDocument();
    const chartButton = await screen.findByTestId("patterns-list-chart-IRCON");

    // Symbol-text hover: no preview is wired on this page, so nothing opens
    // and nothing fetches.
    fireEvent.mouseEnter(screen.getByTestId("patterns-list-tv-IRCON-wrap"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchSymbolChart).not.toHaveBeenCalled();
    expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument();

    // Chart-icon hover: still no dock (click-only open), but the warm-up runs
    // both phases for the pinned frame.
    fireEvent.mouseEnter(chartButton);
    await waitFor(() => expect(fetchSymbolChart).toHaveBeenCalledTimes(2));
    expect(fetchSymbolChart).toHaveBeenCalledWith(
      "IRCON",
      "1D",
      expect.objectContaining({ detectPatterns: false }),
    );
    expect(fetchSymbolChart).toHaveBeenCalledWith(
      "IRCON",
      "1D",
      expect.objectContaining({ detectPatterns: true }),
    );
    expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument();
    // Let the joined prefetch promises write the shared cache + markers.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Clicking now opens from the warmed frame: the prefetched phases are
    // consumed instead of revalidated over the network.
    // Warm the chart engine chunk the dock mounts lazily: this test measures
    // the hover-prefetch contract, and on a loaded machine the on-demand
    // transform of that chunk alone can outlast the default 1 s find timeout.
    await import("@/components/patterns/PatternFullscreenView");
    fireEvent.click(chartButton);
    expect(await screen.findByTestId("patterns-chart-dock")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-candle-count", "1"),
    );
    await waitFor(() => expect(screen.getByTestId("patterns-chart-panel-column")).toBeInTheDocument());
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
  });
});
