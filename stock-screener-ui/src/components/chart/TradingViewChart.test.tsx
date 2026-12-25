// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, afterEach } from "vitest";
import { createSignal } from "solid-js";
import { render, cleanup } from "@solidjs/testing-library";

const lwMocks = vi.hoisted(() => ({ series: [] as any[], markers: [] as any[] }));

vi.mock("lightweight-charts", () => {
  const makeSeries = () => {
    const priceScale = {
      applyOptions: vi.fn(),
      getVisibleRange: vi.fn(() => null as { from: number; to: number } | null),
      options: vi.fn(() => ({ tickMarkDensity: 2.5 })),
    };
    const series = {
      setData: vi.fn(),
      applyOptions: vi.fn(),
      removePriceLine: vi.fn(),
      createPriceLine: vi.fn(),
      priceScale: () => priceScale,
      priceToCoordinate: vi.fn(() => null),
    };
    lwMocks.series.push(series);
    return series;
  };
  return {
    createChart: vi.fn(() => ({
      addSeries: vi.fn(() => makeSeries()),
      removeSeries: vi.fn(),
      remove: vi.fn(),
      applyOptions: vi.fn(),
      options: vi.fn(() => ({ layout: { fontSize: 12 } })),
      panes: vi.fn(() => []),
      priceScale: vi.fn(() => ({
        applyOptions: vi.fn(),
        getVisibleRange: vi.fn(() => null),
        options: vi.fn(() => ({ tickMarkDensity: 2.5 })),
        width: vi.fn(() => 64),
      })),
      subscribeClick: vi.fn(),
      unsubscribeClick: vi.fn(),
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      timeScale: vi.fn(() => ({
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        setVisibleRange: vi.fn(),
        timeToCoordinate: vi.fn(() => null),
        height: vi.fn(() => 0),
      })),
    })),
    createSeriesMarkers: vi.fn(() => {
      const plugin = { setMarkers: vi.fn() };
      lwMocks.markers.push(plugin);
      return plugin;
    }),
    ColorType: { Solid: "solid" },
    CandlestickSeries: "candlestick",
    HistogramSeries: "histogram",
    LineSeries: "line",
    LineStyle: { Dashed: 2, Dotted: 1, LargeDashed: 3, SparseDotted: 4, Solid: 0 },
    TickMarkType: { Year: 0, Month: 1, DayOfMonth: 2, TimeWithSeconds: 3, Time: 4 },
  };
});

import {
  LAST_VALUE_TAG_HEIGHT_PX,
  MIN_BAR_SPACING_PX,
  TradingViewChart,
  axisTickGranularity,
  axisTickOverlapsLastValueTag,
  extendAutoscaleWithLevels,
  formatAxisTick,
  formatCompactVolume,
  formatInrPrice,
  formatOhlcReadout,
  isAxisTickPrice,
  lastValueTagPreference,
  lastValueTagTickOverlap,
  levelWithinAutoscale,
  medianBarIntervalSeconds,
  ohlcChangePct,
  priceAxisTickSpan,
  priceAxisTicks,
  shouldSuppressTickLabel,
  tickLabelSuppressionForLastValue,
  visibleBarsRange,
  pillLaneOffsets,
  pillPlacements,
  aggregatePillWidth,
  clampPillOrigin,
  findHoveredPatternTooltip,
  PATTERN_TOOLTIP_HIT_PX,
} from "./TradingViewChart";
import { createChart, LineStyle } from "lightweight-charts";
import {
  CHART_BG,
  MARKER_BORDER,
  PRIMARY,
  RSI_OVERBOUGHT,
  RSI_OVERSOLD,
  SCALE_BLUE,
  TV_ENTRY_LONG,
  TV_ENTRY_SHORT,
  TV_EXIT_LOSS,
  TV_EXIT_NEUTRAL,
  TV_EXIT_PROFIT,
} from "@/ui/palette";
import { classifyExitReason, entrySideColor, exitReasonColor } from "@/utils/chart/tradeAnnotations";
import { toEpochSeconds } from "@/utils/chart/time";
import { withAlpha } from "@/utils/color";
import { contrastRatio } from "@/utils/contrast";

afterEach(() => {
  cleanup();
});

const CANDLES = [
  { time: "2026-10-12 09:15:00", open: 25700, high: 25720, low: 25690, close: 25710, volume: 1000 },
  { time: "2026-10-12 09:16:00", open: 25710, high: 25730, low: 25700, close: 25725, volume: 1200 },
];

