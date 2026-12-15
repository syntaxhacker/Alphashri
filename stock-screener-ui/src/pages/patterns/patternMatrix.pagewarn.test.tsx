// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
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

vi.mock("@/components/patterns/PatternTradingViewChart", () => ({
  PatternTradingViewChart: (props: { candles?: unknown[] }) => (
    <div
      data-testid="patterns-tv-chart"
      data-candle-count={String((props.candles as unknown[] | undefined)?.length ?? 0)}
    />
  ),
}));

const TFS: TFSpec[] = (
  ["1m", "5m", "15m", "30m", "1h", "3h", "4h", "1D", "1W", "1M"] as const
).map((id) => ({
  id,
  label: id,
  minutes: 60,
  native: "days/1",
  source_tf: null,
  max_lookback_days: 730,
  min_bars: 60,
})) as TFSpec[];

const CANDLE = { t: "2026-09-26T09:15:00+05:30", o: 100, h: 115, l: 98, c: 112, v: 1000 };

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
  last_scan_at: "2026-09-30T10:00:00Z",
};

function r(jsx: () => JSX.Element) {
  return render(() => <UIProvider>{jsx()}</UIProvider>);
}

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

describe("PatternsPage: no ownerless computations on TF/view cycling", () => {
  let stacks: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    stacks = [];
    __resetFullscreenChartCacheForTests();
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      if (String(args[0] ?? "").includes("computations created outside")) {
        stacks.push(new Error("outside-root").stack ?? "");
      }
    });
    fetchPatternImages.mockResolvedValue({});
    fetchPatternHit.mockResolvedValue(undefined as never);
    fetchPatternMatrix.mockImplementation(async (_u: string, opts: { timeframes?: string[] }) => ({
      universe: "nifty500",
      timeframes: opts?.timeframes ?? [],
      rows: [
        {
          symbol: "IRCON",
          name: "IRCON International",
          ltp: 110,
          day_change_pct: 1.25,
          timeframes: {},
          hits: [makeHit({ timeframe: opts?.timeframes?.[0] ?? "1D" })],
          best: makeHit({ timeframe: opts?.timeframes?.[0] ?? "1D" }),
          hit_count: 1,
        },
      ],
      data_through: "2026-09-30",
    }));
    fetchSymbolChart.mockImplementation(async (symbol: string, tf: string) => ({
      symbol,
      timeframe: tf,
      candles: [CANDLE],
      overlays: [],
      hits: [makeHit({ symbol, timeframe: tf })],
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("TF cycle + view cycle + All + unmount x2 emits no outside-root warnings", async () => {
    for (let round = 0; round < 2; round++) {
      const [tf, setTf] = createSignal("1D");
      const [view, setView] = createSignal<"matrix" | "list" | "grid">("matrix");
      const [summary] = createSignal<PatternSummary | null>(SUMMARY);
      const filters = {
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
      } as PatternsPageProps["filters"];
      // Individual signal-read attributes: Solid compiles these to getters, so
      // setTf/setView/setSummary actually reach the mounted page (a spread
      // snapshot would freeze the first values).
      const { unmount } = r(() => (
        <PatternsPage
          timeframes={TFS}
          universes={[{ id: "nifty500", label: "Nifty 500", count: 500 }]}
          patterns={[]}
          timeframe={tf()}
          setTimeframe={(v: string) => setTf(v)}
          selectedTimeframes={[tf()]}
          setSelectedTimeframes={(vs: string[]) => setTf(vs[0] ?? "1D")}
          lookbackBars={null}
          setLookbackBars={vi.fn()}
          universe="nifty500"
          setUniverse={vi.fn()}
          filters={filters}
          setFilter={vi.fn()}
          resetFilters={vi.fn()}
          applyFilters={vi.fn()}
          customUniverse="custom"
          selectSymbols={vi.fn()}
          job={null}
          scanning={false}
          queuePosition={null}
          summary={summary()}
          results={[makeHit({ timeframe: tf() })]}
          total={1}
          loading={false}
          error={null}
          scan={vi.fn()}
          refresh={vi.fn()}
          forceRefresh={vi.fn()}
          view={view()}
          setView={(v) => setView(v)}
        />
      ));
      await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalled());
      await new Promise((res) => setTimeout(res, 250));

      // Real Menu clicks: open the TF menu and pick each TF in turn (add the
      // new TF, then drop the old one, mirroring the multi-select UX).
      const pickTf = async (next: string, prev: string) => {
        fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
        await new Promise((res) => setTimeout(res, 100));
        fireEvent.click(screen.getByTestId(`patterns-timeframe-option-${next}`));
        await new Promise((res) => setTimeout(res, 100));
        fireEvent.click(screen.getByTestId(`patterns-timeframe-option-${prev}`));
        fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
        await new Promise((res) => setTimeout(res, 300));
      };
      await pickTf("5m", "1D");
      await pickTf("15m", "5m");
      await pickTf("1D", "15m");
      // View cycles.
      setView("grid");
      await new Promise((res) => setTimeout(res, 200));
      setView("list");
      await new Promise((res) => setTimeout(res, 200));
      setView("matrix");
      await new Promise((res) => setTimeout(res, 250));
      unmount();
    }

    if (stacks.length > 0) {
      // eslint-disable-next-line no-console
      console.log(`outside-root stacks (${stacks.length}):\n${stacks[0]}`);
    }
    expect(stacks).toEqual([]);
  });
});
