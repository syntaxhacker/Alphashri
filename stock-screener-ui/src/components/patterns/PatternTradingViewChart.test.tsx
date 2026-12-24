// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";
import { createSignal } from "solid-js";
import type { ChartCandle, ChartIndicators, PatternHitDTO, PatternKeyPoint, SRZone } from "@/types/chartPatterns";
import { toEpochSeconds } from "@/utils/chart/time";
import { withAlpha } from "@/utils/color";
import * as palette from "@/ui/palette";
import type { ImpliedMove } from "@/hooks/useImpliedMove";
import { buildPatternTVData, type TVMarker } from "./patternTVData";
import { ZoneBandPrimitive } from "./ZoneBandPrimitive";

const mocks = vi.hoisted(() => {
  const createdSeries: Array<{
    setData: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    createPriceLine: ReturnType<typeof vi.fn>;
    removePriceLine: ReturnType<typeof vi.fn>;
    applyOptions: ReturnType<typeof vi.fn>;
    attachPrimitive: ReturnType<typeof vi.fn>;
    detachPrimitive: ReturnType<typeof vi.fn>;
  }> = [];
  const applyPriceScaleOptions = vi.fn();
  const setVisibleRange = vi.fn();
  const setAutoScale = vi.fn();
  const priceRangeState: { current: { from: number; to: number } | null } = {
    current: { from: 95, to: 115 },
  };
  const makeSeries = () => {
    const s = {
      setData: vi.fn(),
      update: vi.fn(),
      createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
      removePriceLine: vi.fn(),
      applyOptions: vi.fn(),
      attachPrimitive: vi.fn(),
      detachPrimitive: vi.fn(),
      priceToCoordinate,
      priceScale: () => ({
        applyOptions: applyPriceScaleOptions,
        getVisibleRange: () => priceRangeState.current,
        setVisibleRange,
        setAutoScale,
      }),
    };
    createdSeries.push(s);
    return s;
  };
  const rangeState: { current: { from: number; to: number } | null } = { current: null };
  const visibleRangeHandlers = new Set<() => void>();
  const fitContent = vi.fn();
  const setVisibleLogicalRange = vi.fn();
  const timeScaleWidth = vi.fn(() => 300);
  const timeToCoordinate = vi.fn(() => 100);
  const priceToCoordinate = vi.fn(() => 100);
  const chartApi = {
    addSeries: vi.fn((_kind?: unknown, _options?: unknown) => makeSeries()),
    removeSeries: vi.fn(),
    applyOptions: vi.fn(),
    remove: vi.fn(),
    timeScale: () => ({
      fitContent,
      setVisibleLogicalRange,
      width: timeScaleWidth,
      height: () => 24,
      options: () => ({ rightOffset: 12, barSpacing: 5 }),
      timeToCoordinate,
      getVisibleLogicalRange: vi.fn(() => rangeState.current),
      subscribeVisibleLogicalRangeChange: vi.fn((handler: () => void) => {
        visibleRangeHandlers.add(handler);
      }),
      unsubscribeVisibleLogicalRangeChange: vi.fn((handler: () => void) => {
        visibleRangeHandlers.delete(handler);
      }),
    }),
    panes: () => [],
  };
  const setMarkers = vi.fn();
  return {
    createdSeries,
    visibleRangeHandlers,
    rangeState,
    priceRangeState,
    setVisibleRange,
    setAutoScale,
    applyPriceScaleOptions,
    fitContent,
    setVisibleLogicalRange,
    timeScaleWidth,
    timeToCoordinate,
    priceToCoordinate,
    chartApi,
    setMarkers,
    CandlestickSeries: { kind: "candlestick" },
    HistogramSeries: { kind: "histogram" },
    LineSeries: { kind: "line" },
    TickMarkType: { Year: 0, Month: 1, DayOfMonth: 2, Time: 3, TimeWithSeconds: 4 },
    createChart: vi.fn((_container?: unknown, _options?: unknown) => chartApi),
    createSeriesMarkers: vi.fn((_series?: unknown, _markers?: unknown) => ({ setMarkers })),
  };
});

vi.mock("lightweight-charts", () => ({
  ColorType: { Solid: "solid" },
  CandlestickSeries: mocks.CandlestickSeries,
  HistogramSeries: mocks.HistogramSeries,
  LineSeries: mocks.LineSeries,
  LineStyle: { Solid: 0, Dashed: 2, Dotted: 1 },
  TickMarkType: mocks.TickMarkType,
  createChart: mocks.createChart,
  createSeriesMarkers: mocks.createSeriesMarkers,
}));

import {
  COMPACT_INITIAL_BAR_CAP,
  MIN_BAR_SPACING_PX,
  PATTERN_FIT_MIN_WIDTH_PX,
  PRICE_AXIS_FONT_HEIGHT_PX,
  PRICE_SCALE_BOTTOM_MARGIN,
  PRICE_SCALE_TOP_MARGIN,
  PRICE_SCALE_TOP_MARGIN_COMPACT,
  ZONE_LABEL_RIGHT_GUTTER,
  PatternTradingViewChart,
  harmonicKeyPointLabels,
  initialBarBudget,
  initialVisibleLogicalRange,
  isCompactChartWidth,
  isPriceTickInsideViewport,
  keyPointDisplayLabel,
  layoutIndicatorTags,
  layoutZoneLabel,
  logicalRangesEqual,
  parseHarmonicRatios,
  patternChartDataSignature,
  patternFitLogicalRange,
  patternGuidesFor,
  priceRangeIncludingLevels,
  priceScaleTopMargin,
  suppressCrossMarkerText,
  topmostVisiblePriceTickY,
  type IndicatorTagCandidate,
  type ZoneLabelCandidate,
} from "./PatternTradingViewChart";

function candle(t: string, o: number, c: number): ChartCandle {
  return { t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 };
}

const CANDLES: ChartCandle[] = [
  candle("2026-04-01", 100, 102),
  candle("2026-04-02", 102, 101),
  candle("2026-04-03", 101, 105),
  candle("2026-04-04", 105, 104),
  candle("2026-04-05", 104, 108),
];

function makeHit(): PatternHitDTO {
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
    start_date: "2026-04-01",
    end_date: "2026-04-05",
    start_price: 100,
    end_price: 108,
    breakout_level: 109,
    target: 120,
    stop: 99,
    rr: 1.7,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [
      [
        { t: "2026-04-01", price: 103 },
        { t: "2026-04-05", price: 109 },
      ],
      [
        { t: "2026-04-01", price: 99 },
        { t: "2026-04-05", price: 103 },
      ],
    ],
    pivots: [
      { t: "2026-04-02", price: 103, kind: "high" },
      { t: "2026-04-03", price: 100, kind: "low" },
    ],
    notes: "",
  };
}

function makeViewportImpliedMove(): ImpliedMove {
  return {
    symbol: "IRCON",
    expiry: "2026-12-29",
    dte: 10,
    spot: 108,
    atmStrike: 110,
    ceLtp: 5,
    peLtp: 5,
    straddle: 10,
    pct: 9.26,
    pts: 10,
    upper: 118,
    lower: 98,
    asOf: null,
    stale: false,
    oiLevels: { support: null, resistance: null, maxPain: null, flip: null },
  };
}

const INDICATORS: ChartIndicators = {
  aligned: "candles",
  timeframe: "1D",
  session: "2026-04-05",
  partial_last: false,
  series: [
    { id: "sma20", values: [100, 101, 102, 103, 104] },
    { id: "bbUpper", values: [110, 111, 112, 113, 114] },
    { id: "bbMiddle", values: [105, 106, 107, 108, 109] },
    { id: "bbLower", values: [95, 96, 97, 98, 99] },
  ],
  crosses: [
    { t: "2026-04-02", kind: "golden" },
    { t: "2026-04-04", kind: "death" },
  ],
};

const SR_ZONES: SRZone[] = [
  {
    kind: "support",
    top: 101,
    bottom: 99,
    start_date: "2026-04-02",
    end_date: "2026-04-04",
    touches: 3,
    score: 0.72,
  },
  {
    kind: "resistance",
    top: 110,
    bottom: 108,
    start_date: "2026-04-01",
    end_date: "2026-04-03",
    touches: 2,
    score: 0.55,
  },
];

