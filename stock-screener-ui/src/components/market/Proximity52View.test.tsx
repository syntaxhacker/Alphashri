// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { VIZ_CATEGORICAL, VIZ_MUTED, VIZ_UP, WARNING } from "@/ui/palette";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import {
  PROXIMITY52_LOGO_LIMIT,
  PROXIMITY52_LOGO_SIZE_LARGE,
  PROXIMITY52_LOGO_SIZE_MIN,
  PROXIMITY52_LOGO_SIZE_SMALL,
  PROXIMITY52_PATH_LIMIT,
  PROXIMITY52_PATH_LOOKBACK_BARS,
  Proximity52View,
  applyProximity52PathBasis,
  buildProximity52Option,
  buildProximity52PathEntry,
  buildProximity52Points,
  proximity52Band,
  proximity52BandColor,
  proximity52CapOf,
  proximity52GapAt,
  proximity52GapBelow,
  proximity52GhostAlpha,
  proximity52InitialXWindow,
  proximity52PointSize,
  proximity52SizePeak,
  proximity52TrailingHighBefore,
  proximity52X,
  selectProximity52PathPoints,
  withoutProximity52InitialXWindow,
} from "./Proximity52View";

const chartApi = vi.hoisted(() => ({ fetchSymbolChart: vi.fn() }));
vi.mock("@/api/chartPatterns", () => ({ fetchSymbolChart: chartApi.fetchSymbolChart }));

const captured = vi.hoisted(() => ({
  option: null as any,
  clickHandler: null as ((params: any) => void) | null,
  actions: [] as any[],
}));
vi.mock("@/utils/loadEcharts", () => {
  const load = async () => ({
    init: () => ({
      setOption: (option: any) => {
        captured.option = option;
      },
      dispatchAction: (action: any) => {
        captured.actions.push(action);
      },
      on: (event: string, handler: (params: any) => void) => {
        if (event === "click") captured.clickHandler = handler;
      },
      off: () => {},
      resize: () => {},
      dispose: () => {},
    }),
  });
  return { loadEcharts: load, loadEchartsMini: load };
});

function row(symbol: string, overrides: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: `${symbol} Co`,
    sector: "IT",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
    marketCapCr: 1000,
    capTier: "mid",
    rsi: 50,
    adx: 20,
    sma20: null,
    sma50: null,
    sma200: null,
    perfW: null,
    perf1m: null,
    high52w: 110,
    low52w: 80,
    pos52w: null,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
    psRatio: null,
    fcfYield: null,
    revenue: null,
    netIncome: null,
    debtToEquity: null,
    currentRatio: null,
    grossMargin: null,
    operatingMargin: null,
    revYoy: null,
    epsYoy: null,
    volume: null,
    avgVolume: null,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: null,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    ...overrides,
  };
}

/** Signed gaps: at high, above, ≤1%, ≤3%, far — the shipped (close−high)/high sign. */
const ROWS: MarketRow[] = [
  row("ATHIGH", { to52wHighPct: 0, change: 1.5, close: 110, high52w: 110 }),
  row("ABOVE", { to52wHighPct: 2, change: 2 }),
  row("NEAR1", { to52wHighPct: -1, change: -0.5 }),
  row("NEAR3", { to52wHighPct: -3, change: 0.5 }),
  row("FAR", { to52wHighPct: -20, change: -2 }),
];

type CandleFixture = { h: number; c: number };

/** Flat 100-high / 90-close series with known closes at −5/−10/−20 sessions. */
function makePathCandles(length = 60): CandleFixture[] {
  const candles: CandleFixture[] = Array.from({ length }, () => ({ h: 100, c: 90 }));
  const setClose = (age: number, close: number) => {
    candles[length - 1 - age] = { h: 100, c: close };
  };
  setClose(5, 95);
  setClose(10, 80);
  setClose(20, 99);
  return candles;
}

