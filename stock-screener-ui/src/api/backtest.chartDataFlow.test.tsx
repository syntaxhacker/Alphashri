// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";

vi.mock("../state/auth", () => ({ fetchWithAuth: vi.fn() }));

const tvProps = vi.hoisted(() => ({
  calls: [] as Array<{
    candles: unknown[];
    trades: unknown[];
    emaData: unknown[];
  }>,
}));

vi.mock("../components/chart/TradingViewChart", async () => {
  const { createEffect } = await import("solid-js");
  return {
    TradingViewChart: (props: {
      candles?: unknown[];
      trades?: unknown[];
      emaData?: unknown[];
    }) => {
      createEffect(() => {
        tvProps.calls.push({
          candles: props.candles ?? [],
          trades: props.trades ?? [],
          emaData: props.emaData ?? [],
        });
      });
      return <div data-testid="tv-probe" />;
    },
  };
});

import { fetchWithAuth } from "../state/auth";
import { runBacktest, cancelBacktestRun } from "./backtest";
import { chartTradesToTrades } from "./chartBuilder";
import {
  getBacktestState,
  resetBacktestState,
  setSelectedStrategy,
  setSelectedSymbols,
} from "../state/backtest";
import { BacktestChart } from "../components/backtest/BacktestChart";

const mockedFetch = vi.mocked(fetchWithAuth);

function jsonResponse(body: unknown, status = 200, ok = true): Response {
  return { ok, status, json: async () => body } as Response;
}

const CANDLE_TIMES = ["2026-11-18T00:00", "2026-11-19T00:00", "2026-11-20T00:00"];

const RAW_CANDLES = {
  index: CANDLE_TIMES,
  open: [100, 102, 105],
  high: [101, 104, 107],
  low: [99, 101, 104],
  close: [100, 102, 105],
  volume: [1000, 1100, 1200],
};

const FORMATTED_CANDLES = CANDLE_TIMES.map((time, i) => ({
  time,
  date: time.slice(0, 10),
  time_str: "00:00",
  open: RAW_CANDLES.open[i],
  high: RAW_CANDLES.high[i],
  low: RAW_CANDLES.low[i],
  close: RAW_CANDLES.close[i],
  volume: RAW_CANDLES.volume[i],
}));

const marker = (
  trade_id: number,
  type: "entry" | "exit",
  price: number,
  candle_idx: number,
  trade: Record<string, unknown>,
) => ({
  trade_id,
  type,
  time: CANDLE_TIMES[candle_idx],
  candle_idx,
  date: CANDLE_TIMES[candle_idx].slice(0, 10),
  price,
  marker: { symbol: type === "entry" ? "triangle" : "circle", color: "marker", size: 16 },
  trade,
});

const TRADE_1 = {
  entry_price: 100,
  exit_price: 102,
  entry_time: "2026-11-18T00:00:00",
  exit_time: "2026-11-19T00:00:00",
  quantity: 10,
  gross_pnl: 20,
  gross_pnl_pct: 2,
  trading_costs: 2,
  net_pnl: 18,
  net_pnl_pct: 1.8,
  exit_reason: "TP",
  hold_duration_minutes: 1440,
  side: "LONG",
  date: "2026-11-18",
};

const TRADE_2 = {
  ...TRADE_1,
  entry_price: 102,
  exit_price: 105,
  entry_time: "2026-11-19T00:00:00",
  exit_time: "2026-11-20T00:00:00",
  gross_pnl: 30,
  net_pnl: 28,
  net_pnl_pct: 2.8,
  date: "2026-11-19",
};

// Live /api/backtest/run?include_chart_data=true shape for the locked daily
// EMA 9/21 strategy: built marker payload with NO orb/pivot/52W levels, plus
// visuals.ema_series, pattern_overlays and the separate raw candles payload.
const LIVE_RUN_RESPONSE = {
  strategy: "ema_cross_daily",
  variation_id: "longhold_1d_ema9_21",
  config: { strategy: "ema_cross_daily", symbols: ["HDFCBANK"], days: 30, params: {} },
  results: [{ symbol: "HDFCBANK", trades: 2, net_pnl: 46, tp_exits: 2, sl_exits: 0, eod_exits: 0 }],
  totals: { trades: 2, gross_pnl: 50, total_costs: 4, net_pnl: 46, win_rate: 100, pf: null },
  stats: { trades: 2 },
  buy_hold: { net_pnl: 50, pct_return: 5, positive_symbols: 1, total_symbols: 1, per_symbol: [] },
  run_time: "2026-11-20T10:00:00",
  saved_uuid: "saved-1",
  candles: { HDFCBANK: RAW_CANDLES },
  chart_data: {
    HDFCBANK: {
      symbol: "HDFCBANK",
      timeframe: 1440,
      candles: FORMATTED_CANDLES,
      orb_zones: [],
      pivot_levels: [],
      week52_levels: [],
      trades: [
        marker(1, "entry", 100, 0, TRADE_1),
        marker(1, "exit", 102, 1, TRADE_1),
        marker(2, "entry", 102, 1, TRADE_2),
        marker(2, "exit", 105, 2, TRADE_2),
      ],
      pattern_overlays: [
        {
          trade_id: 1,
          pattern_id: "double_bottom",
          patterns: [{ pattern_id: "double_bottom", start_date: "2026-11-18", end_date: "2026-11-19" }],
        },
      ],
      visuals: {
        overlays: [],
        ema_series: [
          { label: "EMA 9", color: "ema-fast", data: [100, 101, 103] },
          { label: "EMA 21", color: "ema-slow", data: [99, 100, 101] },
        ],
      },
      rsi: { period: 14, data: [null, null, null] },
      date_range: { start: "2026-11-18", end: "2026-11-20" },
      total_candles: 3,
      total_trades: 2,
    },
  },
};