beforeEach(() => {
  setupBrowserMocks();
  mocks.visibleRangeHandlers.clear();
  mocks.createdSeries.length = 0;
  mocks.rangeState.current = null;
  mocks.priceRangeState.current = { from: 95, to: 115 };
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("PatternTradingViewChart", () => {
  it("creates the chart and draws candles, boundary lines and pivots", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);

    expect(screen.getByTestId("patterns-tv-chart")).toBeInTheDocument();
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    const options = mocks.createChart.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(options).toMatchObject({ handleScroll: true, handleScale: true });
    expect((options.timeScale as Record<string, unknown>).rightOffset).toBe(12);
    expect(options.rightPriceScale).toMatchObject({
      scaleMargins: { top: PRICE_SCALE_TOP_MARGIN, bottom: PRICE_SCALE_BOTTOM_MARGIN },
      entireTextOnly: true,
    });

    const kinds = mocks.chartApi.addSeries.mock.calls.map((c) => c[0]);
    expect(kinds[0]).toBe(mocks.CandlestickSeries);
    expect(kinds).toContain(mocks.HistogramSeries);
    expect(kinds.filter((k) => k === mocks.LineSeries)).toHaveLength(2);

    const [candleSeries, volumeSeries] = mocks.createdSeries;
    expect(candleSeries?.setData).toHaveBeenCalledTimes(1);
    const candleData = candleSeries?.setData.mock.calls[0]?.[0] as Array<{ time: number }>;
    expect(candleData).toHaveLength(5);
    expect(volumeSeries?.setData).toHaveBeenCalledTimes(1);
    expect(mocks.applyPriceScaleOptions).toHaveBeenCalledWith({
      scaleMargins: { top: 0.85, bottom: 0 },
    });

    expect(candleSeries?.createPriceLine).toHaveBeenCalledTimes(1);
    const guideTitles = (candleSeries?.createPriceLine.mock.calls ?? []).map(
      (call) => (call[0] as { title?: string }).title,
    );
    expect(guideTitles).toEqual(["Breakout"]);
    expect(mocks.setMarkers).toHaveBeenCalledWith([]);

    expect(mocks.fitContent).toHaveBeenCalled();
  });

  it("disposes the chart on unmount", () => {
    const { unmount } = render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    unmount();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);
  });

  it("keeps chart instances and animation frames balanced across 5 mount/unmount cycles", () => {
    const pendingFrames = new Set<number>();
    let nextFrame = 1;
    const raf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(() => {
      const id = nextFrame++;
      pendingFrames.add(id);
      return id;
    });
    const caf = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id: number) => {
      pendingFrames.delete(id);
    });
    class CapturingRO {
      static instances: CapturingRO[] = [];
      readonly callback: (entries: unknown[], observer: unknown) => void;
      constructor(callback: (entries: unknown[], observer: unknown) => void) {
        this.callback = callback;
        CapturingRO.instances.push(this);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      emit(width: number, height: number) {
        this.callback([{ contentRect: { width, height } }], this);
      }
    }
    vi.stubGlobal("ResizeObserver", CapturingRO);
    const registry = () =>
      (window as Window & { __patternChartInstances?: number }).__patternChartInstances;
    // A zero-width pane leaves the fit flagged tiny, so a resize arms the
    // bounded retry chain (the frame that used to survive unmount) as well as
    // the overlay paint.
    mocks.timeScaleWidth.mockReturnValue(0);
    try {
      (window as Window & { __patternChartInstances?: number }).__patternChartInstances = 0;
      for (let cycle = 1; cycle <= 5; cycle++) {
        CapturingRO.instances = [];
        const view = render(() => (
          <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />
        ));
        expect(registry()).toBe(1);
        CapturingRO.instances.at(-1)!.emit(880, 340);
        expect(pendingFrames.size).toBeGreaterThan(0);
        view.unmount();
        expect(pendingFrames.size).toBe(0);
        // The lightweight-charts range subscription is released too.
        expect(mocks.visibleRangeHandlers.size).toBe(0);
        expect(registry()).toBe(0);
        expect(mocks.createChart).toHaveBeenCalledTimes(cycle);
        expect(mocks.chartApi.remove).toHaveBeenCalledTimes(cycle);
      }
      expect(caf).toHaveBeenCalled();
    } finally {
      mocks.timeScaleWidth.mockReturnValue(300);
      vi.unstubAllGlobals();
      raf.mockRestore();
      caf.mockRestore();
      (window as Window & { __patternChartInstances?: number }).__patternChartInstances = 0;
    }
  });

  it("removes implied-move overlays on disposal even though disposed is already true", () => {
    const impliedMove: ImpliedMove = {
      ...makeViewportImpliedMove(),
      oiLevels: { support: 100, resistance: 116, maxPain: 110, flip: 105 },
    };
    const { unmount } = render(() => (
      <PatternTradingViewChart hit={null} candles={CANDLES} impliedMove={impliedMove} />
    ));
    const candleSeries = mocks.createdSeries[0]!;
    const createdLines = candleSeries.createPriceLine.mock.calls.length;
    // IM upper/lower + four deduplicated OI levels.
    expect(createdLines).toBe(6);

    unmount();

    expect(candleSeries.removePriceLine).toHaveBeenCalledTimes(createdLines);
    // The cone's two line series are removed explicitly, not just by remove().
    expect(mocks.chartApi.removeSeries).toHaveBeenCalledTimes(2);
  });

  it("does not create IM/OI overlays when their legend names are hidden", () => {
    const impliedMove: ImpliedMove = {
      ...makeViewportImpliedMove(),
      oiLevels: { support: 100, resistance: 116, maxPain: 110, flip: 105 },
    };
    render(() => (
      <PatternTradingViewChart
        hit={null}
        candles={CANDLES}
        impliedMove={impliedMove}
        hiddenNames={new Set(["IM", "OI"])}
      />
    ));
    const candleSeries = mocks.createdSeries[0]!;
    expect(candleSeries.createPriceLine).not.toHaveBeenCalled();
    // Candle + volume only: the cone's two line series are skipped too.
    expect(mocks.createdSeries).toHaveLength(2);
  });

  it("keeps the pattern lines when IM/OI are hidden", () => {
    const impliedMove: ImpliedMove = {
      ...makeViewportImpliedMove(),
      oiLevels: { support: 100, resistance: 116, maxPain: 110, flip: 105 },
    };
    render(() => (
      <PatternTradingViewChart
        hit={makeHit()}
        candles={CANDLES}
        impliedMove={impliedMove}
        hiddenNames={new Set(["IM", "OI"])}
      />
    ));
    const candleSeries = mocks.createdSeries[0]!;
    const titles = candleSeries.createPriceLine.mock.calls.map(
      (call) => (call[0] as { title?: string }).title,
    );
    // Only the hit's risk guide remains; no IM band or OI levels.
    expect(titles).toEqual(["Breakout"]);
    // Both pattern boundaries are still drawn (visible line series).
    const visibleLines = mocks.createdSeries.filter((series) =>
      series.applyOptions.mock.calls.some(
        (call) => (call[0] as { visible?: boolean })?.visible === true,
      ),
    );
    expect(visibleLines.length).toBeGreaterThanOrEqual(2);
  });

  it("does not throw on unmount when chart.remove() reports the chart already disposed", () => {
    // Portal/outlet teardown can run this cleanup after lightweight-charts has
    // already disposed the chart; a second remove() then throws.
    mocks.chartApi.remove.mockImplementationOnce(() => {
      throw new Error("Object is disposed");
    });
    const { unmount } = render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    expect(() => unmount()).not.toThrow();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);
  });

  it("remounts cleanly after an already-disposed remove()", () => {
    mocks.chartApi.remove.mockImplementationOnce(() => {
      throw new Error("Object is disposed");
    });
    const first = render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    expect(() => first.unmount()).not.toThrow();
    const second = render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    expect(mocks.createChart).toHaveBeenCalledTimes(2);
    expect(() => second.unmount()).not.toThrow();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(2);
  });

  it("ignores ResizeObserver and visible-range callbacks fired after cleanup", () => {
    const roCallbacks: Array<() => void> = [];
    class CapturingResizeObserver {
      constructor(cb: () => void) {
        roCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = CapturingResizeObserver as never;
    try {
      const { unmount } = render(() => (
        <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />
      ));
      const rangeHandlers = [...mocks.visibleRangeHandlers];
      expect(roCallbacks.length).toBeGreaterThan(0);
      expect(rangeHandlers.length).toBeGreaterThan(0);
      unmount();
      const applied = mocks.chartApi.applyOptions.mock.calls.length;
      const removed = mocks.chartApi.removeSeries.mock.calls.length;
      const marked = mocks.setMarkers.mock.calls.length;
      // Queued observer/range deliveries must not reach the disposed chart.
      for (const cb of roCallbacks) cb();
      for (const handler of rangeHandlers) handler();
      window.dispatchEvent(new Event("resize"));
      expect(mocks.chartApi.applyOptions.mock.calls.length).toBe(applied);
      expect(mocks.chartApi.removeSeries.mock.calls.length).toBe(removed);
      expect(mocks.setMarkers.mock.calls.length).toBe(marked);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it("ignores late callbacks when remove() throws during cleanup", () => {
    const roCallbacks: Array<() => void> = [];
    class CapturingResizeObserver {
      constructor(cb: () => void) {
        roCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = CapturingResizeObserver as never;
    try {
      const { unmount } = render(() => (
        <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />
      ));
      const rangeHandlers = [...mocks.visibleRangeHandlers];
      mocks.chartApi.remove.mockImplementationOnce(() => {
        throw new Error("Object is disposed");
      });
      expect(() => unmount()).not.toThrow();
      const applied = mocks.chartApi.applyOptions.mock.calls.length;
      const removed = mocks.chartApi.removeSeries.mock.calls.length;
      const marked = mocks.setMarkers.mock.calls.length;
      for (const cb of roCallbacks) cb();
      for (const handler of rangeHandlers) handler();
      window.dispatchEvent(new Event("resize"));
      expect(mocks.chartApi.applyOptions.mock.calls.length).toBe(applied);
      expect(mocks.chartApi.removeSeries.mock.calls.length).toBe(removed);
      expect(mocks.setMarkers.mock.calls.length).toBe(marked);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it("renders an empty chart without overlays when there is no hit", () => {
    render(() => <PatternTradingViewChart hit={null} candles={CANDLES} />);
    const [candleSeries] = mocks.createdSeries;
    expect(candleSeries?.setData).toHaveBeenCalled();
    expect(candleSeries?.createPriceLine).not.toHaveBeenCalled();
    expect(mocks.setMarkers).toHaveBeenCalledWith([]);
  });

  it("keeps the bottom off-screen badge above the time-axis band", async () => {
    const data = buildPatternTVData({
      candles: CANDLES,
      hit: null,
      levelBook: {
        schema_version: 1,
        symbol: "TEST",
        timeframe: "1D",
        as_of: "2026-04-05",
        spot: 108,
        sources: ["week52"],
        levels: [
          {
            id: "w52l",
            symbol: "TEST",
            timeframe: "1D",
            as_of: "2026-04-05",
            kind: "support",
            source: "week52",
            geometry: "horizontal",
            price: 50,
            evidence: { role: "52w_low" },
          },
        ],
      },
    });
    render(() => <PatternTradingViewChart hit={null} candles={CANDLES} data={data} />);
    const row = await screen.findByTestId("patterns-tv-offscreen-below");
    expect(row).toHaveStyle({ bottom: "56px" });
    expect(screen.getByTestId("patterns-tv-offscreen-below-52W Low")).toHaveTextContent(
      "52W Low ₹50.00",
    );
  });

  it("fits the price scale when the offscreen level badge is clicked", async () => {
    const data = buildPatternTVData({
      candles: CANDLES,
      hit: null,
      levelBook: {
        schema_version: 1,
        symbol: "TEST",
        timeframe: "1D",
        as_of: "2026-04-05",
        spot: 108,
        sources: ["week52"],
        levels: [
          {
            id: "w52h",
            symbol: "TEST",
            timeframe: "1D",
            as_of: "2026-04-05",
            kind: "resistance",
            source: "week52",
            geometry: "horizontal",
            price: 200,
            evidence: { role: "52w_high" },
          },
        ],
      },
    });
    render(() => <PatternTradingViewChart hit={null} candles={CANDLES} data={data} />);
    const badge = await screen.findByTestId("patterns-tv-offscreen-above-52W High");
    expect(badge.tagName).toBe("BUTTON");
    fireEvent.click(badge);
    expect(mocks.setVisibleRange).toHaveBeenCalled();
    const range = mocks.setVisibleRange.mock.calls.at(-1)?.[0] as { from: number; to: number };
    expect(range.to).toBeGreaterThan(200);
    expect(range.from).toBeLessThanOrEqual(95);
  });

  it("hides both boundary lines of a toggled-off pattern via hiddenNames", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} hiddenNames={new Set(["Falling Wedge"])} />);
    const hiddenSeries = mocks.createdSeries.filter((s) =>
      s.applyOptions.mock.calls.some((c) => (c[0] as { visible?: boolean })?.visible === false),
    );
    expect(hiddenSeries).toHaveLength(2);
  });

  it("shows every line series when nothing is hidden", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    const hiddenSeries = mocks.createdSeries.filter((s) =>
      s.applyOptions.mock.calls.some((c) => (c[0] as { visible?: boolean })?.visible === false),
    );
    expect(hiddenSeries).toHaveLength(0);
  });

  it("draws the breakout guide as a solid white line and no target/stop labels", () => {
    render(() => (
      <PatternTradingViewChart
        hit={makeHit()}
        candles={CANDLES}
        indicators={INDICATORS}
        timeframe="1D"
      />
    ));
    const calls = (mocks.createdSeries[0]?.createPriceLine.mock.calls ?? []).map(
      (call) => call[0] as { title: string; lineStyle: number; price: number },
    );
    expect(calls.map((call) => call.title)).toEqual(["Breakout"]);
    expect(calls.some((call) => call.title === "Target" || call.title === "Stop")).toBe(false);
    expect(calls[0]).toMatchObject({ price: 109, lineStyle: 0 });

    const markerCalls = mocks.setMarkers.mock.calls;
    const shown = markerCalls[markerCalls.length - 1]?.[0] as TVMarker[];
    expect(shown).toHaveLength(2);
    expect(shown.every((marker) => marker.group === "crosses")).toBe(true);
    expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-visible-crosses", "2");
  });

  it("hides crosses through the Crosses legend toggle", () => {
    render(() => (
      <PatternTradingViewChart
        hit={null}
        candles={CANDLES}
        indicators={INDICATORS}
        timeframe="1D"
        hiddenNames={new Set(["Crosses"])}
      />
    ));

    const shown = mocks.setMarkers.mock.calls.at(-1)?.[0] as TVMarker[];
    expect(shown).toHaveLength(0);
    expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-visible-crosses", "0");
  });

  it("sends a whitespace VWAP point at the first bar of a new session", () => {
    const times = [
      "2026-04-01T09:15:00+05:30",
      "2026-04-01T09:30:00+05:30",
      "2026-04-02T09:15:00+05:30",
      "2026-04-02T09:30:00+05:30",
    ];
    const bars = times.map((t, index) => candle(t, 100 + index, 101 + index));
    const intraday: ChartIndicators = {
      aligned: "candles",
      timeframe: "15m",
      session: "2026-04-02",
      partial_last: false,
      series: [{ id: "vwap", values: [100, 101, 102, 103] }],
      crosses: [],
    };

    render(() => (
      <PatternTradingViewChart
        hit={null}
        candles={bars}
        indicators={intraday}
        timeframe="15m"
      />
    ));

    const vwapSeries = mocks.createdSeries[2];
    const points = vwapSeries?.setData.mock.calls.at(-1)?.[0] as Array<{
      time: number;
      value?: number;
    }>;
    expect(points).toEqual([
      { time: toEpochSeconds(times[0]!), value: 100 },
      { time: toEpochSeconds(times[1]!), value: 101 },
      { time: toEpochSeconds(times[2]!) },
      { time: toEpochSeconds(times[3]!), value: 103 },
    ]);
  });

  it("creates one line series per indicator id and toggles visibility in place", () => {    const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
    render(() => (
      <PatternTradingViewChart
        hit={null}
        candles={CANDLES}
        indicators={INDICATORS}
        timeframe="1D"
        hiddenNames={hidden()}
      />
    ));

    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    const lineOptions = mocks.chartApi.addSeries.mock.calls
      .filter((call) => call[0] === mocks.LineSeries)
      .map(
        (call) =>
          call[1] as {
            title?: string;
            lastValueVisible?: boolean;
            priceLineVisible?: boolean;
            crosshairMarkerVisible?: boolean;
          },
      );
    expect(lineOptions.map((options) => options.title)).toEqual(["", "", "", ""]);
    expect(
      lineOptions.every(
        (options) =>
          options.lastValueVisible === false &&
          options.priceLineVisible === false &&
          options.crosshairMarkerVisible === false,
      ),
    ).toBe(true);

    const chart = screen.getByTestId("patterns-tv-chart");
    expect(chart).toHaveAttribute("data-indicator-ids", "sma20,bbUpper,bbMiddle,bbLower");
    expect(chart).toHaveAttribute("data-label-eligible-indicators", "sma20,bbMiddle");
    const eligibleLabels = chart.getAttribute("data-label-eligible-indicators") ?? "";
    expect(eligibleLabels).not.toContain("bbUpper");
    expect(eligibleLabels).not.toContain("bbLower");
    expect(chart).toHaveAttribute("data-active-indicators", "4");

    const indicatorSeries = mocks.createdSeries.slice(2);
    expect(indicatorSeries).toHaveLength(4);
    for (const series of indicatorSeries) {
      expect(series.applyOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "",
          lastValueVisible: false,
          priceLineVisible: false,
          crosshairMarkerVisible: false,
        }),
      );
    }

    const addCalls = mocks.chartApi.addSeries.mock.calls.length;
    const fitCalls = mocks.fitContent.mock.calls.length;
    setHidden(new Set(["BB"]));

    expect(mocks.chartApi.addSeries).toHaveBeenCalledTimes(addCalls);
    expect(mocks.chartApi.removeSeries).not.toHaveBeenCalled();
    expect(mocks.fitContent).toHaveBeenCalledTimes(fitCalls);
    expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-active-indicators", "1");
    const hiddenSeries = mocks.createdSeries.filter((series) =>
      series.applyOptions.mock.calls.some(
        (call) => (call[0] as { visible?: boolean })?.visible === false,
      ),
    );
    expect(hiddenSeries).toHaveLength(3);
  });

  it("refits only when the symbol/timeframe/window identity changes", () => {
    const [hit, setHit] = createSignal(makeHit());
    const [candles, setCandles] = createSignal<ChartCandle[]>(CANDLES);
    render(() => <PatternTradingViewChart hit={hit()} candles={candles()} />);

    expect(mocks.fitContent).toHaveBeenCalledTimes(1);
    setHit({ ...makeHit(), pattern_name: "Renamed" });
    expect(mocks.fitContent).toHaveBeenCalledTimes(1);

    setCandles([...CANDLES, candle("2026-04-06", 108, 110)]);
    expect(mocks.fitContent).toHaveBeenCalledTimes(2);
  });

  it("skips setData and line recreation when a rebuild produces identical content", () => {
    const [payload, setPayload] = createSignal(
      buildPatternTVData({ candles: CANDLES, hit: makeHit() }),
    );
    render(() => (
      <PatternTradingViewChart hit={makeHit()} candles={CANDLES} data={payload()} />
    ));

    const candleSeries = mocks.createdSeries[0]!;
    const volumeSeries = mocks.createdSeries[1]!;
    const candleSetData = candleSeries.setData.mock.calls.length;
    const volumeSetData = volumeSeries.setData.mock.calls.length;
    const createPriceLine = candleSeries.createPriceLine.mock.calls.length;
    const removePriceLine = candleSeries.removePriceLine.mock.calls.length;
    const addSeries = mocks.chartApi.addSeries.mock.calls.length;
    const removeSeries = mocks.chartApi.removeSeries.mock.calls.length;
    expect(candleSetData).toBeGreaterThan(0);

    // Revalidation hands us a brand-new Build result with the same content.
    setPayload(
      buildPatternTVData({
        candles: CANDLES.map((c) => ({ ...c })),
        hit: makeHit(),
      }),
    );

    expect(candleSeries.setData).toHaveBeenCalledTimes(candleSetData);
    expect(volumeSeries.setData).toHaveBeenCalledTimes(volumeSetData);
    expect(candleSeries.createPriceLine).toHaveBeenCalledTimes(createPriceLine);
    expect(candleSeries.removePriceLine).toHaveBeenCalledTimes(removePriceLine);
    expect(mocks.chartApi.addSeries).toHaveBeenCalledTimes(addSeries);
    expect(mocks.chartApi.removeSeries).toHaveBeenCalledTimes(removeSeries);
  });

  it("repaints only the price lines when only a level changes", () => {
    const base = buildPatternTVData({ candles: CANDLES, hit: makeHit() });
    const [payload, setPayload] = createSignal(base);
    render(() => (
      <PatternTradingViewChart hit={makeHit()} candles={CANDLES} data={payload()} />
    ));

    const candleSeries = mocks.createdSeries[0]!;
    const volumeSeries = mocks.createdSeries[1]!;
    const candleSetData = candleSeries.setData.mock.calls.length;
    const volumeSetData = volumeSeries.setData.mock.calls.length;
    expect(candleSeries.createPriceLine).toHaveBeenCalledTimes(1);

    setPayload({
      ...base,
      levels: [
        ...base.levels,
        { price: 123, color: "#fff", title: "Extra", lineStyle: "solid", width: 1 },
      ],
    });

    expect(candleSeries.setData).toHaveBeenCalledTimes(candleSetData);
    expect(volumeSeries.setData).toHaveBeenCalledTimes(volumeSetData);
    expect(candleSeries.createPriceLine).toHaveBeenCalledTimes(2);
  });

  it("does not call setData on an indicator whose points are unchanged", () => {
    const build = () =>
      buildPatternTVData({
        candles: CANDLES.map((c) => ({ ...c })),
        hit: null,
        indicators: INDICATORS,
        timeframe: "1D",
      });
    const [payload, setPayload] = createSignal(build());
    render(() => (
      <PatternTradingViewChart
        hit={null}
        candles={CANDLES}
        indicators={INDICATORS}
        timeframe="1D"
        data={payload()}
      />
    ));

    const indicatorSeries = mocks.createdSeries.slice(2);
    expect(indicatorSeries).toHaveLength(4);
    const before = indicatorSeries.map((series) => series.setData.mock.calls.length);
    expect(before.every((count) => count === 1)).toBe(true);

    // Same points in a brand-new data object: no indicator setData may run.
    setPayload(build());

    indicatorSeries.forEach((series, index) => {
      expect(series.setData).toHaveBeenCalledTimes(before[index]!);
    });
  });

  it("updates only the last bar when its close changes", () => {
    const [payload, setPayload] = createSignal(
      buildPatternTVData({ candles: CANDLES, hit: makeHit() }),
    );
    render(() => (
      <PatternTradingViewChart hit={makeHit()} candles={CANDLES} data={payload()} />
    ));

    const candleSeries = mocks.createdSeries[0]!;
    const volumeSeries = mocks.createdSeries[1]!;
    const candleSetData = candleSeries.setData.mock.calls.length;
    const volumeSetData = volumeSeries.setData.mock.calls.length;

    const changed = [...CANDLES.slice(0, -1), { ...CANDLES[CANDLES.length - 1]!, c: 999 }];
    setPayload(buildPatternTVData({ candles: changed, hit: makeHit() }));

    // Tail-only change: O(1) series update, not a full-series setData.
    expect(candleSeries.setData).toHaveBeenCalledTimes(candleSetData);
    expect(volumeSeries.setData).toHaveBeenCalledTimes(volumeSetData);
    expect(candleSeries.update).toHaveBeenCalledTimes(1);
    expect(volumeSeries.update).toHaveBeenCalledTimes(1);
    const updated = candleSeries.update.mock.calls.at(-1)?.[0] as { close: number };
    expect(updated.close).toBe(999);
  });

  it("keeps the full setData when history, not just the tail, changes", () => {
    const [payload, setPayload] = createSignal(
      buildPatternTVData({ candles: CANDLES, hit: makeHit() }),
    );
    render(() => (
      <PatternTradingViewChart hit={makeHit()} candles={CANDLES} data={payload()} />
    ));

    const candleSeries = mocks.createdSeries[0]!;
    const before = candleSeries.setData.mock.calls.length;

    // Rewrite an early bar: a tail update would leave the old bar painted.
    const changed = [{ ...CANDLES[0]!, c: 1 }, ...CANDLES.slice(1)];
    setPayload(buildPatternTVData({ candles: changed, hit: makeHit() }));

    expect(candleSeries.setData).toHaveBeenCalledTimes(before + 1);
    expect(candleSeries.update).not.toHaveBeenCalled();
  });

  it("extends the viewport for implied move when the user has not interacted", () => {
    mocks.rangeState.current = { from: 0, to: 10 };
    render(() => (
      <PatternTradingViewChart
        hit={null}
        candles={CANDLES}
        impliedMove={makeViewportImpliedMove()}
      />
    ));

    const last = mocks.setVisibleLogicalRange.mock.calls.at(-1)?.[0] as {
      from: number;
      to: number;
    };
    expect(last.from).toBe(0);
    // dte 10 -> futureBars = min(10, 40) + 2 = 12 past the 5 candles.
    expect(last.to).toBe(CANDLES.length + 12);
  });

  it("does not extend the viewport for implied move after a simulated user range change", () => {
    mocks.rangeState.current = { from: 0, to: 10 };
    const [im, setIm] = createSignal<ImpliedMove | null>(null);
    render(() => (
      <PatternTradingViewChart hit={null} candles={CANDLES} impliedMove={im()} />
    ));

    const fitCalls = mocks.setVisibleLogicalRange.mock.calls.length;
    expect(fitCalls).toBeGreaterThan(0);

    // User pans/zooms: the visible range moves away from the fitted range
    // and lightweight-charts notifies subscribers.
    mocks.rangeState.current = { from: 1, to: 3 };
    for (const handler of Array.from(mocks.visibleRangeHandlers)) handler();

    setIm(makeViewportImpliedMove());

    expect(mocks.setVisibleLogicalRange).toHaveBeenCalledTimes(fitCalls);
  });

  it("signatures identical content equally and any last-bar/level change unequally", () => {
    const base = buildPatternTVData({ candles: CANDLES, hit: makeHit() });
    const same = buildPatternTVData({
      candles: CANDLES.map((c) => ({ ...c })),
      hit: makeHit(),
    });
    expect(patternChartDataSignature(same)).toBe(patternChartDataSignature(base));

    const lastChanged = buildPatternTVData({
      candles: [...CANDLES.slice(0, -1), { ...CANDLES[CANDLES.length - 1]!, c: 999 }],
      hit: makeHit(),
    });
    expect(patternChartDataSignature(lastChanged)).not.toBe(patternChartDataSignature(base));

    const levelChanged: typeof base = {
      ...base,
      levels: [
        ...base.levels,
        { price: 123, color: "#fff", title: "Extra", lineStyle: "solid", width: 1 },
      ],
    };
    expect(patternChartDataSignature(levelChanged)).not.toBe(patternChartDataSignature(base));
    expect(logicalRangesEqual({ from: 1.2, to: 5 }, { from: 1, to: 5.4 })).toBe(true);
    expect(logicalRangesEqual({ from: 1, to: 5 }, { from: 3, to: 5 })).toBe(false);
    expect(logicalRangesEqual(null, { from: 1, to: 5 })).toBe(false);
  });

  it("pads the initial logical range so edge tick labels are not clipped", () => {
    render(() => <PatternTradingViewChart hit={null} candles={CANDLES} />);

    expect(mocks.fitContent).toHaveBeenCalledTimes(1);
    const range = mocks.setVisibleLogicalRange.mock.calls.at(-1)?.[0] as {
      from: number;
      to: number;
    };
    expect(range).toBeDefined();
    expect(range.from).toBeLessThan(0);
    const lastIndex = CANDLES.length - 1;
    expect(range.to).toBeGreaterThan(lastIndex + 12);
    const span = range.to - range.from;
    const plotWidth = mocks.timeScaleWidth();
    expect((-range.from / span) * plotWidth).toBeGreaterThanOrEqual(18);
    expect(((range.to - lastIndex) / span) * plotWidth).toBeGreaterThanOrEqual(18);
  });

  it("frames the selected pattern window instead of the whole candle set", () => {
    const many = Array.from({ length: 120 }, (_, index) =>
      candle(new Date(Date.UTC(2026, 0, 1 + index)).toISOString(), 100 + index, 101 + index),
    );
    const start = 60;
    const end = 66;
    const hit: PatternHitDTO = {
      ...makeHit(),
      trendlines: [
        [
          { t: many[start]!.t, price: 160 },
          { t: many[end]!.t, price: 166 },
        ],
      ],
      key_points: [],
      pivots: [],
    };
    render(() => <PatternTradingViewChart hit={hit} candles={many} />);

    const range = mocks.setVisibleLogicalRange.mock.calls.at(-1)?.[0] as {
      from: number;
      to: number;
    };
    expect(range.from).toBeGreaterThan(40);
    expect(range.to).toBeLessThan(90);
    expect(range.to - range.from).toBeLessThan(30);
    const width = Number(
      screen.getByTestId("patterns-tv-chart").getAttribute("data-pattern-fit-px"),
    );
    expect(width).toBeGreaterThanOrEqual(PATTERN_FIT_MIN_WIDTH_PX);
  });

  it("labels every key point on the chart and maps harmonic pivots to X/A/B/C/D", () => {
    const points = CANDLES.slice(0, 5).map((bar, index) => ({
      t: bar.t,
      price: 100 + index,
      label: index % 2 === 0 ? "H1" : "L1",
      tone: (index % 2 === 0 ? "bear" : "bull") as "bear" | "bull",
      kind: (index % 2 === 0 ? "high" : "low") as "high" | "low",
    }));
    const hit: PatternHitDTO = {
      ...makeHit(),
      family: "harmonic",
      pattern_id: "gartley",
      key_points: points,
      pivots: [],
    };
    render(() => <PatternTradingViewChart hit={hit} candles={CANDLES} />);

    const shown = mocks.setMarkers.mock.calls.at(-1)?.[0] as TVMarker[];
    const keyPoints = shown.filter((marker) => marker.group === "keypoints");
    expect(keyPoints.map((marker) => marker.text)).toEqual(["X", "A", "B", "C", "D"]);
    expect(keyPoints.every((marker) => marker.shape === "circle")).toBe(true);
  });

  it("paints volume in the candle family instead of an unrelated green/red", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    const volumeData = mocks.createdSeries[1]?.setData.mock.calls[0]?.[0] as Array<{
      color: string;
    }>;
    // First candle closes up, second closes down.
    expect(volumeData[0]?.color).toBe(withAlpha(palette.MARKER_BORDER, 0.35));
    expect(volumeData[1]?.color).toBe(withAlpha(palette.SCALE_BLUE[6]!, 0.55));
  });

  it("names the chart canvas and exposes a summary without target/stop", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    const root = screen.getByTestId("patterns-tv-chart");
    const canvasHost = root.querySelector('[role="img"]');
    expect(canvasHost).not.toBeNull();
    const label = canvasHost?.getAttribute("aria-label") ?? "";
    expect(label).toContain("IRCON");
    expect(label).toContain("Falling Wedge");
    const summary = screen.getByTestId("patterns-tv-chart-summary");
    expect(summary).toHaveClass("sr-only");
    expect(canvasHost?.getAttribute("aria-describedby")).toBe(summary.id);
    expect(summary.textContent).toContain("IRCON");
    expect(summary.textContent).toContain("breakout");
    expect(summary.textContent).not.toMatch(/Target|Stop/);
  });

  it("renders a 2×3-point channel as exactly two non-crossing straight boundaries", () => {
    const base = buildPatternTVData({ candles: CANDLES, hit: null });
    const [t0, t1, t2] = base.candles.map((bar) => bar.time);
    const channel = {
      ...base,
      lines: [
        {
          points: [
            { time: t0!, value: 10 },
            { time: t1!, value: 9 },
            { time: t2!, value: 14 },
          ],
          color: "#C9A227",
          dashed: false,
          width: 2,
          name: "Ascending Channel",
        },
        {
          points: [
            { time: t0!, value: 8 },
            { time: t1!, value: 11 },
            { time: t2!, value: 12 },
          ],
          color: "#C9A227",
          dashed: false,
          width: 2,
          name: "Ascending Channel",
        },
      ],
    };
    render(() => <PatternTradingViewChart hit={null} candles={CANDLES} data={channel} />);

    // Candle + volume are the first two series; the boundaries follow.
    const boundaries = mocks.createdSeries.slice(2);
    expect(boundaries).toHaveLength(2);
    const drawn = boundaries.map(
      (series) => series.setData.mock.calls.at(-1)?.[0] as Array<{ time: number; value: number }>,
    );
    expect(drawn.every((points) => points.length === 2)).toBe(true);
    const [upper, lower] = drawn as [
      Array<{ time: number; value: number }>,
      Array<{ time: number; value: number }>,
    ];
    const orient = (
      p: { time: number; value: number },
      q: { time: number; value: number },
      r: { time: number; value: number },
    ) => Math.sign((q.time - p.time) * (r.value - p.value) - (q.value - p.value) * (r.time - p.time));
    const crossing =
      orient(upper[0]!, upper[1]!, lower[0]!) !== orient(upper[0]!, upper[1]!, lower[1]!) &&
      orient(lower[0]!, lower[1]!, upper[0]!) !== orient(lower[0]!, lower[1]!, upper[1]!);
    expect(crossing).toBe(false);
  });

  it("re-runs the identity fit at real width when the mount fit ran at a tiny pane width", async () => {
    // Host not laid out at mount: the time scale reports ~0 width, so the
    // padded range is null and only the fallback fitContent runs — at
    // minimum bar spacing, which the later resize keeps (right-edge
    // sliver). The ResizeObserver must re-fit once a real width arrives.
    class CapturingRO {
      static instances: CapturingRO[] = [];
      readonly callback: (entries: unknown[], observer: unknown) => void;
      readonly targets: Element[] = [];
      constructor(callback: (entries: unknown[], observer: unknown) => void) {
        this.callback = callback;
        CapturingRO.instances.push(this);
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      unobserve() {}
      disconnect() {}
      emit(width: number, height: number) {
        this.callback([{ contentRect: { width, height } }], this);
      }
    }
    vi.stubGlobal("ResizeObserver", CapturingRO);
    CapturingRO.instances = [];
    mocks.timeScaleWidth.mockReturnValue(0);
    try {
      render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
      expect(mocks.fitContent).toHaveBeenCalledTimes(1);
      expect(mocks.setVisibleLogicalRange).not.toHaveBeenCalled();

      mocks.timeScaleWidth.mockReturnValue(300);
      const ro = CapturingRO.instances[0]!;
      expect(ro).toBeTruthy();
      ro.emit(880, 340);
      // The refit runs on the next animation frame, once the engine pane
      // reports a real width (its own auto-size resize lands after RO).
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(mocks.fitContent).toHaveBeenCalledTimes(2);
      expect(mocks.setVisibleLogicalRange).toHaveBeenCalledTimes(1);
    } finally {
      mocks.timeScaleWidth.mockReturnValue(300);
      vi.unstubAllGlobals();
    }
  });

  it("filters crosses to the visible logical range and keeps pattern markers", () => {
    const many = Array.from({ length: 15 }, (_, index) =>
      candle(`2026-05-${String(index + 1).padStart(2, "0")}`, 100 + index, 101 + index),
    );
    const base = buildPatternTVData({ candles: many, hit: null });
    const markers: TVMarker[] = [
      {
        time: base.candles[0]!.time,
        position: "inBar",
        shape: "circle",
        color: "#fff",
        text: "P",
        group: "pivots",
      },
      ...base.candles.map((candlePoint, index) => ({
        time: candlePoint.time,
        position: index % 2 === 0 ? ("belowBar" as const) : ("aboveBar" as const),
        shape: "square" as const,
        color: "#0f0",
        text: index % 2 === 0 ? "GC" : "DC",
        group: "crosses" as const,
        legendName: "Crosses",
      })),
    ];
    mocks.rangeState.current = { from: 10, to: 12 };

    render(() => <PatternTradingViewChart hit={null} candles={many} data={{ ...base, markers }} />);

    const shown = mocks.setMarkers.mock.calls.at(-1)?.[0] as TVMarker[];
    expect(shown.filter((marker) => marker.group === "crosses")).toHaveLength(3);
    expect(shown.filter((marker) => marker.group === "pivots")).toHaveLength(1);
    expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-visible-crosses", "3");
  });

  it("drops GC/DC text from compact markers but keeps their colored shapes", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
    try {
      const many = Array.from({ length: 15 }, (_, index) =>
        candle(`2026-05-${String(index + 1).padStart(2, "0")}`, 100 + index, 101 + index),
      );
      const base = buildPatternTVData({ candles: many, hit: null });
      const markers: TVMarker[] = base.candles.map((candlePoint, index) => ({
        time: candlePoint.time,
        position: index % 2 === 0 ? ("belowBar" as const) : ("aboveBar" as const),
        shape: "square" as const,
        color: "#0f0",
        text: index % 2 === 0 ? "GC" : "DC",
        group: "crosses" as const,
        legendName: "Crosses",
      }));

      render(() => <PatternTradingViewChart hit={null} candles={many} data={{ ...base, markers }} />);

      const shown = mocks.setMarkers.mock.calls.at(-1)?.[0] as TVMarker[];
      expect(shown).toHaveLength(12);
      expect(shown.every((marker) => marker.text === "")).toBe(true);
      expect(
        shown.every(
          (marker) =>
            marker.group === "crosses" &&
            marker.shape === "square" &&
            marker.color === "#0f0" &&
            (marker.position === "belowBar" || marker.position === "aboveBar"),
        ),
      ).toBe(true);
      expect(shown.some((marker) => marker.position === "belowBar")).toBe(true);
      expect(shown.some((marker) => marker.position === "aboveBar")).toBe(true);
    } finally {
      width.mockRestore();
    }
  });

  it("keeps GC/DC text on wide charts", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1600);
    try {
      const many = Array.from({ length: 15 }, (_, index) =>
        candle(`2026-05-${String(index + 1).padStart(2, "0")}`, 100 + index, 101 + index),
      );
      const base = buildPatternTVData({ candles: many, hit: null });
      const markers: TVMarker[] = base.candles.map((candlePoint, index) => ({
        time: candlePoint.time,
        position: "belowBar",
        shape: "square",
        color: "#0f0",
        text: index % 2 === 0 ? "GC" : "DC",
        group: "crosses",
        legendName: "Crosses",
      }));

      render(() => <PatternTradingViewChart hit={null} candles={many} data={{ ...base, markers }} />);

      const shown = mocks.setMarkers.mock.calls.at(-1)?.[0] as TVMarker[];
      expect(shown).toHaveLength(12);
      expect(shown.every((marker) => marker.text === "GC" || marker.text === "DC")).toBe(true);
      expect(shown.every((marker) => marker.shape === "square")).toBe(true);
    } finally {
      width.mockRestore();
    }
  });

  it("caps unbounded crosses at the 12 most recent and skips the partial last bar", () => {
    const many = Array.from({ length: 15 }, (_, index) =>
      candle(`2026-05-${String(index + 1).padStart(2, "0")}`, 100 + index, 101 + index),
    );
    const last = many[many.length - 1]!;
    const partial = [...many.slice(0, -1), { ...last, is_partial: true }];
    const base = buildPatternTVData({ candles: partial, hit: null });
    const markers: TVMarker[] = base.candles.map((candlePoint) => ({
      time: candlePoint.time,
      position: "belowBar",
      shape: "square",
      color: "#0f0",
      text: "GC",
      group: "crosses",
      legendName: "Crosses",
    }));

    render(() => (
      <PatternTradingViewChart hit={null} candles={partial} data={{ ...base, markers }} />
    ));

    const shown = mocks.setMarkers.mock.calls.at(-1)?.[0] as TVMarker[];
    expect(shown).toHaveLength(12);
    expect(shown.some((marker) => marker.time === last.time)).toBe(false);
    expect(shown[0]?.time).toBe(base.candles[2]?.time);
    expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-visible-crosses", "12");
  });

  it("attaches the zone primitive once, updates it on toggle and detaches on unmount", () => {
    const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
    const { unmount } = render(() => (
      <PatternTradingViewChart
        hit={null}
        candles={CANDLES}
        srZones={SR_ZONES}
        hiddenNames={hidden()}
      />
    ));

    const candleSeries = mocks.createdSeries[0]!;
    expect(candleSeries.attachPrimitive).toHaveBeenCalledTimes(1);
    const primitive = candleSeries.attachPrimitive.mock.calls[0]?.[0] as ZoneBandPrimitive;
    expect(primitive).toBeInstanceOf(ZoneBandPrimitive);
    expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-visible-zones", "2");

    const setZones = vi.spyOn(primitive, "setZones");
    setHidden(new Set(["Support"]));
    expect(setZones).toHaveBeenCalledTimes(1);
    expect(setZones.mock.calls[0]?.[0]).toMatchObject([
      { kind: "resistance", legendName: "Resistance" },
    ]);
    expect(candleSeries.attachPrimitive).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-visible-zones", "1");

    unmount();
    expect(candleSeries.detachPrimitive).toHaveBeenCalledWith(primitive);
  });

  it("mounts when the chart double does not support series primitives", () => {
    const candleSeries = {
      setData: vi.fn(),
      createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
      removePriceLine: vi.fn(),
      applyOptions: vi.fn(),
      priceScale: () => ({ applyOptions: mocks.applyPriceScaleOptions }),
    };
    mocks.chartApi.addSeries.mockImplementationOnce(() => candleSeries as never);

    const { unmount } = render(() => (
      <PatternTradingViewChart
        hit={makeHit()}
        candles={CANDLES}
        indicators={INDICATORS}
        timeframe="1D"
      />
    ));

    expect(candleSeries.setData).toHaveBeenCalledTimes(1);
    expect(mocks.setMarkers).toHaveBeenCalled();
    const chart = screen.getByTestId("patterns-tv-chart");
    expect(chart).toHaveAttribute("data-indicator-ids", "sma20,bbUpper,bbMiddle,bbLower");
    expect(chart).toHaveAttribute("data-active-indicators", "4");
    expect(() => unmount()).not.toThrow();
  });

  it("formats the time axis and crosshair in IST (not the raw UTC epoch)", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    const options = mocks.createChart.mock.calls[0]?.[1] as {
      timeScale: { tickMarkFormatter: (t: number, k: number) => string };
      localization: { timeFormatter: (t: number) => string };
    };
    const epoch = Date.parse("2026-05-04T03:50:00+00:00") / 1000; // 09:20 IST
    expect(options.timeScale.tickMarkFormatter(epoch, 3)).toBe("09:20"); // Time
    expect(options.timeScale.tickMarkFormatter(epoch, 2)).toBe("04"); // DayOfMonth
    expect(options.localization.timeFormatter(epoch)).toBe("04 May, 09:20");
  });

  it("formats the time axis and crosshair in the requested market zone", () => {
    render(() => (
      <PatternTradingViewChart
        hit={makeHit()}
        candles={CANDLES}
        timeZone="America/New_York"
      />
    ));
    const options = mocks.createChart.mock.calls[0]?.[1] as {
      timeScale: { tickMarkFormatter: (t: number, k: number) => string };
      localization: { timeFormatter: (t: number) => string };
    };
    const epoch = Date.parse("2026-11-16T14:49:00-05:00") / 1000; // 14:49 EST
    expect(options.timeScale.tickMarkFormatter(epoch, 3)).toBe("14:49"); // Time
    expect(options.timeScale.tickMarkFormatter(epoch, 2)).toBe("16"); // DayOfMonth
    expect(options.localization.timeFormatter(epoch)).toBe("16 Nov, 14:49");
  });

  it("formats the price axis/crosshair numbers with en-IN by default", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    const options = mocks.createChart.mock.calls[0]?.[1] as {
      localization: { locale: string };
    };
    expect(options.localization.locale).toBe("en-IN");
  });

  it("formats the price axis/crosshair numbers with en-US for a US market", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} market="usa" />);
    const options = mocks.createChart.mock.calls[0]?.[1] as {
      localization: { locale: string };
    };
    expect(options.localization.locale).toBe("en-US");
  });

  it("rebinds the axis locale when the market changes without recreating the chart", () => {
    const [market, setMarket] = createSignal<"india" | "usa">("india");
    render(() => (
      <PatternTradingViewChart hit={makeHit()} candles={CANDLES} market={market()} />
    ));
    expect(mocks.createChart).toHaveBeenCalledTimes(1);

    setMarket("usa");
    expect(mocks.chartApi.applyOptions).toHaveBeenCalledWith(
      expect.objectContaining({ localization: expect.objectContaining({ locale: "en-US" }) }),
    );
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
  });

  it("fades a partial last candle and badges it with the canonical hit status", () => {
    const last = CANDLES[CANDLES.length - 1]!;
    const partial = [...CANDLES.slice(0, -1), { ...last, is_partial: true }];
    render(() => <PatternTradingViewChart hit={makeHit()} candles={partial} />);

    expect(screen.getByTestId("patterns-tv-chart")).toHaveAttribute("data-partial", "true");
    // Overlay status word is the dock panel's canonical label (confirmed hit
    // here), never a hard-coded "Forming" — partial-ness lives in the title.
    const badge = screen.getByTestId("patterns-tv-partial-badge");
    expect(badge).toHaveTextContent("CONFIRMED");
    expect(badge).toHaveAttribute("title", expect.stringMatching(/still forming/));

    const candleData = mocks.createdSeries[0]?.setData.mock.calls[0]?.[0] as Array<{
      time: number;
      color?: string;
      borderColor?: string;
      wickColor?: string;
    }>;
    const faded = candleData.filter((c) => c.color != null);
    expect(faded).toHaveLength(1);
    expect(faded[0]?.time).toBe(Math.max(...candleData.map((c) => c.time)));
    expect(faded[0]?.color).toMatch(/^rgba\(/);
    expect(faded[0]?.borderColor).toBe(faded[0]?.color);
    expect(faded[0]?.wickColor).toBe(faded[0]?.color);
  });

  it("overlay pill for a failed hit reads FAILED, matching the panel label", () => {
    const last = CANDLES[CANDLES.length - 1]!;
    const partial = [...CANDLES.slice(0, -1), { ...last, is_partial: true }];
    render(() => (
      <PatternTradingViewChart hit={{ ...makeHit(), status: "failed", display_status: null }} candles={partial} />
    ));

    const badge = screen.getByTestId("patterns-tv-partial-badge");
    expect(badge).toHaveTextContent("FAILED");
    expect(badge.textContent).not.toMatch(/forming/i);
    expect(badge).toHaveAttribute("title", expect.stringMatching(/still forming/));
  });

  it("overlay pill without a hit still names the partial bar", () => {
    const last = CANDLES[CANDLES.length - 1]!;
    const partial = [...CANDLES.slice(0, -1), { ...last, is_partial: true }];
    render(() => <PatternTradingViewChart hit={null} candles={partial} />);

    expect(screen.getByTestId("patterns-tv-partial-badge")).toHaveTextContent(/forming/i);
  });

  it("leaves completed candles untouched and shows no badge", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);

    expect(screen.queryByTestId("patterns-tv-partial-badge")).toBeNull();
    expect(screen.getByTestId("patterns-tv-chart")).not.toHaveAttribute("data-partial");
    const candleData = mocks.createdSeries[0]?.setData.mock.calls[0]?.[0] as Array<{
      color?: string;
    }>;
    expect(candleData.every((c) => c.color == null)).toBe(true);
  });

  it("does not crash when is_partial is absent or candles are empty", () => {
    expect(() =>
      render(() => <PatternTradingViewChart hit={null} candles={CANDLES} />),
    ).not.toThrow();
    cleanup();
    mocks.createdSeries.length = 0;
    expect(() => render(() => <PatternTradingViewChart hit={null} candles={[]} />)).not.toThrow();
    expect(screen.queryByTestId("patterns-tv-partial-badge")).toBeNull();
  });

  /**
   * Real 2D context for the overlay canvas plus a laid-out parent rect, so the
   * draw pass reaches the labels instead of bailing at the happy-dom canvas.
   * `draws.count` counts `setTransform`, called exactly once per full paint.
   */
  const mockOverlayCanvas = () => {
    const draws = { count: 0 };
    const ctx = {
      setTransform: vi.fn(() => {
        draws.count += 1;
      }),
      clearRect: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      fillText: vi.fn(),
    };
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 800,
      height: 400,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 400,
      toJSON: () => ({}),
    } as DOMRect);
    const ctxSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as never);
    return {
      draws,
      restore: () => {
        rectSpy.mockRestore();
        ctxSpy.mockRestore();
      },
    };
  };

  const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 40));

  it("coalesces a data + hidden repaint into one overlay frame", async () => {
    const { draws, restore } = mockOverlayCanvas();
    try {
      const [payload, setPayload] = createSignal(
        buildPatternTVData({ candles: CANDLES, hit: makeHit() }),
      );
      const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
      render(() => (
        <PatternTradingViewChart
          hit={makeHit()}
          candles={CANDLES}
          data={payload()}
          hiddenNames={hidden()}
        />
      ));
      await nextFrame();
      draws.count = 0;

      setPayload(
        buildPatternTVData({ candles: CANDLES.map((c) => ({ ...c })), hit: makeHit() }),
      );
      setHidden(new Set(["Falling Wedge"]));
      // Both effects only schedule: nothing paints before the frame.
      expect(draws.count).toBe(0);

      await nextFrame();
      // One coalesced paint for the data + hidden change (was three: the two
      // synchronous effect paints plus the range callback's animation frame).
      expect(draws.count).toBe(1);
    } finally {
      restore();
    }
  });

  it("skips offscreen zones before any coordinate conversion", async () => {
    const { restore } = mockOverlayCanvas();
    try {
      mocks.rangeState.current = { from: 2, to: 4 };
      const offscreen: SRZone = {
        kind: "support",
        top: 110,
        bottom: 100,
        start_date: CANDLES[0]!.t,
        end_date: CANDLES[0]!.t,
        touches: 1,
        score: 0.5,
      };
      const visible: SRZone = {
        kind: "resistance",
        top: 108,
        bottom: 102,
        start_date: CANDLES[2]!.t,
        end_date: CANDLES[4]!.t,
        touches: 1,
        score: 0.5,
      };
      render(() => (
        <PatternTradingViewChart hit={null} candles={CANDLES} srZones={[offscreen, visible]} />
      ));
      await nextFrame();

      const epoch = (value: string) => toEpochSeconds(value);
      const timeArgs = mocks.timeToCoordinate.mock.calls.map(([time]) => time as number);
      const priceArgs = mocks.priceToCoordinate.mock.calls.map(([price]) => price as number);
      // The band outside the visible logical range costs no conversions.
      expect(timeArgs).not.toContain(epoch(offscreen.start_date!));
      expect(timeArgs).not.toContain(epoch(offscreen.end_date!));
      expect(priceArgs).not.toContain(offscreen.top);
      expect(priceArgs).not.toContain(offscreen.bottom);
      // The on-screen band still converts and paints.
      expect(timeArgs).toContain(epoch(visible.start_date!));
      expect(priceArgs).toContain(visible.top);
    } finally {
      restore();
    }
  });
});