function renderView(rows: MarketRow[], onSymbolClick?: (symbol: string) => void) {
  const props: VisRenderProps = { rows, onSymbolClick };
  renderWithProviders(() => <Proximity52View {...props} />);
}

const chartPoints = () => captured.option.series[0].data as any[];

beforeEach(() => {
  captured.option = null;
  captured.clickHandler = null;
  captured.actions = [];
  chartApi.fetchSymbolChart.mockReset();
  chartApi.fetchSymbolChart.mockResolvedValue({ candles: makePathCandles() });
});

afterEach(cleanup);

describe("Proximity52View — sign mapping (verified shipped-field semantics)", () => {
  test("plot x is the shipped signed gap: −20% … 0 at high, positive only above it", () => {
    // to52wHighPct = (close − high)/high × 100: negative below, 0 at, + above.
    // gapBelow (percent below high) is its negation; plot x = −gapBelow.
    expect(proximity52GapBelow(-20)).toBe(20);
    expect(proximity52GapBelow(0)).toBe(0);
    expect(proximity52GapBelow(2)).toBe(-2);
    expect(proximity52X(-20)).toBe(-20);
    expect(proximity52X(0)).toBe(0);
    expect(proximity52X(2)).toBe(2);

    const { points } = buildProximity52Points(ROWS);
    const bySym = new Map(points.map((p) => [p.sym, p]));
    expect(bySym.get("FAR")!.value[0]).toBe(-20);
    expect(bySym.get("FAR")!.gapBelow).toBe(20);
    expect(bySym.get("ATHIGH")!.value[0]).toBe(0);
    expect(bySym.get("ABOVE")!.value[0]).toBe(2);
    // Near-high names hug the right edge (x close to 0 from below).
    expect(bySym.get("NEAR1")!.value[0]).toBe(-1);
  });

  test("band boundaries: at/above ≤0 below, then ≤1%, ≤3%, else far — with heat colours", () => {
    expect(proximity52Band(0)).toBe("atHigh");
    expect(proximity52Band(2)).toBe("atHigh");
    expect(proximity52Band(-1)).toBe("within1");
    expect(proximity52Band(-1.01)).toBe("within3");
    expect(proximity52Band(-3)).toBe("within3");
    expect(proximity52Band(-3.01)).toBe("far");

    expect(proximity52BandColor(0)).toBe(VIZ_UP);
    expect(proximity52BandColor(5)).toBe(VIZ_UP);
    expect(proximity52BandColor(-0.5)).toBe(VIZ_CATEGORICAL[3]);
    expect(proximity52BandColor(-2)).toBe(WARNING);
    expect(proximity52BandColor(-20)).toBe(VIZ_MUTED);

    const { points } = buildProximity52Points(ROWS);
    const bySym = new Map(points.map((p) => [p.sym, p]));
    expect(bySym.get("ATHIGH")!.itemStyle.color).toBe(VIZ_UP);
    expect(bySym.get("NEAR1")!.itemStyle.color).toBe(VIZ_CATEGORICAL[3]);
    expect(bySym.get("NEAR3")!.itemStyle.color).toBe(WARNING);
    expect(bySym.get("FAR")!.itemStyle.color).toBe(VIZ_MUTED);
  });

  test("cap prefers marketCapCr and converts USD billions only as a fallback", () => {
    expect(proximity52CapOf(row("X", { marketCapCr: 5000, marketCapUsdB: 2 }))).toBe(5000);
    expect(proximity52CapOf(row("X", { marketCapCr: null, marketCapUsdB: 2 }))).toBe(16_600);
    expect(proximity52CapOf(row("X", { marketCapCr: null, marketCapUsdB: null }))).toBeNull();
    expect(proximity52PointSize(1000, 1000)).toBe(26);
    expect(proximity52PointSize(250, 1000)).toBe(16.5);
    expect(proximity52PointSize(null, 1000)).toBe(10);
  });

  test("one mega-cap caps the bubble peak; ordinary rows keep the exact max", () => {
    const rows = Array.from({ length: 10 }, (_, index) =>
      row(`S${index}`, { to52wHighPct: -1, change: 1, marketCapCr: index + 1 }),
    );
    expect(proximity52SizePeak(rows)).toEqual({ peak: 10, capped: false });
    expect(proximity52SizePeak([...rows, row("BIG", { to52wHighPct: -1, change: 1, marketCapCr: 1_000_000 })])).toEqual({
      peak: 10,
      capped: true,
    });
  });
});

