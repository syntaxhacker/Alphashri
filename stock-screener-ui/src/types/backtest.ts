/**
 * Backtest Types
 *
 * Type definitions for the backtesting module.
 * Shared shapes live in ./shared and are re-exported here so existing imports keep working.
 */

import type { BaseChartData, ExitReason, StrategyParam } from "./shared";

export type {
  CandleData,
  ChartTrade,
  ExitReason,
  ORBZone,
  PatternBoundaryPoint,
  PatternOverlayGeometry,
  PatternOverlayTrade,
  PivotLevels,
  StrategyParam,
  Week52Levels,
} from "./shared";

// Strategy configuration
export interface Strategy {
  id: string;
  name: string;
  description: string;
  params: StrategyParam[];
}

export interface StrategyVariation {
  id: string;
  internal_id: number;
  name: string;
  strategy_type: string;
  description: string;
  is_template: boolean;
  is_default: boolean;
  /** Seeded locked strategy params (dict from to_dict, or raw JSON string). */
  params_json?: Record<string, unknown> | string | null;
  // Generic params bucket
  [key: string]: any;
}

// Backtest configuration — BE producer config shape ({symbols, days, params};
// week42 adds window). `strategy`/`include_costs` are never sent at this level
// (costs flag lives in params.include_costs) — optional for legacy payloads only.
export interface BacktestConfig {
  strategy?: string;
  symbols: string[];
  params: Record<string, number | string | boolean>;
  days: number;
  include_costs?: boolean;
  /** Week42 only: [signal-window start, end] ISO strings. */
  window?: [string, string];
}

export interface BacktestStats {
  edge?: unknown;
  [key: string]: unknown;
}

/** Backend canonical max drawdown (`backtest/stats.py`): object over the cumulative net curve. */
export interface BacktestMaxDrawdown {
  abs_inr: number;
  pct: number | null;
  peak_inr: number;
}

/** One symbol the run could not process (`base.py` skipped_stocks: {symbol, error}). */
export interface SkippedStock {
  symbol: string;
  error?: string;
}

/**
 * Raw per-trade record pooled across symbols at run time (unwrapped from the
 * chart_data markers). Loose by design: families emit different extra fields
 * (levels, risk_R, detail…) — consumers read the keys they need.
 */
export interface PooledRawTrade {
  symbol: string;
  [key: string]: unknown;
}

/**
 * Raw candle arrays as emitted by the backend (`backtest/chart_data.py`
 * format_candle_data input): parallel OHLCV arrays keyed by `index` timestamps
 * (IST, no timezone).
 */
export interface RawCandlePayload {
  index: string[];
  open: number[];
  high: number[];
  low: number[];
  close: number[];
  volume: number[];
}

/**
 * Raw per-symbol producer payload (backtest/strategies/base.py chart_data):
 * unwrapped trade records plus optional strategy visuals. Unlike
 * SymbolChartData this is NOT chart-ready - no candle formatting, markers,
 * levels or date_range have run yet. History stores this shape; /run responses
 * carry the built SymbolChartData instead.
 */
export interface RawChartPayload {
  /** Raw per-trade records (not entry/exit marker envelopes). */
  trades?: unknown[];
  visuals?: unknown[] | null;
  [key: string]: unknown;
}

// Backtest results
export interface BacktestResult {
  symbol: string;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  gross_pnl: number;
  total_costs: number;
  net_pnl: number;
  /** Profit factor; `null` = infinite (no losing trades), `0` = no profits (stats.py). */
  pf: number | null;
  profit_factor?: number | null;
  /** BE sends 0.0 (never null) when there are no trades; `| null` kept for FE EMPTY_TOTALS/legacy payloads — consumers gate on counts. */
  expectancy?: number | null;
  max_drawdown?: BacktestMaxDrawdown | null;
  sharpe_ratio?: number | null;
  breakeven?: number;
  gross_profit?: number;
  /** Positive magnitude from BE (stats.py) — negate for signed display. */
  gross_loss?: number;
  /** BE sends 0.0 (never null) when there are no wins; `| null` kept for FE EMPTY_TOTALS/legacy — gate on wins>0. */
  avg_win?: number | null;
  /** BE sends 0.0 (never null) when there are no losses; `| null` kept as above — gate on losses>0. Signed negative when real. */
  avg_loss?: number | null;
  /** Net ÷ summed traded notional (stats.py) — NOT a return on capital. BE sends 0.0 (never null) with no notional; `| null` kept as above — gate on trades>0. */
  net_pnl_pct?: number | null;
  maxdd?: number;
  max_drawdown_pct?: number | null;
  trailing_exits?: number;
  max_hold_exits?: number;
  tp_exits: number;
  sl_exits: number;
  eod_exits: number;
  stats?: BacktestStats;
}

/** One symbol in the persistent "vs Buy & Hold" benchmark (backtest/api.py). */
export interface BuyHoldSymbolResult {
  symbol: string;
  entry_price: number;
  exit_price: number;
  net_pnl: number;
  /** Net return on that symbol's entry notional, in percent. */
  pct_return: number;
}