describe("layoutIndicatorTags", () => {
  const measure = (text: string) => text.length * 8 + 8;
  const CANDIDATES: IndicatorTagCandidate[] = [
    { id: "sma20", label: "SMA20", color: "#4D99FF", y: 40 },
    { id: "sma50", label: "SMA50", color: "#D9902A", y: 80 },
    { id: "sma200", label: "SMA200", color: "#9772FF", y: 120 },
    { id: "bbMiddle", label: "BB", color: "#0FB5D9", y: 160 },
    { id: "vwap", label: "VWAP", color: "#F2EDD3", y: 200 },
  ];

  it.each([
    { name: "1600", paneWidth: 1400, paneHeight: 800, gutterLeft: 1220, lastBarX: 1216 },
    { name: "390", paneWidth: 300, paneHeight: 560, gutterLeft: 246, lastBarX: 240 },
  ])(
    "keeps every $name tag right of the newest bar and inside the pane",
    ({ paneWidth, paneHeight, gutterLeft, lastBarX }) => {
      const { tags } = layoutIndicatorTags(CANDIDATES, {
        paneWidth,
        paneHeight,
        gutterLeft,
        measure,
      });

      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(tag.x).toBeGreaterThan(lastBarX);
        expect(tag.x).toBeGreaterThanOrEqual(gutterLeft);
        expect(tag.x + tag.w).toBeLessThanOrEqual(paneWidth);
        expect(tag.y).toBeGreaterThanOrEqual(0);
        expect(tag.y + tag.h).toBeLessThanOrEqual(paneHeight);
      }
    },
  );

  it("places SMA20 individually on a wide chart", () => {
    const { tags, compact } = layoutIndicatorTags(CANDIDATES, {
      paneWidth: 1400,
      paneHeight: 800,
      gutterLeft: 1220,
      measure,
    });

    expect(compact).toBe(false);
    expect(tags.map((tag) => tag.id)).toEqual([
      "sma20",
      "sma50",
      "sma200",
      "bbMiddle",
      "vwap",
    ]);
  });

  it("merges a narrow 4–5 tag rail to at most two rows without dropping SMA20", () => {
    const { tags, compact } = layoutIndicatorTags(CANDIDATES, {
      paneWidth: 300,
      paneHeight: 560,
      gutterLeft: 246,
      measure,
    });

    expect(compact).toBe(true);
    expect(tags.map((tag) => tag.label)).toEqual(["MAs", "BB"]);
    expect(tags[0]?.id).toBe("mas");
  });

  it("skips tags when even the compact rail cannot fit the gutter", () => {
    const { tags, compact } = layoutIndicatorTags(CANDIDATES, {
      paneWidth: 300,
      paneHeight: 560,
      gutterLeft: 276,
      measure,
    });

    expect(compact).toBe(true);
    expect(tags).toEqual([]);
  });
});

