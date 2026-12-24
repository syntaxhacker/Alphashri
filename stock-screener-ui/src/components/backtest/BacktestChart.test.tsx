// @vitest-environment happy-dom
import { describe, expect, test, afterEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { render, screen, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import {
  BACKTEST_PRICE_AXIS_MIN_WIDTH,
  BacktestChart,
  backtestPriceScaleOptions,
  buildDayScopedLevelSeries,
  candlePriceSpan,
  dedupeNearLevels,
  mapTrades,
  zoomToTrade,
} from "./BacktestChart";

// Delayed-handle mock for the lazy TradingViewChart wrapper (F1): the ref
// callback fires `delayMs` after mount, simulating a slow chart chunk.
const tvMock = vi.hoisted(() => {
  const calls: { method: string; args: unknown[] }[] = [];
  const handle = {
    getChart: () => null,
    getCandleSeries: () => null,
    fitContent: (...args: unknown[]) => { calls.push({ method: "fitContent", args }); },
    zoomToIndexRange: (...args: unknown[]) => { calls.push({ method: "zoomToIndexRange", args }); },
    zoomToTimeRange: (...args: unknown[]) => { calls.push({ method: "zoomToTimeRange", args }); },
  };
  return {
    delayMs: 30,
    calls,
    handle,
    capturedRsiData: [] as unknown[],
    capturedEmaData: [] as unknown[],
    capturedMarkLines: [] as unknown[],
    capturedHideLastValueTag: [] as unknown[],
    capturedShowVolume: [] as unknown[],
    capturedOnChartReady: [] as unknown[],
  };
});

vi.mock("../chart/TradingViewChart", async () => {
  const { createEffect, onMount, onCleanup } = await import("solid-js");
  return {
    TradingViewChart: (props: {
      ref?: (h: unknown) => void;
      rsiData?: unknown;
      emaData?: unknown;
      markLines?: unknown;
      hideLastValueTag?: boolean;
      showVolume?: boolean;
      onChartReady?: unknown;
    }) => {
      // Capture reactively: the harness re-runs this on prop updates so a
      // toggle click is observable through the last captured value.
      createEffect(() => {
        tvMock.capturedRsiData.push(props.rsiData);
        tvMock.capturedEmaData.push(props.emaData);
        tvMock.capturedMarkLines.push(props.markLines);
        tvMock.capturedHideLastValueTag.push(props.hideLastValueTag);
        tvMock.capturedShowVolume.push(props.showVolume);
        tvMock.capturedOnChartReady.push(props.onChartReady);
      });
      onMount(() => {
        const t = setTimeout(() => props.ref?.(tvMock.handle), tvMock.delayMs);
        onCleanup(() => clearTimeout(t));
      });
      const el = document.createElement("div");
      el.setAttribute("data-testid", "tv-chart-mock");
      return el;
    },
  };
});
import type { SymbolChartData } from "../../types/backtest";
import { normalizeTime } from "../../utils/ui-helpers";
import { normalizeBacktest } from "../../utils/chart/normalizeBacktest";
import "@testing-library/jest-dom/vitest";

afterEach(() => {
  cleanup();
});

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

describe("normalizeTime", () => {
  test("truncates seconds and milliseconds", () => {
    expect(normalizeTime("2026-01-28T09:45:30+00:00")).toBe("2026-01-28T09:45");
    expect(normalizeTime("2026-01-28T09:45:30.123Z")).toBe("2026-01-28T09:45");
  });

  test("handles various date formats", () => {
    expect(normalizeTime("2025-12-31T23:59:00Z")).toBe("2025-12-31T23:59");
    expect(normalizeTime("2024-02-29T00:00:00+00:00")).toBe("2024-02-29T00:00");
  });
});

describe("BacktestChart price-axis layout", () => {
  const line = (y: number, label = `L${y}`) => ({
    yAxis: y,
    lineStyle: { color: "#fff", type: "solid", width: 1 },
    label: { position: "insideEndTop", formatter: label },
  });

  test("candlePriceSpan measures the rendered high-low range", () => {
    expect(candlePriceSpan([{ high: 110, low: 90 }, { high: 120, low: 100 }])).toBe(30);
    expect(candlePriceSpan([])).toBe(0);
    expect(candlePriceSpan([{ high: 100, low: 100 }])).toBe(0);
    expect(candlePriceSpan([{ high: NaN, low: 100 }, { high: 110, low: 90 }])).toBe(20);
  });

  test("dedupeNearLevels keeps the first of a near-duplicate cluster", () => {
    const lines = [line(100, "OR-H"), line(101, "R1"), line(150, "S1")];
    // span 1000 → 2% gap = 20, so only 100/101 collide.
    expect(dedupeNearLevels(lines, 1000).map((l) => l.label.formatter)).toEqual(["OR-H", "S1"]);
  });

  test("keeps levels separated by at least the gap", () => {
    expect(dedupeNearLevels([line(100), line(121), line(142)], 1000)).toHaveLength(3);
  });

  test("returns the input untouched when the span is unknown", () => {
    const lines = [line(100), line(101)];
    expect(dedupeNearLevels(lines, 0)).toBe(lines);
  });

  test("non-finite prices pass through to the chart's own guard", () => {
    expect(dedupeNearLevels([line(NaN), line(NaN)], 1000)).toHaveLength(2);
  });

  test("price-scale options give the axis more vertical room and a minimum width", () => {
    const withVolume = backtestPriceScaleOptions(true);
    // Engine default top margin is 0.2; the backtest chart needs the pane.
    expect(withVolume.scaleMargins.top).toBeLessThan(0.2);
    expect(withVolume.scaleMargins.bottom).toBe(0.1);
    expect(withVolume.minimumWidth).toBe(BACKTEST_PRICE_AXIS_MIN_WIDTH);
    expect(withVolume.entireTextOnly).toBe(true);
    // Without the volume strip the bottom margin can shrink too.
    expect(backtestPriceScaleOptions(false).scaleMargins.bottom).toBeLessThan(
      withVolume.scaleMargins.bottom,
    );
  });
});

describe("mapTrades side canonicalization", () => {
  test("maps BUY/SELL to LONG/SHORT and defaults missing side to LONG", () => {
    const mk = (id: number, time: string, side?: string) => ({
      trade_id: id, type: "entry" as const, time, date: "2026-05-07", candle_idx: 0, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20, trading_costs: 2,
        net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "TP" as const, hold_duration_minutes: 60, side,
      },
    });
    const data = {
      symbol: "NETWEB", candles: [], orb_zones: [], pivot_levels: [], week52_levels: [],
      trades: [mk(1, "2026-05-07T09:15:00", "BUY"), mk(2, "2026-05-07T09:20:00", "SELL"), mk(3, "2026-05-07T09:25:00")],
    } as unknown as SymbolChartData;
    expect(mapTrades(data).map((t) => t.side)).toEqual(["LONG", "SHORT", "LONG"]);
  });

  test("propagates entry sl_price/tp_price verbatim (null preserved, absent stays undefined)", () => {
    const mk = (id: number, time: string, side: string, sl_price?: number | null, tp_price?: number | null) => ({
      trade_id: id, type: "entry" as const, time, date: "2026-05-07", candle_idx: 0, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20, trading_costs: 2,
        net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "TP" as const, hold_duration_minutes: 60, side, sl_price, tp_price,
      },
    });
    // Genuinely absent: literal without sl_price/tp_price keys (mk's shorthand would set them undefined).
    const absent = {
      trade_id: 3, type: "entry" as const, time: "2026-05-07T09:25:00", date: "2026-05-07", candle_idx: 0, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20, trading_costs: 2,
        net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "TP" as const, hold_duration_minutes: 60, side: "BUY",
      },
    };
    expect("sl_price" in absent.trade).toBe(false);
    expect("tp_price" in absent.trade).toBe(false);
    const data = {
      symbol: "NETWEB", candles: [], orb_zones: [], pivot_levels: [], week52_levels: [],
      trades: [
        mk(1, "2026-05-07T09:15:00", "BUY", 95, 110),
        mk(2, "2026-05-07T09:20:00", "SELL", 105, 90),
        absent,
        mk(4, "2026-05-07T09:30:00", "SELL", null, null),
      ],
    } as unknown as SymbolChartData;
    const mapped = mapTrades(data) as unknown as { sl_price?: number | null; tp_price?: number | null }[];
    expect(mapped.map((t) => [t.sl_price, t.tp_price])).toEqual([
      [95, 110],
      [105, 90],
      [undefined, undefined],
      [null, null],
    ]);
  });
});