/**
 * Fixed-qty Buy & Hold over the exact run symbol set/date window: first
 * eligible close → last close, trading costs deducted via calculate_trading_costs.
 * Additive: absent on legacy payloads and when benchmark computation failed.
 */
export interface BuyHoldBenchmark {
  net_pnl: number;
  /** Aggregate net P&L ÷ summed entry notional, in percent. */
  pct_return: number;
  total_costs?: number;
  positive_symbols: number;
  /** Symbols with >= 2 eligible closes (the ones actually held). */
  total_symbols: number;
  quantity?: number;
  per_symbol: BuyHoldSymbolResult[];
  skipped_symbols?: string[];
  /** Human-readable share/cost basis shown next to the comparison. */
  capital_basis: string;
}

export interface BacktestTotals {
  gross_pnl: number;
  total_costs: number;
  net_pnl: number;
  trades: number;
  win_rate: number;
  pf?: number | null;
  profit_factor?: number | null;
  /** BE sends 0.0 (never null) when there are no trades; `| null` kept for FE EMPTY_TOTALS/legacy payloads — consumers gate on counts. */
  expectancy?: number | null;
  max_drawdown?: BacktestMaxDrawdown | null;
  /** Backend emits `sharpe_ratio` only (no bare `sharpe`) — base.py totals / stats.py. */
  sharpe_ratio?: number | null;
  wins?: number;
  losses?: number;
  breakeven?: number;
  gross_profit?: number;
  /** Positive magnitude from BE (stats.py) — negate for signed display. */
  gross_loss?: number;
  /** BE sends 0.0 (never null) when there are no wins; `| null` kept for FE EMPTY_TOTALS/legacy — gate on wins>0. */
  avg_win?: number | null;
  /** BE sends 0.0 (never null) when there are no losses; `| null` kept as above — gate on losses>0. Signed negative when real. */
  avg_loss?: number | null;
  /** Net ÷ summed traded notional (stats.py) — NOT a return on capital. BE sends 0.0 (never null) with no notional; `| null` kept as above — gate on trades>0. */
  net_pnl_pct?: number | null;
  /** Alias of max_drawdown.abs_inr (base.py totals). */
  maxdd?: number;
  /** Alias of max_drawdown.pct (null when peak ≤ 0). */
  max_drawdown_pct?: number | null;
  /** Exit-reason counts (stats.py exits). */
  exits?: Record<string, number>;
  /** Run capital in ₹ (additive; absent on legacy payloads). */
  capital?: number | null;
  /** Instrument family of the run: "index" | "equity" (absent on legacy payloads). */
  instrument_kind?: string | null;
  /** Index-only run totals in points / ticks / lots (additive). */
  total_points?: number | null;
  total_ticks?: number | null;
  total_lots?: number | null;
  /** Index tick size in points; defaults to 0.05 for index runs. */
  tick_size?: number | null;
  /** Week42-only signal-funnel extras. */
  n_signals?: number;
  n_unfilled_friday?: number;
  live_fetches?: number;
  /** Simulated successes incl zero-trade; fetch failures excluded — differs from walkforward symbols_tested=requested. */
  stocks_tested?: number;
  /**
   * Not a backend totals field: the FE normaliser (api/backtest.ts) attaches
   * the top-level response field here so BacktestSummary — which receives
   * only totals — can surface partial failures without a store change.
   */
  skipped_stocks?: SkippedStock[];
  /**
   * Additive pass-through carrier: route responses whitelist top-level keys,
   * so the benchmark travels on totals to BacktestSummary (via the FE normaliser).
   */
  buy_hold?: BuyHoldBenchmark | null;
}

export interface BacktestResponse {
  strategy: string;
  /** Null for 52w_target (producer omits config) — route emits data.get('config'). */
  config: BacktestConfig | null;
  results: BacktestResult[];
  totals: BacktestTotals;
  /** Null for 52w_target (producer omits run_time). */
  run_time: string | null;
  variation_id?: string | null;
  from_cache?: boolean;
  error?: string;
  /** Null when the producer returned no stats object. */
  stats?: BacktestStats | null;
  /** Symbols the run skipped (partial failures) — preserved by the FE normaliser. */
  skipped_stocks?: SkippedStock[];
  /**
   * Every symbol's raw trades pooled at run time (before selective chart-store
   * seeding). Lets future equity-curve consumers read the full set regardless
   * of which symbols had chart levels.
   */
  pooled_trades?: PooledRawTrade[];
  /**
   * Per-symbol chart payload. Built data from /run; raw producer payloads on
   * legacy/history responses (the FE falls back to buildChartData for those).
   */
  chart_data?: Record<string, SymbolChartData | RawChartPayload>;
  /** Raw OHLCV per symbol, sent alongside chart_data for the legacy builder path. */
  candles?: Record<string, RawCandlePayload>;
  /** Null unless the run was saved to history. */
  saved_uuid?: string | null;
  /** Persistent Buy & Hold benchmark over the same symbols/window (additive). */
  buy_hold?: BuyHoldBenchmark | null;
}