describe("layoutZoneLabel", () => {
  const measure = (text: string) => text.length * 7 + 8;
  const candidate = (overrides: Partial<ZoneLabelCandidate> = {}): ZoneLabelCandidate => ({
    fullText: "S 264.27 ×12",
    compactText: "S 264.3",
    xStart: 20,
    topY: 100,
    bottomY: 130,
    ...overrides,
  });
  const geometry = (overrides: Record<string, unknown> = {}) => ({
    chartWidth: 1600,
    paneWidth: 1000,
    paneHeight: 600,
    measure,
    ...overrides,
  });

  it("skips bands shorter than 12 px but labels a 12 px band", () => {
    expect(layoutZoneLabel(candidate({ bottomY: 111 }), geometry())).toBeNull();
    expect(layoutZoneLabel(candidate({ bottomY: 112 }), geometry())).not.toBeNull();
  });

  it("uses the compact label below 640 px and the full label on wide charts", () => {
    const compact = layoutZoneLabel(candidate(), geometry({ chartWidth: 390, paneWidth: 300 }));
    expect(compact?.text).toBe("S 264.3");
    expect(compact?.compact).toBe(true);

    const full = layoutZoneLabel(candidate(), geometry());
    expect(full?.text).toBe("S 264.27 ×12");
    expect(full?.compact).toBe(false);
  });

  it("shortens an over-wide full label instead of dropping it", () => {
    const placement = layoutZoneLabel(
      candidate({ fullText: "S ".padEnd(120, "9"), compactText: "S 264.3" }),
      geometry({ paneWidth: 200 }),
    );
    expect(placement).not.toBeNull();
    expect(placement?.text).toBe("S 264.3");
    expect((placement?.w ?? 0) / 200).toBeLessThanOrEqual(0.45);
  });

  it("clamps labels inside the plot and pane", () => {
    const right = layoutZoneLabel(candidate({ xStart: 990 }), geometry());
    expect(right).not.toBeNull();
    expect(right!.x + right!.w).toBeLessThanOrEqual(1000 - ZONE_LABEL_RIGHT_GUTTER);
    expect(right!.x).toBeGreaterThanOrEqual(0);

    const left = layoutZoneLabel(candidate({ xStart: -80 }), geometry());
    expect(left?.x).toBe(0);

    const top = layoutZoneLabel(candidate({ topY: -100, bottomY: -80 }), geometry());
    expect(top?.y).toBe(0);

    const bottom = layoutZoneLabel(
      candidate({ topY: 590, bottomY: 620 }),
      geometry({ paneHeight: 600 }),
    );
    expect(bottom!.y + bottom!.h).toBeLessThanOrEqual(600);
  });

  it("can lower the 12 px gate so tiny 1W/1M bands label too", () => {
    const tiny = candidate({ topY: 100, bottomY: 103 });
    expect(
      layoutZoneLabel(tiny, geometry({ chartWidth: 390, paneWidth: 300, minBandHeight: 0 })),
    ).not.toBeNull();
  });
});