describe("TradingViewChart redraw loop", () => {
  test("default chart surface is pitch black with no grid lines", () => {
    render(() => <TradingViewChart candles={CANDLES} />);
    const calls = vi.mocked(createChart).mock.calls;
    const opts = calls[calls.length - 1]?.[1] as any;
    expect(CHART_BG).toBe("#000000");
    expect(opts.layout.background).toEqual({ type: "solid", color: "#000000" });
    // Grid lines are hidden so the black surface stays clean; axes + crosshair remain.
    expect(opts.grid.vertLines.visible).toBe(false);
    expect(opts.grid.horzLines.visible).toBe(false);
  });

  test("non-NT candles use the blue/white family (up white, down deep steel blue)", () => {
    render(() => <TradingViewChart candles={CANDLES} />);
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const [kind, opts] = chart.addSeries.mock.calls[0] as [string, Record<string, unknown>];
    expect(kind).toBe("candlestick");
    expect(opts.upColor).toBe(MARKER_BORDER);
    expect(opts.downColor).toBe(SCALE_BLUE[5]);
    expect(opts.borderUpColor).toBe(MARKER_BORDER);
    expect(opts.borderDownColor).toBe(SCALE_BLUE[4]);
    expect(opts.borderColor).toBe(SCALE_BLUE[4]);
    expect(opts.wickUpColor).toBe(MARKER_BORDER);
    expect(opts.wickDownColor).toBe(SCALE_BLUE[4]);
    expect(opts.borderVisible).toBe(true);
  });

  test("NT candles use the blue/white family, volume follows it, borders still hidden", () => {
    const mixed = [
      { time: "2026-10-12 09:15:00", open: 25700, high: 25720, low: 25690, close: 25710, volume: 1000 },
      { time: "2026-10-12 09:16:00", open: 25710, high: 25715, low: 25695, close: 25700, volume: 1200 },
    ];
    render(() => <TradingViewChart candles={mixed} theme="nt" />);
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const [kind, opts] = chart.addSeries.mock.calls[0] as [string, Record<string, unknown>];
    expect(kind).toBe("candlestick");
    expect(opts.upColor).toBe(MARKER_BORDER);
    expect(opts.downColor).toBe(SCALE_BLUE[5]);
    expect(opts.borderUpColor).toBe(MARKER_BORDER);
    expect(opts.borderDownColor).toBe(SCALE_BLUE[4]);
    expect(opts.wickUpColor).toBe(MARKER_BORDER);
    expect(opts.wickDownColor).toBe(SCALE_BLUE[4]);
    expect(opts.borderVisible).toBe(false);
    const volumeSeries = chart.addSeries.mock.results[1]?.value as any;
    const volCalls = volumeSeries.setData.mock.calls as Array<[Array<{ color: string }>]>;;
    const volData = volCalls[volCalls.length - 1]?.[0] ?? [];
    expect(volData.map((v: { color: string }) => v.color)).toEqual([
      withAlpha(MARKER_BORDER, 0.9),
      withAlpha(SCALE_BLUE[5], 0.9),
    ]);
  });

  test("showVolume=false skips creating the histogram series", () => {
    render(() => <TradingViewChart candles={CANDLES} showVolume={false} />);
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    // Only the candle series is added; no histogram pane, no pane title data.
    expect(chart.addSeries).toHaveBeenCalledTimes(1);
    expect(chart.addSeries.mock.calls[0][0]).toBe("candlestick");
  });

  test("showVolume defaults to true and creates the histogram", () => {
    render(() => <TradingViewChart candles={CANDLES} />);
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    expect(chart.addSeries).toHaveBeenCalledTimes(2);
    expect(chart.addSeries.mock.calls[1][0]).toBe("histogram");
  });

  test("resize redraws are coalesced and a pending frame is cancelled on unmount", () => {
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame");
    try {
      const { unmount } = render(() => <TradingViewChart candles={CANDLES} />);
      expect(rafSpy).not.toHaveBeenCalled();

      window.dispatchEvent(new Event("resize"));
      expect(rafSpy).toHaveBeenCalledTimes(1);
      expect(cancelSpy).not.toHaveBeenCalled();

      // A second resize before the frame fires coalesces: the first frame
      // is cancelled instead of queueing a second one behind it.
      window.dispatchEvent(new Event("resize"));
      expect(rafSpy).toHaveBeenCalledTimes(2);
      expect(cancelSpy).toHaveBeenCalledTimes(1);

      // Unmounting with a frame still pending cancels it — the stale
      // drawEntryLabels closure (and its candle arrays) is never retained
      // past cleanup, and nothing draws on a detached canvas.
      unmount();
      expect(cancelSpy).toHaveBeenCalledTimes(2);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });
});

describe("chart container fit observer", () => {
  class FakeResizeObserver {
    static instances: FakeResizeObserver[] = [];
    readonly targets: Element[] = [];
    readonly callback: (entries: unknown[], observer: unknown) => void;
    disconnects = 0;

    constructor(callback: (entries: unknown[], observer: unknown) => void) {
      this.callback = callback;
      FakeResizeObserver.instances.push(this);
    }
    observe(target: Element) {
      this.targets.push(target);
    }
    unobserve(target: Element) {
      const i = this.targets.indexOf(target);
      if (i >= 0) this.targets.splice(i, 1);
    }
    disconnect() {
      this.disconnects += 1;
      this.targets.length = 0;
    }
    emit(width: number, height: number) {
      this.callback(
        [{ contentRect: { width, height } }],
        this,
      );
    }
  }

  const sizeCalls = (chart: any) =>
    chart.applyOptions.mock.calls.filter(
      ([opts]: any[]) =>
        opts && typeof opts.width === "number" && typeof opts.height === "number",
    );

  test("fits on the first observation, on a changed rect, and disconnects on unmount", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    FakeResizeObserver.instances = [];
    try {
      const { unmount } = render(() => <TradingViewChart candles={CANDLES} />);
      const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
      // The sizing observer watches the engine container; the overlay-redraw
      // observer watches its parent and is deliberately not selected here.
      const fit = FakeResizeObserver.instances.find((ro) =>
        ro.targets.some((el) => el.getAttribute("data-testid") === "tradingview-chart"),
      );
      expect(fit).toBeTruthy();
      // happy-dom reports a 0×0 rect: no bogus zero-size apply before the
      // observer's first real observation.
      expect(sizeCalls(chart)).toHaveLength(0);

      fit!.emit(800, 420);
      expect(sizeCalls(chart).at(-1)?.[0]).toEqual({ width: 800, height: 420 });

      fit!.emit(1280, 720);
      expect(sizeCalls(chart).at(-1)?.[0]).toEqual({ width: 1280, height: 720 });
      // A repeated observation of the same size must not re-apply options.
      expect(sizeCalls(chart)).toHaveLength(2);

      unmount();
      expect(fit!.disconnects).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("mark-line overlay churn", () => {
  const levels = () => [
    {
      yAxis: 25700,
      includeInScale: true,
      lineStyle: { color: "#16a34a", type: "solid" as const, width: 1 },
      label: { position: "insideEndTop", formatter: "PW 25700" },
    },
    {
      yAxis: 25730,
      includeInScale: true,
      lineStyle: { color: "#dc2626", type: "dashed" as const, width: 1 },
      label: { position: "insideEndTop", formatter: "CW 25730" },
    },
  ];

  function renderReactive(initial: {
    candles: typeof CANDLES;
    markLines?: ReturnType<typeof levels>;
    fitMarkLines?: boolean;
    emaData?: any[];
  }) {
    const [candles, setCandles] = createSignal(initial.candles);
    const [markLines, setMarkLines] = createSignal(initial.markLines ?? []);
    const [emaData, setEmaData] = createSignal<any[] | undefined>(initial.emaData);
    const utils = render(() => (
      <TradingViewChart
        candles={candles()}
        fitMarkLines={initial.fitMarkLines}
        markLines={markLines()}
        emaData={emaData()}
      />
    ));
    return { ...utils, setCandles, setMarkLines, setEmaData };
  }

  test("identical overlay content across a poll re-render does not rebuild the price lines", () => {
    const start = lwMocks.series.length;
    const { setCandles, setMarkLines } = renderReactive({
      candles: CANDLES,
      markLines: levels(),
      fitMarkLines: true,
    });
    const candle = lwMocks.series[start];
    expect(candle.createPriceLine).toHaveBeenCalledTimes(2);

    // A poll hands over brand-new arrays with the same content: no rebuild.
    setCandles([...CANDLES]);
    setMarkLines(levels());
    expect(candle.createPriceLine).toHaveBeenCalledTimes(2);
    expect(candle.removePriceLine).not.toHaveBeenCalled();

    // A level actually moving does rebuild the set.
    const moved = levels();
    moved[0] = { ...moved[0], yAxis: 25600 };
    setMarkLines(moved);
    expect(candle.removePriceLine).toHaveBeenCalledTimes(2);
    expect(candle.createPriceLine).toHaveBeenCalledTimes(4);
  });

  test("identical EMA overlays reuse their line series instead of recreating them", () => {
    const ema = () => [
      { label: "EMA9", color: "#f59e0b", data: [1, 2] },
      { label: "EMA20", color: "#3b82f6", data: [1, 2] },
    ];
    const start = lwMocks.series.length;
    const { setCandles, setEmaData } = renderReactive({
      candles: CANDLES,
      emaData: ema(),
    });
    // candle + volume + EMA9 + EMA20
    expect(lwMocks.series.length - start).toBe(4);

    setCandles([...CANDLES]);
    setEmaData(ema());
    // Still four: the two line series were updated in place, not re-added.
    expect(lwMocks.series.length - start).toBe(4);
  });

  test("overlay lines honor optional width and dashed style (pattern boundaries)", () => {
    renderReactive({
      candles: CANDLES,
      emaData: [
        { label: "pattern:bear_flag:0", color: "#f59e0b", data: [1, 2], width: 2, dashed: false },
        { label: "pattern:head_shoulders:0", color: "#38bdf8", data: [2, 1], width: 1.5, dashed: true },
      ],
    });
    const created = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const lineCalls = created.addSeries.mock.calls.filter(
      ([kind]: any[]) => kind === "line",
    );
    const bear = lineCalls.find(([, o]: any[]) => o.color === "#f59e0b")?.[1];
    const hs = lineCalls.find(([, o]: any[]) => o.color === "#38bdf8")?.[1];
    expect(bear).toMatchObject({ lineWidth: 2, lineStyle: LineStyle.Solid });
    expect(hs).toMatchObject({ lineWidth: 2, lineStyle: LineStyle.Dashed });
  });

  test("identical EMA data with new candles identity does not re-push setData; changed last value does", () => {
    const ema = () => [
      { label: "EMA9", color: "#f59e0b", data: [25705, 25720] },
      { label: "EMA20", color: "#3b82f6", data: [25700, 25715] },
    ];
    const start = lwMocks.series.length;
    const { setCandles, setEmaData } = renderReactive({
      candles: CANDLES,
      emaData: ema(),
    });
    const ema9 = lwMocks.series[start + 2];
    const ema20 = lwMocks.series[start + 3];
    expect(ema9.setData).toHaveBeenCalledTimes(1);
    expect(ema20.setData).toHaveBeenCalledTimes(1);

    // New array identities, identical content: no EMA setData again.
    setCandles(CANDLES.map((c) => ({ ...c })));
    setEmaData(ema());
    expect(ema9.setData).toHaveBeenCalledTimes(1);
    expect(ema20.setData).toHaveBeenCalledTimes(1);

    // A changed last EMA value re-pushes that series only.
    const bumped = ema();
    bumped[0] = { ...bumped[0], data: [25705, 25722] };
    setCandles(CANDLES.map((c) => ({ ...c })));
    setEmaData(bumped);
    expect(ema9.setData).toHaveBeenCalledTimes(2);
    expect(ema20.setData).toHaveBeenCalledTimes(1);
  });

  test("identical candle content across a poll does not re-push setData; changed candles do", () => {
    const start = lwMocks.series.length;
    const { setCandles } = renderReactive({
      candles: CANDLES,
      markLines: levels(),
      fitMarkLines: true,
    });
    const candle = lwMocks.series[start];
    const volume = lwMocks.series[start + 1];
    expect(candle.setData).toHaveBeenCalledTimes(1);
    expect(volume.setData).toHaveBeenCalledTimes(1);
    const autoscaleCalls = () =>
      candle.applyOptions.mock.calls.filter(
        ([opts]: any[]) => opts && "autoscaleInfoProvider" in opts,
      ).length;
    const autoscaleAfterMount = autoscaleCalls();

    // A poll hands over brand-new arrays with the same content: no setData,
    // no new autoscale closure.
    setCandles(CANDLES.map((c) => ({ ...c })));
    expect(candle.setData).toHaveBeenCalledTimes(1);
    expect(volume.setData).toHaveBeenCalledTimes(1);
    expect(autoscaleCalls()).toBe(autoscaleAfterMount);

    // Last-bar tick (close moves) does re-push and re-anchor autoscale.
    const ticked = CANDLES.map((c, i) =>
      i === CANDLES.length - 1 ? { ...c, close: c.close + 5 } : c,
    );
    setCandles(ticked);
    expect(candle.setData).toHaveBeenCalledTimes(2);
    expect(volume.setData).toHaveBeenCalledTimes(2);
    expect(autoscaleCalls()).toBe(autoscaleAfterMount + 1);
  });
});

describe("visibleBarsRange", () => {
  test("returns min-low / max-high of the rendered window", () => {
    expect(
      visibleBarsRange([
        { low: 22680, high: 22700 },
        { low: 22850, high: 22880 },
      ]),
    ).toEqual({ low: 22680, high: 22880 });
  });

  test("null when empty or degenerate", () => {
    expect(visibleBarsRange([])).toBeNull();
    expect(visibleBarsRange([{ low: 100, high: 100 }])).toBeNull();
  });
});

describe("levelWithinAutoscale", () => {
  const bars = { low: 22680, high: 22880 }; // 200-pt window, ±5% pad = ±10

  test("levels within ±0.6% of spot pass even outside the bars", () => {
    // |22650 − 22690| = 40 ≤ 136 → in the spot band, below the bars' low.
    expect(levelWithinAutoscale(22650, 22690, bars)).toBe(true);
  });

  test("a bar-edge level far from the last price still passes via the range pad", () => {
    // |22880 − 22690| = 190 > 136 (outside the spot band) but 22880 is the
    // bars' high → inside the ±5% pad.
    expect(levelWithinAutoscale(22880, 22690, bars)).toBe(true);
  });

  test("far levels fail both gates", () => {
    expect(levelWithinAutoscale(22500, 22690, bars)).toBe(false);
    expect(levelWithinAutoscale(23300, 22690, bars)).toBe(false);
  });
});

describe("extendAutoscaleWithLevels", () => {
  const range = (minValue: number, maxValue: number) => ({
    priceRange: { minValue, maxValue },
  });

  test("keeps the range when levels sit inside it", () => {
    const out = extendAutoscaleWithLevels(range(22660, 23030), [22700, 22900]);
    expect(out?.priceRange).toEqual({ minValue: 22660, maxValue: 23030 });
  });

  test("caps far-level extension at 1.3× the bars' span", () => {
    // Bars 22,000–22,200 (span 200, cap 260). Both far levels are kept
    // without a spot filter, so the raw [21,900, 22,300] span (400) is
    // clamped: the 60-pt over-budget is split evenly (100/100 each side).
    const out = extendAutoscaleWithLevels(range(22000, 22200), [21900, 22300]);
    expect(out?.priceRange).toEqual({ minValue: 21970, maxValue: 22230 });
  });

  test("regression: a tight last-price engine range still covers the rendered window", () => {
    // 2026-10-21 13:50 tape: visible bars 22,680–22,880 (10:00 ≈ 22,880 →
    // 13:35 ≈ 22,680, last 22,690) but the engine handed back the tight
    // 22,680–22,740 slice. The axis must include both bar extremes.
    const bars = { low: 22680, high: 22880 };
    const out = extendAutoscaleWithLevels(range(22680, 22740), [22700], {
      spot: 22690,
      barsRange: bars,
    });
    expect(out?.priceRange).toEqual({ minValue: 22680, maxValue: 22880 });
    // Final span (200) sits inside [bars span, 1.3× bars span] = [200, 260].
    const span =
      (out?.priceRange?.maxValue ?? 0) - (out?.priceRange?.minValue ?? 0);
    expect(span).toBeGreaterThanOrEqual(200);
    expect(span).toBeLessThanOrEqual(260);
  });

  test("spot-gated levels: near widens, far is dropped", () => {
    const bars = { low: 22680, high: 22880 };
    const out = extendAutoscaleWithLevels(range(22680, 22880), [22500, 22650], {
      spot: 22690,
      barsRange: bars,
    });
    // 22,500 fails both gates; 22,650 passes via the spot band and widens low.
    expect(out?.priceRange).toEqual({ minValue: 22650, maxValue: 22880 });
  });

  test("ignores non-finite/non-positive levels and null input", () => {
    expect(
      extendAutoscaleWithLevels(range(22660, 23030), [NaN, 0, -5])?.priceRange,
    ).toEqual({ minValue: 22660, maxValue: 23030 });
    expect(extendAutoscaleWithLevels(null, [22500])).toBeNull();
    expect(
      extendAutoscaleWithLevels({ priceRange: null }, [22500])?.priceRange,
    ).toBeNull();
  });
});

describe("fitMarkLines scale guard", () => {
  const lines = () => [
    {
      yAxis: 22500,
      includeInScale: false,
      lineStyle: { color: "#f59e0b", type: "dotted", width: 1 },
      label: { position: "insideEndTop", formatter: "GFUEL↓ 22500" },
    },
    {
      yAxis: 25700,
      includeInScale: true,
      lineStyle: { color: "#16a34a", type: "solid", width: 1 },
      label: { position: "insideEndTop", formatter: "GSUP 25700" },
    },
  ];
  // Rendered window from CANDLES: low 25,690 / high 25,730, spot = 25,725.
  const barsRange = { minValue: 25690, maxValue: 25730 };

  test("far levels are still drawn as price lines but do not extend the scale", () => {
    const start = lwMocks.series.length;
    render(() => <TradingViewChart candles={CANDLES} fitMarkLines markLines={lines()} />);
    // Last mounted chart's candle series.
    const candle = lwMocks.series[start];
    // Both levels are drawn…
    expect(candle.createPriceLine).toHaveBeenCalledTimes(2);
    // …but only the near one is folded into the autoscale.
    const applyCall = candle.applyOptions.mock.calls.find(
      ([opts]: any[]) => opts && "autoscaleInfoProvider" in opts,
    );
    expect(applyCall).toBeTruthy();
    const provider = (applyCall as any[])[0].autoscaleInfoProvider as (
      original: () => { priceRange: { minValue: number; maxValue: number } },
    ) => { priceRange: { minValue: number; maxValue: number } };
    // 22,500 fails the spot band (|22500 − 25725| ≫ 0.6%) and the bars pad,
    // so the window stays at the rendered bars; 25,700 sits inside already.
    const out = provider(() => ({ priceRange: { ...barsRange } }));
    expect(out.priceRange).toEqual({ minValue: 25690, maxValue: 25730 });
  });

  test("a tight engine range is floored back to the rendered window", () => {
    const start = lwMocks.series.length;
    render(() => <TradingViewChart candles={CANDLES} fitMarkLines markLines={lines()} />);
    const candle = lwMocks.series[start];
    const applyCall = candle.applyOptions.mock.calls.find(
      ([opts]: any[]) => opts && "autoscaleInfoProvider" in opts,
    );
    expect(applyCall).toBeTruthy();
    const provider = (applyCall as any[])[0].autoscaleInfoProvider as (
      original: () => { priceRange: { minValue: number; maxValue: number } },
    ) => { priceRange: { minValue: number; maxValue: number } };
    // Engine hands a tight last-price slice; the rendered 25,690–25,730
    // window must still be covered.
    const out = provider(() => ({ priceRange: { minValue: 25710, maxValue: 25730 } }));
    expect(out.priceRange.minValue).toBeLessThanOrEqual(25690);
    expect(out.priceRange.maxValue).toBeGreaterThanOrEqual(25730);
    const span = out.priceRange.maxValue - out.priceRange.minValue;
    expect(span).toBeGreaterThanOrEqual(40);
    expect(span).toBeLessThanOrEqual(40 * 1.3);
  });

  test("mark lines never take an axis badge (it covers ticks); near keeps its in-chart title", () => {
    const start = lwMocks.series.length;
    render(() => <TradingViewChart
      candles={CANDLES}
      fitMarkLines
      markLines={[
        {
          yAxis: 22500,
          includeInScale: false,
          lineStyle: { color: "#f59e0b", type: "dotted", width: 1 },
          label: { position: "insideEndTop", formatter: "GFUEL↓ 22500" },
        },
        {
          yAxis: 22700,
          includeInScale: true,
          lineStyle: { color: "#16a34a", type: "solid", width: 1 },
          label: { position: "insideEndTop", formatter: "GSUP 22700" },
        },
      ]}
    />);
    const candle = lwMocks.series[start];
    const calls = candle.createPriceLine.mock.calls.map(([opts]: any[]) => opts);
    expect(calls).toHaveLength(2);
    // Far line: still a line, but no gutter label/title to stack at the edge.
    expect(calls[0]).toMatchObject({ price: 22500, axisLabelVisible: false, title: "" });
    // Near line: in-chart title only; the axis badge would paint over ticks.
    expect(calls[1]).toMatchObject({ price: 22700, axisLabelVisible: false, title: "GSUP 22700" });
  });

  test("a near line just outside the pane keeps only its title; a far line keeps its edge badge", () => {
    const drawn: string[] = [];
    const ctx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
      fillRect: vi.fn(),
      fillText: vi.fn((text: string) => drawn.push(text)),
    };
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 400, height: 200, x: 0, y: 0, top: 0, left: 0, right: 400, bottom: 200,
      toJSON: () => ({}),
    } as DOMRect);
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    try {
      const [marks, setMarks] = createSignal<any[]>([]);
      const start = lwMocks.series.length;
      render(() => <TradingViewChart candles={CANDLES} fitMarkLines markLines={marks()} />);
      const candle = lwMocks.series[start];
      // Both coordinates are outside the 200px pane: the near one just above
      // it, the far one well above. Only the far one may get a left edge badge.
      candle.priceToCoordinate.mockImplementation((price: number) =>
        price === 25900 ? -5 : price === 22500 ? 230 : null,
      );
      setMarks([
        {
          yAxis: 25900,
          includeInScale: true,
          lineStyle: { color: "#16a34a", type: "solid", width: 1 },
          label: { position: "insideEndTop", formatter: "NEAR CW 25,900" },
        },
        {
          yAxis: 22500,
          includeInScale: false,
          lineStyle: { color: "#f59e0b", type: "dotted", width: 1 },
          label: { position: "insideEndTop", formatter: "GFUEL↓ 22500" },
        },
      ]);

      const priceLines = candle.createPriceLine.mock.calls.map(([opts]: any[]) => opts);
      const near = priceLines.find((opts) => opts.price === 25900);
      const far = priceLines.find((opts) => opts.price === 22500);
      // The near line's single label is its in-chart price-line title.
      expect(near).toMatchObject({ axisLabelVisible: false, title: "NEAR CW 25,900" });
      expect(drawn.filter((text) => text.includes("NEAR CW 25,900"))).toHaveLength(0);
      // The far line has no title (its badge is the only label).
      expect(far).toMatchObject({ axisLabelVisible: false, title: "" });
      expect(drawn).toContain("↓ GFUEL↓ 22500");
    } finally {
      rectSpy.mockRestore();
      ctxSpy.mockRestore();
    }
  });
});

describe("last-value tag preference", () => {
  test("compact drops the engine tag but keeps the horizontal last-price line", () => {
    expect(lastValueTagPreference(true)).toEqual({
      lastValueVisible: false,
      priceLineVisible: true,
    });
  });

  test("desktop keeps both the engine tag and the last-price line", () => {
    expect(lastValueTagPreference(false)).toEqual({
      lastValueVisible: true,
      priceLineVisible: true,
    });
  });
});

/**
 * 390px regression: the engine's white 22364.00 tag sat on the 22360.00 axis
 * tick because the short pane maps a 4-point gap to less than a tag height.
 * Compact mode removes the tag entirely, so the collision cannot render.
 */
describe("last-value tag / tick geometry", () => {
  test("a 4-point gap does not overlap the tag at desk scale", () => {
    expect(LAST_VALUE_TAG_HEIGHT_PX).toBe(16);
    // A taller desk pane separates the same prices by more than a tag height.
    expect(lastValueTagTickOverlap(22364, 22360, 6)).toBe(0);
  });

  test("compact preference removes the tag regardless of scale", () => {
    const overlap = lastValueTagTickOverlap(22364, 22360, 2);
    expect(overlap).toBeGreaterThan(0);
    expect(lastValueTagPreference(true).lastValueVisible).toBe(false);
    expect(lastValueTagPreference(false).lastValueVisible).toBe(true);
  });

  test("non-finite or zero-scale geometry is inert", () => {
    expect(lastValueTagTickOverlap(NaN, 22360, 2)).toBe(0);
    expect(lastValueTagTickOverlap(22364, 22360, 0)).toBe(0);
  });
});

describe("last-value tag option on the candle series", () => {
  const lastValueCall = (series: any) =>
    series.applyOptions.mock.calls.filter(
      ([opts]: any[]) => opts && "lastValueVisible" in opts,
    ).at(-1)?.[0];

  test("hideLastValueTag suppresses the engine tag but keeps the price line", () => {
    const start = lwMocks.series.length;
    render(() => <TradingViewChart candles={CANDLES} hideLastValueTag />);
    expect(lastValueCall(lwMocks.series[start])).toMatchObject({
      lastValueVisible: false,
      priceLineVisible: true,
    });
  });

  test("default desktop chart keeps the engine tag", () => {
    const start = lwMocks.series.length;
    render(() => <TradingViewChart candles={CANDLES} />);
    expect(lastValueCall(lwMocks.series[start])).toMatchObject({
      lastValueVisible: true,
      priceLineVisible: true,
    });
  });

  test("toggling the preference updates options without re-pushing candle data", () => {
    const [compact, setCompact] = createSignal(true);
    const start = lwMocks.series.length;
    render(() => <TradingViewChart candles={CANDLES} hideLastValueTag={compact()} />);
    const candle = lwMocks.series[start];
    expect(lastValueCall(candle)).toMatchObject({ lastValueVisible: false });

    const setDataCalls = candle.setData.mock.calls.length;
    setCompact(false);
    expect(lastValueCall(candle)).toMatchObject({ lastValueVisible: true });
    expect(candle.setData).toHaveBeenCalledTimes(setDataCalls);

    // An unchanged preference does not re-apply the option on a poll tick.
    const applied = candle.applyOptions.mock.calls.filter(
      ([opts]: any[]) => opts && "lastValueVisible" in opts,
    ).length;
    setCompact(false);
    expect(
      candle.applyOptions.mock.calls.filter(
        ([opts]: any[]) => opts && "lastValueVisible" in opts,
      ).length,
    ).toBe(applied);
  });
});

describe("TradingViewChart disposal", () => {
  // Minimal capturing ResizeObserver: the fit observer and the overlay-redraw
  // observer both construct one; instances are told apart by observed target.
  class CapturingRO {
    static instances: CapturingRO[] = [];
    readonly targets: Element[] = [];
    readonly callback: (entries: unknown[], observer: unknown) => void;
    disconnects = 0;
    constructor(callback: (entries: unknown[], observer: unknown) => void) {
      this.callback = callback;
      CapturingRO.instances.push(this);
    }
    observe(target: Element) {
      this.targets.push(target);
    }
    unobserve() {}
    disconnect() {
      this.disconnects += 1;
      this.targets.length = 0;
    }
    emit(width: number, height: number) {
      this.callback([{ contentRect: { width, height } }], this);
    }
  }

  const sizeCalls = (chart: any) =>
    chart.applyOptions.mock.calls.filter(
      ([opts]: any[]) =>
        opts && typeof opts.width === "number" && typeof opts.height === "number",
    );

  test("removes the chart exactly once on a normal unmount", () => {
    const { unmount } = render(() => <TradingViewChart candles={CANDLES} />);
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    unmount();
    expect(chart.remove).toHaveBeenCalledTimes(1);
  });

  test("defers the mount fit when created at zero size and runs it on the first real-size observation", () => {
    // happy-dom reports a 0×0 rect, so the chart is born 1×1: fitContent at
    // that width locks in minimum bar spacing (the right-edge sliver the
    // TradingViewChart story showed). The fit must wait for the observer.
    vi.stubGlobal("ResizeObserver", CapturingRO);
    CapturingRO.instances = [];
    try {
      render(() => <TradingViewChart candles={CANDLES} />);
      const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
      const ts = {
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        setVisibleRange: vi.fn(),
        timeToCoordinate: vi.fn(() => null),
        height: vi.fn(() => 0),
      };
      chart.timeScale.mockImplementation(() => ts);
      // Data was pushed by the ready-gated data effect; the fit is pending.
      expect(ts.fitContent).not.toHaveBeenCalled();

      const fit = CapturingRO.instances.find((ro) =>
        ro.targets.some((el) => el.getAttribute("data-testid") === "tradingview-chart"),
      );
      expect(fit).toBeTruthy();
      fit!.emit(800, 420);
      expect(ts.fitContent).toHaveBeenCalledTimes(1);

      // A duplicate observation at the same size does not refit.
      fit!.emit(800, 420);
      expect(ts.fitContent).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("unmount does not throw when remove() reports the chart already disposed, and sibling cleanups still run", () => {
    vi.stubGlobal("ResizeObserver", CapturingRO);
    CapturingRO.instances = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    try {
      const { unmount } = render(() => <TradingViewChart candles={CANDLES} />);
      const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
      const fit = CapturingRO.instances.find((ro) =>
        ro.targets.some((el) => el.getAttribute("data-testid") === "tradingview-chart"),
      );
      expect(fit).toBeTruthy();
      fit!.emit(800, 420);
      expect(sizeCalls(chart)).toHaveLength(1);

      chart.remove.mockImplementationOnce(() => {
        throw new Error("Object is disposed");
      });
      expect(() => unmount()).not.toThrow();
      expect(chart.remove).toHaveBeenCalledTimes(1);
      expect(fit!.disconnects).toBeGreaterThan(0);

      // Queued fit-observer delivery after disposal must not reach the chart.
      fit!.emit(1024, 500);
      expect(sizeCalls(chart)).toHaveLength(1);

      // The overlay redraw cleanup (separate effect) must have removed its
      // window listener: a post-unmount resize schedules no frame.
      rafSpy.mockClear();
      window.dispatchEvent(new Event("resize"));
      expect(rafSpy).not.toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test("imperative handle is inert after a throwing remove()", () => {
    let handle: any = null;
    const { unmount } = render(() => (
      <TradingViewChart candles={CANDLES} ref={(h: any) => { handle = h; }} />
    ));
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const ts = {
      subscribeVisibleLogicalRangeChange: vi.fn(),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
      fitContent: vi.fn(),
      setVisibleLogicalRange: vi.fn(),
      setVisibleRange: vi.fn(),
      timeToCoordinate: vi.fn(() => null),
      height: vi.fn(() => 0),
    };
    chart.timeScale.mockImplementation(() => ts);
    chart.remove.mockImplementationOnce(() => {
      throw new Error("Object is disposed");
    });
    expect(() => unmount()).not.toThrow();
    expect(handle.getChart()).toBeNull();
    handle.fitContent();
    handle.zoomToIndexRange(0, 1, CANDLES.length);
    expect(ts.fitContent).not.toHaveBeenCalled();
    expect(ts.setVisibleLogicalRange).not.toHaveBeenCalled();
  });
});

describe("fit-once window guard", () => {
  test("refits when only the right edge changes and stays inert for an unchanged window", () => {
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 800, height: 420, x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 420,
      toJSON: () => ({}),
    } as DOMRect);
    try {
      const [candles, setCandles] = createSignal(CANDLES);
      render(() => <TradingViewChart candles={candles()} />);
      const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
      const ts = {
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        setVisibleRange: vi.fn(),
        timeToCoordinate: vi.fn(() => null),
        height: vi.fn(() => 0),
      };
      chart.timeScale.mockImplementation(() => ts);
      const extra = { time: "2026-10-12 09:17:00", open: 25725, high: 25740, low: 25720, close: 25735, volume: 900 };
      // Right edge moved (same first bar) -> one refit.
      setCandles([...CANDLES, extra]);
      expect(ts.fitContent).toHaveBeenCalledTimes(1);
      // Same window in a fresh array -> no second fit.
      setCandles([...CANDLES, extra]);
      expect(ts.fitContent).toHaveBeenCalledTimes(1);
    } finally {
      rectSpy.mockRestore();
    }
  });
});

describe("trade markers by side", () => {
  test("LONG entry is a buy-side arrow below the bar, SHORT a sell-side arrow above it; TP/SL exits colour by reason", () => {
    const trades = [
      {
        id: 1, strategy: "", symbol: "NIFTY", side: "LONG", entry_price: 25710, exit_price: 25725,
        entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:16:00",
        pnl: 15, net_pnl: 15, costs: 0, exit_reason: "TP", quantity: 1,
      },
      {
        id: 2, strategy: "", symbol: "NIFTY", side: "SHORT", entry_price: 25725, exit_price: 25730,
        entry_time: "2026-10-12 09:16:00", exit_time: "2026-10-12 09:16:00",
        pnl: -5, net_pnl: -5, costs: 0, exit_reason: "SL", quantity: 1,
      },
    ];
    const start = lwMocks.markers.length;
    render(() => <TradingViewChart candles={CANDLES} trades={trades} />);
    const plugin = lwMocks.markers[start];
    expect(plugin).toBeTruthy();
    expect(plugin.setMarkers).toHaveBeenCalled();
    const all = plugin.setMarkers.mock.calls.at(-1)?.[0] as any[];
    expect(all).toHaveLength(4);

    // Entry markers (TradingViewChart.tsx isBuySide): LONG -> buy, SHORT -> sell.
    expect(all.find((m) => m.shape === "arrowUp")).toMatchObject({
      time: toEpochSeconds("2026-10-12 09:15:00"),
      position: "belowBar",
      color: TV_ENTRY_LONG,
      shape: "arrowUp",
      text: "LONG",
    });
    expect(all.find((m) => m.shape === "arrowDown")).toMatchObject({
      time: toEpochSeconds("2026-10-12 09:16:00"),
      position: "aboveBar",
      color: TV_ENTRY_SHORT,
      shape: "arrowDown",
      text: "SHORT",
    });
    // Exit markers: TP green above for a LONG exit, SL red below for a SHORT exit.
    expect(all.find((m) => m.shape === "circle" && m.text === "TP")).toMatchObject({
      time: toEpochSeconds("2026-10-12 09:16:00"),
      color: TV_EXIT_PROFIT,
      position: "aboveBar",
      shape: "circle",
      text: "TP",
    });
    expect(all.find((m) => m.shape === "circle" && m.text === "SL")).toMatchObject({
      time: toEpochSeconds("2026-10-12 09:16:00"),
      color: TV_EXIT_LOSS,
      position: "belowBar",
      shape: "circle",
      text: "SL",
    });
  });

  test("hideLastPriceLine suppresses the engine last-price line and tag on candles", () => {
    const start = lwMocks.series.length;
    render(() => <TradingViewChart candles={CANDLES} hideLastPriceLine />);
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const [, opts] = chart.addSeries.mock.calls[0] as [string, Record<string, unknown>];
    expect(opts.priceLineVisible).toBe(false);
    expect(opts.lastValueVisible).toBe(false);
    // The reactive preference effect must not re-enable the line afterwards.
    const candle = lwMocks.series[start];
    const lastApply = candle.applyOptions.mock.calls
      .filter(([o]: any[]) => o && "lastValueVisible" in o)
      .at(-1)?.[0];
    expect(lastApply).toMatchObject({ lastValueVisible: false, priceLineVisible: false });
  });

  test("toggling hideLastValueTag keeps hideLastPriceLine suppression intact", () => {
    const [compact, setCompact] = createSignal(true);
    const start = lwMocks.series.length;
    render(() => (
      <TradingViewChart candles={CANDLES} hideLastValueTag={compact()} hideLastPriceLine />
    ));
    const candle = lwMocks.series[start];
    const lastApply = () =>
      candle.applyOptions.mock.calls
        .filter(([o]: any[]) => o && "lastValueVisible" in o)
        .at(-1)?.[0];
    expect(lastApply()).toMatchObject({ lastValueVisible: false, priceLineVisible: false });
    setCompact(false);
    expect(lastApply()).toMatchObject({ lastValueVisible: false, priceLineVisible: false });
  });

  test("daily-bar fills at session times snap markers back to the 00:00 candle bar", () => {
    const dailyCandles = [
      { time: "2025-12-17T00:00:00", open: 100, high: 102, low: 99, close: 101, volume: 1000 },
      { time: "2025-12-18T00:00:00", open: 101, high: 104, low: 100, close: 103, volume: 1100 },
      { time: "2025-12-19T00:00:00", open: 103, high: 105, low: 102, close: 104, volume: 1200 },
    ];
    const trades = [
      {
        id: 7, strategy: "", symbol: "NIFTY", side: "SHORT", entry_price: 101, exit_price: 103,
        entry_time: "2025-12-18T09:15:00", exit_time: "2025-12-18T15:30:00",
        pnl: -20, net_pnl: -20, costs: 0, exit_reason: "EOD", quantity: 1,
      },
    ];
    const start = lwMocks.markers.length;
    render(() => <TradingViewChart candles={dailyCandles} trades={trades} compactMarkers />);
    const all = lwMocks.markers[start].setMarkers.mock.calls.at(-1)?.[0] as any[];
    const barEpoch = toEpochSeconds("2025-12-18T00:00:00");
    expect(all).toHaveLength(2);
    expect(all.find((m) => m.shape === "arrowDown")?.time).toBe(barEpoch);
    expect(all.find((m) => m.shape === "circle")?.time).toBe(barEpoch);
  });

  test("a fill late on the final daily bar still snaps to it (session time exceeds the 00:00 stamp)", () => {
    const dailyCandles = [
      { time: "2025-12-17T00:00:00", open: 100, high: 102, low: 99, close: 101, volume: 1000 },
      { time: "2025-12-18T00:00:00", open: 101, high: 104, low: 100, close: 103, volume: 1100 },
      { time: "2025-12-19T00:00:00", open: 103, high: 105, low: 102, close: 104, volume: 1200 },
    ];
    const trades = [
      {
        id: 8, strategy: "", symbol: "NIFTY", side: "LONG", entry_price: 103, exit_price: 104,
        entry_time: "2025-12-19T09:15:00", exit_time: "2025-12-19T15:30:00",
        pnl: 10, net_pnl: 10, costs: 0, exit_reason: "EOD", quantity: 1,
      },
    ];
    const start = lwMocks.markers.length;
    render(() => <TradingViewChart candles={dailyCandles} trades={trades} compactMarkers />);
    const all = lwMocks.markers[start].setMarkers.mock.calls.at(-1)?.[0] as any[];
    const lastBar = toEpochSeconds("2025-12-19T00:00:00");
    expect(all).toHaveLength(2);
    expect(all.every((m) => m.time === lastBar)).toBe(true);
  });

  test("fills outside the candle window are skipped instead of pinned to an edge bar", () => {
    const base = {
      id: 9, strategy: "", symbol: "NIFTY", side: "LONG", entry_price: 25710, exit_price: 25720,
      pnl: 10, net_pnl: 10, costs: 0, exit_reason: "TP", quantity: 1,
    };
    let start = lwMocks.markers.length;
    render(() => (
      <TradingViewChart
        candles={CANDLES}
        trades={[{ ...base, entry_time: "2026-10-12 09:20:00", exit_time: "2026-10-12 09:25:00" }]}
      />
    ));
    expect(lwMocks.markers[start].setMarkers.mock.calls.at(-1)?.[0]).toEqual([]);
    cleanup();
    // Intraday right edge is strict: half a minute past the last bar is out.
    start = lwMocks.markers.length;
    render(() => (
      <TradingViewChart
        candles={CANDLES}
        trades={[{ ...base, entry_time: "2026-10-12 09:16:30", exit_time: "" }]}
      />
    ));
    expect(lwMocks.markers[start].setMarkers.mock.calls.at(-1)?.[0]).toEqual([]);
  });

  test("coincident markers are deduped: one per bar+shape+side, distinct labels merged", () => {
    const base = {
      strategy: "", symbol: "NIFTY", side: "LONG", entry_price: 25710, exit_price: 25720,
      pnl: 10, net_pnl: 10, costs: 0, quantity: 1,
    };
    const trades = [
      { ...base, id: 1, entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:16:00", exit_reason: "TP" },
      { ...base, id: 2, entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:16:00", exit_reason: "SL" },
    ];
    const start = lwMocks.markers.length;
    render(() => <TradingViewChart candles={CANDLES} trades={trades} />);
    const all = lwMocks.markers[start].setMarkers.mock.calls.at(-1)?.[0] as any[];
    expect(all).toHaveLength(2);
    expect(all.filter((m) => m.shape === "arrowUp")).toHaveLength(1);
    expect(all.find((m) => m.shape === "circle")?.text).toBe("TP/SL");
  });

  test("exit marker colour shares one classifier with the pills: TP1/TARGET are TP, TRAILING_STOP is SL", () => {
    const base = {
      strategy: "", symbol: "NIFTY", side: "LONG", entry_price: 25710, exit_price: 25720,
      entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:16:00",
      pnl: 10, net_pnl: 10, costs: 0, quantity: 1,
    };
    const colorFor = (reason: string) => {
      const start = lwMocks.markers.length;
      render(() => <TradingViewChart candles={CANDLES} trades={[{ ...base, id: 1, exit_reason: reason }]} />);
      const all = lwMocks.markers[start].setMarkers.mock.calls.at(-1)?.[0] as any[];
      const color = all.find((m) => m.shape === "circle")?.color;
      cleanup();
      return color;
    };
    expect(colorFor("TP1")).toBe(TV_EXIT_PROFIT);
    expect(colorFor("TARGET")).toBe(TV_EXIT_PROFIT);
    expect(colorFor("TRAILING_STOP")).toBe(TV_EXIT_LOSS);
    expect(classifyExitReason("EOD")).toBe("other");
    expect(colorFor("EOD")).toBe(TV_EXIT_NEUTRAL);
  });

  test("LONG/SHORT entries and profit/loss/time exits each get a distinct semantic ink", () => {
    expect(entrySideColor("LONG")).toBe(TV_ENTRY_LONG);
    expect(entrySideColor("BUY")).toBe(TV_ENTRY_LONG);
    expect(entrySideColor("SHORT")).toBe(TV_ENTRY_SHORT);
    expect(entrySideColor("SELL")).toBe(TV_ENTRY_SHORT);
    expect(exitReasonColor("TP")).toBe(TV_EXIT_PROFIT);
    expect(exitReasonColor("SL")).toBe(TV_EXIT_LOSS);
    expect(exitReasonColor("EOD")).toBe(TV_EXIT_NEUTRAL);
    expect(new Set([
      entrySideColor("LONG"), entrySideColor("SHORT"),
      exitReasonColor("TP"), exitReasonColor("SL"), exitReasonColor("EOD"),
    ]).size).toBe(5);

    const trades = [
      {
        id: 1, strategy: "", symbol: "NIFTY", side: "LONG", entry_price: 25710, exit_price: 25725,
        entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:15:00",
        pnl: 15, net_pnl: 15, costs: 0, exit_reason: "TP", quantity: 1,
      },
      {
        id: 2, strategy: "", symbol: "NIFTY", side: "SHORT", entry_price: 25725, exit_price: 25730,
        entry_time: "2026-10-12 09:16:00", exit_time: "2026-10-12 09:16:00",
        pnl: -5, net_pnl: -5, costs: 0, exit_reason: "SL", quantity: 1,
      },
      {
        id: 3, strategy: "", symbol: "NIFTY", side: "LONG", entry_price: 25700, exit_price: 25705,
        entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:16:00",
        pnl: 5, net_pnl: 5, costs: 0, exit_reason: "EOD", quantity: 1,
      },
    ];
    const start = lwMocks.markers.length;
    render(() => <TradingViewChart candles={CANDLES} trades={trades} showAllTrades />);
    const all = lwMocks.markers[start].setMarkers.mock.calls.at(-1)?.[0] as any[];
    expect(all.find((m) => m.shape === "arrowUp")?.color).toBe(TV_ENTRY_LONG);
    expect(all.find((m) => m.shape === "arrowDown")?.color).toBe(TV_ENTRY_SHORT);
    expect(all.find((m) => m.shape === "circle" && m.text === "TP")?.color).toBe(TV_EXIT_PROFIT);
    expect(all.find((m) => m.shape === "circle" && m.text === "SL")?.color).toBe(TV_EXIT_LOSS);
    expect(all.find((m) => m.shape === "circle" && m.text === "EOD")?.color).toBe(TV_EXIT_NEUTRAL);
  });

  test("clicking a bar that carries a trade calls onTradeClick with the trade id", () => {
    const onTradeClick = vi.fn();
    const trades = [
      {
        id: 42, strategy: "", symbol: "NIFTY", side: "LONG", entry_price: 25710, exit_price: 25725,
        entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:16:00",
        pnl: 15, net_pnl: 15, costs: 0, exit_reason: "TP", quantity: 1,
      },
    ];
    render(() => <TradingViewChart candles={CANDLES} trades={trades} onTradeClick={onTradeClick} />);
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const handler = chart.subscribeClick.mock.calls.at(-1)?.[0];
    expect(handler).toBeTypeOf("function");
    handler({ time: toEpochSeconds("2026-10-12 09:16:00") });
    expect(onTradeClick).toHaveBeenCalledWith(42);
    onTradeClick.mockClear();
    // A click outside the candle window resolves no trade.
    handler({ time: toEpochSeconds("2026-10-12 09:20:00") });
    expect(onTradeClick).not.toHaveBeenCalled();
  });

  test("executionLabels hands trade markers to the detailed overlay (engine shapes hidden)", () => {
    const trades = [
      {
        id: 1, strategy: "", symbol: "NIFTY", side: "SHORT", entry_price: 25710, exit_price: 25725,
        entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:16:00",
        pnl: -15, net_pnl: -15, costs: 0, exit_reason: "EOD", quantity: 1,
      },
    ];
    const start = lwMocks.markers.length;
    render(() => <TradingViewChart candles={CANDLES} trades={trades} entryLabels executionLabels />);
    const plugin = lwMocks.markers[start];
    expect(plugin).toBeTruthy();
    expect(plugin.setMarkers.mock.calls.at(-1)?.[0]).toEqual([]);
  });

  test("compactMarkers keeps arrow/circle shapes but clears all marker text for a clean overview", () => {
    const trades = [
      {
        id: 1, strategy: "", symbol: "NIFTY", side: "SHORT", entry_price: 25710, exit_price: 25725,
        entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:16:00",
        pnl: -15, net_pnl: -15, costs: 0, exit_reason: "EOD", quantity: 1,
      },
    ];
    const start = lwMocks.markers.length;
    render(() => <TradingViewChart candles={CANDLES} trades={trades} compactMarkers />);
    const plugin = lwMocks.markers[start];
    expect(plugin).toBeTruthy();
    const all = plugin.setMarkers.mock.calls.at(-1)?.[0] as any[];
    expect(all).toHaveLength(2);
    expect(all.every((m) => m.text === "")).toBe(true);
    expect(all.find((m) => m.shape === "arrowDown")).toMatchObject({
      position: "aboveBar",
      color: TV_ENTRY_SHORT,
    });
    expect(all.find((m) => m.shape === "circle")).toMatchObject({
      position: "belowBar",
    });
  });

  test("BUY/SELL entries classify like LONG/SHORT; BUY+SL exit sits aboveBar in SL colour, SELL+TP belowBar in TP colour", () => {
    const trades = [
      {
        id: 3, strategy: "", symbol: "NIFTY", side: "BUY", entry_price: 25710, exit_price: 25690,
        entry_time: "2026-10-12 09:15:00", exit_time: "2026-10-12 09:16:00",
        pnl: -20, net_pnl: -20, costs: 0, exit_reason: "SL", quantity: 1,
      },
      {
        id: 4, strategy: "", symbol: "NIFTY", side: "SELL", entry_price: 25725, exit_price: 25700,
        entry_time: "2026-10-12 09:16:00", exit_time: "2026-10-12 09:16:00",
        pnl: 25, net_pnl: 25, costs: 0, exit_reason: "TP", quantity: 1,
      },
    ];
    const start = lwMocks.markers.length;
    render(() => <TradingViewChart candles={CANDLES} trades={trades} />);
    const plugin = lwMocks.markers[start];
    expect(plugin).toBeTruthy();
    const all = plugin.setMarkers.mock.calls.at(-1)?.[0] as any[];
    expect(all).toHaveLength(4);

    // Entry markers: isBuySide BUY -> buy arrow belowBar, SELL -> sell arrow aboveBar.
    expect(all.find((m) => m.shape === "arrowUp")).toMatchObject({
      time: toEpochSeconds("2026-10-12 09:15:00"),
      position: "belowBar",
      color: TV_ENTRY_LONG,
      shape: "arrowUp",
      text: "BUY",
    });
    expect(all.find((m) => m.shape === "arrowDown")).toMatchObject({
      time: toEpochSeconds("2026-10-12 09:16:00"),
      position: "aboveBar",
      color: TV_ENTRY_SHORT,
      shape: "arrowDown",
      text: "SELL",
    });
    // Exit position follows entry side (buy -> aboveBar, sell -> belowBar);
    // exit colour follows exit_reason — the cross combos decouple the two.
    expect(all.find((m) => m.shape === "circle" && m.text === "SL")).toMatchObject({
      time: toEpochSeconds("2026-10-12 09:16:00"),
      position: "aboveBar",
      color: TV_EXIT_LOSS,
      shape: "circle",
      text: "SL",
    });
    expect(all.find((m) => m.shape === "circle" && m.text === "TP")).toMatchObject({
      time: toEpochSeconds("2026-10-12 09:16:00"),
      position: "belowBar",
      color: TV_EXIT_PROFIT,
      shape: "circle",
      text: "TP",
    });
  });

  test("livePosition stop_loss/take_profit render as SL/TP price lines", () => {
    const start = lwMocks.series.length;
    render(() => (
      <TradingViewChart
        candles={CANDLES}
        livePosition={{ entry_price: 25710, side: "BUY", stop_loss: 25690, take_profit: 25740 }}
      />
    ));
    const candle = lwMocks.series[start];
    const calls = candle.createPriceLine.mock.calls.map(([opts]: any[]) => opts);
    expect(calls).toContainEqual(expect.objectContaining({
      price: 25710, title: "Entry 25710", color: PRIMARY, lineWidth: 1, lineStyle: LineStyle.Solid,
    }));
    expect(calls).toContainEqual(expect.objectContaining({
      price: 25690, title: "SL 25690", color: TV_EXIT_LOSS, lineWidth: 1, lineStyle: LineStyle.Dashed,
    }));
    expect(calls).toContainEqual(expect.objectContaining({
      price: 25740, title: "TP 25740", color: TV_EXIT_PROFIT, lineWidth: 1, lineStyle: LineStyle.Dashed,
    }));
  });

  test("livePosition stop_loss=0 draws no SL line (Entry/TP still drawn)", () => {
    const start = lwMocks.series.length;
    render(() => (
      <TradingViewChart
        candles={CANDLES}
        livePosition={{ entry_price: 25710, side: "BUY", stop_loss: 0, take_profit: 25740 }}
      />
    ));
    const candle = lwMocks.series[start];
    const calls = candle.createPriceLine.mock.calls.map(([opts]: any[]) => opts);
    expect(calls.map((opts) => opts.title)).toEqual(["Entry 25710", "TP 25740"]);
    expect(calls.some((opts) => opts.price === 0)).toBe(false);
  });
});

describe("chart host text alternative (A5)", () => {
  test("host is role=img with the fallback accessible name", () => {
    const { container } = render(() => <TradingViewChart candles={CANDLES} />);
    const host = container.querySelector('[data-testid="tradingview-chart"]');
    expect(host).toHaveAttribute("role", "img");
    expect(host).toHaveAttribute("aria-label", "Price chart");
  });

  test("chartLabel prop names the host per caller context", () => {
    const { container } = render(() => (
      <TradingViewChart candles={CANDLES} chartLabel="Price chart for NETWEB with trade markers" />
    ));
    const host = container.querySelector('[data-testid="tradingview-chart"]');
    expect(host).toHaveAttribute("aria-label", "Price chart for NETWEB with trade markers");
  });
});

describe("RSI pane", () => {
  /** Guide price-line options from a fresh render (default or NT theme). */
  const guideOptions = (theme?: "nt") => {
    render(() => (
      <TradingViewChart candles={CANDLES} rsiData={{ period: 14, data: [55, 60] }} theme={theme} />
    ));
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const paneOne = chart.addSeries.mock.calls
      .map((call: any[], i: number) => (call[2] === 1 ? chart.addSeries.mock.results[i].value : null))
      .filter(Boolean);
    expect(paneOne.length).toBeGreaterThan(0);
    const guides = paneOne.flatMap((s: any) => s.createPriceLine.mock.calls.map(([o]: any[]) => o));
    cleanup();
    return guides;
  };

  test("guides carry one label per value (axis label, no duplicate title)", () => {
    const guides = guideOptions();
    expect(guides.map((g: any) => g.price)).toEqual([70, 30]);
    for (const guide of guides) {
      expect(guide.axisLabelVisible).toBe(true);
      expect(guide.title).toBeUndefined();
    }
  });

  test("the 70/30 guide pair is the dedicated RSI ink in both themes", () => {
    for (const theme of [undefined, "nt"] as const) {
      expect(guideOptions(theme).map((g: any) => g.color)).toEqual([RSI_OVERBOUGHT, RSI_OVERSOLD]);
    }
  });

  test("pane title names both guide levels so red/green is not colour-only", () => {
    const drawn: string[] = [];
    const ctx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
      fillRect: vi.fn(),
      fillText: vi.fn((text: string) => drawn.push(text)),
    };
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 400, height: 300, x: 0, y: 0, top: 0, left: 0, right: 400, bottom: 300,
      toJSON: () => ({}),
    } as DOMRect);
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    try {
      render(() => <TradingViewChart candles={CANDLES} rsiData={{ period: 14, data: [55, 60] }} />);
      expect(drawn.some((text) => text.includes("OB 70"))).toBe(true);
      expect(drawn.some((text) => text.includes("OS 30"))).toBe(true);
    } finally {
      rectSpy.mockRestore();
      ctxSpy.mockRestore();
    }
  });
});

describe("pillLaneOffsets (D05 collision avoidance)", () => {
  test("colliding same-side pills stack into successive lanes by x order", () => {
    const lanes = pillLaneOffsets([
      { x: 100, y: 200, width: 40, above: false },
      { x: 110, y: 200, width: 40, above: false },
      { x: 120, y: 200, width: 40, above: false },
    ]);
    expect(lanes).toEqual([0, 1, 2]);
  });

  test("same x on opposite sides does not collide", () => {
    const lanes = pillLaneOffsets([
      { x: 100, y: 200, width: 40, above: true },
      { x: 100, y: 200, width: 40, above: false },
    ]);
    expect(lanes).toEqual([0, 0]);
  });

  test("≥6 same-x same-side cluster caps at lane 5 without bounds (legacy fallback, F5)", () => {
    const lanes = pillLaneOffsets(
      Array.from({ length: 7 }, () => ({ x: 100, y: 200, width: 40, above: false })),
    );
    expect(lanes).toEqual([0, 1, 2, 3, 4, 5, 5]);
  });

  test("≥8 same-x cluster gets distinct height-bounded lanes (R06)", () => {
    const pills = Array.from({ length: 8 }, () => ({ x: 400, y: 300, width: 40, above: false }));
    const lanes = pillLaneOffsets(pills, { width: 984, height: 900 });
    expect(lanes).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // Rects reconstructed from lanes are pairwise non-overlapping.
    const rects = lanes.map((lane) => {
      const by = 300 + 14 + lane * 20;
      return { x1: 380, x2: 420, y1: by, y2: by + 18 };
    });
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const overlap =
          rects[i].x1 < rects[j].x2 && rects[i].x2 > rects[j].x1 &&
          rects[i].y1 < rects[j].y2 && rects[i].y2 > rects[j].y1;
        expect(overlap).toBe(false);
      }
    }
  });

  test("dense top-left cluster placements are pairwise non-overlapping (R06 residual)", () => {
    const pills = Array.from({ length: 8 }, () => ({ x: 100, y: 40, width: 40, above: true }));
    const placements = pillPlacements(pills, { width: 984, height: 900 });
    // Zone semantics: over-budget gutter pills share ONE aggregate rect
    // (painted once) — dedupe shared rects before pairwise comparison.
    const rects = [...new Map(placements.map((p) => [JSON.stringify(p.rect), p.rect])).values()];
    let overlaps = 0;
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        if (rects[i].x1 < rects[j].x2 && rects[i].x2 > rects[j].x1 && rects[i].y1 < rects[j].y2 && rects[i].y2 > rects[j].y1) {
          overlaps += 1;
        }
      }
    }
    expect(overlaps).toBe(0);
    // Dense tier engages for the >6 top-region cluster.
    expect(placements.every((p) => p.compact)).toBe(true);
  });

  // Iter2 reproduction: painted rect must equal placement rect (drawPill
  // recomputes from x/y/lane/above/compact with its own clamp).
  function paintedRect(p: { x: number; y: number; width: number }, pl: { lane: number; above: boolean; compact: boolean; dx?: number }, bounds: { width: number; height: number }) {
    const h = pl.compact ? 14 : 18;
    const padX = pl.compact ? 3 : 6;
    const w = p.width - 12 + padX * 2;
    const axisSafeBx = Math.min(Math.max(p.x + (pl.dx ?? 0) - w / 2, 0), Math.max(0, bounds.width - 64 - w));
    const rawBy = pl.above ? p.y - 14 - h - pl.lane * (h + 4) : p.y + 14 + pl.lane * (h + 4);
    const c = clampPillOrigin(axisSafeBx, rawBy, w, h, bounds.width, bounds.height);
    return { x1: c.bx, y1: c.by, x2: c.bx + w, y2: c.by + h };
  }

  // Painted rects actually drawn: individuals via paintedRect mirror,
  // aggregate members contribute their single shared aggregate rect once.
  function uniquePaintedRects(
    pills: { x: number; y: number; width: number }[],
    placements: ReturnType<typeof pillPlacements>,
    bounds: { width: number; height: number },
  ) {
    return [
      ...new Map(
        placements.map((pl, i) => {
          const r = pl.aggregate ? pl.rect : paintedRect(pills[i], pl, bounds);
          return [JSON.stringify(r), r] as const;
        }),
      ).values(),
    ];
  }

  test("REPRO iter2: left-edge ≥10 same-x cluster painted rects pairwise non-overlap", () => {
    const bounds = { width: 984, height: 900 };
    const pills = Array.from({ length: 10 }, () => ({ x: 25, y: 40, width: 40, above: true }));
    const placements = pillPlacements(pills, bounds);
    const rects = uniquePaintedRects(pills, placements, bounds);
    let overlaps = 0;
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        if (rects[i].x1 < rects[j].x2 && rects[i].x2 > rects[j].x1 && rects[i].y1 < rects[j].y2 && rects[i].y2 > rects[j].y1) overlaps += 1;
      }
    }
    expect(overlaps).toBe(0);
  });

  test("REPRO iter2: staggered left-edge anchors (15px apart) painted rects non-overlap", () => {
    const bounds = { width: 984, height: 900 };
    const pills = Array.from({ length: 10 }, (_, i) => ({ x: 25, y: 80 + i * 15, width: 40, above: true }));
    const placements = pillPlacements(pills, bounds);
    const rects = uniquePaintedRects(pills, placements, bounds);
    let overlaps = 0;
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        if (rects[i].x1 < rects[j].x2 && rects[i].x2 > rects[j].x1 && rects[i].y1 < rects[j].y2 && rects[i].y2 > rects[j].y1) overlaps += 1;
      }
    }
    expect(overlaps).toBe(0);
  });

  test("REPRO iter2: painted rect equals placement rect at right edge (axis zone)", () => {
    const bounds = { width: 984, height: 900 };
    const pills = [{ x: 960, y: 300, width: 48, above: true }];
    const placements = pillPlacements(pills, bounds);
    expect(paintedRect(pills[0], placements[0], bounds)).toEqual(placements[0].rect);
    expect(placements[0].rect.x2).toBeLessThanOrEqual(920);
  });

  test("REPRO iter2: mixed-side left-edge cluster painted rects non-overlap", () => {
    const bounds = { width: 984, height: 900 };
    const pills = [
      ...Array.from({ length: 6 }, (_, i) => ({ x: 25, y: 150 + i * 18, width: 44, above: true })),
      ...Array.from({ length: 6 }, (_, i) => ({ x: 25, y: 160 + i * 18, width: 40, above: false })),
    ];
    const placements = pillPlacements(pills, bounds);
    const rects = uniquePaintedRects(pills, placements, bounds);
    let overlaps = 0;
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        if (rects[i].x1 < rects[j].x2 && rects[i].x2 > rects[j].x1 && rects[i].y1 < rects[j].y2 && rects[i].y2 > rects[j].y1) overlaps += 1;
      }
    }
    expect(overlaps).toBe(0);
  });

  test("iter7 reality fixture: distributed gutter anchors → zone rects ≤8 incl aggregates", () => {
    const bounds = { width: 984, height: 900 };
    // Mirrors real ema anchors: distributed x∈[8..90] (~6-10px apart, NOT
    // same-x), y spread across plot, mixed sides.
    const pills = Array.from({ length: 20 }, (_, i) => ({
      x: 8 + i * 4.3,
      y: 120 + i * 32,
      width: 40,
      above: i % 2 === 0,
    }));
    const placements = pillPlacements(pills, bounds);
    const zoneRects = uniquePaintedRects(pills, placements, bounds).filter((r) => r.x1 < 96);
    expect(zoneRects.length).toBeLessThanOrEqual(8);
    // Aggregate counts sum: individuals + aggregated members == input count.
    const aggMembers = placements.filter((p) => p.aggregate).length;
    expect(placements.filter((p) => !p.aggregate).length + aggMembers).toBe(pills.length);
    // Pairwise non-overlap over unique painted rects.
    const rects = uniquePaintedRects(pills, placements, bounds);
    let overlaps = 0;
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        if (rects[i].x1 < rects[j].x2 && rects[i].x2 > rects[j].x1 && rects[i].y1 < rects[j].y2 && rects[i].y2 > rects[j].y1) overlaps += 1;
      }
    }
    expect(overlaps).toBe(0);
    // Paint parity for individuals.
    placements.forEach((pl, i) => {
      if (!pl.aggregate) expect(paintedRect(pills[i], pl, bounds)).toEqual(pl.rect);
    });
  });

  test("zone cap (reality): 24 distributed gutter anchors → ≤8 zone rects, per-side aggregates, paint parity", () => {
    const bounds = { width: 984, height: 900 };
    // Mirrors real ema/smc anchors along the first bars: x distributed
    // 8..90px (per-side spacing 7px, NOT same-x), y spread across the plot,
    // mixed above/below. All 24 anchors are gutter pills.
    const pills = Array.from({ length: 12 }, (_, k) => k).flatMap((k) => [
      { x: 8 + k * 7, y: 140 + k * 30, width: 40, above: true },
      { x: 11.5 + k * 7, y: 170 + k * 30, width: 40, above: false },
    ]);
    const placements = pillPlacements(pills, bounds);
    expect(placements).toHaveLength(pills.length);
    const uniqueRects = uniquePaintedRects(pills, placements, bounds);
    // Zone budget: ≤3 individuals per placed side in the zone, and no
    // fan-out escape — gutter pills beyond budget aggregate instead of
    // placing individually just right of x=96.
    const zoneIndividuals = placements.filter((p) => !p.aggregate && p.rect.x1 < 96);
    expect(zoneIndividuals.filter((p) => p.above).length).toBeLessThanOrEqual(3);
    expect(zoneIndividuals.filter((p) => !p.above).length).toBeLessThanOrEqual(3);
    expect(placements.filter((p) => !p.aggregate).length).toBeLessThanOrEqual(6);
    expect(uniqueRects.filter((r) => r.x1 < 96).length).toBeLessThanOrEqual(8);
    // Per-input-side accounting: individuals + aggregated members == input.
    for (const side of [true, false]) {
      const inputCount = pills.filter((p) => p.above === side).length;
      const accounted = placements.filter(
        (pl, i) => pills[i].above === side,
      ).length;
      expect(accounted).toBe(inputCount);
    }
    // One aggregate per overflowing side; counts/labels sum back to inputs.
    const aggIds = [...new Set(placements.filter((p) => p.aggregate).map((p) => p.aggregate!.id))];
    expect(aggIds.length).toBe(2);
    for (const id of aggIds) {
      const members = placements.filter((p) => p.aggregate?.id === id);
      const agg = members[0].aggregate!;
      expect(agg.count).toBe(members.length);
      expect(agg.label).toBe(`+${members.length}`);
      // Paint parity for the aggregate: every member shares the one rect the
      // draw loop paints via drawPillRect, sized for its label/tier.
      for (const m of members) expect(m.rect).toEqual(members[0].rect);
      expect(members[0].rect.x2 - members[0].rect.x1).toBe(
        aggregatePillWidth(agg.count, members[0].compact),
      );
      expect(members[0].rect.x1).toBeGreaterThanOrEqual(0);
      expect(members[0].rect.x2).toBeLessThanOrEqual(bounds.width - 64);
    }
    expect(
      placements.filter((p) => !p.aggregate).length +
        aggIds.reduce((sum, id) => sum + placements.find((p) => p.aggregate?.id === id)!.aggregate!.count, 0),
    ).toBe(pills.length);
    // Pairwise non-overlap over unique painted rects.
    let overlaps = 0;
    for (let i = 0; i < uniqueRects.length; i += 1) {
      for (let j = i + 1; j < uniqueRects.length; j += 1) {
        if (uniqueRects[i].x1 < uniqueRects[j].x2 && uniqueRects[i].x2 > uniqueRects[j].x1 && uniqueRects[i].y1 < uniqueRects[j].y2 && uniqueRects[i].y2 > uniqueRects[j].y1) overlaps += 1;
      }
    }
    expect(overlaps).toBe(0);
    // Paint parity for individuals (placement rect == drawPill rect).
    placements.forEach((pl, i) => {
      if (!pl.aggregate) expect(paintedRect(pills[i], pl, bounds)).toEqual(pl.rect);
    });
  });

  test("iter6: gutter cap ≤3/side + cascade bx increasing with lane + paint parity", () => {
    const bounds = { width: 984, height: 900 };
    const pills = Array.from({ length: 14 }, () => ({ x: 20, y: 300, width: 40, above: true }));
    const placements = pillPlacements(pills, bounds);
    const individuals = placements.filter((p) => !p.aggregate);
    expect(individuals.filter((p) => p.above).length).toBeLessThanOrEqual(3);
    expect(individuals.filter((p) => !p.above).length).toBeLessThanOrEqual(3);
    // Total gutter individuals + aggregate pills ≤8 (6 individuals + aggregates).
    const aggIds = new Set(placements.filter((p) => p.aggregate).map((p) => p.aggregate!.id));
    expect(individuals.length + aggIds.size).toBeLessThanOrEqual(8);
    const rects = uniquePaintedRects(pills, placements, bounds);
    let overlaps = 0;
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        if (rects[i].x1 < rects[j].x2 && rects[i].x2 > rects[j].x1 && rects[i].y1 < rects[j].y2 && rects[i].y2 > rects[j].y1) overlaps += 1;
      }
    }
    expect(overlaps).toBe(0);
    placements.forEach((pl, i) => {
      if (!pl.aggregate) expect(paintedRect(pills[i], pl, bounds)).toEqual(pl.rect);
    });
    const aboveLanes = individuals
      .filter((p) => p.above)
      .sort((a, b) => a.lane - b.lane)
      .slice(0, 3);
    expect(aboveLanes.map((p) => p.lane)).toEqual([0, 1, 2]);
    expect(aboveLanes[1].rect.x1).toBeGreaterThan(aboveLanes[0].rect.x1);
    expect(aboveLanes[2].rect.x1).toBeGreaterThan(aboveLanes[1].rect.x1);
  });

  test("iter3: gutter fixture ≥12 same-side pills pairwise non-overlap (unique rects)", () => {
    const bounds = { width: 984, height: 900 };
    const pills = Array.from({ length: 12 }, (_, i) => ({
      x: 8 + i * 3.6,
      y: 60 + i * 10,
      width: 40,
      above: true,
    }));
    const placements = pillPlacements(pills, bounds);
    const unique = [...new Map(placements.map((p) => [JSON.stringify(p.rect), p.rect])).values()];
    let overlaps = 0;
    for (let i = 0; i < unique.length; i += 1) {
      for (let j = i + 1; j < unique.length; j += 1) {
        if (unique[i].x1 < unique[j].x2 && unique[i].x2 > unique[j].x1 && unique[i].y1 < unique[j].y2 && unique[i].y2 > unique[j].y1) overlaps += 1;
      }
    }
    expect(overlaps).toBe(0);
  });

  test("iter3: saturated gutter cluster aggregates overflow into one '+N' pill", () => {
    const bounds = { width: 300, height: 180 };
    const pills = Array.from({ length: 14 }, () => ({ x: 20, y: 90, width: 40, above: true }));
    const placements = pillPlacements(pills, bounds);
    const aggregated = placements.filter((p) => p.aggregate);
    expect(aggregated.length).toBeGreaterThanOrEqual(2);
    const agg = aggregated[0].aggregate!;
    expect(agg.label).toBe(`+${aggregated.length}`);
    expect(agg.count).toBe(aggregated.length);
    // All aggregate members share one rect; kept pills keep labels (no aggregate flag).
    for (const p of aggregated) expect(p.rect).toEqual(aggregated[0].rect);
    expect(placements.some((p) => !p.aggregate)).toBe(true);
    // Paint parity for the aggregate: rect dims match aggregatePillWidth tier.
    const r = aggregated[0].rect;
    expect(r.x2 - r.x1).toBe(aggregatePillWidth(agg.count, aggregated[0].compact));
    // Unique rects pairwise non-overlapping.
    const unique = [...new Map(placements.map((p) => [JSON.stringify(p.rect), p.rect])).values()];
    let overlaps = 0;
    for (let i = 0; i < unique.length; i += 1) {
      for (let j = i + 1; j < unique.length; j += 1) {
        if (unique[i].x1 < unique[j].x2 && unique[i].x2 > unique[j].x1 && unique[i].y1 < unique[j].y2 && unique[i].y2 > unique[j].y1) overlaps += 1;
      }
    }
    expect(overlaps).toBe(0);
  });

  test("iter4: gutter pills never intersect the Volume title rect (hasRsi=false geometry)", () => {
    // No-RSI mode: price pane is the full plot (872px), Volume strip top at
    // 0.85*872≈741; conservative title zone {0,739,96,759} (iter4 widening).
    const titleRect = { x1: 0, y1: 739, x2: 96, y2: 759 };
    const bounds = { width: 984, height: 900, blocked: [titleRect] };
    const pills = Array.from({ length: 12 }, (_, i) => ({
      x: 8 + i * 3.6,
      y: 735 + i * 5,
      width: 40,
      above: i % 2 === 0,
    }));
    const placements = pillPlacements(pills, bounds);
    const intersectsTitle = (r: { x1: number; y1: number; x2: number; y2: number }) =>
      r.x1 < titleRect.x2 && r.x2 > titleRect.x1 && r.y1 < titleRect.y2 && r.y2 > titleRect.y1;
    for (const pl of placements) {
      expect(intersectsTitle(pl.rect)).toBe(false);
    }
    const unique = [...new Map(placements.map((p) => [JSON.stringify(p.rect), p.rect])).values()];
    let overlaps = 0;
    for (let i = 0; i < unique.length; i += 1) {
      for (let j = i + 1; j < unique.length; j += 1) {
        if (unique[i].x1 < unique[j].x2 && unique[i].x2 > unique[j].x1 && unique[i].y1 < unique[j].y2 && unique[i].y2 > unique[j].y1) overlaps += 1;
      }
    }
    expect(overlaps).toBe(0);
  });

  test("iter4: saturated aggregate never lands on the Volume title rect", () => {
    const titleRect = { x1: 0, y1: 151, x2: 96, y2: 171 };
    const bounds = { width: 300, height: 180, blocked: [titleRect] };
    const pills = Array.from({ length: 14 }, () => ({ x: 20, y: 90, width: 40, above: true }));
    const placements = pillPlacements(pills, bounds);
    const agg = placements.find((p) => p.aggregate);
    expect(agg).toBeDefined();
    const r = agg!.rect;
    const intersects = r.x1 < titleRect.x2 && r.x2 > titleRect.x1 && r.y1 < titleRect.y2 && r.y2 > titleRect.y1;
    expect(intersects).toBe(false);
  });

  test("pills avoid the right price-axis zone (R06 residual)", () => {
    const placements = pillPlacements(
      [{ x: 960, y: 300, width: 48, above: true }],
      { width: 984, height: 900 },
    );
    // Axis zone starts at 984-64=920: placed rect must end at or before it
    // (via clamp/flip), never paint over axis labels.
    expect(placements[0].rect.x2).toBeLessThanOrEqual(920);
  });

  test("pills shift out of pane-title blocked zones (R06)", () => {
    // Title zone at top-left (Volume strip): pill anchored under it must lane-shift.
    const blocked = [{ x1: 6, y1: 590, x2: 76, y2: 604 }];
    const lanes = pillLaneOffsets(
      [
        { x: 30, y: 560, width: 40, above: false },
        { x: 400, y: 560, width: 40, above: false },
      ],
      { width: 984, height: 900, blocked },
    );
    expect(lanes[0]).toBeGreaterThan(0);
    expect(lanes[1]).toBe(0);
    const by = 560 + 14 + lanes[0] * 20;
    expect(by + 18 <= blocked[0].y1 || by >= blocked[0].y2).toBe(true);
  });

  test("edge pill origins clamp inside the canvas rect (F5)", () => {
    expect(clampPillOrigin(-80, -30, 40, 18, 200, 100)).toEqual({ bx: 0, by: 0 });
    expect(clampPillOrigin(190, 95, 40, 18, 200, 100)).toEqual({ bx: 160, by: 82 });
    expect(clampPillOrigin(50, 40, 40, 18, 200, 100)).toEqual({ bx: 50, by: 40 });
    // Pill wider than the canvas: clamps to 0, never negative.
    expect(clampPillOrigin(10, 10, 300, 18, 200, 100)).toEqual({ bx: 0, by: 10 });
  });

  test("well-separated pills all stay in lane 0, offsets indexed to input order", () => {
    const lanes = pillLaneOffsets([
      { x: 500, y: 200, width: 40, above: false },
      { x: 100, y: 200, width: 40, above: false },
      { x: 300, y: 200, width: 40, above: false },
    ]);
    expect(lanes).toEqual([0, 0, 0]);
  });
});

