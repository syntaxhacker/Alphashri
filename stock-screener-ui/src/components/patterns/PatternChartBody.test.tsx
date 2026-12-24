// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import type { ChartCandle, ChartIndicators, PatternHitDTO, SRZone } from "@/types/chartPatterns";
import type { LevelBookLevel, LevelBookPayload } from "@/types/levels";
import type { TVMarker } from "./patternTVData";
import { createSignal } from "solid-js";
import { getPnLTextColor } from "@/utils/ui-helpers";
import {
  activeIndicatorChipWindow,
  markerLegendEntries,
  newestHit,
  PatternChartBody,
  prioritizeCompactChips,
  resolveCloseSeries,
  sourceChipLabel,
  stableSet,
} from "./PatternChartBody";
import { displayStatusForHit } from "./patternDisplayStatus";
import {
  __resetChartIndicatorPrefsForTests,
  chartIndicatorPrefs,
  setChartIndicator,
} from "@/state/chartIndicators";

const dataObjectId = vi.hoisted(() => {
  const ids = new WeakMap<object, number>();
  let next = 0;
  return (value: unknown): string => {
    if (value == null || typeof value !== "object") return "none";
    let id = ids.get(value);
    if (id == null) {
      id = ++next;
      ids.set(value, id);
    }
    return String(id);
  };
});

vi.mock("./PatternTradingViewChart", () => ({
  PatternTradingViewChart: (props: {
    hit: PatternHitDTO | null;
    candles: ChartCandle[];
    market?: string;
    timeframe?: string;
    hiddenNames?: ReadonlySet<string>;
    historyHits?: PatternHitDTO[];
    data?: { candles: unknown[] };
  }) => (
    <div
      data-testid="pattern-tv-stub"
      data-hit-symbol={props.hit?.symbol ?? "null"}
      data-hit-status={props.hit?.status ?? "null"}
      data-hit-display-status={props.hit?.display_status ?? "null"}
      data-candle-count={String(props.candles.length)}
      data-market={props.market ?? "unset"}
      data-timeframe={props.timeframe ?? "unset"}
      data-data-candles={String(props.data?.candles.length ?? -1)}
      data-data-id={dataObjectId(props.data)}
      data-hidden={[...(props.hiddenNames ?? [])].sort().join(",")}
      data-history-count={String(props.historyHits?.length ?? -1)}
      data-history-ids={(props.historyHits ?? []).map((h) => String(h.id ?? h.symbol)).join(",")}
    />
  ),
}));

vi.mock("@/hooks/useImpliedMove", () => ({
  useImpliedMove: (_symbol: unknown, opts?: { enabled?: () => boolean }) => ({
    data: () =>
      opts?.enabled && !opts.enabled()
        ? null
        : ({
      symbol: "RELIANCE",
      expiry: "2026-12-29",
      dte: 10,
      spot: 1417.4,
      atmStrike: 1420,
      ceLtp: 15.4,
      peLtp: 14.3,
      straddle: 29.7,
      pct: 5.0,
      pts: 67.3,
      upper: 1484.7,
      lower: 1350.1,
      asOf: null,
      stale: false,
      oiLevels: { support: 1350, resistance: 1400, maxPain: 1350, flip: null },
    }),
  }),
}));

// Stub the sibling history list so the body can assert that onSelectHit is
// forwarded with the selected hit payload and that the history slice changes.
vi.mock("./FullscreenPatternList", () => {
  const FullscreenPatternList = ({
    hits,
    onSelect,
  }: {
    hits: PatternHitDTO[];
    onSelect?: (hit: PatternHitDTO) => void;
  }) => (
    <div
      data-testid="patterns-fullscreen-list-stub"
      data-count={String(hits.length)}
      onClick={() => onSelect?.(hits[0])}
      role="button"
      tabIndex={0}
    >
      {hits.map((h) => h.symbol).join(", ")}
    </div>
  );
  return {
    FullscreenPatternList,
    fullscreenHitKey: (hit: PatternHitDTO) =>
      `${hit.id ?? `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date}`}`,
  };
});

const CANDLES: ChartCandle[] = [
  { t: "2026-09-25", o: 100, h: 105, l: 99, c: 102, v: 1000 },
  { t: "2026-09-26", o: 102, h: 106, l: 101, c: 104, v: 1200 },
];

/** Enough bars for SMA200 availability in chip/count tests. */
const LONG_CANDLES: ChartCandle[] = Array.from({ length: 250 }, (_, index) => {
  const t = new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
  return { t, o: 100, h: 101, l: 99, c: 100, v: 1000 };
});

const LONG_ZONES: SRZone[] = [
  {
    kind: "support",
    top: 101,
    bottom: 99,
    start_date: LONG_CANDLES[0]!.t,
    end_date: LONG_CANDLES[LONG_CANDLES.length - 1]!.t,
    touches: 3,
    score: 0.8,
  },
];

/** A payload whose series arrays are aligned 1:1 with LONG_CANDLES. */
function longIndicators(overrides: Partial<ChartIndicators> = {}): ChartIndicators {
  const values = LONG_CANDLES.map((_, index) => 100 + index * 0.01);
  return {
    ...INDICATORS,
    timeframe: "1D",
    series: INDICATORS.series.map((series) => ({ ...series, values })),
    crosses: [{ t: LONG_CANDLES[LONG_CANDLES.length - 1]!.t, kind: "golden" }],
    ...overrides,
  };
}

const HIT: PatternHitDTO = {
  id: 7,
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
  start_price: 100,
  end_price: 112.6,
  breakout_level: 112.6,
  target: 129.6,
  stop: 102.5,
  rr: 1.7,
  bars_ago: 2,
  volume_confirmed: true,
  trendlines: [],
  notes: "Breakout above ₹112.60 on volume",
  last_close: 120,
  day_change_pct: 2.5,
  close_bar_date: "2026-09-26",
  pivots: [
    { t: "2026-05-04", price: 102.5, kind: "low" },
    { t: "2026-05-20", price: 112.6, kind: "high" },
  ],
};

const US_HIT: PatternHitDTO = {
  ...HIT,
  id: 101,
  symbol: "AAPL",
  name: "Apple Inc.",
  notes: "Breakout confirmed on volume",
  last_close: 352.25,
  day_change_pct: 1.2,
  close_bar_date: "2026-09-26",
  pivots: [],
};

const INDICATORS: ChartIndicators = {
  aligned: "candles",
  timeframe: "1D",
  session: "2026-09-26",
  partial_last: false,
  series: [
    { id: "sma20", values: [100, 101] },
    { id: "sma50", values: [99, 100] },
    { id: "sma200", values: [90, 91] },
    { id: "bbUpper", values: [110, 111] },
    { id: "bbMiddle", values: [105, 106] },
    { id: "bbLower", values: [100, 101] },
    { id: "vwap", values: [101, 102] },
  ],
  crosses: [],
};

const ZONES: SRZone[] = [
  {
    kind: "support",
    top: 101,
    bottom: 99,
    start_date: "2026-09-01",
    end_date: "2026-09-26",
    touches: 3,
    score: 0.8,
  },
];

const PDH_LEVEL: LevelBookLevel = {
  id: "pdh", symbol: "IRCON", timeframe: "1D", as_of: "2026-09-26",
  kind: "resistance", source: "session", geometry: "horizontal",
  price: 118, role: "PDH", evidence: {},
};
const PDL_LEVEL: LevelBookLevel = {
  id: "pdl", symbol: "IRCON", timeframe: "1D", as_of: "2026-09-26",
  kind: "support", source: "session", geometry: "horizontal",
  price: 88, role: "PDL", evidence: {},
};

function levelBookWith(levels: LevelBookLevel[]): LevelBookPayload {
  return {
    schema_version: 1,
    symbol: "IRCON",
    timeframe: "1D",
    as_of: "2026-09-26",
    spot: 104,
    sources: ["session"],
    levels,
  };
}


