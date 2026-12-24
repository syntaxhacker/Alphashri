// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { PatternHitDTO, PatternSummary, TFSpec } from "@/types/chartPatterns";
import { createSignal, For, type JSX } from "solid-js";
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

// The real modal/bodies are the point of this suite; only the canvas chart is
// stubbed, exactly as PatternFullscreenView.test.tsx does.
vi.mock("@/components/patterns/PatternTradingViewChart", () => ({
  PatternTradingViewChart: (props: { candles?: unknown[] }) => (
    <div
      data-testid="patterns-tv-chart"
      data-candle-count={String((props.candles as unknown[] | undefined)?.length ?? 0)}
    />
  ),
}));

vi.mock("@/components/patterns/PatternGrid", () => ({
  PatternGrid: (props: any) => (
    <div data-testid="patterns-grid">
      <For each={props.hits as any[]}>
        {(hit: any) => (
          <button
            type="button"
            data-testid={`patterns-card-${hit.symbol}-${hit.pattern_id}`}
            onClick={() => props.onSelect?.(hit)}
          >
            {hit.symbol} {hit.pattern_name}
          </button>
        )}
      </For>
    </div>
  ),
}));

vi.mock("@/components/patterns/PatternListView", () => ({
  // Faithful seed mapping (mirrors the real export) so the page-level
  // list-sorting hook resolves under this mock.
  sortingFor: (sort?: string) =>
    sort === "newest"
      ? [{ id: "bars_ago", desc: false }]
      : sort === "range_pos"
        ? [{ id: "range_pos", desc: true }]
        : sort === "breakout"
          ? [{ id: "breakout_score", desc: true }]
          : sort === "distance"
            ? []
            : [{ id: "confidence", desc: true }],
  PatternListView: (props: any) => (
    <div data-testid="patterns-list">
      <For each={props.hits as any[]}>
        {(hit: any) => (
          <div>
            <button
              type="button"
              data-testid={`patterns-list-row-${hit.symbol}-${hit.pattern_id}`}
              onClick={() => props.onSelect?.(hit)}
            >
              {hit.symbol} {hit.pattern_name}
            </button>
            <span data-testid={`patterns-list-tv-${hit.symbol}-wrap`}>
              {hit.symbol}
            </span>
            <button
              type="button"
              data-testid={`patterns-list-chart-${hit.symbol}`}
              onClick={() => props.onSymbolOpen?.(hit.symbol)}
            >
              chart
            </button>
          </div>
        )}
      </For>
    </div>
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

let bumpSummary: (() => void) | undefined;

function SummaryHost() {
  const [summary, setSummary] = createSignal<PatternSummary>(SUMMARY);
  bumpSummary = () => setSummary({ ...SUMMARY, last_scan_at: "2026-10-01T10:00:00+05:30" });
  return <PatternsPage {...makeProps()} summary={summary()} />;
}

describe("PatternsPage fullscreen state wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetFullscreenChartCacheForTests();
    bumpSummary = undefined;
    fetchPatternImages.mockResolvedValue({});
    fetchPatternHit.mockResolvedValue(undefined as never);
    fetchSymbolChart.mockResolvedValue({
      symbol: "IRCON",
      timeframe: "1D",
      candles: [CANDLE],
      overlays: [],
      hits: [makeHit()],
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("Escape from a maximized chart restores the dock instead of closing it", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    try {
      r(() => <PatternsPage {...makeProps()} />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("patterns-chart-expand"));
      expect(await screen.findByTestId("patterns-fullscreen-modal", {}, { timeout: 10000 })).toBeInTheDocument();

      fireEvent.keyDown(document.body, { key: "Escape" });

      await waitFor(() =>
        expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
      );
      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();
      // Modal Escape hands focus back into the remounted dock — its expand
      // control when mounted, else the shell outside the Suspense boundary
      // (the modal's own restore target was unmounted by maximizing) — and
      // the dock focus arming must not steal it anywhere else.
      const collapseTargets = [
        screen.getByTestId("patterns-chart-expand"),
        screen.getByTestId("patterns-chart-dock-shell"),
      ];
      await waitFor(() => expect(collapseTargets).toContain(document.activeElement));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("phase-2 detection reserves the dock panel identity slot without shrinking the chart", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    let resolvePhase2!: (value: unknown) => void;
    fetchSymbolChart
      .mockResolvedValueOnce({
        symbol: "IRCON",
        timeframe: "1D",
        candles: [CANDLE],
        overlays: [],
        hits: [],
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePhase2 = resolve;
          }),
      );
    try {
      r(() => <PatternsPage {...makeProps()} />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();

      const identity = await screen.findByTestId("dock-panel-identity");
      const chartColumn = screen.getByTestId("patterns-chart-column");
      expect(chartColumn).toBeInTheDocument();
      // Same 32% basis as the loaded docked panel column, so the swap is rect-identical.
      expect(identity.className).toContain("flex-[0_1_32%]");
      expect(identity).toHaveTextContent("IRCON");
      // Candles are painted, so the chart itself never falls back to a skeleton.
      await waitFor(() =>
        expect(screen.queryByTestId("dock-chart-skeleton")).not.toBeInTheDocument(),
      );

      resolvePhase2({
        symbol: "IRCON",
        timeframe: "1D",
        candles: [CANDLE],
        overlays: [],
        hits: [makeHit()],
      });

      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-panel-column")).toBeInTheDocument(),
      );
      expect(screen.queryByTestId("dock-panel-identity")).not.toBeInTheDocument();
      // The loaded panel carries the identical flex basis the identity slot reserved.
      expect(screen.getByTestId("patterns-chart-panel-column").className).toContain(
        "flex-[0_1_32%]",
      );
      expect(screen.getByTestId("patterns-chart-column")).toBe(chartColumn);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("an external close clears chartMaximized, so the next card opens docked", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    try {
      r(() => <SummaryHost />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-panel-column")).toBeInTheDocument(),
      );

      fireEvent.click(screen.getByTestId("patterns-chart-expand"));
      expect(await screen.findByTestId("patterns-fullscreen-modal", {}, { timeout: 10000 })).toBeInTheDocument();

      bumpSummary?.();
      await waitFor(() => expect(fetchPatternHit).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
      );

      fireEvent.click(screen.getByRole("button", { name: "Grid" }));
      fireEvent.click(await screen.findByTestId("patterns-card-IRCON-falling_wedge"));

      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();
      expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("hovering another symbol does not replace a chart opened by click", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    try {
      const first = makeHit({ id: 11, symbol: "IRCON", pattern_id: "falling_wedge" });
      const second = makeHit({
        id: 22,
        symbol: "RELIANCE",
        pattern_id: "rising_wedge",
        start_date: "2026-07-01",
      });
      fetchSymbolChart.mockImplementation(async (symbol: string) => ({
        symbol,
        timeframe: "1D",
        candles: [CANDLE],
        overlays: [],
        hits: symbol === "IRCON" ? [first] : [second],
      }));

      r(() => <PatternsPage {...makeProps({ results: [first, second], total: 2 })} />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      await vi.advanceTimersByTimeAsync(300);
      expect(screen.getByTestId("patterns-chart-dock")).toBeInTheDocument();

      const before = fetchSymbolChart.mock.calls.length;
      fireEvent.mouseEnter(screen.getByTestId(/^patterns-list-tv-RELIANCE-wrap/));
      await vi.advanceTimersByTimeAsync(400);

      expect(screen.getByTestId("patterns-chart-dock")).toBeInTheDocument();
      expect(fetchSymbolChart.mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  test("a cold symbol open keeps the results list mounted and confines loading to the dock", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    let resolveChart!: (value: unknown) => void;
    fetchSymbolChart.mockImplementation((_symbol: string, _tf: string, opts?: unknown) => {
      const detect = (opts as { detectPatterns?: boolean } | undefined)?.detectPatterns === true;
      if (detect) {
        return Promise.resolve({
          symbol: "IRCON",
          timeframe: "1D",
          candles: [CANDLE],
          overlays: [],
          hits: [makeHit()],
        });
      }
      return new Promise((resolve) => {
        resolveChart = resolve;
      });
    });
    try {
      r(() => <PatternsPage {...makeProps()} />);
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();

      // The open chart owns only the dock: the painted result list stays put and
      // no full-results skeleton replaces it while candles are pending.
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();
      expect(screen.queryByTestId("patterns-loading")).not.toBeInTheDocument();
      // Body mounts on the deferred double-rAF frame; wait for it before
      // asserting the in-body skeleton/identity slot.
      expect(await screen.findByTestId("dock-chart-skeleton")).toBeInTheDocument();
      expect(screen.getByTestId("dock-panel-identity")).toBeInTheDocument();

      resolveChart({
        symbol: "IRCON",
        timeframe: "1D",
        candles: [CANDLE],
        overlays: [],
        hits: [],
      });

      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-panel-column")).toBeInTheDocument(),
      );
      expect(screen.queryByTestId("dock-chart-skeleton")).not.toBeInTheDocument();
      expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute(
        "data-candle-count",
        "1",
      );
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("stepping moves to the next hit from a click-opened chart", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    try {
      const first = makeHit({ id: 11, symbol: "IRCON", pattern_id: "falling_wedge" });
      const second = makeHit({
        id: 22,
        symbol: "RELIANCE",
        pattern_id: "rising_wedge",
        start_date: "2026-07-01",
      });
      fetchSymbolChart.mockImplementation(async (symbol: string) => ({
        symbol,
        timeframe: "1D",
        candles: [CANDLE],
        overlays: [],
        hits: symbol === "IRCON" ? [first] : [second],
      }));

      r(() => <PatternsPage {...makeProps({ results: [first, second], total: 2 })} />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      await vi.advanceTimersByTimeAsync(300);
      expect(screen.getByTestId("patterns-chart-dock")).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("patterns-chart-next"));
      const stepCalls = fetchSymbolChart.mock.calls.filter(([symbol, , opts]) => {
        const options = opts as { detectPatterns?: boolean } | undefined;
        return symbol === "RELIANCE" && options?.detectPatterns === false;
      });
      expect(stepCalls.length).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(300);

      const liveDetectCalls = fetchSymbolChart.mock.calls.filter(([symbol, , opts]) => {
        const options = opts as { detectPatterns?: boolean } | undefined;
        return symbol === "RELIANCE" && options?.detectPatterns === true;
      });
      expect(liveDetectCalls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  test("maximizing and escaping while the chart fetch is pending keeps the selection for the dock", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    let resolveCandles!: (value: unknown) => void;
    fetchSymbolChart.mockImplementation((_symbol: string, _tf: string, opts?: unknown) => {
      if ((opts as { detectPatterns?: boolean } | undefined)?.detectPatterns) {
        return Promise.resolve({
          symbol: "IRCON",
          timeframe: "1D",
          candles: [CANDLE],
          overlays: [],
          hits: [makeHit()],
        });
      }
      return new Promise((resolve) => {
        resolveCandles = resolve;
      });
    });
    try {
      r(() => <PatternsPage {...makeProps()} />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();
      expect(await screen.findByTestId("dock-chart-skeleton")).toBeInTheDocument();
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();

      // Maximize mid-flight: the modal takes over the same pending selection
      // instead of cancelling it or dropping back to the page skeleton.
      fireEvent.click(screen.getByTestId("patterns-chart-expand"));
      expect(await screen.findByTestId("patterns-fullscreen-modal", {}, { timeout: 10000 })).toBeInTheDocument();
      expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument();
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();

      // Escape before the fetch lands un-maximizes back to the still-pending
      // dock; the in-flight request survives both transitions.
      fireEvent.keyDown(document.body, { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
      );
      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();

      resolveCandles({
        symbol: "IRCON",
        timeframe: "1D",
        candles: [CANDLE],
        overlays: [],
        hits: [],
      });

      await waitFor(() =>
        expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-candle-count", "1"),
      );
      expect(screen.queryByTestId("dock-chart-skeleton")).not.toBeInTheDocument();
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a chart fetch failure after selection surfaces the dock error state and Retry recovers", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    fetchSymbolChart.mockRejectedValueOnce(new Error("candles down"));
    try {
      r(() => <PatternsPage {...makeProps()} />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();

      // The failure is confined to the dock's empty state: no skeleton either
      // at chart level or page level, and the results list stays mounted.
      await waitFor(() =>
        expect(screen.getByTestId("chart-empty-reason")).toHaveTextContent("Chart request failed."),
      );
      expect(screen.getByTestId("chart-empty-note")).toHaveTextContent(
        "Could not load candles for IRCON 1D.",
      );
      expect(screen.queryByTestId("dock-chart-skeleton")).not.toBeInTheDocument();
      expect(screen.queryByTestId("patterns-skeleton")).not.toBeInTheDocument();
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("chart-empty-retry"));

      await waitFor(() =>
        expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-candle-count", "1"),
      );
      expect(screen.queryByTestId("chart-empty-reason")).not.toBeInTheDocument();
      expect(screen.queryByTestId("dock-chart-skeleton")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("stepping past the last hit wraps to the first, and past the first wraps to the last", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    try {
      const first = makeHit({ id: 11, symbol: "IRCON", pattern_id: "falling_wedge" });
      const second = makeHit({
        id: 22,
        symbol: "RELIANCE",
        pattern_id: "rising_wedge",
        pattern_name: "Rising Wedge",
        start_date: "2026-07-01",
      });
      fetchSymbolChart.mockImplementation(async (symbol: string) => ({
        symbol,
        timeframe: "1D",
        candles: [CANDLE],
        overlays: [],
        hits: symbol === "IRCON" ? [first] : [second],
      }));

      r(() => <PatternsPage {...makeProps({ results: [first, second], total: 2 })} />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("1 / 2"),
      );

      fireEvent.click(screen.getByTestId("patterns-chart-next"));
      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("2 / 2"),
      );

      // Past the end: wraps (stepIndex contract) instead of sticking or closing.
      fireEvent.click(screen.getByTestId("patterns-chart-next"));
      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("1 / 2"),
      );
      // The chart body mounts on the deferred frame; wait for the hit panel.
      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("Falling Wedge"),
      );

      fireEvent.click(screen.getByTestId("patterns-chart-prev"));
      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("2 / 2"),
      );
      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("Rising Wedge"),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a completed scan re-resolution keeps the open selection and updates its hit fields", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    try {
      fetchPatternHit.mockResolvedValue(makeHit({ confidence: 55.5 }) as never);
      r(() => <SummaryHost />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      expect(await screen.findByTestId("patterns-chart-dock", {}, { timeout: 10000 })).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByTestId("patterns-confidence-value")).toHaveTextContent("78.4%"),
      );

      // The scan completes (`last_scan_at` moves): the stored hit is
      // re-fetched and the chart stays open on the same selection.
      bumpSummary?.();
      await waitFor(() => expect(fetchPatternHit).toHaveBeenCalledWith(1));
      await waitFor(() =>
        expect(screen.getByTestId("patterns-confidence-value")).toHaveTextContent("55.5%"),
      );
      expect(screen.getByTestId("patterns-chart-dock")).toBeInTheDocument();
      expect(screen.getByTestId("patterns-chart-dock")).toHaveTextContent("IRCON");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