describe("Proximity52View — exclusion", () => {
  test("ETFs and rows missing a finite gap or day change are excluded and counted", () => {
    const built = buildProximity52Points([
      row("OK", { to52wHighPct: -2, change: 1 }),
      row("ETF", { to52wHighPct: 0, change: 1, etf: true }),
      row("NOGAP", { to52wHighPct: null, change: 1 }),
      row("NANGAP", { to52wHighPct: Number.NaN, change: 1 }),
      row("NOCHG", { to52wHighPct: -1, change: null }),
      row("NAN", { to52wHighPct: -1, change: Number.NaN }),
      row("", { to52wHighPct: -1, change: 1 }),
      null as unknown as MarketRow,
    ]);
    expect(built.points.map((p) => p.sym)).toEqual(["OK"]);
    expect(built.total).toBe(8);
    expect(built.excludedCount).toBe(7);
  });

  test("close/52W-high are tooltip-only: missing legs still plot", () => {
    const { points } = buildProximity52Points([
      row("OK", { to52wHighPct: -2, change: 1, close: null, high52w: null }),
    ]);
    expect(points).toHaveLength(1);
    expect(points[0]!.close).toBeNull();
    expect(points[0]!.high52w).toBeNull();
  });
});

describe("Proximity52View — rendered chart", () => {
  test("paints the scatter with the 0 = 52W high markLine and no text labels", async () => {
    renderView(ROWS);
    expect(screen.getByTestId("proximity52-chart-canvas")).toBeInTheDocument();
    await vi.waitFor(() => expect(captured.option).toBeTruthy());

    const points = chartPoints();
    expect(points.map((p) => p.sym)).toEqual(["ATHIGH", "ABOVE", "NEAR1", "NEAR3", "FAR"]);
    expect(points.map((p) => p.value)).toEqual([
      [0, 1.5],
      [2, 2],
      [-1, -0.5],
      [-3, 0.5],
      [-20, -2],
    ]);
    // Axis spans 0 (the high) and snaps outward to 5% steps.
    expect(captured.option.xAxis).toMatchObject({
      name: "Gap to 52W high % (0 = at high)",
      min: -20,
      max: 5,
    });
    expect(captured.option.yAxis).toMatchObject({ name: "1D change %", min: -2, max: 2 });
    const markLines = captured.option.series[0].markLine.data;
    expect(markLines[0]).toMatchObject({ xAxis: 0 });
    expect(markLines[0].label.formatter).toBe("52W high");
    expect(markLines[1]).toMatchObject({ yAxis: 0 });

    for (const series of captured.option.series) {
      expect(series.label).toEqual({ show: false });
    }
    expect(screen.getByTestId("proximity52-showing")).toHaveTextContent("plotted 5 of 5");
    expect(screen.queryByTestId("proximity52-excluded")).not.toBeInTheDocument();
  });

  test("tooltip names the row with gap, day change, close and 52W-high price", async () => {
    renderView([
      row("ATHIGH", { to52wHighPct: -0.5, change: 1.5, close: 109.45, high52w: 110 }),
      row("NOLEG", { to52wHighPct: -2, change: -1, close: null, high52w: null }),
    ]);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const format = captured.option.tooltip.formatter;
    const tip = format({ data: chartPoints()[0] });
    expect(tip).toContain("ATHIGH");
    expect(tip).toContain("ATHIGH Co");
    expect(tip).toContain("52W high gap -0.50%");
    expect(tip).toContain("1D +1.50%");
    expect(tip).toContain("Close 109.45");
    expect(tip).toContain("52W high 110");
    const bare = format({ data: chartPoints()[1] });
    expect(bare).toContain("Close n/a");
    expect(bare).toContain("52W high n/a");
  });

  test("clicking a plotted point calls onSymbolClick; Reset view restores", async () => {
    const onClick = vi.fn();
    renderView(ROWS, onClick);
    await vi.waitFor(() => expect(captured.clickHandler).toBeTruthy());
    captured.clickHandler!({ data: chartPoints()[2] });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith("NEAR1");

    fireEvent.click(screen.getByTestId("proximity52-zoom-reset"));
    expect(captured.actions).toContainEqual({ type: "restore" });
  });

  test("footer discloses plotted/excluded counts when rows are excluded", async () => {
    renderView([
      row("OK", { to52wHighPct: -2, change: 1 }),
      row("ETF", { to52wHighPct: 0, change: 1, etf: true }),
      row("NOGAP", { to52wHighPct: null, change: 1 }),
    ]);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    expect(screen.getByTestId("proximity52-showing")).toHaveTextContent("plotted 1 of 3");
    expect(screen.getByTestId("proximity52-excluded")).toHaveTextContent("excluded 2");
  });

  test("shows the empty state (with counts) when no row is eligible", () => {
    renderView([row("ETF", { to52wHighPct: 0, change: 1, etf: true })]);
    expect(screen.getByTestId("proximity52-empty")).toHaveTextContent(
      "No stocks with a 52W-high gap and 1D change",
    );
    expect(screen.queryByTestId("proximity52-chart-canvas")).not.toBeInTheDocument();
    expect(screen.getByTestId("proximity52-showing")).toHaveTextContent("plotted 0 of 1");
    expect(screen.getByTestId("proximity52-excluded")).toHaveTextContent("excluded 1");
  });

  test("an empty input also shows the empty state", () => {
    renderView([]);
    expect(screen.getByTestId("proximity52-empty")).toBeInTheDocument();
    expect(screen.getByTestId("proximity52-showing")).toHaveTextContent("plotted 0 of 0");
  });
});