describe("priceRangeIncludingLevels", () => {
  it("expands the visible range so every level fits", () => {
    const range = priceRangeIncludingLevels({ from: 1900, to: 2000 }, [1272.6, 2079]);
    expect(range).not.toBeNull();
    expect(range!.from).toBeLessThan(1272.6);
    expect(range!.to).toBeGreaterThan(2079);
  });

  it("keeps an already-wide range and ignores invalid prices", () => {
    const range = priceRangeIncludingLevels({ from: 1000, to: 2200 }, [Number.NaN, -5, 1990]);
    expect(range!.from).toBeLessThanOrEqual(1000);
    expect(range!.to).toBeGreaterThanOrEqual(2200);
  });

  it("falls back to the level bounds when no visible range exists", () => {
    expect(priceRangeIncludingLevels(null, [120, 80])).toEqual({ from: 78.4, to: 121.6 });
  });
});

describe("initialVisibleLogicalRange", () => {
  it("keeps rightOffset and adds at least 18 px of whitespace at both edges", () => {
    const range = initialVisibleLogicalRange(500, 12, 300);
    expect(range).not.toBeNull();
    const { from, to } = range!;
    const span = to - from;
    const leftPad = (-from / span) * 300;
    const rightPad = ((to - 499) / span) * 300;
    expect(leftPad).toBeGreaterThanOrEqual(18);
    expect(rightPad).toBeGreaterThanOrEqual(18);
    expect(to - 499).toBeGreaterThanOrEqual(12);
  });

  it("caps a compact window to the last ~300 bars and preserves edge padding", () => {
    const paneWidth = 300;
    const lastIndex = 499;
    const range = initialVisibleLogicalRange(500, 12, paneWidth, 18, { chartWidth: 390 })!;
    const span = range.to - range.from;
    expect(span).toBeLessThanOrEqual(COMPACT_INITIAL_BAR_CAP);
    expect(range.from).toBeGreaterThan(0);
    // Older bars stay in the dataset: panning left reveals them.
    const padBars = range.to - lastIndex - 12;
    const leftPad = (padBars / span) * paneWidth;
    const rightPad = ((range.to - lastIndex) / span) * paneWidth;
    expect(padBars).toBeGreaterThan(0);
    expect(leftPad).toBeGreaterThanOrEqual(18);
    expect(rightPad).toBeGreaterThanOrEqual(18);

    const full = initialVisibleLogicalRange(500, 12, paneWidth)!;
    expect(span).toBeLessThan(full.to - full.from);
  });

  it("falls back to the full fit when the chart width is missing or invalid", () => {
    const full = initialVisibleLogicalRange(500, 12, 300)!;
    expect(initialVisibleLogicalRange(500, 12, 300, 18, { chartWidth: 0 })).toEqual(full);
    expect(initialVisibleLogicalRange(500, 12, 300, 18, { chartWidth: Number.NaN })).toEqual(full);
    expect(initialVisibleLogicalRange(500, 12, 300, 18, {})).toEqual(full);
  });

  it("keeps the full fit for compact charts that have fewer bars than the cap", () => {
    expect(initialVisibleLogicalRange(120, 12, 300, 18, { chartWidth: 390 })).toEqual(
      initialVisibleLogicalRange(120, 12, 300, 18),
    );
  });

  it("skips padding when there are no bars or no plot width", () => {
    expect(initialVisibleLogicalRange(0, 12, 300)).toBeNull();
    expect(initialVisibleLogicalRange(500, 12, 30)).toBeNull();
  });
});

