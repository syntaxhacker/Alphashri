/**
 * Walk-forward types for POST /api/backtest/walkforward.
 *
 * Request: `openapi.yaml` `#/components/schemas/WalkForwardRequest`
 * (route `api/backtest_routes.py:96-115` `WalkForwardRequest`, POST at
 * `api/backtest_routes.py:228`). The OpenAPI 200 response schema is `{}`
 * (the route declares no `response_model`), so the response interfaces
 * below are hand-derived from the handler return literal in
 * `backtest/walkforward_api.py:1540-1552` plus its nested builders:
 * window summaries `:1318-1335`, per-symbol result `:1351-1360`,
 * config `:1489-1507`, totals `:1508-1516`.
 */

export type WalkForwardWindowMode = "days" | "bars";

interface WalkForwardRequestBase {
  /** Default `"orb"` (WalkForwardRequest.strategy_id default). */
  strategy_id?: string;
  /** Alias accepted by the backend; `strategy_id` wins when both are set. */
  strategy?: string | null;
  variation_id?: string | null;
  /** Required, non-empty (`symbols` is the only required OpenAPI field). */
  symbols: string[];
  /** Base params merged under every `param_grid` entry. */
  params?: Record<string, unknown>;
  /** Override dicts merged over `params`; a dict-of-lists grid is rejected. */
  param_grid?: Array<Record<string, unknown>>;
  /** Fetch lookback days, 1..365, default 90. Ignored for week42 ids. */
  days?: number;
  start?: string | null;
  end?: string | null;
  warmup_bars?: number | null;
  warmup_days?: number | null;
  include_costs?: boolean;
  /** Only supported preset in v1: `"net_pnl"` (default). */
  score?: string;
}

/** IST-session-aligned windows. Exactly one complete triplet is required. */
export interface WalkForwardDayRequest extends WalkForwardRequestBase {
  train_days: number;
  test_days: number;
  step_days: number;
  train_bars?: null;
  test_bars?: null;
  step_bars?: null;
}

/** Bar-count windows. Exactly one complete triplet is required. */
export interface WalkForwardBarRequest extends WalkForwardRequestBase {
  train_bars: number;
  test_bars: number;
  step_bars: number;
  train_days?: null;
  test_days?: null;
  step_days?: null;
}

export type WalkForwardRequest = WalkForwardDayRequest | WalkForwardBarRequest;

/** One planned window summary (`walkforward_api.py:1318-1335`). */
export interface WalkForwardWindowSummary {
  window_idx: number;
  train_start: number;
  train_end: number;
  test_start: number;
  test_end: number;
  train_start_time: string;
  test_start_time: string;
  chosen_params: Record<string, unknown>;
  /** Null when a non-finite score is sanitised to null by the backend. */
  train_score: number | null;
  /** OOS (test-window) trades attributed to this window. */
  test_trade_count: number;
  /** Null when a non-finite PnL is sanitised to null by the backend. */
  test_net_pnl: number | null;
  test_dropped_count: number;
  /** Day mode only. */
  train_session?: number;
  /** Day mode only. */
  test_session?: number;
}

/** Loose adapter trade shape plus the WFO annotations (`:1337-1341`). */
export interface WalkForwardOosTrade {
  /** Always set by the handler (`symbol` + `wfo_window_idx` annotation). */
  symbol: string;
  /** Always set by the handler (int window index, never sanitised). */
  wfo_window_idx: number;
  entry_time?: string;
  exit_time?: string;
  entry_date?: string;
  exit_date?: string;
  /** Non-finite floats anywhere in the payload are sanitised to null. */
  entry_price?: number | null;
  /** Non-finite floats anywhere in the payload are sanitised to null. */
  exit_price?: number | null;
  /** Non-finite floats anywhere in the payload are sanitised to null. */
  quantity?: number | null;
  /** Non-finite floats anywhere in the payload are sanitised to null. */
  gross_pnl?: number | null;
  /** Non-finite floats anywhere in the payload are sanitised to null. */
  trading_costs?: number | null;
  /** Non-finite floats anywhere in the payload are sanitised to null. */
  net_pnl?: number | null;
  exit_reason?: string;
  side?: string;
  [key: string]: unknown;
}

/** Per-symbol result (`walkforward_api.py:1351-1360`). */
export interface WalkForwardPerSymbol {
  windows: WalkForwardWindowSummary[];
  oos_trades: WalkForwardOosTrade[];
  oos_trade_count: number;
  /** Null when a non-finite PnL is sanitised to null by the backend. */
  total_oos_net_pnl: number | null;
  /** Null when a non-finite PnL is sanitised to null by the backend. */
  oos_gross_pnl: number | null;
  window_count: number;
  bars: number;
  sessions: number;
}

export interface WalkForwardSkippedSymbol {
  symbol: string;
  error: string;
}

/** Totals (`walkforward_api.py:1508-1516`). */
export interface WalkForwardTotals {
  /** Null when a non-finite PnL is sanitised to null by the backend. */
  oos_net_pnl: number | null;
  /** Null when a non-finite PnL is sanitised to null by the backend. */
  oos_gross_pnl: number | null;
  oos_trades: number;
  windows: number;
  /** Requested symbols (succeeded+skipped) — differs from backtest stocks_tested (simulated successes). */
  symbols_tested: number;
  symbols_succeeded: number;
  symbols_skipped: number;
}

/** Echoed run config (`walkforward_api.py:1489-1507`). */
export interface WalkForwardConfig {
  strategy: string;
  requested_strategy: string;
  symbols: string[];
  days: number;
  days_semantics?: string;
  start: string | null;
  end: string | null;
  params: Record<string, unknown>;
  param_grid: Array<Record<string, unknown>>;
  window_mode: WalkForwardWindowMode;
  train_days?: number;
  test_days?: number;
  step_days?: number;
  train_bars?: number;
  test_bars?: number;
  step_bars?: number;
  warmup_bars: number;
  warmup_days: number | null;
  include_costs: boolean;
  timeframe: number | string;
  score: string;
  [key: string]: unknown;
}

/** Handler result (`walkforward_api.py:1540-1552`); `from_cache` is added by the route on a cache hit. */
export interface WalkForwardResponse {
  strategy: string;
  requested_strategy: string;
  variation_id: string | null;
  config: WalkForwardConfig;
  per_symbol: Record<string, WalkForwardPerSymbol>;
  oos_trades: WalkForwardOosTrade[];
  totals: WalkForwardTotals;
  skipped_symbols: WalkForwardSkippedSymbol[];
  cache_key: string;
  run_time: string;
  from_cache?: boolean;
}
