// @vitest-environment happy-dom
import { describe, expect, test, afterEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { render, screen, cleanup, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import {
  BACKTEST_PRICE_AXIS_MIN_WIDTH,
  BacktestChart,
  backtestPriceScaleOptions,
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
    capturedHideLastValueTag: [] as unknown[],
    capturedOnChartReady: [] as unknown[],
  };
});

vi.mock("../chart/TradingViewChart", async () => {
  const { onMount, onCleanup } = await import("solid-js");
  return {
    TradingViewChart: (props: {
      ref?: (h: unknown) => void;
      rsiData?: unknown;
      emaData?: unknown;
      hideLastValueTag?: boolean;
      onChartReady?: unknown;
    }) => {
      tvMock.capturedRsiData.push(props.rsiData);
      tvMock.capturedEmaData.push(props.emaData);
      tvMock.capturedHideLastValueTag.push(props.hideLastValueTag);
      tvMock.capturedOnChartReady.push(props.onChartReady);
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
    tvMock.capturedOnChartReady.length = 0;
  });

  test("hides the duplicate last-value tag and applies the price-scale layout", async () => {
    const cd = chartDataFor("NETWEB");
    render(() => <BacktestChart symbol="NETWEB" chartData={cd} />, { wrapper: Wrapper });
    expect(await screen.findByTestId("tv-chart-mock")).toBeInTheDocument();

    expect(tvMock.capturedHideLastValueTag.at(-1)).toBe(true);

    const applyOptions = vi.fn();
    const priceScale = vi.fn(() => ({ applyOptions }));
    (tvMock.capturedOnChartReady.at(-1) as (chart: unknown) => void)({ priceScale });

    expect(priceScale).toHaveBeenCalledWith("right");
    // chartDataFor's candle carries volume, so the volume strip keeps its margin.
    expect(applyOptions).toHaveBeenCalledWith(backtestPriceScaleOptions(true));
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