describe("patternFitLogicalRange", () => {
  it("keeps the pattern at the minimum width with a small pad of context", () => {
    const fit = patternFitLogicalRange({
      startIndex: 60,
      endIndex: 66,
      barCount: 120,
      paneWidth: 520,
      rightOffset: 12,
    })!;
    expect(fit.patternWidthPx).toBeGreaterThanOrEqual(PATTERN_FIT_MIN_WIDTH_PX);
    expect(fit.from).toBeLessThan(60);
    expect(fit.to).toBeGreaterThan(66);
  });

  it("caps the visible span so bars stay at MIN_BAR_SPACING_PX", () => {
    const fit = patternFitLogicalRange({
      startIndex: 10,
      endIndex: 210,
      barCount: 400,
      paneWidth: 520,
      rightOffset: 12,
    })!;
    expect(fit.to - fit.from).toBeLessThanOrEqual(Math.floor(520 / MIN_BAR_SPACING_PX));
  });

  it("clamps the window to the data and its right offset", () => {
    const fit = patternFitLogicalRange({
      startIndex: 118,
      endIndex: 119,
      barCount: 120,
      paneWidth: 300,
      rightOffset: 12,
    })!;
    expect(fit.from).toBeGreaterThanOrEqual(-2);
    expect(fit.to).toBeLessThanOrEqual(119 + 12 + 1);
  });

  it("returns null for invalid input", () => {
    expect(
      patternFitLogicalRange({
        startIndex: 0,
        endIndex: 0,
        barCount: 0,
        paneWidth: 300,
      }),
    ).toBeNull();
    expect(
      patternFitLogicalRange({
        startIndex: Number.NaN,
        endIndex: 3,
        barCount: 10,
        paneWidth: 300,
      }),
    ).toBeNull();
  });
});