// Chart data types — canonical shapes in ./shared (re-exported above);
// SymbolChartData adds the backtest-only RSI overlay on the shared payload.
export interface SymbolChartData extends BaseChartData {
  /** RSI(period) aligned index-wise to `candles` (may contain nulls for the warm-up). */
  rsi?: { period: number; data: (number | null)[] };
}

// Progress state
export interface BacktestProgress {
  current: number;
  total: number;
  message: string;
  running: boolean;
  updated?: string;
}

// History types
export interface BacktestHistoryItem {
  id: string;
  user_id: number;
  strategy_id: string;
  strategy_name: string;
  parameters: Record<string, any>;
  symbols: string[];
  metrics: {
    total_pnl: number;
    total_pnl_pct: number;
    win_rate: number;
    total_trades: number;
    /** DB-nullable: null when unknown at save time (backtest/api.py _finite). */
    sharpe_ratio?: number | null;
    max_drawdown_pct?: number | null;
  };
  /** Null when the DB row has no timestamp (bot.py isoformat-or-None); consumer guards. */
  created_at: string | null;
}

export interface BacktestHistoryDetails extends BacktestHistoryItem {
  results: BacktestResult[];
  totals: BacktestTotals;
  variation_id?: string | null;
  /**
   * Stored producer payloads (RawChartPayload, backtest/api.py
   * save_backtest_result writes result['chart_data']); SymbolChartData kept in
   * the union for rows saved after a chart build.
   */
  chart_data?: Record<string, SymbolChartData | RawChartPayload>;
}

// Trading costs
export interface CostBreakdown {
  brokerage: CostInfo;
  stt: CostInfo;
  exchange_charges: CostInfo;
  sebi_fee: CostInfo;
  stamp_duty: CostInfo;
  gst: CostInfo;
  dp_charges: CostInfo;
}

export interface CostInfo {
  rate: string;
  description: string;
  applies_to: string;
}

// View types
export type AppView = "screener" | "backtest" | "paper" | "sector" | "strategies" | "bots";

// Trade for history table
export interface Trade {
  entry_price: number;
  exit_price: number;
  entry_time: string;
  exit_time: string;
  quantity: number;
  gross_pnl: number;
  gross_pnl_pct: number;
  trading_costs: number;
  net_pnl: number;
  net_pnl_pct: number;
  exit_reason: ExitReason;
  hold_duration_minutes: number;
  date: string;
  // EMA Cross strategy fields (ema_cross.py emits the entry EMAs per trade)
  ema_fast?: number;
  ema_slow?: number;
  // ORB strategy fields
  or_high?: number;
  or_low?: number;
  // S/R Breakout strategy fields
  pp?: number; // Pivot Point
  r1?: number; // Resistance 1
  s1?: number; // Support 1
  r2?: number; // Resistance 2
  s2?: number; // Support 2
  // 52W Chaser strategy fields
  "52w_high"?: number;
  trailing_active?: boolean;
  /** Trade direction — "LONG" | "SHORT" (absent on legacy payloads → treated as LONG). */
  side?: string;
  /** Backend per-trade stop-loss / take-profit prices; absent on legacy payloads. */
  sl_price?: number | null;
  tp_price?: number | null;
  /** Pattern Backtest metadata: pattern(s) that triggered this trade. */
  pattern_id?: string | null;
  pattern_name?: string | null;
  matched_patterns?: string[];
  matched_pattern_names?: string[];
  match_mode?: string | null;
  signal_date?: string | null;
  /** Capital allocated to this trade in ₹ (additive; absent on legacy payloads). */
  capital?: number | null;
  /** "index" | "equity" — drives points/ticks + lots vs shares + ₹ display. */
  instrument_kind?: string | null;
  /** Symbol on pooled trade records; the table's `symbol` prop is the fallback. */
  symbol?: string;
  /** Index tick size in points; defaults to 0.05 for index trades. */
  tick_size?: number | null;
  /** Signed move in index points (derived from entry→exit when absent). */
  points?: number | null;
  /** Move in index ticks (derived from points ÷ tick size when absent). */
  ticks?: number | null;
  /** Number of index lots, when known (`quantity` holds raw index units). */
  lots?: number | null;
  /** Contract / lot size in index units, when known. */
  lot_size?: number | null;
  /** Signed SL / TP distance in index points (derived from prices when absent). */
  sl_points?: number | null;
  tp_points?: number | null;
}

// Chart options
export interface ChartOptions {
  show_orb_zones: boolean;
  show_entry_markers: boolean;
  show_exit_markers: boolean;
  show_sl_tp_lines: boolean;
  date_range: "all" | "30d" | "7d" | "1d";
}
