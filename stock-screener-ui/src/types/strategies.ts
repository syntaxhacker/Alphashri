/**
 * Strategy Management Types
 */

import type { BotConfig } from "./bots";

// Strategy configuration from database
export interface StrategyConfig {
  id: string; // UUID from backend
  internal_id?: number; // Internal integer ID
  name: string;
  strategy_type: string;
  parent_id: number | null;
  is_template: boolean;
  is_active: boolean;
  is_default: boolean;
  description: string | null;
  // ORB Parameters
  or_minutes: number;
  sl_pct: number;
  tp_pct: number;
  min_or_range_pct: number;
  max_or_range_pct: number;
  // Risk Parameters
  max_positions: number;
  max_capital_per_trade_pct: number;
  max_daily_loss_pct: number;
  max_total_exposure_pct: number;
  risk_per_trade_pct: number;
  min_trade_value: number;
  max_trade_value: number;
  // Runner Parameters
  cooldown_minutes: number;
  max_distance_from_or_pct: number;
  enable_shorts?: boolean;
  eod_exit_hour?: number;
  eod_exit_minute?: number;
  // 52W Chaser Parameters
  entry_threshold_pct: number;
  min_breakout_pct: number;
  enable_trailing_stop: boolean;
  trailing_stop_pct: number;
  trailing_activation_pct: number;
  max_holding_days: number;
  cooldown_days: number;
  enable_filters: boolean;
  // Blind 52W Parameters
  near_high_threshold_pct: number;
  // Trading bars since the 52W high (canonical). The legacy "days" spelling
  // may still arrive from an older server; normalise via
  // `min_bars_since_52w_high ?? min_days_since_52w_high`.
  min_bars_since_52w_high: number;
  /** @deprecated legacy spelling of min_bars_since_52w_high; read-only compat */
  min_days_since_52w_high?: number;
  // EMA Crossover Parameters
  ema_fast_period: number;
  ema_slow_period: number;
  // S/R Breakout Parameters
  pivot_type: string;
  breakout_buffer_pct: number;
  // Screener Profiles (multi-select)
  screener_profiles?: string[];
  // Custom watchlist (user-specified symbols)
  custom_watchlist?: string[];
  // Cost Parameters
  brokerage_pct: number;
  min_brokerage: number;
  stt_pct: number;
  exchange_pct: number;
  sebi_pct: number;
  stamp_pct: number;
  gst_pct: number;
  // Timestamps
  created_at: string | null;
  updated_at: string | null;
}

// Strategy creation request
export interface StrategyCreate {
  name: string;
  strategy_type: string;
  parent_id?: number | null;
  description?: string;
  // ORB parameters
  or_minutes?: number;
  sl_pct?: number;
  tp_pct?: number;
  min_or_range_pct?: number;
  max_or_range_pct?: number;
  // Risk parameters
  max_positions?: number;
  max_capital_per_trade_pct?: number;
  max_daily_loss_pct?: number;
  max_total_exposure_pct?: number;
  risk_per_trade_pct?: number;
  min_trade_value?: number;
  max_trade_value?: number;
  // Runner parameters
  cooldown_minutes?: number;
  max_distance_from_or_pct?: number;
  // 52W Chaser parameters
  entry_threshold_pct?: number;
  enable_trailing_stop?: boolean;
  trailing_stop_pct?: number;
  trailing_activation_pct?: number;
  max_holding_days?: number;
  cooldown_days?: number;
  enable_filters?: boolean;
  // Blind 52W parameters
  near_high_threshold_pct?: number;
  min_bars_since_52w_high?: number;
  /** @deprecated legacy spelling; the API accepts it as an alias */
  min_days_since_52w_high?: number;
  // EMA Crossover parameters
  ema_fast_period?: number;
  ema_slow_period?: number;
  // S/R Breakout parameters
  min_breakout_pct?: number;
  pivot_type?: string;
  breakout_buffer_pct?: number;
  // Trading controls
  enable_shorts?: boolean;
  eod_exit_hour?: number;
  eod_exit_minute?: number;
  // Screener Profiles (multi-select)
  screener_profiles?: string[];
  // Custom watchlist (user-specified symbols)
  custom_watchlist?: string[];
}

// Strategy update request
export interface StrategyUpdate {
  name?: string;
  description?: string;
  is_active?: boolean;
  is_default?: boolean;
  or_minutes?: number;
  sl_pct?: number;
  tp_pct?: number;
  min_or_range_pct?: number;
  max_or_range_pct?: number;
  max_positions?: number;
  max_capital_per_trade_pct?: number;
  max_daily_loss_pct?: number;
  max_total_exposure_pct?: number;
  risk_per_trade_pct?: number;
  min_trade_value?: number;
  max_trade_value?: number;
  cooldown_minutes?: number;
  max_distance_from_or_pct?: number;
  entry_threshold_pct?: number;
  min_breakout_pct?: number;
  enable_trailing_stop?: boolean;
  trailing_stop_pct?: number;
  trailing_activation_pct?: number;
  max_holding_days?: number;
  cooldown_days?: number;
  enable_filters?: boolean;
  near_high_threshold_pct?: number;
  min_bars_since_52w_high?: number;
  /** @deprecated legacy spelling; the API accepts it as an alias */
  min_days_since_52w_high?: number;
  ema_fast_period?: number;
  ema_slow_period?: number;
  pivot_type?: string;
  breakout_buffer_pct?: number;
  // Trading controls
  enable_shorts?: boolean;
  eod_exit_hour?: number;
  eod_exit_minute?: number;
  // Screener Profiles (multi-select)
  screener_profiles?: string[];
  // Custom watchlist (user-specified symbols)
  custom_watchlist?: string[];
}

// Strategy with variations (for template view)
export interface StrategyWithVariations {
  strategy: StrategyConfig;
  variations: StrategyConfig[];
}

// Strategy performance stats
export interface StrategyPerformance {
  strategy_id: number;
  strategy_name: string;
  total_trades: number;
  winners: number;
  losers?: number;
  win_rate: number;
  total_pnl: number;
  net_pnl: number;
}

// Bot configuration — single source of truth is types/bots.ts (superset: adds
// uuid / running / pid / live_trading and the richer StrategyWithAllocation list).
export type { BotConfig } from "./bots";

// Strategies state
export interface StrategiesState {
  strategies: StrategyConfig[];
  templates: StrategyConfig[];
  selectedStrategy: StrategyConfig | null;
  selectedVariations: StrategyConfig[];
  performance: StrategyPerformance | null;
  allPerformance: StrategyPerformance[]; // Performance data for all strategies
  bots: BotConfig[];
  isLoading: boolean;
  error: string | null;
  // Form state
  showCreateModal: boolean;
  showEditModal: boolean;
  editingStrategy: StrategyConfig | null;
  parentTemplate: StrategyConfig | null;
}

// View type
export type StrategiesView = "tree" | "list" | "templates" | "bots" | "performance";