describe("initialBarBudget", () => {
  it("shrinks a compact window so bars keep their spacing", () => {
    expect(initialBarBudget(390, 390)).toBe(Math.floor(390 / MIN_BAR_SPACING_PX));
    expect(initialBarBudget(1250, 1250)).toBe(COMPACT_INITIAL_BAR_CAP);
  });
});

describe("patternGuidesFor", () => {
  it("maps breakout to a solid white line and never emits target/stop", () => {
    const guides = patternGuidesFor(makeHit());
    expect(guides.map((guide) => guide.name)).toEqual(["Breakout"]);
    expect(guides.map((guide) => guide.lineStyle)).toEqual(["solid"]);
    expect(guides[0]?.color).toBe(palette.MARKER_BORDER);
    expect(guides.some((guide) => guide.name === "Target" || guide.name === "Stop")).toBe(false);
  });

  it("adds a distinct trigger/neckline and collapses duplicate prices", () => {
    const guides = patternGuidesFor({
      ...makeHit(),
      breakout_level: 1064,
      trigger_upper: 1112.9,
      trigger_lower: 1064,
    });
    expect(guides.map((guide) => guide.name)).toEqual(["Breakout", "Trigger"]);
    const deduped = patternGuidesFor({
      ...makeHit(),
      breakout_level: 100,
      trigger_upper: 100,
      trigger_lower: null,
    });
    expect(deduped).toHaveLength(1);
  });

  it("returns nothing without a hit", () => {
    expect(patternGuidesFor(null)).toEqual([]);
  });
});

