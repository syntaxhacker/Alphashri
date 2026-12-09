import type { JSX } from "solid-js";
import { Box, UIProvider } from "@/ui";
import type { PaperPosition, PaperScanItem, PaperTrade } from "@/types/paperTrading";
import type { StrategyConfig } from "@/types/strategies";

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

export const PAPER_POSITIONS: PaperPosition[] = [
  {
    symbol: "RELIANCE", side: "BUY", quantity: 100, entry_price: 2500, current_price: 2550,
    entry_time: "2026-03-20T09:30:00+05:30", stop_loss: 2450, take_profit: 2650,
    pnl: 5000, pnl_pct: 2, margin_used: 250000, order_id: "ord-1",
    strategy_id: 1, strategy_name: "ORB Strategy", strategy_type: "ORB",
  },
  {
    symbol: "TCS", side: "BUY", quantity: 20, entry_price: 4000, current_price: 3920,
    entry_time: "2026-03-20T10:15:00+05:30", stop_loss: 3940, take_profit: 4120,
    pnl: -1600, pnl_pct: -2, margin_used: 80000, order_id: "ord-2",
    strategy_id: 1, strategy_name: "ORB Strategy", strategy_type: "ORB",
  },
];

export const PAPER_SCAN_ITEMS: PaperScanItem[] = [
  { symbol: "NETWEB", status: "signal", side: "LONG", price: 2862.5, or_high: 2850, or_low: 2790, or_range_pct: 2.1, strategy_name: "ORB Strategy", strategy_id: 1, timestamp: "2026-03-20T09:45:00+05:30", reason: "Opening range breakout" },
  { symbol: "RELIANCE", status: "watching", price: 2800, or_high: 2850, or_low: 2750, strategy_name: "ORB Strategy", strategy_id: 1, timestamp: "2026-03-20T09:40:00+05:30" },
  { symbol: "TCS", status: "rejected", price: 4010, or_high: 4020, or_low: 3980, strategy_name: "EMA Cross", strategy_id: 2, reason: "Below EMA fast" },
];

export const PAPER_CONFIG: StrategyConfig = {
  id: "cfg-orb-1",
  internal_id: 1,
  name: "ORB Strategy",
  strategy_type: "ORB",
  parent_id: null,
  is_template: false,
  is_active: true,
  is_default: true,
  description: null,
  or_minutes: 15,
  sl_pct: 1,
  tp_pct: 1.5,
  min_or_range_pct: 0.8,
  max_or_range_pct: 5,
  max_positions: 5,
  max_capital_per_trade_pct: 0.2,
  max_daily_loss_pct: 0.02,
  max_total_exposure_pct: 0.8,
  risk_per_trade_pct: 0.01,
  min_trade_value: 10000,
  max_trade_value: 500000,
  cooldown_minutes: 75,
  max_distance_from_or_pct: 0.5,
  entry_threshold_pct: 3,
  min_breakout_pct: 0.5,
  enable_trailing_stop: false,
  trailing_stop_pct: 2,
  trailing_activation_pct: 2,
  max_holding_days: 30,
  cooldown_days: 1,
  enable_filters: true,
  near_high_threshold_pct: 0.5,
  min_bars_since_52w_high: 5,
  ema_fast_period: 9,
  ema_slow_period: 21,
  pivot_type: "classic",
  breakout_buffer_pct: 0.3,
  screener_profiles: [],
  brokerage_pct: 0.0003,
  min_brokerage: 20,
  stt_pct: 0.001,
  exchange_pct: 0.0000345,
  sebi_pct: 0.000001,
  stamp_pct: 0.00003,
  gst_pct: 0.18,
  created_at: null,
  updated_at: null,
};

export function paperOptionTrade(overrides: Partial<PaperTrade> = {}): PaperTrade {
  return {
    trade_id: "opt-1",
    symbol: "NIFTY 2026-10-19 22900CE",
    side: "BUY",
    quantity: 75,
    entry_price: 120.5,
    exit_price: 151.25,
    entry_time: "2026-03-20T09:30:00+05:30",
    exit_time: "2026-03-20T14:30:00+05:30",
    pnl: 2306.25,
    pnl_pct: 25.5,
    exit_reason: "TP",
    costs: 42,
    net_pnl: 2264.25,
    stop_loss: 80,
    take_profit: 151.25,
    peak_price: 158,
    low_price: 112,
    notes: "",
    strategy_id: 3,
    strategy_name: "Options Paper",
    hold_duration_minutes: 300,
    reason: "",
    bot_id: null,
    bot_name: null,
    source: "options_paper",
    ...overrides,
  };
}

export function paperEquityTrade(overrides: Partial<PaperTrade> = {}): PaperTrade {
  return {
    ...paperOptionTrade({ source: undefined }),
    trade_id: "eq-1",
    symbol: "RELIANCE",
    ...overrides,
  };
}
