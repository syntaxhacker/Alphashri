import type { JSX } from "solid-js";
import { Box, UIProvider } from "@/ui";
import type { BacktestResult, BacktestTotals, Strategy, StrategyVariation, SymbolChartData, Trade } from "@/types/backtest";

/** Dark provider frame: @/ui colour-scheme reads stay deterministic. */
export function Frame(props: { width?: number; height?: number; children: JSX.Element }): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        style={{
          width: `${props.width ?? 880}px`,
          "max-width": "100%",
          "min-width": 0,
          ...(props.height != null ? { height: `${props.height}px`, "min-height": 0 } : {}),
          "overflow-x": "auto",
        }}
      >
        {props.children}
      </Box>
    </UIProvider>
  );
}

export const BT_TOTALS: BacktestTotals = {
  gross_pnl: 18200,
  total_costs: 3200,
  net_pnl: 15000,
  trades: 42,
  win_rate: 65.5,
};

export const BT_RESULTS: BacktestResult[] = [
  { symbol: "NETWEB", trades: 42, wins: 28, losses: 14, win_rate: 66.7, gross_pnl: 18200, total_costs: 3200, net_pnl: 15000, pf: 1.8, tp_exits: 10, sl_exits: 32, eod_exits: 0 },
  { symbol: "RELIANCE", trades: 31, wins: 15, losses: 16, win_rate: 48.4, gross_pnl: 1400, total_costs: 1900, net_pnl: -500, pf: 0.9, tp_exits: 6, sl_exits: 22, eod_exits: 3 },
  { symbol: "TCS", trades: 18, wins: 5, losses: 13, win_rate: 27.8, gross_pnl: -3100, total_costs: 900, net_pnl: -4000, pf: 0.4, tp_exits: 2, sl_exits: 14, eod_exits: 2 },
];

export const BT_TRADES: Trade[] = [
  {
    entry_price: 100, exit_price: 110, entry_time: "2026-02-16T09:30:00+05:30", exit_time: "2026-02-16T10:45:00+05:30",
    quantity: 10, gross_pnl: 100, gross_pnl_pct: 1, trading_costs: 5, net_pnl: 95, net_pnl_pct: 0.95,
    exit_reason: "TP", hold_duration_minutes: 75, date: "2026-02-16", or_high: 105, or_low: 95, side: "LONG",
  },
  {
    entry_price: 200, exit_price: 192, entry_time: "2026-02-16T13:30:00+05:30", exit_time: "2026-02-16T15:10:00+05:30",
    quantity: 15, gross_pnl: -120, gross_pnl_pct: -0.6, trading_costs: 8, net_pnl: -128, net_pnl_pct: -0.64,
    exit_reason: "SL", hold_duration_minutes: 100, date: "2026-02-16", or_high: 205, or_low: 195, side: "LONG",
  },
  {
    entry_price: 250, exit_price: 245, entry_time: "2026-02-17T09:45:00+05:30", exit_time: "2026-02-17T10:15:00+05:30",
    quantity: 20, gross_pnl: -100, gross_pnl_pct: -0.4, trading_costs: 6, net_pnl: -106, net_pnl_pct: -0.42,
    exit_reason: "SL", hold_duration_minutes: 30, date: "2026-02-17", or_high: 255, or_low: 242, side: "SHORT",
  },
];

export const BT_STRATEGIES: Strategy[] = [
  {
    id: "orb",
    name: "ORB",
    description: "Opening range breakout",
    params: [
      { key: "sl_pct", label: "SL %", type: "number", default: 1, min: 0.1, max: 10, step: 0.1 },
      { key: "tp_pct", label: "TP %", type: "number", default: 2, min: 0.1, max: 20, step: 0.1 },
      { key: "mode", label: "Mode", type: "select", default: "long", options: ["long", "both"] },
      { key: "include_costs", label: "Costs", type: "boolean", default: true },
    ],
  },
];

export const BT_VARIATIONS: StrategyVariation[] = [
  { id: "var-orb-base", internal_id: 1, name: "ORB Base", strategy_type: "ORB", description: "Base ORB template", is_template: true, is_default: true },
];

/** Frozen 12-bar NETWEB session with one TP trade (09:15–10:00, 2026-05-07). */
export function backtestChartData(symbol = "NETWEB"): SymbolChartData {
  const candles = Array.from({ length: 12 }, (_, i) => ({
    time: `2026-05-07T09:${String(15 + i).padStart(2, "0")}:00`,
    date: "2026-05-07",
    date_raw: "2026-05-07",
    time_str: `09:${String(15 + i).padStart(2, "0")}`,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 101 + i,
    volume: 1200 + i * 100,
  }));
  const tradeBody = {
    entry_price: 100, exit_price: 106, quantity: 10, gross_pnl: 60, gross_pnl_pct: 0.6,
    trading_costs: 2, net_pnl: 58, net_pnl_pct: 0.58, exit_reason: "TP" as const,
    hold_duration_minutes: 25, or_high: 105, or_low: 95,
  };
  return {
    symbol,
    candles,
    orb_zones: [{ date: "2026-05-07", date_raw: "2026-05-07", or_high: 105, or_low: 95, or_end_time: "2026-05-07T10:00" }],
    pivot_levels: [],
    week52_levels: [],
    trades: [
      { trade_id: 1, type: "entry", time: "2026-05-07T09:15:00", date: "2026-05-07", candle_idx: 0, price: 100, marker: { symbol: "triangle", color: "#00f", size: 10 }, trade: tradeBody },
      { trade_id: 1, type: "exit", time: "2026-05-07T09:40:00", date: "2026-05-07", candle_idx: 5, price: 106, marker: { symbol: "triangle", color: "#f00", size: 10 }, trade: tradeBody },
    ],
    date_range: { start: "2026-05-07", end: "2026-05-07" },
    total_candles: candles.length,
    total_trades: 1,
  } as unknown as SymbolChartData;
}