describe("axis formatting", () => {
  // 2026-12-18 11:30 IST.
  const EPOCH = Date.UTC(2026, 11, 18, 6, 0, 0) / 1000;

  test("price labels carry one ₹ unit and never double-prefix", () => {
    expect(formatInrPrice(4588)).toBe("₹4,588.00");
    expect(formatInrPrice(100000)).toBe("₹1,00,000.00");
    expect(formatInrPrice(100)).toBe("₹100.00");
    expect(formatInrPrice("₹100")).toBe("₹100");
    expect(formatInrPrice("100")).toBe("₹100");
    expect(formatInrPrice(Number.NaN)).toBe("");
  });

  test("median bar interval distinguishes intraday from daily", () => {
    expect(medianBarIntervalSeconds([0, 300, 600, 900])).toBe(300);
    expect(medianBarIntervalSeconds([0, 86400, 2 * 86400])).toBe(86400);
    expect(medianBarIntervalSeconds([])).toBe(0);
    expect(medianBarIntervalSeconds([42])).toBe(0);
  });

  test("one granularity per axis from span + bar interval", () => {
    expect(axisTickGranularity(3600, 300)).toBe("time");
    expect(axisTickGranularity(3 * 86400, 300)).toBe("dayTime");
    expect(axisTickGranularity(30 * 86400, 86400)).toBe("day");
    expect(axisTickGranularity(800 * 86400, 86400)).toBe("dayYear");
    // Unknown interval is treated as daily.
    expect(axisTickGranularity(3600, 0)).toBe("day");
  });

  test("every tick type renders in the chosen family, never mixed", () => {
    expect(formatAxisTick(EPOCH, "time")).toBe("11:30");
    expect(formatAxisTick(EPOCH, "day")).toBe("18 Dec");
    expect(formatAxisTick(EPOCH, "dayTime")).toBe("18 Dec 11:30");
    expect(formatAxisTick(EPOCH, "dayYear")).toBe("18 Dec 2026");
  });
});