describe("BacktestChart reactivity", () => {
  test("switches from loading to empty when isLoading and chartData change", () => {
    const [isLoading, setIsLoading] = createSignal(true);
    const [chartData] = createSignal<SymbolChartData | null>(null);
    render(() => (
      <BacktestChart symbol="RELIANCE" chartData={chartData()} isLoading={isLoading()} />
    ), { wrapper: Wrapper });
    expect(screen.getByTestId("backtest-chart-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("backtest-chart-empty")).not.toBeInTheDocument();

    setIsLoading(false);
    expect(screen.queryByTestId("backtest-chart-loading")).not.toBeInTheDocument();
    expect(screen.getByTestId("backtest-chart-empty")).toBeInTheDocument();
    expect(screen.getByText("No chart data for RELIANCE")).toBeInTheDocument();
  });
});

describe("BacktestChart lazy handle registry (F1)", () => {
  function chartDataFor(symbol: string, withRsi = false): SymbolChartData {
    return {
      symbol,
      ...(withRsi ? { rsi: { period: 14, data: [55] } } : {}),
      candles: [
        {
          time: "2026-05-07T09:15:00", date: "2026-05-07", time_str: "09:15",
          open: 100, high: 101, low: 99, close: 100, volume: 1000,
        },
      ],
      orb_zones: [],
      pivot_levels: [],
      week52_levels: [],
      trades: [
        {
          trade_id: 1, type: "entry", time: "2026-05-07T09:15:00", date: "2026-05-07",
          candle_idx: 0, price: 100,
          marker: { symbol: "triangle", color: "#00f", size: 10 },
          trade: {
            entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20,
            gross_pnl_pct: 1.8, trading_costs: 2, net_pnl: 18, net_pnl_pct: 1.8,
            exit_reason: "TP", hold_duration_minutes: 60, side: "BUY",
            entry_time: "2026-05-07T09:15:00", exit_time: "2026-05-07T09:20:00",
          },
        },
      ],
      date_range: { start: "2026-05-07", end: "2026-05-07" },
      total_candles: 1,
      total_trades: 1,
    } as unknown as SymbolChartData;
  }

  afterEach(() => {
    tvMock.calls.length = 0;
    tvMock.delayMs = 30;
    tvMock.capturedHideLastValueTag.length = 0;
    tvMock.capturedShowVolume.length = 0;
    tvMock.capturedOnChartReady.length = 0;
  });

  test("hides the duplicate last-value tag and applies the price-scale layout", async () => {
    const cd = chartDataFor("NETWEB");
    render(() => <BacktestChart symbol="NETWEB" chartData={cd} />, { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();

    expect(tvMock.capturedHideLastValueTag.at(-1)).toBe(true);
    // The backtest passes no volume: the histogram series + pane title are skipped.
    expect(tvMock.capturedShowVolume.at(-1)).toBe(false);

    const applyOptions = vi.fn();
    const priceScale = vi.fn(() => ({ applyOptions }));
    (tvMock.capturedOnChartReady.at(-1) as (chart: unknown) => void)({ priceScale });

    expect(priceScale).toHaveBeenCalledWith("right");
    // No volume strip, so the price pane's bottom margin shrinks too.
    expect(applyOptions).toHaveBeenCalledWith(backtestPriceScaleOptions(false));
  });

  test("zoomToTrade reaches the handle on first mount even when the chart chunk is delayed", async () => {
    const cd = chartDataFor("NETWEB");
    render(() => <BacktestChart symbol="NETWEB" chartData={cd} />, { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();

    // A user can only click a trade row after the chart has loaded — retry
    // the zoom until the delayed registration lands (no symbol switch).
    await waitFor(() => {
      zoomToTrade("NETWEB", 1, cd);
      expect(tvMock.calls.some((c) => c.method === "zoomToIndexRange")).toBe(true);
    });
  });

  test("zoom preset is re-applied when the handle registers after the 150ms timer", async () => {
    tvMock.delayMs = 250;
    const cd = chartDataFor("SBILIFE");
    render(() => <BacktestChart symbol="SBILIFE" chartData={cd} zoomValue="all" />, { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();

    await waitFor(() => {
      expect(tvMock.calls.some((c) => c.method === "fitContent")).toBe(true);
    });
  });
});

describe("BacktestChart pattern overlay lines", () => {
  function patternChartData(): SymbolChartData {
    const mk = (tradeId: number, day: string, entryPrice: number) => {
      const trade = {
        entry_price: entryPrice, exit_price: entryPrice + 2, quantity: 10, gross_pnl: 20,
        gross_pnl_pct: 1, trading_costs: 0, net_pnl: 20, net_pnl_pct: 1,
        exit_reason: "EOD", hold_duration_minutes: 60, side: "SHORT",
        entry_time: `${day}T09:15:00`, exit_time: `${day}T15:30:00`,
      };
      return [
        { trade_id: tradeId, type: "entry", time: `${day}T09:15:00`, date: day, candle_idx: 0,
          price: entryPrice, marker: { symbol: "triangle", color: "#00f", size: 10 }, trade },
        { trade_id: tradeId, type: "exit", time: `${day}T15:30:00`, date: day, candle_idx: 0,
          price: entryPrice + 2, marker: { symbol: "circle", color: "#0f0", size: 10 }, trade },
      ];
    };
    const candle = (time: string, date: string) => ({
      time, date, time_str: "00:00", open: 100, high: 105, low: 99, close: 102, volume: 1000,
    });
    return {
      symbol: "NETWEB",
      candles: [
        candle("2026-05-07T00:00:00", "2026-05-07"),
        candle("2026-05-08T00:00:00", "2026-05-08"),
      ],
      orb_zones: [],
      pivot_levels: [],
      week52_levels: [],
      trades: [...mk(1, "2026-05-07", 100), ...mk(2, "2026-05-08", 110)],
      pattern_overlays: [
        {
          trade_id: 1,
          patterns: [{
            pattern_id: "bear_flag",
            pattern_name: "Bear Flag",
            start_date: "2026-05-07",
            end_date: "2026-05-08",
            trendlines: [[
              { t: "2026-05-07T00:00:00+05:30", price: 100 },
              { t: "2026-05-08T00:00:00+05:30", price: 104 },
            ]],
          }],
        },
        {
          trade_id: 2,
          patterns: [{
            pattern_id: "head_shoulders",
            pattern_name: "Head & Shoulders",
            start_date: "2026-05-07",
            end_date: "2026-05-08",
            trendlines: [[
              { t: "2026-05-07T00:00:00+05:30", price: 110 },
              { t: "2026-05-08T00:00:00+05:30", price: 114 },
            ]],
          }],
        },
      ],
      date_range: { start: "2026-05-07", end: "2026-05-08" },
      total_candles: 2,
      total_trades: 2,
    } as unknown as SymbolChartData;
  }

  test("draws the latest trade's pattern geometry when no trade is selected", async () => {
    tvMock.capturedEmaData.length = 0;
    render(() => <BacktestChart symbol="NETWEB" chartData={patternChartData()} />, { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
    await waitFor(() => {
      const lines = (tvMock.capturedEmaData.at(-1) ?? []) as Array<Record<string, unknown>>;
      expect(lines.some((line) => line.label === "pattern:head_shoulders:0")).toBe(true);
      const line = lines.find((l) => l.label === "pattern:head_shoulders:0");
      expect(line).toMatchObject({ data: [110, 114], width: 2, dashed: false });
    });
  });

  test("selected patternTradeId switches the overlaid trade geometry", async () => {
    tvMock.capturedEmaData.length = 0;
    render(() => (
      <BacktestChart symbol="NETWEB" chartData={patternChartData()} patternTradeId={1} />
    ), { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
    await waitFor(() => {
      const lines = (tvMock.capturedEmaData.at(-1) ?? []) as Array<Record<string, unknown>>;
      const line = lines.find((l) => l.label === "pattern:bear_flag:0");
      expect(line).toMatchObject({ data: [100, 104], width: 2, dashed: false });
      expect(lines.some((l) => l.label === "pattern:head_shoulders:0")).toBe(false);
    });
  });
});

describe("BacktestChart RSI pane gate", () => {
  function rsiChartData(symbol: string): SymbolChartData {
    return {
      symbol,
      rsi: { period: 14, data: [55] },
      candles: [
        {
          time: "2026-05-07T09:15:00", date: "2026-05-07", time_str: "09:15",
          open: 100, high: 101, low: 99, close: 100, volume: 1000,
        },
      ],
      orb_zones: [],
      pivot_levels: [],
      week52_levels: [],
      trades: [
        {
          trade_id: 1, type: "entry", time: "2026-05-07T09:15:00", date: "2026-05-07",
          candle_idx: 0, price: 100,
          marker: { symbol: "triangle", color: "#00f", size: 10 },
          trade: {
            entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20,
            gross_pnl_pct: 1.8, trading_costs: 2, net_pnl: 18, net_pnl_pct: 1.8,
            exit_reason: "TP", hold_duration_minutes: 60, side: "BUY",
            entry_time: "2026-05-07T09:15:00", exit_time: "2026-05-07T09:20:00",
          },
        },
      ],
      date_range: { start: "2026-05-07", end: "2026-05-07" },
      total_candles: 1,
      total_trades: 1,
    } as unknown as SymbolChartData;
  }

  afterEach(() => {
    tvMock.capturedRsiData.length = 0;
  });

  const lastRsi = () => tvMock.capturedRsiData[tvMock.capturedRsiData.length - 1];

  test.each(["ema_cross", "orb", "52w_target"])(
    "hides rsiData for non-RSI strategy %s",
    async (strategyId) => {
      const cd = rsiChartData("NETWEB");
      render(() => <BacktestChart symbol="NETWEB" chartData={cd} strategyId={strategyId} />, {
        wrapper: Wrapper,
      });
      expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
      expect(lastRsi()).toBeUndefined();
    },
  );

  test.each(["rsi_thrust", "52w_chaser", "52W_CHASER"])(
    "passes rsiData through for RSI strategy %s",
    async (strategyId) => {
      const cd = rsiChartData("NETWEB");
      render(() => <BacktestChart symbol="NETWEB" chartData={cd} strategyId={strategyId} />, {
        wrapper: Wrapper,
      });
      expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
      expect(lastRsi()).toMatchObject({ period: 14 });
    },
  );

  test("hides rsiData when no strategyId is supplied (default-hide)", async () => {
    const cd = rsiChartData("NETWEB");
    render(() => <BacktestChart symbol="NETWEB" chartData={cd} />, { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
    expect(lastRsi()).toBeUndefined();
  });
});

describe("BacktestChart day-scoped levels", () => {
  const days = ["2026-05-07", "2026-05-08", "2026-05-11"];
  const BARS_PER_DAY = 3;
  const n = days.length * BARS_PER_DAY;

  function multiDayChartData(overrides: Partial<SymbolChartData> = {}): SymbolChartData {
    const candles = days.flatMap((day, d) =>
      Array.from({ length: BARS_PER_DAY }, (_, i) => ({
        time: `${day}T09:${15 + i * 5}:00`,
        date: day,
        time_str: `09:${15 + i * 5}`,
        open: 100 + d * 10,
        high: 110 + d * 10,
        low: 90 + d * 10,
        close: 100 + d * 10,
        volume: 1000,
      })),
    );
    return {
      symbol: "NETWEB",
      candles,
      orb_zones: [
        { date: days[0], date_raw: days[0], or_high: 110, or_low: 100, or_end_time: "10:00" },
        // Day 2 sits within 2% of day 1: the old price-only dedupe dropped it.
        { date: days[1], date_raw: days[1], or_high: 111, or_low: 101, or_end_time: "10:00" },
        { date: days[2], date_raw: days[2], or_high: 130, or_low: 120, or_end_time: "10:00" },
      ],
      pivot_levels: [
        { date: days[0], date_raw: days[0], pp: 105, r1: 108, s1: 102 },
        { date: days[2], date_raw: days[2], pp: 125, r1: 128, s1: 122 },
      ],
      week52_levels: [
        { date: days[0], date_raw: days[0], "52w_high": 150 },
        { date: days[1], date_raw: days[1], "52w_high": 151 },
        { date: days[2], date_raw: days[2], "52w_high": 152 },
      ],
      trades: [],
      date_range: { start: days[0], end: days[2] },
      total_candles: n,
      total_trades: 0,
      ...overrides,
    } as unknown as SymbolChartData;
  }

  const lastLines = () =>
    (tvMock.capturedEmaData.at(-1) ?? []) as Array<{
      label: string;
      data: (number | null)[];
    }>;

  afterEach(() => {
    tvMock.capturedEmaData.length = 0;
  });

  test("ORB is one series per edge, still anchored to each zone's day", async () => {
    tvMock.capturedEmaData.length = 0;
    render(() => <BacktestChart symbol="NETWEB" chartData={multiDayChartData()} />, {
      wrapper: Wrapper,
    });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
    // ORB is opt-in now: the chart opens without level overlays.
    expect(lastLines().some((l) => l.label === "OR-H")).toBe(false);
    fireEvent.click(screen.getByTestId("level-toggle-orb"));
    await waitFor(() => expect(lastLines().some((l) => l.label === "OR-H")).toBe(true));

    const lines = lastLines();
    // One OR-H series carries all three days; nulls keep it inside each day.
    expect(lines.find((l) => l.label === "OR-H")?.data).toEqual([
      110, 110, 110, 111, 111, 111, 130, 130, 130,
    ]);
    expect(lines.find((l) => l.label === "OR-L")?.data).toEqual([
      100, 100, 100, 101, 101, 101, 120, 120, 120,
    ]);
    // Was one series per edge per day (6 for this fixture).
    expect(lines.filter((l) => l.label.startsWith("OR-"))).toHaveLength(2);
  });

  test("opens with every level family off; 52W is one aligned series once enabled", async () => {
    tvMock.capturedEmaData.length = 0;
    render(() => <BacktestChart symbol="NETWEB" chartData={multiDayChartData()} />, {
      wrapper: Wrapper,
    });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
    for (const key of ["orb", "pivots", "week52"]) {
      expect(screen.getByTestId(`level-toggle-${key}`)).toHaveAttribute("aria-pressed", "false");
    }
    // Bare candles + trade markers only: no ORB/pivot/52W overlay yet.
    expect(lastLines().some((l) => ["OR-H", "OR-L", "PP", "R1", "S1", "R2", "S2"].includes(l.label))).toBe(false);
    expect(lastLines().some((l) => l.label.startsWith("52W"))).toBe(false);

    fireEvent.click(screen.getByTestId("level-toggle-week52"));
    await waitFor(() => expect(lastLines().some((l) => l.label === "52W High")).toBe(true));

    const lines = lastLines();
    expect(lines.some((l) => ["PP", "R1", "S1", "R2", "S2"].includes(l.label))).toBe(false);

    // Every 52W entry used to become its own global line; now it is one series.
    const week52 = lines.filter((l) => l.label.startsWith("52W"));
    expect(week52).toHaveLength(1);
    expect(week52[0].data).toEqual([
      150, 150, 150, 151, 151, 151, 152, 152, 152,
    ]);
  });

  test("pivots toggle adds one series per pivot level, day-anchored", async () => {
    tvMock.capturedEmaData.length = 0;
    render(() => <BacktestChart symbol="NETWEB" chartData={multiDayChartData()} />, {
      wrapper: Wrapper,
    });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("level-toggle-pivots"));
    expect(screen.getByTestId("level-toggle-pivots")).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(lastLines().some((l) => l.label === "PP")).toBe(true));

    const lines = lastLines();
    // Pivots exist on day 0 and day 2 only: null on day 1's bars.
    expect(lines.find((l) => l.label === "PP")?.data).toEqual([
      105, 105, 105, null, null, null, 125, 125, 125,
    ]);
    expect(lines.filter((l) => ["PP", "R1", "S1", "R2", "S2"].includes(l.label))).toHaveLength(3);
  });

  test("ORB still renders when pivots and 52W are enabled", async () => {
    tvMock.capturedEmaData.length = 0;
    const cd = multiDayChartData();
    expect(cd.pivot_levels.length).toBeGreaterThan(0);
    expect(cd.week52_levels.length).toBeGreaterThan(0);
    render(() => <BacktestChart symbol="NETWEB" chartData={cd} />, { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
    for (const key of ["orb", "pivots", "week52"]) {
      fireEvent.click(screen.getByTestId(`level-toggle-${key}`));
    }
    await waitFor(() => expect(lastLines().some((l) => l.label === "OR-H")).toBe(true));
    const labels = lastLines().map((l) => l.label);
    expect(labels).toContain("OR-H");
    expect(labels).toContain("OR-L");
    expect(labels).toContain("52W High");
  });

  test("a 30-day run opens with no level series; 3 with ORB+52W (61 before the merge)", () => {
    const month = Array.from(
      { length: 30 },
      (_, d) => `2026-05-${String(d + 1).padStart(2, "0")}`,
    );
    const candles30 = month.flatMap((day) =>
      ["09:15", "09:20", "09:25"].map((hhmm) => ({
        time: `${day}T${hhmm}:00`,
        date: day,
        time_str: hhmm,
        open: 100,
        high: 110,
        low: 90,
        close: 100,
        volume: 1000,
      })),
    );
    const cd = {
      symbol: "NETWEB",
      candles: candles30,
      trades: [],
      orb_zones: month.map((day) => ({
        date: day,
        date_raw: day,
        or_high: 110,
        or_low: 100,
        or_end_time: "10:00",
      })),
      pivot_levels: [],
      week52_levels: month.map((day) => ({ date: day, date_raw: day, "52w_high": 150 })),
    } as unknown as SymbolChartData;

    // Before: one series per ORB edge per day + one 52W series = 30*2 + 1 = 61.
    expect(buildDayScopedLevelSeries(cd)).toHaveLength(0);
    expect(buildDayScopedLevelSeries(cd, { orb: true, pivots: false, week52: true })).toHaveLength(3);

    const withPivots = {
      ...cd,
      pivot_levels: month.map((day) => ({
        date: day,
        date_raw: day,
        pp: 105,
        r1: 108,
        s1: 102,
        r2: 112,
        s2: 98,
      })),
    } as unknown as SymbolChartData;
    // All families on: 2 ORB + 5 pivots + 1 52W, independent of the day count.
    expect(
      buildDayScopedLevelSeries(withPivots, { orb: true, pivots: true, week52: true }),
    ).toHaveLength(8);
  });

  test("dedupeNearLevels keeps day-2 ORB within the label gap of day-1", () => {
    const level = (y: number, label: string) => ({
      yAxis: y,
      lineStyle: { color: "#fff", type: "solid", width: 1 },
      label: { position: "insideEndTop", formatter: label },
    });
    // Span 1000 → 2% gap = 20; 110 vs 111 used to be dropped.
    const dayScoped = [level(110, `OR-H ${days[0]}`), level(111, `OR-H ${days[1]}`)];
    expect(dedupeNearLevels(dayScoped, 1000)).toHaveLength(2);
    // Same day/source still dedupes.
    expect(
      dedupeNearLevels([level(110, `OR-H ${days[0]}`), level(111, `OR-H ${days[0]}`)], 1000),
    ).toHaveLength(1);
    // Dateless labels keep the old price-only behaviour.
    expect(dedupeNearLevels([level(110, "OR-H"), level(111, "R1")], 1000)).toHaveLength(1);
  });
});

describe("normalizeBacktest per-day level sources", () => {
  const days = ["2026-05-07", "2026-05-08", "2026-05-11"];
  const candles = days.flatMap((day) =>
    ["09:15", "09:20", "09:25"].map((hhmm) => ({
      time: `${day}T${hhmm}:00`,
      date: day,
      time_str: hhmm,
      open: 100,
      high: 110,
      low: 90,
      close: 100,
      volume: 1000,
    })),
  );

  test("keeps ORB day areas but does not duplicate levels as undrawn overlays", () => {
    const result = normalizeBacktest(
      {
        candles,
        trades: [],
        orb_zones: [
          { date: days[0], date_raw: days[0], or_high: 110, or_low: 100, or_end_time: "10:00" },
          { date: days[2], date_raw: days[2], or_high: 130, or_low: 120, or_end_time: "10:00" },
        ],
        pivot_levels: [
          { date: days[0], date_raw: days[0], pp: 105, r1: 108, s1: 102 },
          { date: days[2], date_raw: days[2], pp: 125, r1: 128, s1: 122 },
        ],
        week52_levels: [
          { date: days[0], date_raw: days[0], "52w_high": 150 },
          { date: days[2], date_raw: days[2], "52w_high": 152 },
        ],
      },
      false,
    );

    // Level series are built from the raw chart data in BacktestChart; the
    // normalizer used to compute the same ORB/pivot/52W overlays a second time
    // and no consumer ever drew them.
    expect(result.overlays).toEqual([]);
    expect(result.markAreas).toEqual([
      { from: `${days[0]}T09:15:00`, to: `${days[0]}T09:25:00`, fromY: 100, toY: 110, color: expect.any(String) },
      { from: `${days[2]}T09:15:00`, to: `${days[2]}T09:25:00`, fromY: 120, toY: 130, color: expect.any(String) },
    ]);
  });

  test("keeps per-trade level fields and draws whichever ORB edge the highlighted trade has", () => {
    const entry = {
      type: "entry" as const,
      trade_id: 1,
      candle_idx: 0,
      time: `${days[0]}T09:15:00`,
      trade: {
        entry_price: 100,
        quantity: 10,
        or_high: 110,
        // No or_low: the high must still be drawn.
        pp: 105,
        r1: 108,
        s1: 102,
      },
    };
    const result = normalizeBacktest({ candles, trades: [entry] }, false, undefined, 1);

    expect(result.trades[0]).toMatchObject({
      or_high: 110,
      or_low: undefined,
      pp: 105,
      r1: 108,
      s1: 102,
    });
    const labels = result.markLines.map((l) => l.label.formatter);
    expect(labels).toContain("OR-H 110");
    expect(labels.some((l) => l.startsWith("OR-L"))).toBe(false);
    expect(result.markLines[0]).toMatchObject({
      from: `${days[0]}T09:15:00`,
      to: `${days[0]}T09:25:00`,
    });
  });
});

describe("BacktestChart highlighted-trade levels are strategy-gated", () => {
  const day = "2026-05-07";
  const cd = {
    symbol: "NETWEB",
    candles: [
      { time: `${day}T09:15:00`, date: day, time_str: "09:15",
        open: 100, high: 112, low: 98, close: 105, volume: 1000 },
      { time: `${day}T09:20:00`, date: day, time_str: "09:20",
        open: 105, high: 113, low: 100, close: 108, volume: 1000 },
    ],
    orb_zones: [{ date: day, date_raw: day, or_high: 110, or_low: 100, or_end_time: "10:00" }],
    pivot_levels: [{ date: day, date_raw: day, pp: 105, r1: 108, s1: 102 }],
    week52_levels: [{ date: day, date_raw: day, "52w_high": 150 }],
    trades: [
      { trade_id: 1, type: "entry", time: `${day}T09:15:00`, date: day, candle_idx: 0,
        price: 105, marker: { symbol: "triangle", color: "#00f", size: 10 },
        trade: {
          entry_price: 105, exit_price: 108, quantity: 10, gross_pnl: 30,
          gross_pnl_pct: 1, trading_costs: 0, net_pnl: 30, net_pnl_pct: 1,
          exit_reason: "TP", hold_duration_minutes: 5, side: "LONG",
          entry_time: `${day}T09:15:00`, exit_time: `${day}T09:20:00`,
          // Backend chart_data attaches derived OR/pivot fields to every trade.
          or_high: 110, or_low: 100, pp: 105, r1: 108, s1: 102,
        } },
    ],
    date_range: { start: day, end: day },
    total_candles: 2,
    total_trades: 1,
  } as unknown as SymbolChartData;

  const lastLabels = () =>
    ((tvMock.capturedMarkLines.at(-1) ?? []) as Array<{ label: { formatter: string } }>)
      .map((l) => l.label.formatter);

  afterEach(() => {
    tvMock.capturedMarkLines.length = 0;
  });

  test("draws no OR/pivot highlight lines for ema_cross or other non-level strategies", async () => {
    for (const strategyId of ["ema_cross", "EMA_CROSS", "52w_chaser", "smc"]) {
      tvMock.capturedMarkLines.length = 0;
      render(() => (
        <BacktestChart symbol="NETWEB" chartData={cd} strategyId={strategyId} highlightedTradeId={1} />
      ), { wrapper: Wrapper });
      expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
      expect(lastLabels()).toEqual([]);
      cleanup();
    }
  });

  test("draws only OR edges for orb and only pivots for sr_breakout", async () => {
    render(() => (
      <BacktestChart symbol="NETWEB" chartData={cd} strategyId="orb" highlightedTradeId={1} />
    ), { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
    expect(lastLabels().some((l) => l.startsWith("OR-H"))).toBe(true);
    expect(lastLabels().some((l) => l.startsWith("OR-L"))).toBe(true);
    expect(lastLabels().some((l) => /^(?:PP|R1|S1)\b/.test(l))).toBe(false);
    cleanup();

    tvMock.capturedMarkLines.length = 0;
    render(() => (
      <BacktestChart symbol="NETWEB" chartData={cd} strategyId="sr_breakout" highlightedTradeId={1} />
    ), { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();
    expect(lastLabels().some((l) => /^(?:PP|R1|S1)\b/.test(l))).toBe(true);
    expect(lastLabels().some((l) => l.startsWith("OR-"))).toBe(false);
  });
});