describe("PatternChartBody", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    __resetChartIndicatorPrefsForTests();
  });

  test("default render (no hit): body, no history control, empty TV, no chart data", () => {
    render(() => <PatternChartBody hit={null} candles={[]} />);
    expect(screen.getByTestId("patterns-chart-body")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-history-count")).toBeNull();
    const tv = screen.getByTestId("pattern-tv-stub");
    expect(tv).toHaveAttribute("data-hit-symbol", "null");
    expect(tv).toHaveAttribute("data-candle-count", "0");
    expect(tv).toHaveAttribute("data-history-count", "0");
    expect(screen.getByText("No chart data")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-fullscreen-panel")).toBeNull();
    expect(screen.queryByTestId("patterns-fullscreen-asof-banner")).toBeNull();
  });

  test("offers retry under the empty chart only when the request failed", () => {
    const onRetry = vi.fn();
    const routine = render(() => <PatternChartBody hit={null} candles={[]} onRetry={onRetry} />);
    expect(screen.queryByTestId("chart-empty-retry")).toBeNull();
    routine.unmount();

    const explicitNull = render(() => (
      <PatternChartBody hit={null} candles={[]} chartError={null} onRetry={onRetry} />
    ));
    expect(screen.queryByTestId("chart-empty-reason")).toBeNull();
    expect(screen.queryByTestId("chart-error-banner")).toBeNull();
    expect(screen.queryByTestId("chart-empty-retry")).toBeNull();
    explicitNull.unmount();

    render(() => (
      <PatternChartBody hit={null} candles={[]} chartError="fetch_timeout" onRetry={onRetry} />
    ));
    expect(screen.getByTestId("chart-empty-reason")).toHaveTextContent("Chart request timed out.");
    fireEvent.click(screen.getByTestId("chart-empty-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("no hit and no emptyState: chart fills the width, no dead side column", () => {
    render(() => <PatternChartBody hit={null} candles={[]} />);
    const column = screen.getByTestId("patterns-chart-column");
    expect(column).toHaveClass("flex-1");
    expect(column.className).not.toContain("lg:flex-[0_0_80%]");
    expect(screen.queryByTestId("patterns-chart-panel-column")).toBeNull();
  });

  test("synced 52W high/low from the LevelBook appear in the chart legend", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={CANDLES}
        levelBook={{
          schema_version: 1,
          symbol: "TEST",
          timeframe: "1D",
          as_of: "2026-04-05",
          spot: 104,
          sources: ["week52"],
          levels: [
            {
              id: "w52h", symbol: "TEST", timeframe: "1D", as_of: "2026-04-05",
              kind: "resistance", source: "week52", geometry: "horizontal",
              price: 120, evidence: { role: "52w_high" },
            },
            {
              id: "w52l", symbol: "TEST", timeframe: "1D", as_of: "2026-04-05",
              kind: "support", source: "week52", geometry: "horizontal",
              price: 80, evidence: { role: "52w_low" },
            },
          ],
        }}
      />
    ));
    expect(screen.getByTestId("patterns-chart-legend-item-52W High")).toHaveTextContent(
      /52W High\s*₹120\.00/,
    );
    expect(screen.getByTestId("patterns-chart-legend-item-52W Low")).toHaveTextContent(
      /52W Low\s*₹80\.00/,
    );
  });

  test("opens with optional layers hidden and still draws the pattern", () => {
    const illustrated: PatternHitDTO = {
      ...HIT,
      trendlines: [
        [
          { t: "2026-09-25", price: 103 },
          { t: "2026-09-26", price: 106 },
        ],
        [
          { t: "2026-09-25", price: 99 },
          { t: "2026-09-26", price: 101 },
        ],
      ],
    };
    const week52: LevelBookLevel = {
      ...PDH_LEVEL,
      id: "w52h",
      kind: "resistance",
      source: "week52",
      role: "52w_high",
      label: null,
      price: 120,
    };
    render(() => (
      <PatternChartBody
        hit={illustrated}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        srZones={ZONES}
        levelBook={levelBookWith([week52])}
      />
    ));

    const hiddenNames = () =>
      (screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden") ?? "")
        .split(",")
        .filter(Boolean);
    // Reference levels, IM/OI, studies and zones all open off…
    expect(hiddenNames()).toEqual(
      expect.arrayContaining([
        "IM",
        "OI",
        "SMA20",
        "52W High",
        "Support",
        "Resistance",
        "S/R",
      ]),
    );
    // …while the pattern's own geometry is the hit.
    expect(screen.getByTestId("patterns-chart-legend-item-Falling Wedge")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // The legend is the switch: IM turns on and leaves the hidden set.
    const im = screen.getByTestId("patterns-chart-legend-item-IM");
    expect(im).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(im);
    expect(im).toHaveAttribute("aria-pressed", "true");
    expect(hiddenNames()).not.toContain("IM");
  });

  test("with a hit: chart keeps the 80/20 split and the side column renders", () => {
    render(() => <PatternChartBody hit={HIT} candles={CANDLES} />);
    const column = screen.getByTestId("patterns-chart-column");
    expect(column.className).toContain("lg:flex-[0_0_80%]");
    expect(screen.getByTestId("patterns-chart-panel-column")).toBeInTheDocument();
  });

  test("dock confidence goes through formatScore: one decimal, no raw float", () => {
    render(() => (
      <PatternChartBody hit={{ ...HIT, confidence: 78.4367 }} candles={CANDLES} />
    ));
    expect(screen.getByTestId("patterns-fullscreen-panel")).toHaveTextContent("78.4%");
    expect(screen.getByTestId("patterns-fullscreen-panel")).not.toHaveTextContent("78.4367");
  });

  test("emptyState keeps the side column instead of collapsing the chart", () => {
    render(() => <PatternChartBody hit={null} candles={[]} emptyState={<div data-testid="panel-empty">No pattern selected</div>} />);
    const column = screen.getByTestId("patterns-chart-column");
    expect(column.className).toContain("lg:flex-[0_0_80%]");
    expect(screen.getByTestId("patterns-chart-panel-column")).toBeInTheDocument();
  });

  test("as-of banner renders the canonical IST datetime and is absent when null/empty", () => {
    const [asOf, setAsOf] = createSignal<string | null>("2026-09-26T14:30:00");
    render(() => <PatternChartBody hit={null} candles={[]} asOf={asOf()} />);
    expect(screen.getByTestId("patterns-fullscreen-asof-banner")).toHaveTextContent(
      "Viewing as of 26 Sep, 14:30",
    );
    setAsOf(null);
    expect(screen.queryByTestId("patterns-fullscreen-asof-banner")).toBeNull();
    setAsOf("");
    expect(screen.queryByTestId("patterns-fullscreen-asof-banner")).toBeNull();
  });

  test("banner says Loading as-of while the requested frame trails the applied one", () => {
    const [applied, setApplied] = createSignal<string | null>("2026-09-01T09:15");
    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        asOf="2026-09-26T10:00"
        appliedAsOf={applied()}
        loading
      />
    ));
    const banner = screen.getByTestId("patterns-fullscreen-asof-banner");
    expect(banner).toHaveTextContent("Loading as-of 26 Sep, 10:00");
    expect(banner).not.toHaveTextContent("Viewing as of");
    expect(banner.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");

    setApplied("2026-09-26T10:00");
    expect(screen.getByTestId("patterns-fullscreen-asof-banner")).toHaveTextContent(
      "Viewing as of 26 Sep, 10:00",
    );
  });

  test("banner labels a return to live as loading and disappears once applied", () => {
    const [applied, setApplied] = createSignal<string | null>("2026-09-01T09:15");
    render(() => (
      <PatternChartBody hit={null} candles={[]} asOf={null} appliedAsOf={applied()} loading />
    ));
    expect(screen.getByTestId("patterns-fullscreen-asof-banner")).toHaveTextContent("Loading live");

    setApplied(null);
    expect(screen.queryByTestId("patterns-fullscreen-asof-banner")).toBeNull();
  });

  /** role-bearing regions that still announce (explicit "off" opts one out). */
  const liveRegions = () =>
    [...document.querySelectorAll<HTMLElement>('[role="status"], [role="alert"]')].filter(
      (el) => el.getAttribute("aria-live") !== "off",
    );

  test("chart error owns the announcement: pending as-of stays visible but non-live", () => {
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        chartError="request_failed"
        asOf="2026-09-26T10:00"
        appliedAsOf="2026-09-01T09:15"
        loading
      />
    ));
    const asOfBanner = screen.getByTestId("patterns-fullscreen-asof-banner");
    // Text is kept for the reader...
    expect(asOfBanner).toHaveTextContent("Loading as-of 26 Sep, 10:00");
    // ...but the error banner is the surface's one announcement.
    expect(asOfBanner).toHaveAttribute("aria-live", "off");
    const regions = liveRegions();
    expect(regions).toHaveLength(1);
    expect(regions[0]).toBe(screen.getByTestId("chart-error-banner"));
  });

  test("pending as-of without a chart error announces exactly once", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        asOf="2026-09-26T10:00"
        appliedAsOf="2026-09-01T09:15"
        loading
      />
    ));
    const banner = screen.getByTestId("patterns-fullscreen-asof-banner");
    expect(banner).toHaveAttribute("aria-live", "polite");
    expect(liveRegions()).toHaveLength(1);
  });

  test("hit present: meta panel with status, quality, last close and day change", () => {
    render(() => <PatternChartBody hit={HIT} candles={CANDLES} />);
    const panel = screen.getByTestId("patterns-fullscreen-panel");
    expect(panel).toBeInTheDocument();
    expect(screen.getAllByText("IRCON").length).toBeGreaterThan(0);
    expect(screen.getByText(/1D · just formed · 2d/)).toBeInTheDocument();
    expect(screen.getByTestId("patterns-panel-age")).toHaveAttribute(
      "title",
      "Pattern completed 26 Sep 2026 — 2 1D days before the latest scanned bar",
    );
    
    expect(screen.getByTestId("patterns-status-confirmed")).toHaveTextContent("CONFIRMED");
    expect(screen.getByTestId("patterns-quality-strong")).toBeInTheDocument();
    expect(screen.getByText("₹120.00")).toBeInTheDocument();
    expect(screen.getByText("+2.50%")).toBeInTheDocument();
    expect(screen.getByText("Breakout above ₹112.60 on volume")).toBeInTheDocument();
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-candle-count", "2");
    expect(screen.queryByText("No chart data")).toBeNull();
  });

  // Parity: the chart overlay pill (real badge proven in
  // PatternTradingViewChart.test) and this panel badge both read
  // displayStatusForHit(hit).label for the same forwarded hit — a failed hit
  // must never read FORMING on the chart beside FAILED in the panel.
  test("panel status label is the canonical display label for the forwarded hit", () => {
    const failedHit: PatternHitDTO = { ...HIT, status: "failed", display_status: null, bars_ago: 8 };
    const partialCandles = [...CANDLES.slice(0, -1), { ...CANDLES[CANDLES.length - 1]!, is_partial: true }];
    render(() => <PatternChartBody hit={failedHit} candles={partialCandles} />);

    const canonical = displayStatusForHit(failedHit).label;
    expect(canonical).toBe("FAILED");
    expect(screen.getByTestId("patterns-status-failed")).toHaveTextContent(canonical);
    expect(screen.getByTestId("patterns-panel-age")).toHaveTextContent("1D · failed · 8d");
    const stub = screen.getByTestId("pattern-tv-stub");
    expect(stub).toHaveAttribute("data-hit-status", "failed");
    expect(stub).toHaveAttribute("data-hit-display-status", "null");
  });

  test("painted candles keep the chart and surface a chart error banner", () => {
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        chartError="request_failed"
        chartNote="Could not refresh IRCON 1D."
      />
    ));
    const banner = screen.getByTestId("chart-error-banner");
    expect(banner).toHaveTextContent("Chart request failed.");
    expect(banner).toHaveTextContent("Could not refresh IRCON 1D.");
    // The painted frame stays: only the empty-candles state owns "No chart data".
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-candle-count", "2");
    expect(screen.queryByText("No chart data")).toBeNull();
    expect(screen.queryByTestId("chart-empty-reason")).toBeNull();
    expect(screen.queryByTestId("chart-error-retry")).toBeNull();
  });

  test("painted-candles error banner offers Retry when the host provides onRetry", () => {
    const onRetry = vi.fn();
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        chartError="request_failed"
        chartNote="Could not refresh IRCON 1D."
        onRetry={onRetry}
      />
    ));
    fireEvent.click(screen.getByTestId("chart-error-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    // The painted series stays in place while the retry is requested.
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-candle-count", "2");
  });

  // V462: header rows are stacked — symbol alone, then pattern+badges, then
  // the timeframe/age meta line. In the symbol row, a shrink-0 age (wider
  // once tabular mono) squeezed long symbols to stubs at rail width.
  test("fullscreen panel stacks symbol, pattern+badges, and age on separate rows", () => {
    render(() => <PatternChartBody hit={HIT} candles={CANDLES} />);
    const identity = screen.getByTestId("patterns-panel-identity");
    const meta = screen.getByTestId("patterns-panel-meta");
    const badges = screen.getByTestId("patterns-panel-badges");
    expect(within(identity).getByText("IRCON")).toBeInTheDocument();
    expect(within(identity).queryByTestId("patterns-panel-age")).toBeNull();
    expect(within(identity).queryByTestId("patterns-status-confirmed")).toBeNull();
    expect(screen.getByTestId("patterns-panel-age")).toHaveTextContent("1D · just formed · 2d");
    expect(meta).toContainElement(badges);
    expect(meta).toHaveTextContent("Falling Wedge");
    expect(within(badges).getByTestId("patterns-status-confirmed")).toBeInTheDocument();
  });

  // The rail is ~310px in the fullscreen modal and the badges are shrink-0,
  // so a truncating name showed only "Ascending Cha…". The name must wrap
  // (two lines) beside the badges instead, with the full name as `title`.
  test("rail pattern name wraps to two lines instead of truncating beside the badges", () => {
    render(() => (
      <PatternChartBody hit={{ ...HIT, pattern_name: "Ascending Channel" }} candles={CANDLES} />
    ));
    const meta = screen.getByTestId("patterns-panel-meta");
    const name = within(meta).getByText("Ascending Channel");
    expect(name).toHaveTextContent("Ascending Channel");
    expect(name).not.toHaveClass("truncate");
    expect(name.className).toContain("line-clamp-2");
    expect(name.className).toContain("min-w-24");
    expect(name.className).toContain("flex-1");
    expect(name).toHaveAttribute("title", "Ascending Channel");
    expect(meta.className).toContain("flex-wrap");
    expect(within(meta).getByTestId("patterns-panel-badges")).toBeInTheDocument();
  });

  test("dock header anatomy: direction, status, unit confidence, market price/change and fixed slots", () => {
    render(() => (
      <PatternChartBody
        hit={{ ...HIT, direction: "bearish", status: "forming", confidence: 78.4367, last_close: 120, day_change_pct: 2.5 }}
        candles={CANDLES}
      />
    ));
    const badges = screen.getByTestId("patterns-panel-badges");
    expect(within(badges).getByTestId("patterns-panel-direction")).toHaveTextContent("▼");
    expect(within(badges).getByTestId("patterns-status-forming")).toHaveTextContent("FORMING");
    const confidence = screen.getByTestId("patterns-confidence-value");
    expect(confidence).toHaveTextContent("78.4%");
    expect(confidence.className).toContain("tabular-nums");
    expect(confidence.className).toContain("w-11");
    expect(screen.getByTestId("patterns-close-price")).toHaveTextContent("₹120.00");
    const change = screen.getByTestId("patterns-close-change");
    expect(change).toHaveTextContent("+2.50%");
    expect(change.className).toContain("tabular-nums");
    expect(change.className).toContain("w-14");
  });

  test("fullscreen panel symbol links to TradingView", () => {
    render(() => <PatternChartBody hit={HIT} candles={CANDLES} />);
    const link = screen.getByTestId("patterns-chart-symbol-link");
    expect(link).toHaveTextContent("IRCON");
    expect(link).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NSE%3AIRCON",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("1m header change compares with the prior session's last bar", () => {
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    const candles: ChartCandle[] = [
      // 17 Nov session: 09:30 and 15:15 IST.
      { t: "2026-11-17T04:00:00+00:00", o: 100, h: 101, l: 99, c: 100, v: 900 },
      { t: "2026-11-17T09:45:00+00:00", o: 108, h: 111, l: 107, c: 110, v: 900 },
      // 18 Nov session: 09:30 and 10:00 IST.
      { t: "2026-11-18T04:00:00+00:00", o: 112, h: 116, l: 111, c: 115, v: 900 },
      { t: "2026-11-18T04:30:00+00:00", o: 118, h: 122, l: 117, c: 121, v: 900 },
    ];
    const series = resolveCloseSeries({ hit, candles, timeframe: "1m" });
    // (121 - 110) / 110, not the last bar's (121 - 115) / 115.
    expect(series.changePct).toBeCloseTo(10, 6);

    render(() => <PatternChartBody hit={hit} candles={candles} timeframe="1m" />);
    expect(screen.getByText("+10.00%")).toBeInTheDocument();
    expect(screen.queryByText("+5.22%")).toBeNull();
  });

  test("intraday without an earlier session falls back to the previous bar", () => {
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    const candles: ChartCandle[] = [
      { t: "2026-11-18T04:00:00+00:00", o: 100, h: 101, l: 99, c: 100, v: 900 },
      { t: "2026-11-18T04:30:00+00:00", o: 110, h: 111, l: 109, c: 110, v: 900 },
    ];
    expect(
      resolveCloseSeries({ hit, candles, timeframe: "5m" }).changePct,
    ).toBeCloseTo(10, 6);
  });

  test("1D header change stays the prior daily candle's close", () => {
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    const candles: ChartCandle[] = [
      { t: "2026-11-17", o: 100, h: 101, l: 99, c: 100, v: 900 },
      { t: "2026-11-18", o: 110, h: 111, l: 109, c: 110, v: 900 },
    ];
    expect(
      resolveCloseSeries({ hit, candles, timeframe: "1D" }).changePct,
    ).toBeCloseTo(10, 6);
  });

  test("1W header change stays prior period over prior period", () => {
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    const candles: ChartCandle[] = [
      { t: "2026-11-13", o: 100, h: 101, l: 99, c: 100, v: 900 },
      { t: "2026-11-20", o: 90, h: 91, l: 89, c: 90, v: 900 },
    ];
    expect(
      resolveCloseSeries({ hit, candles, timeframe: "1W" }).changePct,
    ).toBeCloseTo(-10, 6);
  });

  test("quote row stacks price and confidence full-width, and IM/OI readouts wrap in-panel", () => {
    const hit: PatternHitDTO = { ...HIT, symbol: "RELIANCE", confidence: 62.5 };
    render(() => <PatternChartBody hit={hit} candles={CANDLES} />);

    // V462: confidence used to be a shrink-0 side column beside the price
    // (items-end row) — the rail crowded. It is now a full-width stack under
    // the price: label left, value right tabular, bar track below.
    const quoteRow = screen.getByTestId("patterns-panel-quote-row");
    expect(quoteRow.className).toContain("flex-col");
    expect(quoteRow.className).not.toContain("flex-wrap");
    const confidence = screen.getByTestId("patterns-confidence");
    expect(confidence.className).not.toContain("w-28");
    expect(confidence.className).not.toContain("shrink-0");
    expect(confidence.className).toContain("w-full");
    expect(confidence.textContent).toContain("Confidence");
    const value = screen.getByTestId("patterns-confidence-value");
    expect(value).toHaveTextContent("62.5%");
    expect(value.className).toContain("tabular-nums");
    const bar = screen.getByTestId("patterns-confidence-bar");
    expect(bar.className).toContain("h-1");
    expect(bar.className).toContain("w-full");

    const im = screen.getByTestId("patterns-implied-move");
    expect(im).toHaveTextContent("Implied move (29 Dec expiry) ±5.0% · ±₹67.3");
    expect(im.className).toContain("min-w-0");
    const oi = screen.getByTestId("patterns-oi-levels");
    expect(oi).toHaveTextContent("OI · S 1,350 · R 1,400 · MP 1,350");
    expect(oi.className).toContain("min-w-0");
  });

  test("a stored hit with no close_bar_date loses to the chart even when end_date is newer", () => {
    const candles: ChartCandle[] = [
      { t: "2026-11-12", o: 3500, h: 3510, l: 3470, c: 3484, v: 1000 },
      { t: "2026-11-13", o: 3484, h: 3450, l: 3420, c: 3430, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: 3382,
      day_change_pct: 2.48,
      // Formation date is NOT the close's bar date — it must never win here.
      end_date: "2026-11-15",
      close_bar_date: null,
    };
    render(() => <PatternChartBody hit={hit} candles={candles} />);
    expect(screen.getByText("₹3430.00")).toBeInTheDocument();
    expect(screen.getByText("-1.55%")).toBeInTheDocument();
    expect(screen.queryByText("₹3382.00")).toBeNull();
    expect(screen.queryByText("+2.48%")).toBeNull();
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("13 NOV");
    expect(screen.getByTestId("patterns-close-label")).not.toHaveTextContent("15 NOV");
    expect(screen.queryByText(/LAST CLOSE/i)).toBeNull();
    expect(resolveCloseSeries({ hit, candles }).source).toBe("chart");
  });

  test("a hit dated on the chart's last bar wins with its own close/change pair", () => {
    const candles: ChartCandle[] = [
      { t: "2026-11-12", o: 3500, h: 3510, l: 3470, c: 3484, v: 1000 },
      { t: "2026-11-13", o: 3484, h: 3450, l: 3420, c: 3430, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: 3430,
      day_change_pct: -1.55,
      end_date: "2026-11-15",
      close_bar_date: "2026-11-13",
    };
    render(() => <PatternChartBody hit={hit} candles={candles} />);
    expect(screen.getByText("₹3430.00")).toBeInTheDocument();
    expect(screen.getByText("-1.55%")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("13 NOV");
    expect(resolveCloseSeries({ hit, candles })).toEqual({
      close: 3430,
      changePct: -1.55,
      barDate: "2026-11-13",
      source: "hit",
      isPartial: false,
    });
  });

  test("an older close_bar_date loses to the chart even with a stale close", () => {
    const candles: ChartCandle[] = [
      { t: "2026-11-12", o: 3500, h: 3510, l: 3470, c: 3484, v: 1000 },
      { t: "2026-11-13", o: 3484, h: 3450, l: 3420, c: 3430, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: 3382,
      day_change_pct: 2.48,
      end_date: "2026-11-15",
      close_bar_date: "2026-11-10",
    };
    render(() => <PatternChartBody hit={hit} candles={candles} />);
    expect(screen.getByText("₹3430.00")).toBeInTheDocument();
    expect(screen.getByText("-1.55%")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("13 NOV");
    expect(resolveCloseSeries({ hit, candles }).source).toBe("chart");
  });

  test("an undated hit (close_bar_date absent) cannot override the chart candles", () => {
    const candles: ChartCandle[] = [
      { t: "2026-11-12", o: 3500, h: 3510, l: 3470, c: 3484, v: 1000 },
      { t: "2026-11-13", o: 3484, h: 3450, l: 3420, c: 3430, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: 3382,
      day_change_pct: 2.48,
      end_date: "2026-11-13",
      close_bar_date: undefined,
    };
    render(() => <PatternChartBody hit={hit} candles={candles} />);
    expect(screen.getByText("₹3430.00")).toBeInTheDocument();
    expect(screen.getByText("-1.55%")).toBeInTheDocument();
    expect(resolveCloseSeries({ hit, candles }).source).toBe("chart");
  });

  test("a live quote renders a separate LTP line and never overwrites the dated close", () => {
    const candles: ChartCandle[] = [
      { t: "2026-11-12", o: 3500, h: 3510, l: 3470, c: 3484, v: 1000 },
      { t: "2026-11-13", o: 3484, h: 3450, l: 3420, c: 3430, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: 3430,
      day_change_pct: -1.55,
      close_bar_date: "2026-11-13",
    };
    render(() => (
      <PatternChartBody hit={hit} candles={candles} livePrice={2986} liveChange={-12.94} marketOpen />
    ));

    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("13 NOV");
    expect(screen.getByText("₹3430.00")).toBeInTheDocument();
    expect(screen.getByText("-1.55%")).toBeInTheDocument();

    // The live quote is an independent line, toned by its own sign.
    const ltp = screen.getByTestId("patterns-ltp-line");
    expect(ltp).toHaveTextContent("LTP");
    expect(ltp).toHaveTextContent("₹2986.00");
    expect(screen.getByTestId("patterns-ltp-change")).toHaveTextContent("-12.94%");
    expect(getPnLTextColor(-12.94)).toBe("error");
    expect(getPnLTextColor(2.5)).toBe("success");
  });

  test("null livePrice hides the LTP line and a failed quote still shows the close", () => {
    render(() => (
      <PatternChartBody hit={HIT} candles={CANDLES} livePrice={null} liveChange={null} />
    ));
    expect(screen.queryByTestId("patterns-ltp-line")).toBeNull();
    expect(screen.getByTestId("patterns-close-label")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-fullscreen-panel")).toBeInTheDocument();
  });

  test("livePrice with null liveChange renders a neutral dash (no success tone)", () => {
    const candles: ChartCandle[] = [
      { t: "2026-11-12", o: 3500, h: 3510, l: 3470, c: 3484, v: 1000 },
      { t: "2026-11-13", o: 3484, h: 3450, l: 3420, c: 3430, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: 3430,
      day_change_pct: -1.55,
      close_bar_date: "2026-11-13",
    };
    render(() => (
      <PatternChartBody hit={hit} candles={candles} livePrice={2986} liveChange={null} marketOpen />
    ));
    const ltp = screen.getByTestId("patterns-ltp-line");
    expect(ltp).toHaveTextContent("LTP");
    expect(ltp).toHaveTextContent("₹2986.00");
    const change = screen.getByTestId("patterns-ltp-change");
    expect(change).toHaveTextContent("—");
    expect(getPnLTextColor(0)).toBe("success");
    expect(change).not.toHaveClass("text-fin-positive");
    expect(change).not.toHaveClass("text-fin-negative");
  });

  test("a negative liveChange is toned red and does not disturb the dated close", () => {
    const candles: ChartCandle[] = [
      { t: "2026-11-12", o: 3500, h: 3510, l: 3470, c: 3484, v: 1000 },
      { t: "2026-11-13", o: 3484, h: 3450, l: 3420, c: 3430, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: 3430,
      day_change_pct: -1.55,
      close_bar_date: "2026-11-13",
    };
    render(() => (
      <PatternChartBody hit={hit} candles={candles} livePrice={2986} liveChange={-12.94} marketOpen />
    ));
    const change = screen.getByTestId("patterns-ltp-change");
    expect(change).toHaveTextContent("-12.94%");
    expect(getPnLTextColor(-12.94)).toBe("error");
    expect(screen.getByText("₹3430.00")).toBeInTheDocument();
    expect(screen.getByText("-1.55%")).toBeInTheDocument();
  });

  // V462: a closed session's last quote is the dated close itself. Rendering
  // it again as a second "Close $x -y%" line duplicated the big price row
  // (screenshot aapl-1d-1600). The dated close is now shown exactly once;
  // the LTP line only appears for a genuinely live (open-session) quote.
  test("a closed session shows the dated close once, with no duplicate Close quote line", () => {
    render(() => (
      <PatternChartBody hit={HIT} candles={CANDLES} livePrice={120} liveChange={2.5} marketOpen={false} />
    ));
    expect(screen.queryByTestId("patterns-ltp-line")).toBeNull();
    expect(screen.getByTestId("patterns-close-label")).toBeInTheDocument();
    expect(screen.getAllByText("₹120.00")).toHaveLength(1);
    expect(screen.getAllByText("+2.50%")).toHaveLength(1);
  });

  test("right rail shares one padding rhythm and aligns header, price, notes and pivots", () => {
    render(() => (
      <PatternChartBody hit={HIT} candles={CANDLES} livePrice={120} liveChange={2.5} marketOpen={false} />
    ));
    const identity = screen.getByTestId("patterns-panel-identity");
    expect(identity.className).toContain("items-center");
    expect(screen.getByText("IRCON").className).toContain("text-ui-label");
    const meta = screen.getByTestId("patterns-panel-meta");
    expect(meta.className).toContain("items-center");
    expect(meta.className).toContain("justify-between");
    expect(within(meta).getByTestId("patterns-panel-badges")).toBeInTheDocument();
    const priceRow = screen.getByTestId("patterns-close-price-row");
    expect(priceRow.className).toContain("items-baseline");
    expect(priceRow).toHaveTextContent("₹120.00");
    expect(priceRow).toHaveTextContent("+2.50%");
    const notes = screen.getByTestId("patterns-notes-text");
    expect(notes.className).toContain("[text-wrap:pretty]");
    expect(notes.className).toContain("leading-relaxed");
    expect(notes.className).toContain("[overflow-wrap:anywhere]");
    const count = screen.getByTestId("patterns-detail-pivots-count");
    expect(count.className).toContain("tabular-nums");
    expect(count.className).toContain("ml-auto");
  });

  test("emptyState renders when there is no hit", () => {
    render(() => <PatternChartBody hit={null} candles={[]} emptyState={<div data-testid="panel-empty">No pattern selected</div>} />);
    expect(screen.getByTestId("panel-empty")).toHaveTextContent("No pattern selected");
    expect(screen.queryByTestId("patterns-fullscreen-panel")).toBeNull();
  });

  test("chart draws only the latest hit (selectLastN end_date order), no history selector", () => {
    // Latest by selectLastN = max end_date (confidence tie-break), not the last
    // array element (id 23, oldest end_date) nor the highest confidence.
    const hits: PatternHitDTO[] = [
      { ...HIT, id: 21, end_date: "2026-09-20", pattern_id: "middle", symbol: "MID", confidence: 90 },
      { ...HIT, id: 22, end_date: "2026-09-26", pattern_id: "latest", symbol: "LATEST", confidence: 50 },
      { ...HIT, id: 24, end_date: "2026-09-26", pattern_id: "tie_loser", symbol: "TIE", confidence: 40 },
      { ...HIT, id: 23, end_date: "2026-09-10", pattern_id: "naive_last", symbol: "NAIVE", confidence: 99 },
    ];
    render(() => (
      <PatternChartBody
        hit={HIT}
        hits={hits}
        onSelectHit={vi.fn()}
        candles={CANDLES}
        feedLabel="Yahoo"
        delayLabel="~1 min (forming)"
      />
    ));
    expect(screen.queryByTestId("patterns-history-count")).toBeNull();
    expect(screen.getByTestId("patterns-feed-badge")).toHaveTextContent("Yahoo · ~1 min (forming)");
    const tv = screen.getByTestId("pattern-tv-stub");
    expect(tv).toHaveAttribute("data-history-count", "1");
    expect(tv).toHaveAttribute("data-history-ids", "22");
    // The side-panel history list is untouched: it still receives every hit.
    expect(screen.getByTestId("patterns-fullscreen-list-stub")).toHaveAttribute("data-count", "4");
  });

  test("an identical rebuild reuses the previous chart data object", () => {
    const [candles, setCandles] = createSignal(CANDLES);
    render(() => <PatternChartBody hit={HIT} candles={candles()} />);
    const chart = screen.getByTestId("pattern-tv-stub");
    const first = chart.getAttribute("data-data-id");
    expect(first).not.toBe("none");

    // A new array with identical content: the memo must hand the chart the
    // very same data object instead of rebuilding every layer downstream.
    setCandles(CANDLES.map((c) => ({ ...c })));
    expect(chart.getAttribute("data-data-id")).toBe(first);

    // A real content change still builds a new object.
    setCandles([...CANDLES, { t: "2026-09-27", o: 104, h: 107, l: 103, c: 106, v: 1300 }]);
    expect(chart.getAttribute("data-data-id")).not.toBe(first);
  });

  test("clicking the history list calls onSelectHit with the selected hit payload", () => {
    const hits: PatternHitDTO[] = [
      { ...HIT, id: 1, end_date: "2026-09-26", pattern_id: "a", symbol: "AAA" },
      { ...HIT, id: 2, end_date: "2026-09-25", pattern_id: "b", symbol: "BBB" },
    ];
    const onSelectHit = vi.fn();
    render(() => <PatternChartBody hit={HIT} hits={hits} onSelectHit={onSelectHit} candles={CANDLES} />);
    fireEvent.click(screen.getByTestId("patterns-fullscreen-list-stub"));
    expect(onSelectHit).toHaveBeenCalledTimes(1);
    expect(onSelectHit).toHaveBeenCalledWith(hits[0]);
    expect(onSelectHit).toHaveBeenCalledWith(expect.objectContaining({ symbol: "AAA" }));
  });

  test("the last returned candle (16 Nov) drives the close label and price", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-16T12:00:00Z"));
    const candles: ChartCandle[] = [
      { t: "2026-11-13", o: 3484, h: 3450, l: 3420, c: 3430, v: 900 },
      { t: "2026-11-16", o: 3430, h: 3490, l: 3420, c: 3478, v: 1100 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    render(() => <PatternChartBody hit={hit} candles={candles} />);
    const label = screen.getByTestId("patterns-close-label");
    expect(label).toHaveTextContent("CLOSE · 16 NOV");
    expect(label).not.toHaveTextContent("PREV CLOSE");
    expect(label).not.toHaveTextContent("13 NOV");
    expect(screen.getByText("₹3478.00")).toBeInTheDocument();
    expect(screen.getByText("+1.40%")).toBeInTheDocument();
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-candle-count", "2");
  });

  test("a null close_bar_date falls back to the last candle's IST session date, not its UTC date", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-18T06:00:00Z")); // 11:30 IST on 18 Nov
    const candles: ChartCandle[] = [
      { t: "2026-11-13T18:30:00+00:00", o: 3430, h: 3450, l: 3420, c: 3430, v: 900 },
      { t: "2026-11-16T18:30:00+00:00", o: 3430, h: 3490, l: 3420, c: 3478, v: 1100 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    render(() => <PatternChartBody hit={hit} candles={candles} />);
    // 18:30Z on 16 Nov is 00:00 IST on 17 Nov — the 17 Nov session.
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("17 NOV");
    expect(screen.getByTestId("patterns-close-label")).not.toHaveTextContent("16 NOV");
  });

  test("the chart fallback stores a session key, not the raw UTC candle timestamp", () => {
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    const series = resolveCloseSeries({
      hit,
      candles: [
        { t: "2026-11-16T18:30:00+00:00", o: 100, h: 101, l: 99, c: 100, v: 900 },
      ],
    });
    expect(series.source).toBe("chart");
    expect(series.barDate).toBe("2026-11-17");
    expect(series.barDate).not.toContain("T18:30");
  });

  test("an intraday bar keeps its own calendar day (no IST rollover off-by-one)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T12:00:00Z")); // 17:30 IST on 17 Nov
    const candles: ChartCandle[] = [
      { t: "2026-11-17T09:45:00+00:00", o: 100, h: 101, l: 99, c: 100, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    render(() => <PatternChartBody hit={hit} candles={candles} />);
    // 09:45Z = 15:15 IST on 17 Nov — still the 17th, not the 18th.
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("17 NOV");
    expect(screen.getByTestId("patterns-close-label")).not.toHaveTextContent("18 NOV");
  });

  test("a partial last candle shows a (live) marker; a completed bar does not", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-16T12:00:00Z"));
    const base: ChartCandle[] = [
      { t: "2026-11-13", o: 3484, h: 3450, l: 3420, c: 3430, v: 900 },
      { t: "2026-11-16", o: 3430, h: 3490, l: 3420, c: 3478, v: 1100 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    const partial: ChartCandle[] = [
      base[0]!,
      { ...base[1]!, is_partial: true },
    ];

    const view = render(() => <PatternChartBody hit={hit} candles={partial} />);
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("CLOSE · 16 NOV");
    expect(screen.getByTestId("patterns-close-partial")).toHaveTextContent("(live)");
    // The marker never disturbs the price / percent pair.
    expect(screen.getByText("₹3478.00")).toBeInTheDocument();
    expect(screen.getByText("+1.40%")).toBeInTheDocument();

    view.unmount();
    render(() => <PatternChartBody hit={hit} candles={base} />);
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("CLOSE · 16 NOV");
    expect(screen.queryByTestId("patterns-close-partial")).toBeNull();
  });

  test("market=usa keys an ET-offset candle to its New York session date, not IST", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-16T20:00:00Z")); // 15:00 ET / 01:30 IST next day
    const candles: ChartCandle[] = [
      { t: "2026-11-16T14:49:00-05:00", o: 100, h: 101, l: 99, c: 100, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };

    const us = render(() => <PatternChartBody hit={hit} candles={candles} market="usa" />);
    // 14:49 ET = 19:49Z = 01:19 IST on the 17th; the US session is the 16th.
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("CLOSE · 16 NOV");
    expect(screen.getByTestId("patterns-close-label")).not.toHaveTextContent("17 NOV");
    us.unmount();

    render(() => <PatternChartBody hit={hit} candles={candles} />);
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("CLOSE · 17 NOV");
  });

  test("market=usa keeps the ET calendar date across the DST boundary", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-09T20:00:00Z"));
    // 23:30 EDT on 8 Mar -> 03:30Z on 9 Mar (IST already the 9th).
    const candles: ChartCandle[] = [
      { t: "2026-03-08T23:30:00-04:00", o: 100, h: 101, l: 99, c: 100, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    const us = render(() => <PatternChartBody hit={hit} candles={candles} market="usa" />);
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("08 MAR");
    us.unmount();

    render(() => <PatternChartBody hit={hit} candles={candles} />);
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("09 MAR");
  });

  test("an explicit timeZone overrides market", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-16T20:00:00Z"));
    const candles: ChartCandle[] = [
      { t: "2026-11-16T14:49:00-05:00", o: 100, h: 101, l: 99, c: 100, v: 900 },
    ];
    const hit: PatternHitDTO = {
      ...HIT,
      last_close: null,
      day_change_pct: null,
      close_bar_date: null,
    };
    render(() => (
      <PatternChartBody hit={hit} candles={candles} market="usa" timeZone="Asia/Kolkata" />
    ));
    expect(screen.getByTestId("patterns-close-label")).toHaveTextContent("17 NOV");
  });

  test("feed/delay labels render a source badge only when supplied", () => {
    const plain = render(() => <PatternChartBody hit={null} candles={[]} />);
    expect(screen.queryByTestId("patterns-feed-badge")).toBeNull();
    plain.unmount();

    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        market="usa"
        feedLabel="Yahoo"
        delayLabel="~1 min (forming)"
      />
    ));
    expect(screen.getByTestId("patterns-feed-badge")).toHaveTextContent(
      "Yahoo · ~1 min (forming)",
    );
  });

  test("source chip: Upstox with 120s latency reads 2m delayed", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        market="usa"
        source="upstox"
        latencySeconds={120}
      />
    ));
    expect(screen.getByTestId("patterns-feed-badge")).toHaveTextContent("Upstox · 2m delayed");
  });

  test("source chip: Yahoo without a latency reads delayed, never live", () => {
    render(() => (
      <PatternChartBody hit={null} candles={[]} market="usa" source="yahoo" />
    ));
    expect(screen.getByTestId("patterns-feed-badge")).toHaveTextContent("Yahoo · delayed");
  });

  test("source chip: 0s latency reads live", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        market="usa"
        source="upstox"
        latencySeconds={0}
      />
    ));
    expect(screen.getByTestId("patterns-feed-badge")).toHaveTextContent("Upstox · live");
  });

  test("source chip: 30s latency reads delayed, never live", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        market="usa"
        source="upstox"
        latencySeconds={30}
      />
    ));
    const chip = screen.getByTestId("patterns-feed-badge");
    expect(chip).toHaveTextContent("Upstox · 30s delayed");
    expect(chip).not.toHaveTextContent("live");
  });

  test("source chip: latency above the 1s tolerance can never read live", () => {
    const plain = render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        market="usa"
        source="upstox"
        latencySeconds={31}
      />
    ));
    const chip = screen.getByTestId("patterns-feed-badge");
    expect(chip).toHaveTextContent("Upstox · 31s delayed");
    expect(chip).not.toHaveTextContent("live");
    plain.unmount();

    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        market="usa"
        source="yahoo"
        latencySeconds={90}
      />
    ));
    expect(screen.getByTestId("patterns-feed-badge")).toHaveTextContent("Yahoo · 2m delayed");
  });

  test("source chip: structured source replaces the loose feed/delay labels", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        market="usa"
        source="upstox"
        latencySeconds={0}
        feedLabel="Yahoo"
        delayLabel="~15 min"
      />
    ));
    const chip = screen.getByTestId("patterns-feed-badge");
    expect(chip).toHaveTextContent("Upstox · live");
    expect(chip).not.toHaveTextContent("Yahoo");
    expect(chip).not.toHaveTextContent("~15 min");
  });

  test("sourceChipLabel: absent source renders nothing; malformed latency stays delayed", () => {
    expect(sourceChipLabel(undefined, 5)).toBeNull();
    expect(sourceChipLabel("", 5)).toBeNull();
    expect(sourceChipLabel("upstox", undefined)).toBe("Upstox · delayed");
    expect(sourceChipLabel("upstox", Number.NaN)).toBe("Upstox · delayed");
    expect(sourceChipLabel("upstox", -1)).toBe("Upstox · delayed");
    expect(sourceChipLabel("upstox", 0)).toBe("Upstox · live");
    expect(sourceChipLabel("upstox", 1)).toBe("Upstox · live");
    expect(sourceChipLabel("upstox", 2)).toBe("Upstox · 2s delayed");
  });

  test("market=usa: close and LTP render in USD with no rupee symbol", () => {
    render(() => (
      <PatternChartBody
        hit={US_HIT}
        candles={CANDLES}
        market="usa"
        livePrice={354.1}
        liveChange={0.53}
        marketOpen
      />
    ));
    const panel = screen.getByTestId("patterns-fullscreen-panel");
    expect(within(panel).getByText("$352.25")).toBeInTheDocument();
    expect(within(panel).getByText("$354.10")).toBeInTheDocument();
    expect(panel.textContent).not.toContain("₹");
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-market", "usa");
  });

  test("market=usa: chart body pivot prices render in $ with no ₹", () => {
    const usWithPivots: PatternHitDTO = {
      ...US_HIT,
      pivots: [
        { t: "2026-05-04", price: 1234.5, kind: "high" },
        { t: "2026-05-20", price: 1180, kind: "low" },
      ],
    };
    render(() => <PatternChartBody hit={usWithPivots} candles={CANDLES} market="usa" />);
    const pivots = screen.getByTestId("patterns-detail-pivots");
    expect(within(pivots).getByTestId("patterns-detail-pivot-0")).toHaveTextContent("$1,234.50");
    expect(within(pivots).getByTestId("patterns-detail-pivot-1")).toHaveTextContent("$1,180.00");
    expect(pivots.textContent).not.toContain("₹");
  });

  test("market=india keeps the ₹ price labels on close and LTP", () => {
    render(() => (
      <PatternChartBody
        hit={US_HIT}
        candles={CANDLES}
        market="india"
        livePrice={354.1}
        liveChange={0.53}
        marketOpen
      />
    ));
    const panel = screen.getByTestId("patterns-fullscreen-panel");
    expect(within(panel).getByText("₹352.25")).toBeInTheDocument();
    expect(within(panel).getByText("₹354.10")).toBeInTheDocument();
    expect(panel.textContent).not.toContain("$");
  });

  test("renders the 28px indicator strip and forwards timeframe/indicators/zones to the chart", () => {
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="5m"
        indicators={{ ...INDICATORS, timeframe: "5m" }}
        srZones={ZONES}
      />
    ));
    const strip = screen.getByTestId("patterns-chart-indicator-strip");
    expect(strip).toHaveStyle({ height: "28px" });
    expect(screen.getByTestId("patterns-chart-indicators-trigger")).toBeInTheDocument();

    const chart = screen.getByTestId("pattern-tv-stub");
    expect(chart).toHaveAttribute("data-timeframe", "5m");
    expect(chart).toHaveAttribute("data-data-candles", "2");
    // Optional studies start hidden; SMA20 is a default-on row but the chart
    // opens with it off, so only the pattern geometry is drawn.
    expect(chart).toHaveAttribute(
      "data-hidden",
      "BB,Crosses,IM,OI,Pivots,Resistance,S/R,SMA20,SMA200,SMA50,Support,VWAP",
    );

    fireEvent.click(screen.getByTestId("patterns-chart-indicators-trigger"));
    expect(screen.getByTestId("chart-indicator-vwap")).toBeEnabled();
    expect(screen.getByTestId("chart-indicator-zones-count")).toHaveTextContent("1 zone");
  });

  test("raw zones that cannot be drawn show 'No zones' without a count badge", () => {
    setChartIndicator("srZones", true);
    // SMA20 is off by default; enable it so the count proves the stale zones
    // and the book's PDH/PDL session levels are not counted.
    setChartIndicator("sma20", true);
    const stale: SRZone[] = Array.from({ length: 4 }, (_, index) => ({
      kind: "support",
      top: 110 + index,
      bottom: 100 + index,
      start_date: "2020-01-01",
      end_date: "2020-01-31",
      touches: 1,
      score: 0.5,
    }));
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        srZones={stale}
        levelBook={levelBookWith([PDH_LEVEL, PDL_LEVEL])}
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-chart-indicators-trigger"));

    expect(screen.getByTestId("chart-indicator-srZones-reason")).toHaveTextContent("No zones");
    expect(screen.queryByTestId("chart-indicator-zones-count")).toBeNull();
    // Only SMA20 is active: the book's PDH/PDL session levels are not drawn.
    expect(screen.getByTestId("patterns-chart-indicators-count")).toHaveTextContent("1");
  });

  test("indicator prefs persist across pattern navigation while the pattern legend hidden set resets", () => {    const illustrated: PatternHitDTO = {
      ...HIT,
      trendlines: [
        [
          { t: "2026-09-25", price: 103 },
          { t: "2026-09-26", price: 106 },
        ],
        [
          { t: "2026-09-25", price: 99 },
          { t: "2026-09-26", price: 101 },
        ],
      ],
    };
    const [hit, setHit] = createSignal<PatternHitDTO>(illustrated);
    render(() => (
      <PatternChartBody
        hit={hit()}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        srZones={ZONES}
      />
    ));

    // Hide one pattern series through the legend.
    const boundary = screen.getByTestId("patterns-chart-legend-item-Falling Wedge");
    expect(boundary).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(boundary);
    expect(screen.getByTestId("patterns-chart-legend-item-Falling Wedge")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // Turn on SMA50 from the session menu.
    fireEvent.click(screen.getByTestId("patterns-chart-indicators-trigger"));
    fireEvent.click(screen.getByTestId("chart-indicator-sma50"));
    expect(chartIndicatorPrefs().sma50).toBe(true);

    // A different hit resets the pattern legend visibility…
    setHit({
      ...illustrated,
      id: 8,
      pattern_id: "ascending_triangle",
      start_date: "2026-05-01",
    });
    expect(screen.getByTestId("patterns-chart-legend-item-Falling Wedge")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // …but the indicator preference is still on and drawn.
    expect(chartIndicatorPrefs().sma50).toBe(true);
    expect(screen.getByTestId("chart-indicator-sma50")).toBeChecked();
    expect(screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden")).not.toContain(
      "SMA50",
    );
  });

  test("the pattern legend hidden set resets when the timeframe changes", () => {
    const illustrated: PatternHitDTO = {
      ...HIT,
      trendlines: [
        [
          { t: "2026-09-25", price: 103 },
          { t: "2026-09-26", price: 106 },
        ],
        [
          { t: "2026-09-25", price: 99 },
          { t: "2026-09-26", price: 101 },
        ],
      ],
    };
    const [timeframe, setTimeframe] = createSignal("1D");
    render(() => (
      <PatternChartBody
        hit={illustrated}
        candles={CANDLES}
        timeframe={timeframe()}
        indicators={INDICATORS}
        srZones={ZONES}
      />
    ));

    const boundary = screen.getByTestId("patterns-chart-legend-item-Falling Wedge");
    expect(boundary).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(boundary);
    expect(screen.getByTestId("patterns-chart-legend-item-Falling Wedge")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    setTimeframe("5m");
    expect(screen.getByTestId("patterns-chart-legend-item-Falling Wedge")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-timeframe", "5m");
  });

  test("Crosses legend appears only while the indicator pref is enabled", () => {
    const noPivots: PatternHitDTO = { ...HIT, pivots: [] };
    const crossIndicators: ChartIndicators = {
      ...INDICATORS,
      crosses: [{ t: "2026-09-26", kind: "golden" }],
    };
    render(() => (
      <PatternChartBody
        hit={noPivots}
        candles={CANDLES}
        timeframe="1D"
        indicators={crossIndicators}
      />
    ));

    // Default pref is off: no legend entry and the marker stays hidden.
    expect(screen.queryByTestId("patterns-chart-legend-item-Crosses")).toBeNull();
    expect(screen.queryByTestId("patterns-chart-legend-item-Pivots")).toBeNull();
    expect(screen.queryByTestId("patterns-chart-legend-item-Key points")).toBeNull();
    expect(screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden")).toContain(
      "Crosses",
    );

    // Enabling from the menu adds the entry and draws the markers.
    fireEvent.click(screen.getByTestId("patterns-chart-indicators-trigger"));
    fireEvent.click(screen.getByTestId("chart-indicator-crosses"));
    expect(chartIndicatorPrefs().crosses).toBe(true);
    const crosses = screen.getByTestId("patterns-chart-legend-item-Crosses");
    expect(crosses).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden")).not.toContain(
      "Crosses",
    );

    // Toggling the legend off removes both the entry and the markers.
    fireEvent.click(crosses);
    expect(chartIndicatorPrefs().crosses).toBe(false);
    expect(screen.queryByTestId("patterns-chart-legend-item-Crosses")).toBeNull();
    expect(screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden")).toContain(
      "Crosses",
    );
  });

  test("markerLegendEntries gates Crosses but keeps pivots/key points", () => {
    const marker = (
      group: TVMarker["group"],
      legendName?: string,
    ): TVMarker => ({
      time: 1,
      position: "inBar",
      shape: "circle",
      color: "#fff",
      text: "",
      group,
      legendName,
    });

    expect(markerLegendEntries([marker("crosses", "Crosses")])).toEqual([]);
    expect(
      markerLegendEntries([marker("crosses", "Crosses")], { crossesEnabled: true }),
    ).toEqual([{ name: "Crosses", color: expect.any(String) }]);
    expect(markerLegendEntries([marker("pivots"), marker("keypoints")])).toEqual([
      { name: "Pivots", color: expect.any(String) },
      { name: "Key points", color: expect.any(String) },
    ]);
    expect(
      markerLegendEntries([marker("pivots"), marker("crosses", "Crosses")], {
        crossesEnabled: false,
      }),
    ).toEqual([{ name: "Pivots", color: expect.any(String) }]);
    expect(
      markerLegendEntries([marker("pivots"), marker("crosses", "Crosses")], {
        crossesEnabled: true,
      }),
    ).toEqual([
      { name: "Pivots", color: expect.any(String) },
      { name: "Crosses", color: expect.any(String) },
    ]);
  });

  test("VWAP visibility follows the timeframe gate even when the pref is on", () => {
    const [timeframe, setTimeframe] = createSignal<string | null>("5m");
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe={timeframe()}
        indicators={{ ...INDICATORS, timeframe: "5m" }}
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-chart-indicators-trigger"));
    fireEvent.click(screen.getByTestId("chart-indicator-vwap"));
    expect(chartIndicatorPrefs().vwap).toBe(true);
    expect(screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden")).not.toContain(
      "VWAP",
    );

    setTimeframe("1D");
    expect(screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden")).toContain("VWAP");
    expect(screen.getByTestId("chart-indicator-vwap")).toBeDisabled();
    expect(screen.getByTestId("chart-indicator-vwap-reason")).toHaveTextContent("Intraday only");
  });

  test("default state draws no active-indicator chips: SMA20 starts hidden", () => {
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        levelBook={levelBookWith([PDH_LEVEL, PDL_LEVEL])}
      />
    ));
    // Every optional study is off on open; the menu still offers SMA20.
    expect(screen.queryByTestId("chart-active-indicators")).toBeNull();
    expect(screen.getByTestId("patterns-chart-indicators-count")).toHaveTextContent("0");
  });

  test("a PDH-only LevelBook does not make pdh drawable (session levels are not drawn)", () => {
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        levelBook={levelBookWith([PDH_LEVEL])}
      />
    ));
    // No optional study is drawn on open, so there is no chip row.
    expect(screen.queryByTestId("chart-active-indicators")).toBeNull();
    expect(screen.getByTestId("patterns-chart-indicators-count")).toHaveTextContent("0");

    fireEvent.click(screen.getByTestId("patterns-chart-indicators-trigger"));
    expect(screen.queryByTestId("chart-indicator-pdh")).toBeNull();
    expect(screen.queryByTestId("chart-indicator-pdl")).toBeNull();
  });

  test("evidence.role PDL fallback does not make pdl drawable (session levels are not drawn)", () => {
    const legacyPdl: LevelBookLevel = {
      id: "pdl-legacy", symbol: "IRCON", timeframe: "1D", as_of: "2026-09-26",
      kind: "support", source: "session", geometry: "horizontal",
      price: 88, evidence: { role: "PDL" },
    };
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        levelBook={levelBookWith([legacyPdl])}
      />
    ));
    expect(screen.queryByTestId("chart-active-indicators")).toBeNull();
  });

  test("a week52 level labelled PDH does not make pdh drawable (titles never consulted)", () => {
    const week52Mislabel: LevelBookLevel = {
      id: "w52h", symbol: "IRCON", timeframe: "1D", as_of: "2026-09-26",
      kind: "resistance", source: "week52", geometry: "horizontal",
      price: 118, role: "52w_high", label: "PDH", evidence: { role: "52w_high" },
    };
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        levelBook={levelBookWith([week52Mislabel])}
      />
    ));
    expect(screen.queryByTestId("chart-active-indicators")).toBeNull();
  });

  test("a session PDL labelled PDH does not make pdl drawable", () => {
    const mislabelledPdl: LevelBookLevel = {
      ...PDL_LEVEL,
      id: "pdl-mislabel",
      label: "PDH",
    };
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        levelBook={levelBookWith([mislabelledPdl])}
      />
    ));
    expect(screen.queryByTestId("chart-active-indicators")).toBeNull();
  });

  test("a PDH labelled 'Prev High' is not drawn, so no TV title is hidden for it", () => {
    const customPdh: LevelBookLevel = { ...PDH_LEVEL, id: "pdh-custom", label: "Prev High" };
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        levelBook={levelBookWith([customPdh])}
      />
    ));
    const hiddenNames = (screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden") ?? "")
      .split(",")
      .filter(Boolean);
    expect(hiddenNames).not.toContain("Prev High");
    expect(hiddenNames).not.toContain("PDH");
  });

  test("a PDL labelled 'PDH' is not drawn, so no TV title is hidden for it", () => {
    const mislabelledPdl: LevelBookLevel = { ...PDL_LEVEL, id: "pdl-mislabel", label: "PDH" };
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        levelBook={levelBookWith([mislabelledPdl])}
      />
    ));
    const hiddenNames = (screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden") ?? "")
      .split(",")
      .filter(Boolean);
    expect(hiddenNames).not.toContain("PDH");
    expect(hiddenNames).not.toContain("PDL");
  });

  test("canonical PDH/PDL levels are not drawn, so no TV title is hidden for them", () => {
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        levelBook={levelBookWith([PDH_LEVEL, PDL_LEVEL])}
      />
    ));
    const hiddenNames = (screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden") ?? "")
      .split(",")
      .filter(Boolean);
    expect(hiddenNames).not.toContain("PDH");
    expect(hiddenNames).not.toContain("PDL");
  });

  test("collision: a canonical PDH and a PDL both titled 'PDH' are both not drawn", () => {
    const mislabelledPdl: LevelBookLevel = { ...PDL_LEVEL, id: "pdl-mislabel", label: "PDH" };
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        levelBook={levelBookWith([PDH_LEVEL, mislabelledPdl])}
      />
    ));
    const hiddenNames = (screen.getByTestId("pattern-tv-stub").getAttribute("data-hidden") ?? "")
      .split(",")
      .filter(Boolean);
    expect(hiddenNames).not.toContain("PDH");
  });

  test("no LevelBook: no active-indicator chip row on open", () => {
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
      />
    ));
    expect(screen.queryByTestId("chart-active-indicators")).toBeNull();
  });

  test("all-on chips label every non-Crosses active row including S/R", () => {
    for (const id of [
      "sma20",
      "sma50",
      "sma200",
      "vwap",
      "bb",
      "crosses",
      "srZones",
    ] as const) {
      setChartIndicator(id, true);
    }
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={LONG_CANDLES}
        timeframe="1D"
        indicators={longIndicators()}
        srZones={LONG_ZONES}
        levelBook={levelBookWith([
          PDH_LEVEL,
          PDL_LEVEL,
          // A loaded LevelBook suppresses the srZones fallback, so the drawn
          // band must ride in the book itself for the S/R chip to stay active.
          {
            id: "zone1", symbol: "IRCON", timeframe: "1D", as_of: "2026-09-26",
            kind: "support", source: "price_action", geometry: "zone",
            top: 101, bottom: 99,
            start_as_of: LONG_CANDLES[0]!.t,
            end_as_of: LONG_CANDLES[LONG_CANDLES.length - 1]!.t,
            strength: 0.8, touches: 3, evidence: {},
          },
        ])}
      />
    ));
    const row = screen.getByTestId("chart-active-indicators");
    // VWAP is disabled on 1D. Total 6 active (PDH/PDL session levels in the book are not drawn).
    expect(row).toHaveAttribute("data-active-count", "6");
    const ids = [...row.querySelectorAll("[data-indicator]")].map((chip) =>
      chip.getAttribute("data-indicator"),
    );
    // Non-Crosses chips: SMA20, SMA50, SMA200, BB, S/R = 5
    expect(ids).toEqual(["sma20", "sma50", "sma200", "bb", "srZones"]);
    expect(row).toHaveTextContent("SMA20");
    expect(row).toHaveTextContent("SMA50");
    expect(row).toHaveTextContent("SMA200");
    expect(row).toHaveTextContent("BB");
    expect(row).toHaveTextContent("S/R");
    expect(row).not.toHaveTextContent("PDH");
    expect(row).not.toHaveTextContent("PDL");
    expect(row).not.toHaveTextContent("Crosses");
    expect(row).not.toHaveTextContent("VWAP");
  });

  test("all-off hides the active-indicator chip row", () => {
    for (const id of [
      "sma20",
      "sma50",
      "sma200",
      "vwap",
      "bb",
      "crosses",
      "srZones",
    ] as const) {
      setChartIndicator(id, false);
    }
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={LONG_CANDLES}
        timeframe="1D"
        indicators={INDICATORS}
        srZones={ZONES}
      />
    ));
    expect(screen.queryByTestId("chart-active-indicators")).toBeNull();
  });

  test("compact chips prioritize SMA20, BB and S/R", () => {
    expect(
      prioritizeCompactChips([
        { id: "sma50" },
        { id: "srZones" },
        { id: "bb" },
        { id: "sma20" },
      ]).map((spec) => spec.id),
    ).toEqual(["sma20", "bb", "srZones", "sma50"]);
  });

  test("chip window handles 0 / 1 / 3 / overflow in compact mode", () => {
    expect(activeIndicatorChipWindow([], true)).toEqual({ visible: [], overflow: 0 });
    expect(activeIndicatorChipWindow(["a"], true)).toEqual({ visible: ["a"], overflow: 0 });
    expect(activeIndicatorChipWindow(["a", "b", "c"], true)).toEqual({
      visible: ["a", "b", "c"],
      overflow: 0,
    });
    expect(activeIndicatorChipWindow(["a", "b", "c", "d", "e"], true)).toEqual({
      visible: ["a", "b", "c"],
      overflow: 2,
    });
    expect(activeIndicatorChipWindow(["a", "b", "c", "d", "e", "f"], true)).toEqual({
      visible: ["a", "b", "c"],
      overflow: 3,
    });
    expect(activeIndicatorChipWindow(["a", "b", "c", "d", "e", "f"], false)).toEqual({
      visible: ["a", "b", "c", "d", "e", "f"],
      overflow: 0,
    });
  });

  const SUMMARY_ZONES: SRZone[] = [
    {
      kind: "support",
      top: 101,
      bottom: 99,
      start_date: "2026-09-01",
      end_date: "2026-09-26",
      touches: 3,
      score: 0.9,
    },
    {
      kind: "resistance",
      top: 112,
      bottom: 110,
      start_date: "2026-09-01",
      end_date: "2026-09-26",
      touches: 2,
      score: 0.8,
    },
    {
      // Aligned sr band: backend zones pass through unchanged (no frontend
      // re-ranking drops it when sided zones exist), so it is drawn + summarized.
      kind: "sr",
      top: 999,
      bottom: 998,
      start_date: "2026-09-01",
      end_date: "2026-09-26",
      touches: 1,
      score: 0.7,
    },
    {
      kind: "support",
      top: 777,
      bottom: 776,
      start_date: "2020-01-01",
      end_date: "2020-01-31",
      touches: 9,
      score: 1,
    },
  ];

  test("S/R summary describes the built, drawn bands rather than the raw payload", () => {
    setChartIndicator("srZones", true);
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        srZones={SUMMARY_ZONES}
      />
    ));

    const summary = screen.getByTestId("sr-zone-summary");
    expect(summary).toHaveClass("sr-only");
    const items = within(summary).getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual([
      "Support: ₹99.00 to ₹101.00, 3 touches",
      "Resistance: ₹110.00 to ₹112.00, 2 touches",
      "S/R: ₹998.00 to ₹999.00, 1 touch",
    ]);
    // Only the unaligned stale band (2020 dates, outside the candle window) is absent.
    expect(summary.textContent).not.toContain("777.00");
  });

  test("hidden zones are absent from the summary and reappear with the pref", () => {
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        srZones={SUMMARY_ZONES}
      />
    ));
    expect(screen.queryByTestId("sr-zone-summary")).toBeNull();

    fireEvent.click(screen.getByTestId("patterns-chart-indicators-trigger"));
    fireEvent.click(screen.getByTestId("chart-indicator-srZones"));
    expect(screen.getByTestId("sr-zone-summary")).toHaveTextContent(
      "Support: ₹99.00 to ₹101.00, 3 touches",
    );

    fireEvent.click(screen.getByTestId("chart-indicator-srZones"));
    expect(screen.queryByTestId("sr-zone-summary")).toBeNull();
  });

  test("summary stays out of layout: sr-only node inside the unchanged chart container", () => {
    setChartIndicator("srZones", true);
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        timeframe="1D"
        srZones={SUMMARY_ZONES}
      />
    ));

    const container = screen.getByTestId("patterns-chart-indicator-strip").parentElement;
    expect(container).toHaveClass("h-[60vh]");
    expect(container).toHaveClass("min-h-[360px]");
    expect(container).toHaveClass("overflow-hidden");
    expect(screen.getByTestId("patterns-chart-indicator-strip")).toHaveStyle({ height: "28px" });
    const summary = screen.getByTestId("sr-zone-summary");
    expect(summary).toBe(container!.querySelector(".sr-only"));
    expect(summary.className).toBe("sr-only");
    expect(summary.getAttribute("style")).toBeNull();
    expect(screen.queryByText("Levels")).toBeNull();
  });

  test("docked loading with empty candles shows exactly one skeleton region (chart) and a silent identity slot", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        loading
        indicators={null}
        docked
        fill
        symbol="IRCON"
        timeframe="1D"
      />
    ));
    const chartSkeleton = screen.getByTestId("dock-chart-skeleton");
    expect(chartSkeleton).toBeInTheDocument();
    expect(chartSkeleton.className).toContain("absolute");
    expect(chartSkeleton.className).toContain("inset-0");
    // The chart skeleton is the sole loading affordance: no chip skeleton,
    // no bare legend Skeleton stub (width 45%), no identity loader/text.
    expect(screen.queryByTestId("dock-indicators-skeleton")).toBeNull();
    expect(
      screen.getByTestId("patterns-chart-legend-block").querySelectorAll('div[style*="45%"]'),
    ).toHaveLength(0);
    expect(screen.queryByText("Loading chart…")).toBeNull();

    const identity = screen.getByTestId("dock-panel-identity");
    // Same 32% basis as the loaded docked panel column, so the swap is rect-identical.
    expect(identity.className).toContain("flex-[0_1_32%]");
    expect(within(identity).getByText("IRCON")).toBeInTheDocument();
    expect(within(identity).getByText("1D")).toBeInTheDocument();
    expect(within(identity).queryByTestId("dock-panel-identity-status")).toBeNull();
    expect(identity.querySelector('[aria-label="loading"]')).toBeNull();
    expect(screen.queryByTestId("dock-panel-skeleton")).toBeNull();
    expect(screen.queryByText("No chart data")).toBeNull();
  });

  test("ready data removes every dock skeleton slot", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={CANDLES}
        loading={false}
        indicators={INDICATORS}
        docked
        fill
      />
    ));
    expect(screen.queryByTestId("dock-chart-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-indicators-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-panel-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-panel-identity")).toBeNull();
  });

  test("loaded-empty indicators (null after load) collapse skeletons, no permanent bars", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={CANDLES}
        loading={false}
        indicators={null}
        docked
        fill
      />
    ));
    expect(screen.queryByTestId("dock-chart-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-indicators-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-panel-skeleton")).toBeNull();
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-candle-count", "2");
  });

  test("refresh with painted candles keeps the chart and shows no skeleton", () => {
    render(() => (
      <PatternChartBody
        hit={HIT}
        candles={CANDLES}
        loading
        indicators={INDICATORS}
        docked
        fill
      />
    ));
    expect(screen.queryByTestId("dock-chart-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-indicators-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-panel-skeleton")).toBeNull();
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-candle-count", "2");
  });

  test("patterns pending after candles paint shows zero skeleton/loader affordances in the reserved identity slot", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={CANDLES}
        loading
        patternsLoading
        indicators={null}
        docked
        fill
        symbol="IRCON"
        timeframe="1D"
      />
    ));
    expect(screen.queryByTestId("dock-chart-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-indicators-skeleton")).toBeNull();
    expect(
      screen.getByTestId("patterns-chart-legend-block").querySelectorAll('div[style*="45%"]'),
    ).toHaveLength(0);
    expect(screen.queryByText("Loading chart…")).toBeNull();
    const identity = screen.getByTestId("dock-panel-identity");
    // Same 32% basis as the loaded docked panel column, so the swap is rect-identical.
    expect(identity.className).toContain("flex-[0_1_32%]");
    expect(within(identity).getByText("IRCON")).toBeInTheDocument();
    expect(within(identity).getByText("1D")).toBeInTheDocument();
    // Silent placeholder: the reserved slot carries no loader or status text.
    expect(within(identity).queryByTestId("dock-panel-identity-status")).toBeNull();
    expect(identity.querySelector('[aria-label="loading"]')).toBeNull();
    expect(screen.queryByTestId("dock-panel-skeleton")).toBeNull();
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-candle-count", "2");
  });

  test("patterns finished with no hit collapses the panel skeleton once", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={CANDLES}
        loading={false}
        patternsLoading={false}
        indicators={INDICATORS}
        docked
        fill
      />
    ));
    expect(screen.queryByTestId("dock-panel-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-panel-identity")).toBeNull();
    expect(screen.queryByTestId("patterns-chart-panel-column")).toBeNull();
  });

  test("modal (non-fill) loading shows chart skeleton but reserves no panel column", () => {
    render(() => (
      <PatternChartBody
        hit={null}
        candles={[]}
        loading
        indicators={null}
        symbol="IRCON"
        timeframe="1D"
      />
    ));
    expect(screen.getByTestId("dock-chart-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("dock-indicators-skeleton")).toBeNull();
    expect(
      screen.getByTestId("patterns-chart-legend-block").querySelectorAll('div[style*="45%"]'),
    ).toHaveLength(0);
    expect(screen.queryByTestId("dock-panel-skeleton")).toBeNull();
    expect(screen.queryByTestId("dock-panel-identity")).toBeNull();
  });
});

describe("stable identity helpers", () => {
  test("stableSet keeps the previous set when the values are unchanged", () => {
    const previous = new Set(["a", "b"]);
    expect(stableSet(previous, new Set(["b", "a"]))).toBe(previous);
    expect(stableSet(previous, new Set(["a"]))).not.toBe(previous);
    expect(stableSet(null, new Set(["a"]))).toEqual(new Set(["a"]));
  });

  test("newestHit matches the one-slot selectLastN order", () => {
    const hits = [
      { id: 3, end_date: "2026-09-20", confidence: 90 },
      { id: 1, end_date: "2026-09-26", confidence: 50 },
      { id: 2, end_date: "2026-09-26", confidence: 40 },
    ];
    expect(newestHit(hits)?.id).toBe(1);
    expect(newestHit([])).toBeNull();
    // Full tie keeps the first occurrence, like the stable sort.
    expect(
      newestHit([
        { id: 7, end_date: "2026-09-26", confidence: 50 },
        { id: 8, end_date: "2026-09-26", confidence: 50 },
      ])?.id,
    ).toBe(7);
  });
});