describe("chart ink and bar spacing", () => {
  test("down candles clear the 3:1 non-text floor on the chart background", () => {
    // Body SCALE_BLUE[5], border/wick SCALE_BLUE[4]; up stays white.
    expect(contrastRatio(SCALE_BLUE[5], CHART_BG)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(SCALE_BLUE[4], CHART_BG)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(MARKER_BORDER, CHART_BG)).toBeGreaterThanOrEqual(3);
    // The previous body (SCALE_BLUE[6]) sat just under the floor.
    expect(contrastRatio(SCALE_BLUE[6], CHART_BG)).toBeLessThan(3);
  });

  test("bar spacing floor keeps candle bodies at least 3px and caps bars in view", () => {
    render(() => <TradingViewChart candles={CANDLES} />);
    const opts = vi.mocked(createChart).mock.calls.at(-1)?.[1] as any;
    // The engine renders 3px bodies for spacing in [2.5, 4].
    expect(MIN_BAR_SPACING_PX).toBeGreaterThanOrEqual(2.5);
    expect(opts.timeScale.minBarSpacing).toBe(MIN_BAR_SPACING_PX);
    expect(opts.timeScale.barSpacing).toBeGreaterThanOrEqual(opts.timeScale.minBarSpacing);
  });
});

describe("OHLC crosshair readout", () => {
  test("updates on crosshair move and hides when the crosshair leaves", () => {
    const start = lwMocks.series.length;
    const { container } = render(() => <TradingViewChart candles={CANDLES} />);
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const candle = lwMocks.series[start];
    const volume = lwMocks.series[start + 1];
    const handler = chart.subscribeCrosshairMove.mock.calls.at(-1)?.[0];
    expect(handler).toBeTypeOf("function");
    const legend = container.querySelector('[data-testid="tradingview-ohlc-legend"]') as HTMLElement;
    const readout = container.querySelector('[data-testid="tradingview-ohlc-readout"]') as HTMLElement;
    expect(legend.hidden).toBe(true);

    handler({
      time: toEpochSeconds(CANDLES[0].time),
      seriesData: new Map<any, any>([
        [candle, { open: 100, high: 110, low: 90, close: 105 }],
        [volume, { value: 1234 }],
      ]),
    });
    expect(legend.hidden).toBe(false);
    expect(readout.textContent).toBe(
      formatOhlcReadout({ open: 100, high: 110, low: 90, close: 105, volume: 1234 }),
    );
    expect(readout.textContent).toContain("+5.00%");
    expect(readout.textContent).toContain("V 1.2K");

    // Moving to another bar replaces the text in place (same node).
    handler({
      time: toEpochSeconds(CANDLES[1].time),
      seriesData: new Map<any, any>([
        [candle, { open: 105, high: 108, low: 100, close: 102 }],
      ]),
    });
    expect(readout.textContent).toContain("O ₹105.00");
    expect(readout.textContent).toContain("-2.86%");
    expect(readout.textContent).not.toContain("V ");

    handler({ time: undefined, seriesData: new Map() });
    expect(legend.hidden).toBe(true);
    expect(readout.textContent).toBe("");
  });

  test("direction key names both candle directions", () => {
    const { container } = render(() => <TradingViewChart candles={CANDLES} />);
    const key = container.querySelector('[data-testid="tradingview-direction-key"]');
    expect(key?.textContent).toContain("Up");
    expect(key?.textContent).toContain("Down");
  });

  test("pattern overlay tooltip shows line details on hover and hides when the crosshair leaves", () => {
    const start = lwMocks.series.length;
    const tooltip = "Bull Flag (bull_flag) · bullish · confirmed · conf 82.5% · 2026-01-05 → 2026-01-07 · line 1/2";
    const { container } = render(() => (
      <TradingViewChart
        candles={CANDLES}
        emaData={[
          { label: "pattern:bull_flag:0", color: "#f59e0b", data: [25705, 25720], width: 2, tooltip },
          { label: "EMA9", color: "#38bdf8", data: [25700, 25715] },
        ]}
      />
    ));
    const chart = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const patternLine = lwMocks.series[start + 2];
    const plainEma = lwMocks.series[start + 3];
    const lineCalls = chart.addSeries.mock.calls.filter(([kind]: any[]) => kind === "line");
    expect(lineCalls[0]?.[1]).toMatchObject({ crosshairMarkerVisible: true });
    expect(lineCalls[1]?.[1]).toMatchObject({ crosshairMarkerVisible: false });

    const handler = chart.subscribeCrosshairMove.mock.calls.at(-1)?.[0];
    const tip = container.querySelector('[data-testid="tradingview-pattern-tooltip"]') as HTMLElement;
    Object.defineProperty(container.querySelector('[data-testid="tradingview-chart"]')!, "clientWidth", {
      value: 800,
      configurable: true,
    });
    expect(tip.hidden).toBe(true);

    patternLine.priceToCoordinate.mockReturnValue(100);
    handler({
      time: toEpochSeconds(CANDLES[0].time),
      point: { x: 210, y: 100 + PATTERN_TOOLTIP_HIT_PX - 2 },
      seriesData: new Map<any, any>([[patternLine, { value: 25705 }]]),
    });
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe(tooltip);
    expect(tip.style.borderColor).toBe("#f59e0b");
    expect(tip.style.left).toBe("222px");

    // Outside the hit band no details show; an untitled EMA never shows a tooltip.
    handler({
      time: toEpochSeconds(CANDLES[0].time),
      point: { x: 210, y: 100 + PATTERN_TOOLTIP_HIT_PX + 6 },
      seriesData: new Map<any, any>([[patternLine, { value: 25705 }]]),
    });
    expect(tip.hidden).toBe(true);
    plainEma.priceToCoordinate.mockReturnValue(100);
    handler({
      time: toEpochSeconds(CANDLES[0].time),
      point: { x: 210, y: 100 },
      seriesData: new Map<any, any>([[plainEma, { value: 25700 }]]),
    });
    expect(tip.hidden).toBe(true);
    handler({ time: undefined, point: null, seriesData: new Map() });
    expect(tip.hidden).toBe(true);
  });

  test("findHoveredPatternTooltip picks the nearest line within the hit band", () => {
    const a = { setData: vi.fn(), priceToCoordinate: vi.fn(() => 100) } as any;
    const b = { setData: vi.fn(), priceToCoordinate: vi.fn(() => 108) } as any;
    const lines = [
      { label: "pattern:a:0", color: "#aaaaaa", data: [1], tooltip: "A details" },
      { label: "pattern:b:0", color: "#bbbbbb", data: [1], tooltip: "B details" },
    ];
    const seriesData = new Map<any, any>([[a, { value: 10 }], [b, { value: 20 }]]);
    expect(findHoveredPatternTooltip(lines, [a, b], seriesData, { x: 50, y: 106 })?.tooltip)
      .toBe("B details");
    expect(findHoveredPatternTooltip(lines, [a, b], seriesData, { x: 50, y: 101 })?.tooltip)
      .toBe("A details");
    expect(findHoveredPatternTooltip(lines, [a, b], seriesData, { x: 50, y: 200 })).toBeNull();
  });
});