describe("harmonic helpers", () => {
  it("parses ratio labels from notes and ignores non-ratio fractions", () => {
    expect(
      parseHarmonicRatios("gartley; B/XA 0.64 C/AB 0.64 D/XA 0.79; forming"),
    ).toEqual(["B/XA 0.64", "C/AB 0.64", "D/XA 0.79"]);
    expect(parseHarmonicRatios("inverse W; tops 1113/1111 (0.20% apart)")).toEqual([]);
    expect(parseHarmonicRatios(null)).toEqual([]);
  });

  it("maps 4/5-point harmonics to A/B/C/D and X/A/B/C/D", () => {
    expect(harmonicKeyPointLabels(4)).toEqual(["A", "B", "C", "D"]);
    expect(harmonicKeyPointLabels(5)).toEqual(["X", "A", "B", "C", "D"]);
  });

  it("keeps backend labels for non-harmonic families", () => {
    const point: PatternKeyPoint = {
      t: "2026-04-02",
      price: 103,
      label: "H1",
      tone: "bear",
      kind: "high",
    };
    expect(keyPointDisplayLabel({ family: "harmonic" }, point, 1, 5)).toBe("A");
    expect(keyPointDisplayLabel({ family: "reversal" }, point, 1, 5)).toBe("H1");
  });
});

describe("compact-width helpers", () => {
  it("recognizes only measured widths below 640", () => {
    expect(isCompactChartWidth(390)).toBe(true);
    expect(isCompactChartWidth(639)).toBe(true);
    expect(isCompactChartWidth(640)).toBe(false);
    expect(isCompactChartWidth(1600)).toBe(false);
    expect(isCompactChartWidth(0)).toBe(false);
    expect(isCompactChartWidth(Number.NaN)).toBe(false);
    expect(isCompactChartWidth(undefined)).toBe(false);
  });

  it("blanks only cross text and keeps marker geometry/hover fields", () => {
    const markers: TVMarker[] = [
      {
        time: 1,
        position: "inBar",
        shape: "circle",
        color: "#fff",
        text: "P",
        group: "pivots",
      },
      {
        time: 2,
        position: "aboveBar",
        shape: "square",
        color: "#0f0",
        text: "GC",
        group: "crosses",
        legendName: "Crosses",
      },
    ];
    const compact = suppressCrossMarkerText(markers);
    expect(compact[0]).toBe(markers[0]);
    expect(compact[1]).toEqual({ ...markers[1], text: "" });
    expect(compact[1]?.shape).toBe("square");
    expect(compact[1]?.position).toBe("aboveBar");
    expect(compact[1]?.price).toBe(markers[1]?.price);
    expect(suppressCrossMarkerText(compact)).toBe(compact);
  });
});

describe("implied-move cone ordering", () => {
  const EXPIRY_EPOCH = 1798538400; // 2026-12-29T10:00:00Z = 15:30 IST on expiry day

  function makeImpliedMove(dte: number): ImpliedMove {
    return {
      symbol: "RELIANCE",
      expiry: "2026-12-29",
      dte,
      spot: 2956,
      atmStrike: 2950,
      ceLtp: 50,
      peLtp: 50,
      straddle: 100,
      pct: 3.38,
      pts: 100,
      upper: 3056,
      lower: 2856,
      asOf: null,
      stale: false,
      oiLevels: { support: null, resistance: null, maxPain: null, flip: null },
    };
  }

  // Cone series are the only >2-point {time,value} payloads (no hit/indicators here).
  function conePointSets(): Array<Array<{ time: number; value: number }>> {
    const sets: Array<Array<{ time: number; value: number }>> = [];
    for (const s of mocks.createdSeries) {
      for (const call of s.setData.mock.calls) {
        const data = call[0] as Array<Record<string, unknown>>;
        if (
          Array.isArray(data) &&
          data.length > 2 &&
          data.every((p) => p && typeof p === "object" && "value" in p && !("open" in p))
        ) {
          sets.push(data as Array<{ time: number; value: number }>);
        }
      }
    }
    return sets;
  }

  function expectStrictlyAscendingEndingAtExpiry(sets: Array<Array<{ time: number; value: number }>>) {
    expect(sets).toHaveLength(2);
    for (const points of sets) {
      const times = points.map((p) => p.time);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(new Set(times).size).toBe(times.length);
      expect(times.at(-1)).toBe(EXPIRY_EPOCH);
    }
    expect(sets.map((points) => points.at(-1)?.value).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([
      2856, 3056,
    ]);
  }

  it("keeps cone times ascending when the last bar's time-of-day passes 15:30 IST", () => {
    // Incident fingerprint: last 1m bar 2026-12-09T10:08Z, dte=20 daily point at
    // 2026-12-29T10:08Z (1798538880), expiry point 2026-12-29T10:00Z (1798538400).
    const candles = [
      candle("2026-12-09T10:07:00+00:00", 2950, 2954),
      candle("2026-12-09T10:08:00+00:00", 2954, 2956),
    ];
    render(() => <PatternTradingViewChart hit={null} candles={candles} impliedMove={makeImpliedMove(20)} />);
    expectStrictlyAscendingEndingAtExpiry(conePointSets());
  });

  it("drops the daily cone point that duplicates the expiry instant", () => {
    const candles = [
      candle("2026-12-09T09:59:00+00:00", 2950, 2954),
      candle("2026-12-09T10:00:00+00:00", 2954, 2956),
    ];
    render(() => <PatternTradingViewChart hit={null} candles={candles} impliedMove={makeImpliedMove(20)} />);
    expectStrictlyAscendingEndingAtExpiry(conePointSets());
  });
});

describe("price axis tick stays inside the chart viewport at 390", () => {
  // Shortest pane in the narrow layout; a 12px tick needs half a font height
  // of clearance at each edge to be drawn whole.
  const CHART_HEIGHT_PX = 360;
  const CLIPPED_EDGE_TICK_Y = 0;

  it("asks lightweight-charts to drop any corner tick it cannot draw whole", () => {
    render(() => <PatternTradingViewChart hit={makeHit()} candles={CANDLES} />);
    const options = mocks.createChart.mock.calls[0]?.[1] as {
      rightPriceScale: { entireTextOnly?: boolean };
    };
    expect(options.rightPriceScale.entireTextOnly).toBe(true);
  });

  it("reserves headroom above the top tick on a 390px chart", () => {
    expect(priceScaleTopMargin(390)).toBe(PRICE_SCALE_TOP_MARGIN_COMPACT);
    expect(priceScaleTopMargin(1600)).toBe(PRICE_SCALE_TOP_MARGIN);
    expect(priceScaleTopMargin(390)).toBeGreaterThan(priceScaleTopMargin(1600));
    expect(priceScaleTopMargin(390) * CHART_HEIGHT_PX).toBeGreaterThanOrEqual(
      PRICE_AXIS_FONT_HEIGHT_PX,
    );
  });

  it("places the topmost drawn tick inside the pane and rejects the clipped edge", () => {
    const topTickY = topmostVisiblePriceTickY(CHART_HEIGHT_PX, true);
    expect(topTickY).toBe(PRICE_AXIS_FONT_HEIGHT_PX / 2);
    expect(isPriceTickInsideViewport(topTickY, CHART_HEIGHT_PX)).toBe(true);
    expect(isPriceTickInsideViewport(CLIPPED_EDGE_TICK_Y, CHART_HEIGHT_PX)).toBe(false);
    expect(topmostVisiblePriceTickY(CHART_HEIGHT_PX, false)).toBe(CLIPPED_EDGE_TICK_Y);
    expect(isPriceTickInsideViewport(CHART_HEIGHT_PX, CHART_HEIGHT_PX)).toBe(false);
  });
});
