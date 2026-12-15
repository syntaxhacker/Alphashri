// @vitest-environment happy-dom
import { describe, expect, test, afterEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { render, screen, cleanup, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestChart, mapTrades, zoomToTrade } from "./BacktestChart";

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
  return { delayMs: 30, calls, handle, capturedRsiData: [] as unknown[] };
});

vi.mock("../chart/TradingViewChart", async () => {
  const { onMount, onCleanup } = await import("solid-js");
  return {
    TradingViewChart: (props: { ref?: (h: unknown) => void; rsiData?: unknown }) => {
      tvMock.capturedRsiData.push(props.rsiData);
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