describe("last-value tag / axis tick collision", () => {
  test("the series price formatter blanks the tick covered by the last-value tag", () => {
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 400, height: 300, x: 0, y: 0, top: 0, left: 0, right: 400, bottom: 300,
      toJSON: () => ({}),
    } as DOMRect);
    const ctx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
      fillRect: vi.fn(),
      fillText: vi.fn(),
    };
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    try {
      const bars = [
        { time: "2026-10-12 09:15:00", open: 1080, high: 1095, low: 1075, close: 1085, volume: 10 },
        { time: "2026-10-12 09:16:00", open: 1085, high: 1092, low: 1080, close: 1088, volume: 12 },
      ];
      const [candles, setCandles] = createSignal(bars);
      const start = lwMocks.series.length;
      render(() => <TradingViewChart candles={candles()} />);
      const candle = lwMocks.series[start];
      candle.priceScale().getVisibleRange.mockReturnValue({ from: 1000, to: 1100 });
      // A fresh candle array re-runs the overlay draw with the scale range set.
      setCandles([...bars]);
      const formatCall = candle.applyOptions.mock.calls
        .map(([opts]: any[]) => opts)
        .filter((opts: any) => opts?.priceFormat)
        .at(-1);
      expect(formatCall).toBeTruthy();
      expect(formatCall.priceFormat.formatter(1090)).toBe("");
      expect(formatCall.priceFormat.formatter(1080)).toBe("₹1,080.00");
      expect(formatCall.priceFormat.formatter(1088)).toBe("₹1,088.00");
    } finally {
      rectSpy.mockRestore();
      ctxSpy.mockRestore();
    }
  });

  test("the covered grid tick is suppressed, neighbouring ticks are not", () => {
    const span = priceAxisTickSpan(1100, 1000, 300);
    expect(span).toBe(10);
    expect(priceAxisTicks(1000, 1100, span)).toContain(1090);
    const suppression = tickLabelSuppressionForLastValue(1088, 1000, 1100, 300);
    expect(suppression).toMatchObject({ span: 10, last: 1088 });
    expect(shouldSuppressTickLabel(1090, suppression)).toBe(true);
    expect(shouldSuppressTickLabel(1080, suppression)).toBe(false);
    // The tag's own value and off-grid prices are never blanked.
    expect(shouldSuppressTickLabel(1088, suppression)).toBe(false);
    expect(shouldSuppressTickLabel(1085, suppression)).toBe(false);
  });

  test("no suppression when the nearest tick clears the tag", () => {
    // 1085 sits 5 points (15px) from 1090: tag+tick half-heights are 14px.
    expect(tickLabelSuppressionForLastValue(1085, 1000, 1100, 300)).toBeNull();
  });

  test("geometry helpers reject degenerate input", () => {
    expect(isAxisTickPrice(1090, 10)).toBe(true);
    expect(isAxisTickPrice(1085, 10)).toBe(false);
    expect(isAxisTickPrice(1090, 0)).toBe(false);
    expect(priceAxisTicks(1000, 1100, 0)).toEqual([]);
    expect(priceAxisTickSpan(1000, 1000, 300)).toBe(0);
    expect(axisTickOverlapsLastValueTag(NaN, 1090, 3)).toBe(false);
    expect(tickLabelSuppressionForLastValue(1088, 1000, 1100, 0)).toBeNull();
  });

  test("readout formatting is compact and direction-aware", () => {
    expect(formatCompactVolume(1234)).toBe("1.2K");
    expect(formatCompactVolume(2_500_000)).toBe("2.50M");
    expect(ohlcChangePct(100, 105)).toBe(5);
    expect(ohlcChangePct(0, 105)).toBeNull();
  });
});