describe("proximity52 chart builders", () => {
  test("logo overlay caps at the limit with RSI×ADX rank tiers", () => {
    const rows = Array.from({ length: PROXIMITY52_LOGO_LIMIT + 5 }, (_, i) =>
      row(`L${String(i).padStart(3, "0")}`, {
        to52wHighPct: -5,
        change: 1,
        marketCapCr: 1000 * (i + 1),
        logoid: `logo-${i}`,
      }),
    );
    const { points } = buildProximity52Points(rows);
    const option = buildProximity52Option(points);
    const logos = option.series[1].data as any[];
    expect(logos).toHaveLength(PROXIMITY52_LOGO_LIMIT);
    expect(logos[0].symbolSize).toBe(PROXIMITY52_LOGO_SIZE_LARGE);
    expect(logos[40].symbolSize).toBe(PROXIMITY52_LOGO_SIZE_SMALL);
    expect(logos[150].symbolSize).toBe(PROXIMITY52_LOGO_SIZE_MIN);
    expect(logos[0].symbol).toMatch(/^image:\/\//);
    const narrow = buildProximity52Option(points, true);
    expect((narrow.series[1].data as any[])[0].symbolSize).toBe(14);
  });

  test("initial X window clamps to the p2–p98 bulk, spans 0, and falls back for small n", () => {
    const bulk = Array.from({ length: 96 }, (_, i) => -12 + (i * 24) / 95);
    const window = proximity52InitialXWindow([-70, -60, ...bulk, 60, 80], [-70, 80]);
    expect(window).toEqual([-15, 15]);
    expect(window[0]).toBeLessThanOrEqual(0);
    expect(window[1]).toBeGreaterThanOrEqual(0);

    // Negative-only distributions (the usual proximity shape) still touch 0 at the right edge.
    const negative = proximity52InitialXWindow(
      Array.from({ length: 100 }, (_, i) => -30 + i * 0.25),
      [-40, 0],
    );
    expect(negative).toEqual([-30, 0]);

    expect(proximity52InitialXWindow([-30, 0, 2], [-30, 5])).toEqual([-30, 5]);
    expect(proximity52InitialXWindow([], [-5, 5])).toEqual([-5, 5]);
  });

  test("option seeds both X dataZooms with the clamped window; axis keeps full extent", () => {
    const rows = [
      ...Array.from({ length: 96 }, (_, i) =>
        row(`B${String(i).padStart(2, "0")}`, {
          to52wHighPct: -12 + (i * 24) / 95,
          change: 1,
        }),
      ),
      ...[-70, -60, 60, 80].map((gap, i) =>
        row(`OUT${i}`, { to52wHighPct: gap, change: 1 }),
      ),
    ];
    const { points } = buildProximity52Points(rows);
    expect(points).toHaveLength(100);
    const option = buildProximity52Option(points);
    expect(option.xAxis).toMatchObject({ min: -70, max: 80 });
    const zooms = option.dataZoom as any[];
    const xZooms = zooms.filter((zoom) => zoom.type === "slider" || zoom.xAxisIndex === 0);
    expect(xZooms).toHaveLength(2);
    for (const zoom of xZooms) {
      expect(zoom).toMatchObject({ startValue: -15, endValue: 15 });
    }
    const yZoom = zooms.find((zoom) => zoom.yAxisIndex === 0);
    expect(yZoom?.startValue).toBeUndefined();
  });

  test("withoutProximity52InitialXWindow strips only the X seed so poll merges keep the live zoom", () => {
    const { points } = buildProximity52Points(ROWS);
    const option = buildProximity52Option(points);
    const stripped = withoutProximity52InitialXWindow(option) as any;
    const xZooms = (stripped.dataZoom as any[]).filter(
      (zoom) => zoom.type === "slider" || zoom.xAxisIndex === 0,
    );
    expect(xZooms).toHaveLength(2);
    for (const zoom of xZooms) {
      expect(zoom.startValue).toBeUndefined();
      expect(zoom.endValue).toBeUndefined();
    }
    expect((option.dataZoom as any[])[0].startValue).toBe(-20);
  });
});

describe("Proximity52 20-day path — gap series math", () => {
  test("trailing high is the 252 bars strictly before the session (boundary + own high excluded)", () => {
    const candles = makePathCandles(300);
    candles[26] = { h: 1000, c: 90 }; // one bar before the −20 window starts
    candles[27] = { h: 110, c: 90 }; // first bar inside the 252 window
    candles[279] = { h: 999, c: 99 }; // −20 session: own high must not count
    expect(proximity52TrailingHighBefore(candles, 279)).toBe(110);
    const gap = proximity52GapAt(candles, 279)!;
    expect(gap.trailingHigh).toBe(110);
    expect(gap.gapBelow).toBeCloseTo(10);
    expect(gap.signedGap).toBeCloseTo(-10);
    expect(gap.change).toBeCloseTo(10);
    expect(gap.historyBars).toBe(252);
    expect(gap.shortHistory).toBe(false);
  });

  test("short series use the available window and flag shortHistory", () => {
    const candles = makePathCandles(30);
    const gap = proximity52GapAt(candles, candles.length - 1 - 5)!;
    expect(gap.historyBars).toBe(24);
    expect(gap.shortHistory).toBe(true);
    expect(gap.gapBelow).toBeCloseTo(5);
    expect(gap.change).toBeCloseTo((95 - 90) / 90 * 100);
  });

  test("ghost mapping: x = −gapBelow vs trailing high, y = that session's close-to-close %", () => {
    const entry = buildProximity52PathEntry("NEAR1", makePathCandles(300))!;
    expect(entry.gap5Below).toBeCloseTo(5);
    expect(entry.shortHistory).toBe(false);
    expect(entry.ghosts.map((g) => g.age)).toEqual([5, 10, 20]);
    expect(entry.ghosts.map((g) => g.value[0])).toEqual([-5, -20, -1]);
    expect(entry.ghosts[0]!.value[1]).toBeCloseTo((95 - 90) / 90 * 100);
    expect(entry.ghosts[1]!.value[1]).toBeCloseTo((80 - 90) / 90 * 100);
    expect(entry.ghosts[2]!.value[1]).toBeCloseTo((99 - 90) / 90 * 100);
    expect(entry.ghosts.map((g) => g.itemStyle.opacity)).toEqual([0.5, 0.35, 0.2]);
    expect(entry.ghosts.map((g) => g.symbolSize)).toEqual([6, 6, 6]);
    expect([5, 10, 20, 7].map(proximity52GhostAlpha)).toEqual([0.5, 0.35, 0.2, 0.2]);
  });

  test("path entry carries the latest-candle gap on the ghost basis (prior-252, own high excluded)", () => {
    // Break day: prior high 100, today's high 110 / close 105. The ghost basis
    // excludes today's own high, so the gap is above the prior high (+5% signed).
    const candles = Array.from({ length: 300 }, () => ({ h: 100, c: 100 }));
    candles[299] = { h: 110, c: 105 };
    const entry = buildProximity52PathEntry("BREAK", candles)!;
    const ghostBasis = proximity52GapAt(candles, candles.length - 1)!;
    expect(entry.currentGap).toMatchObject({
      signedGap: ghostBasis.signedGap,
      gapBelow: ghostBasis.gapBelow,
      trailingHigh: ghostBasis.trailingHigh,
      close: ghostBasis.close,
    });
    expect(entry.currentGap!.signedGap).toBeCloseTo(5);
    expect(entry.currentGap!.trailingHigh).toBe(100);
  });

  test("applyProximity52PathBasis: fetched main gap == ghost-basis gap; unfetched keep snapshot gap", () => {
    const candles = Array.from({ length: 300 }, () => ({ h: 100, c: 100 }));
    candles[299] = { h: 110, c: 105 };
    const entry = buildProximity52PathEntry("BREAK", candles)!;
    const ghostBasis = proximity52GapAt(candles, candles.length - 1)!;
    // Snapshot (TV incl-today) gap is compressed below the high; close 104 is
    // the snapshot leg, so equality with the candle gap also proves the
    // fetched main tuple (close/high/gap) comes from the candle series.
    const { points } = buildProximity52Points([
      row("BREAK", { to52wHighPct: -5.45, change: 5, close: 104, high52w: 110 }),
      row("FAR", { to52wHighPct: -20, change: -2 }),
    ]);
    const aligned = applyProximity52PathBasis(
      points,
      new Map([["BREAK", entry]]),
    );
    const breakPoint = aligned.find((p) => p.sym === "BREAK")!;
    expect(breakPoint.signedGap).toBeCloseTo(ghostBasis.signedGap);
    expect(breakPoint.gapBelow).toBeCloseTo(ghostBasis.gapBelow);
    expect(breakPoint.value[0]).toBeCloseTo(ghostBasis.signedGap);
    expect(breakPoint.band).toBe("atHigh");
    expect(breakPoint.high52w).toBe(100);
    expect(breakPoint.close).toBe(105);
    // Unfetched points are untouched (snapshot basis, same instance).
    expect(aligned.find((p) => p.sym === "FAR")).toBe(points[1]);
    expect(aligned.find((p) => p.sym === "FAR")!.signedGap).toBe(-20);

    // The option builder applies the same alignment when given pathBySym.
    const option = buildProximity52Option(points, false, {
      ghosts: entry.ghosts,
      pathBySym: new Map([["BREAK", entry]]),
    }) as any;
    const plotted = option.series[0].data.find((p: any) => p.sym === "BREAK");
    expect(plotted.value[0]).toBeCloseTo(ghostBasis.signedGap);
    expect(plotted.high52w).toBe(100);
  });

  test("insufficient or invalid candles yield no entry (point-only fallback)", () => {
    expect(buildProximity52PathEntry("X", [])).toBeNull();
    expect(buildProximity52PathEntry("X", [{ h: 100, c: 90 }])).toBeNull();
    expect(
      buildProximity52PathEntry("X", [
        { h: Number.NaN, c: 90 },
        { h: 100, c: -1 },
      ]),
    ).toBeNull();
  });

  test("selection keeps gap ≤10% nearest-first and honours the 120 cap", () => {
    expect(PROXIMITY52_PATH_LOOKBACK_BARS).toBe(300);
    expect(PROXIMITY52_PATH_LIMIT).toBe(120);
    const rows = [
      row("FAR", { to52wHighPct: -20, change: 1 }),
      row("ABOVE", { to52wHighPct: 2, change: 1 }),
      row("ATHIGH", { to52wHighPct: 0, change: 1 }),
      row("EDGE", { to52wHighPct: -10, change: 1 }),
      row("JUSTOUT", { to52wHighPct: -10.01, change: 1 }),
      ...Array.from({ length: 130 }, (_, i) =>
        row(`N${String(i).padStart(3, "0")}`, { to52wHighPct: -5, change: 1 }),
      ),
    ];
    const { points } = buildProximity52Points(rows);
    const selected = selectProximity52PathPoints(points);
    expect(selected).toHaveLength(PROXIMITY52_PATH_LIMIT);
    expect(selected[0]!.sym).toBe("ABOVE");
    expect(selected[1]!.sym).toBe("ATHIGH");
    expect(selected.some((p) => p.sym === "FAR")).toBe(false);
    expect(selected.some((p) => p.sym === "JUSTOUT")).toBe(false);
    expect(selectProximity52PathPoints(points, 3).map((p) => p.sym)).toEqual([
      "ABOVE",
      "ATHIGH",
      "N000",
    ]);
  });

  test("ghost series joins the option only when supplied; tooltip gains the 5d arrow", () => {
    const { points } = buildProximity52Points(ROWS);
    const entry = buildProximity52PathEntry("NEAR1", makePathCandles(300))!;
    const pathBySym = new Map([["NEAR1", entry]]);
    const withGhosts = buildProximity52Option(points, false, {
      ghosts: entry.ghosts,
      pathBySym,
    }) as any;
    expect(withGhosts.series).toHaveLength(3);
    expect(withGhosts.series[2]).toMatchObject({
      id: "proximity52-ghosts",
      silent: true,
      label: { show: false },
    });
    expect(withGhosts.series[2].data.map((g: any) => g.value)).toEqual(
      entry.ghosts.map((g) => g.value),
    );
    const near1 = withGhosts.series[0].data.find((p: any) => p.sym === "NEAR1");
    // Main point is recomputed on the ghost basis: last candle close 90 vs
    // prior high 100 → signed gap −10 (gapBelow 10), not the snapshot −1.
    expect(near1.value[0]).toBeCloseTo(-10);
    const tip = withGhosts.tooltip.formatter({ data: near1 });
    expect(tip).toContain("5d ago gap +5.00% → now +10.00%");
    expect(tip).toContain("trailing 252d high before that session");
    expect(tip).not.toContain("available high");

    const shortEntry = buildProximity52PathEntry("NEAR1", makePathCandles(60))!;
    const shortOption = buildProximity52Option(points, false, {
      ghosts: shortEntry.ghosts,
      pathBySym: new Map([["NEAR1", shortEntry]]),
    }) as any;
    const shortTip = shortOption.tooltip.formatter({ data: near1 });
    expect(shortTip).toContain("trailing available high (<252 bars before that session)");

    const plain = buildProximity52Option(points) as any;
    expect(plain.series).toHaveLength(2);
  });
});

describe("Proximity52View — 20-day path toggle", () => {
  test("default off: no fetch, no ghost series, no footer note", async () => {
    renderView(ROWS);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const toggle = screen.getByTestId("proximity52-path-toggle");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(chartApi.fetchSymbolChart).not.toHaveBeenCalled();
    expect(screen.queryByTestId("proximity52-path-note")).not.toBeInTheDocument();
    expect(captured.option.series).toHaveLength(2);
  });

  test("on: fetches ≤10% names at 300 bars, paints ghosts, off/on reuses the cache", async () => {
    renderView(ROWS);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const toggle = screen.getByTestId("proximity52-path-toggle");

    fireEvent.click(toggle);
    await vi.waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "true"));
    // FAR (−20) is outside the ≤10% gate; the other four names fetch once each.
    await vi.waitFor(() =>
      expect(screen.getByTestId("proximity52-path-note")).toHaveTextContent(
        "Ghosts: position 5/10/20 sessions ago · fetched for 4 nearest names",
      ),
    );
    expect(chartApi.fetchSymbolChart).toHaveBeenCalledTimes(4);
    expect(chartApi.fetchSymbolChart).toHaveBeenCalledWith(
      "NEAR1",
      "1D",
      expect.objectContaining({ lookbackBars: PROXIMITY52_PATH_LOOKBACK_BARS }),
    );
    const calledSyms = chartApi.fetchSymbolChart.mock.calls.map((c: any[]) => c[0]).sort();
    expect(calledSyms).toEqual(["ABOVE", "ATHIGH", "NEAR1", "NEAR3"]);

    await vi.waitFor(() => expect(captured.option.series).toHaveLength(3));
    const ghosts = captured.option.series[2].data as any[];
    expect(ghosts).toHaveLength(12);
    expect(ghosts.filter((g) => g.sym === "NEAR1").map((g) => g.value[0])).toEqual([-5, -20, -1]);
    // Fetched mains move to the ghost basis (last candle 90 vs prior high 100
    // → −10); FAR was never fetched (gap gate) and keeps its snapshot −20.
    expect(chartPoints().map((p) => p.value)).toEqual([
      [-10, 1.5],
      [-10, 2],
      [-10, -0.5],
      [-10, 0.5],
      [-20, -2],
    ]);

    const tip = captured.option.tooltip.formatter({
      data: chartPoints().find((p) => p.sym === "NEAR1"),
    });
    expect(tip).toContain("5d ago gap");

    fireEvent.click(toggle);
    await vi.waitFor(() => expect(captured.option.series).toHaveLength(2));
    expect(screen.queryByTestId("proximity52-path-note")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    await vi.waitFor(() => expect(captured.option.series).toHaveLength(3));
    expect(chartApi.fetchSymbolChart).toHaveBeenCalledTimes(4);
  });

  test("a failed candle fetch leaves that symbol point-only and the chart intact", async () => {
    chartApi.fetchSymbolChart.mockImplementation(async (sym: string) => {
      if (sym === "BAD") throw new Error("boom");
      return { candles: makePathCandles() };
    });
    renderView([
      row("BAD", { to52wHighPct: 0, change: 1 }),
      row("OK", { to52wHighPct: -1, change: 1 }),
    ]);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    fireEvent.click(screen.getByTestId("proximity52-path-toggle"));
    await vi.waitFor(() =>
      expect(screen.getByTestId("proximity52-path-note")).toHaveTextContent(
        "Ghosts: position 5/10/20 sessions ago · fetched for 1 nearest names",
      ),
    );
    await vi.waitFor(() => expect(captured.option.series).toHaveLength(3));
    const ghosts = captured.option.series[2].data as any[];
    expect(ghosts.every((g) => g.sym === "OK")).toBe(true);
    expect(chartPoints().map((p) => p.sym)).toEqual(["BAD", "OK"]);
  });
});