function assertLiveChartProps(label: string) {
  const stored = getBacktestState().chartData.get("HDFCBANK");
  expect(stored, `${label}: store has HDFCBANK chart data`).toBeDefined();
  expect(stored!.visuals?.ema_series?.map((e) => e.label), `${label}: store keeps EMA series`).toEqual([
    "EMA 9",
    "EMA 21",
  ]);
  expect(stored!.pattern_overlays?.[0]?.trade_id, `${label}: store keeps pattern overlays`).toBe(1);

  const blotterRows = chartTradesToTrades(stored!.trades);
  expect(blotterRows, `${label}: blotter has 2 real trades`).toHaveLength(2);
  expect(blotterRows[0].entry_price, `${label}: blotter entry price`).toBe(100);
  expect(blotterRows[0].exit_price, `${label}: blotter exit price`).toBe(102);
  expect(blotterRows[0].net_pnl, `${label}: blotter net P&L`).toBe(18);
  expect(blotterRows[1].net_pnl, `${label}: second blotter net P&L`).toBe(28);

  const last = tvProps.calls.at(-1);
  expect(last, `${label}: TradingViewChart received props`).toBeDefined();
  expect(last!.emaData.map((e: any) => e.label), `${label}: chart receives EMA 9/21`).toEqual([
    "EMA 9",
    "EMA 21",
  ]);
  expect(last!.trades.length, `${label}: chart receives 2 trade geometries`).toBe(2);
  expect((last!.trades[0] as any).entry_price, `${label}: chart trade has entry price`).toBe(100);
  expect((last!.trades[0] as any).pnl, `${label}: chart trade has P&L`).toBe(18);
}

beforeEach(() => {
  vi.clearAllMocks();
  tvProps.calls.length = 0;
  resetBacktestState();
  setSelectedStrategy("ema_cross_daily");
  setSelectedSymbols(["HDFCBANK"]);
});

afterEach(() => {
  cleanup();
  cancelBacktestRun();
  resetBacktestState();
});

describe("live chart_data DTO → store → chart props", () => {
  it("preserves markers, EMA series, pattern overlays and blotter rows on the sync /run path", async () => {
    mockedFetch.mockImplementation(async (url: string) => {
      if (String(url).includes("/api/backtest/jobs")) return jsonResponse({}, 404, false);
      if (String(url).includes("/api/backtest/run?include_chart_data=true")) {
        return jsonResponse(LIVE_RUN_RESPONSE);
      }
      return jsonResponse({}, 404, false);
    });

    const response = await runBacktest();
    expect(response).not.toBeNull();

    render(() => (
      <UIProvider>
        <BacktestChart symbol="HDFCBANK" chartData={getBacktestState().chartData.get("HDFCBANK")} />
      </UIProvider>
    ));
    await waitFor(() => expect(tvProps.calls.length).toBeGreaterThan(0));
    assertLiveChartProps("sync /run");
  });

  it("preserves markers, EMA series, pattern overlays and blotter rows on the job-queue completion path", async () => {
    mockedFetch.mockImplementation(async (url: string) => {
      if (String(url).includes("/api/backtest/jobs?include_chart_data=true")) {
        return jsonResponse({ job_id: "job-1", status: "queued" });
      }
      if (String(url).includes("/api/backtest/jobs/job-1")) {
        return jsonResponse({ status: "completed", result: LIVE_RUN_RESPONSE });
      }
      return jsonResponse({}, 404, false);
    });

    const response = await runBacktest();
    expect(response).not.toBeNull();

    render(() => (
      <UIProvider>
        <BacktestChart symbol="HDFCBANK" chartData={getBacktestState().chartData.get("HDFCBANK")} />
      </UIProvider>
    ));
    await waitFor(() => expect(tvProps.calls.length).toBeGreaterThan(0));
    assertLiveChartProps("job poll");
  });
});
