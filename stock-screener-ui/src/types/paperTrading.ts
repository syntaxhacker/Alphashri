/**
 * Paper Trading Types
 */

// Open position from paper trader
export type { StrategyConfig } from "./strategies";

import type { StrategyConfig } from "./strategies";
import type { CandleData as ChartCandleData } from "./backtest";

export interface PaperPosition {
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  entry_price: number;
  current_price: number;
  entry_time: string;
  stop_loss: number;
  take_profit: number;
  pnl: number;
  pnl_pct: number;
  /** Backend net unrealized PnL alias (gross minus estimated entry costs); distinct from the gross `pnl` alias. */
  pnl_net_unrealized?: number;
  /** Backend gross unrealized PnL alias, before estimated entry costs. */
  pnl_gross?: number;
  /** Estimated entry costs deducted from gross to reach net unrealized PnL. */
  costs_est_entry?: number;
  /** Backend-emitted F&O lot size; null when not applicable/unknown. */
  lot_size?: number | null;
  /** Backend-emitted quantity in units (mirrors `quantity`); null when unknown. */
  qty_units?: number | null;
  margin_used: number;
  id?: string;
  order_id: string;
  strategy_id: number;
  strategy_name: string;
  strategy_type?: string;
  entry_reason?: string;
  exit_reason?: string;
  peak_price?: number;
  low_price?: number;
  high_52w?: number;
  low_52w?: number;
  notes?: string;
}

// Completed trade from journal
export interface PaperTrade {
  trade_id: string;
  symbol: string;
  side: string; // 'BUY' or 'SELL'
  quantity: number;
  entry_price: number;
  exit_price: number;
  entry_time: string;
  exit_time: string;
  pnl: number;
  pnl_pct: number;
  exit_reason: string; // 'SL', 'TP', 'EOD', 'MANUAL'
  costs: number;
  net_pnl: number;
  stop_loss: number;
  take_profit: number;
  peak_price: number; // Highest price during trade
  low_price: number; // Lowest price during trade
  hold_duration_minutes: number | null; // Entry to exit duration
  notes: string;
  reason: string;
  strategy_id: number;
  strategy_name: string;
  strategy_type?: string;
  bot_id: string | null;
  bot_name: string | null;
  source?: string; // 'options_paper…' for option trades, undefined/other for equity
}

// Portfolio status - matches API response from /api/paper/portfolio
export interface PortfolioStatus {
  initial_capital: number;
  cash: number;
  margin_used: number;
  position_value: number;
  unrealized_pnl: number;
  /** Backend net unrealized PnL (gross minus estimated entry costs), verbatim. */
  unrealized_pnl_net: number;
  realized_pnl: number;
  /** Backend net realized PnL for today (IST session), verbatim. */
  realized_pnl_today_net: number;
  total_value: number;
  total_pnl: number;
  total_pnl_pct: number;
  positions: number;
  trades: number;
  /** Canonical backend daily PnL name; used verbatim, never derived client-side. */
  daily_pnl: number;
  /** Backend daily PnL pct vs day-start total value, verbatim. */
  daily_pnl_pct: number;
  /** Backend total value at day start; denominator of `daily_pnl_pct`. */
  day_start_total_value: number;
  daily_trades: number;
  open_positions: number;
  max_daily_loss_pct?: number;
  daily_loss_limit_exceeded?: boolean;
}

// Daily trading summary
export interface DailySummary {
  date: string;
  trades: number;
  winners: number;
  losers: number;
  total_pnl: number;
  net_pnl: number;
  total_costs: number;
  symbols: string[];
}

// Symbol performance
export interface SymbolPerformance {
  symbol: string;
  trades: number;
  winners: number;
  losers: number;
  win_rate: number;
  net_pnl: number;
  total_costs: number;
}

export interface Week52Levels {
  high_52w: number;
  low_52w: number;
  distance_to_high_pct: number;
  distance_from_low_pct: number;
  near_high: boolean;
}

export interface PivotLevels {
  pp: number;
  r1: number;
  r2: number;
  s1: number;
  s2: number;
}

// Chart data for paper trading
export interface PaperChartData {
  symbol: string;
  date: string;
  actual_date?: string | null; // Actual data date (differs from requested on weekends/holidays)
  candles: CandleData[];
  trades: PaperTrade[];
  orb_levels: ORBLevels | null;
  week52_levels: Week52Levels | null;
  pivot_levels: PivotLevels | null;
  current_position: PaperPosition | null;
  ema_series?: {
    ema_fast: { label: string; color: string; data: number[] };
    ema_slow: { label: string; color: string; data: number[] };
  } | null;
}

// Candles returned by /api/paper/chart carry only `time` + OHLCV — no date split.
// Derive from the single chart-candle definition in types/backtest.ts so the
// OHLCV fields are never defined twice; the date-split fields stay optional.
export type CandleData = Omit<ChartCandleData, "date" | "date_raw" | "time_str"> & {
  date?: string;
  date_raw?: string;
  time_str?: string;
};

export interface ORBLevels {
  or_high: number;
  or_low: number;
  or_open: number;
  or_range: number;
  or_range_pct: number;
  or_minutes?: number;
  or_candle_count?: number;
}

export interface PaperScanItem {
  symbol: string;
  status: string;
  side?: "LONG" | "SHORT";
  price?: number;
  or_high?: number;
  or_low?: number;
  or_range_pct?: number;
  high_52w?: number;
  /** Canonical backend trigger-direction % (`enrich_scan_item_metrics`); null when trigger inputs absent. */
  near_pct?: number | null;
  /** Signed (price − 52W high)/52W high ×100; null when price or 52W high absent. */
  to_52w_high_pct?: number | null;
  /** (price − prev_close)/prev_close ×100; null when prev close absent. */
  day_change_pct?: number | null;
  reason?: string;
  strategy_name?: string;
  strategy_id?: number;
  source?: string;        // 'custom' if symbol is in strategy's custom_watchlist
  timestamp?: string; // ISO timestamp when item was scanned
}

export interface PaperBotSnapshot {
  timestamp: string | null;
  watchlist: string[];
  strategy_watchlists: Record<string, string[]>;
  open_positions: string[];
  scan_items: PaperScanItem[];
  signals: Array<{
    symbol: string;
    side: "LONG" | "SHORT";
    price: number;
    notes?: string;
  }>;
}

// View type for paper trading
export type PaperTradingView = "live" | "history" | "settings" | "analytics" | "activity" | "aggregated";

// Asset-class "book" a trade belongs to. Derived from the trade's `source`
// prefix (options_paper* / futures_paper* / commodities_paper*); everything
// else (live, null, undefined) is equity.
export type TradeBookKey = "equity" | "options" | "futures" | "commodities";

// Instrument source filter for trade history — a book key, or "all".
export type TradeSourceFilter = "all" | TradeBookKey;

// State interface
export interface PaperTradingState {
  currentView: PaperTradingView;

  // Live positions
  positions: PaperPosition[];
  portfolio: PortfolioStatus | null;

  // Trade history
  trades: PaperTrade[];
  dailySummary: DailySummary | null;
  symbolPerformance: SymbolPerformance[];

  // Filters
  filterDate: string | null; // Legacy quick filter (unused by UI)
  filterFromDate: string | null;
  filterToDate: string | null;
  filterSymbol: string | null;
  filterStrategy: number | null; // Filter by strategy ID
  filterBot: string | null; // Filter by bot ID (UUID)
  filterSource: TradeSourceFilter; // Filter by book (equity / options / futures / commodities)

  // Chart state
  selectedSymbol: string | null;
  selectedStrategyId: number | null;
  selectedStrategyTab: string | null; // For multi-strategy position tabs
  selectedTradeId: string | null; // Trade ID to highlight on chart
  showAllTrades: boolean; // Show all trades or just selectedTradeId
  showOrbLines: boolean;
  showPivotLines: boolean;
  show52wLines: boolean;
  showEmaLines: boolean;
  chartData: PaperChartData | null;
  chartLoading: boolean;
  chartTimeframe: string;
  chartFromDate: string | null;

  chartDataLive: PaperChartData | null;
  chartTimeframeLive: string;
  chartFromDateLive: string | null;
  chartDataHistory: PaperChartData | null;
  chartTimeframeHistory: string;
  chartFromDateHistory: string | null;

  // Loading states
  isLoading: boolean;
  error: string | null;

  // Auto-refresh
  autoRefreshEnabled: boolean;

  // Paper runner status
  botRunning: boolean;
  botPid: number | null;
  botLogFile: string | null;
  botSnapshot: PaperBotSnapshot | null;

  // Strategy config
  strategyConfig: StrategyConfig | null;
  configLoading: boolean;
  configError: string | null;
  configDirty: boolean; // Has unsaved changes

  // Multi-strategy bots
  availableBots: BotInfo[];

  // Analytics
  analyticsData: AnalyticsData | null;
  analyticsLoading: boolean;

  // Activity feed
  activityEvents: ActivityEvent[];
  activityLoading: boolean;

  // Aggregated dashboard
  aggregatedData: AggregatedDashboardData | null;
  aggregatedLoading: boolean;
  dashboardAnalyticsData: PaperDashboardAnalyticsData | null;
  dashboardAnalyticsLoading: boolean;

}

// Bot info for multi-strategy
export interface BotInfo {
  id: string; // UUID string
  name: string;
  strategies: Array<{
    id: string; // UUID string
    name: string;
    strategy_type: string;
  }>;
  is_active: boolean;
  live_trading: boolean;
  running?: boolean;
  pid?: number | null;
  position_count?: number;
}

export interface DailyPnLPoint {
  date: string;
  pnl: number;
  net_pnl: number;
  trades: number;
  winners: number;
  losers: number;
}

export interface EquityCurvePoint {
  date: string;
  cumulative_pnl: number;
}

export interface DrawdownPoint {
  date: string;
  drawdown: number;
  drawdown_pct: number;
}

export interface MonthlyPnLPoint {
  month: string;
  pnl: number;
}

export interface AnalyticsData {
  summary: {
    total_trades: number;
    winners: number;
    losers: number;
    win_rate: number;
    total_gross_pnl: number;
    total_net_pnl: number;
    total_costs: number;
    avg_win: number;
    avg_loss: number;
    profit_factor: number;
    max_drawdown: number;
    max_drawdown_pct: number;
    final_pnl: number;
  };
  daily_pnl: DailyPnLPoint[];
  equity_curve: EquityCurvePoint[];
  drawdown: DrawdownPoint[];
  monthly_pnl: MonthlyPnLPoint[];
  symbol_performance: SymbolPerformance[];
}

export interface ActivityEvent {
  type: string;
  timestamp: string;
  symbol?: string;
  side?: string;
  direction?: string;
  quantity?: number;
  entry_price?: number;
  exit_price?: number;
  pnl?: number;
  pnl_pct?: number;
  net_pnl?: number;
  exit_reason?: string;
  strategy_name?: string;
  hold_duration_minutes?: number;
  trade_id?: string;
}

export interface AggregatedBotData {
  id: string;
  name: string;
  running: boolean;
  pid: number | null;
  strategies: Array<{ id: number; name: string; strategy_type: string }>;
  position_count: number;
  daily_pnl: number;
  unrealized_pnl: number;
  positions: any[];
}

export interface AggregatedDashboardData {
  bots: AggregatedBotData[];
  summary: {
    total_bots: number;
    running_bots: number;
    total_positions: number;
    total_daily_pnl: number;
    total_unrealized_pnl: number;
    total_value: number;
  };
}

export interface PaperDashboardPeriod {
  preset: string;
  from_date: string | null;
  to_date: string;
  bot_id: string;
  trade_count: number;
}

export interface PaperDashboardSummary {
  total_trades: number;
  winners: number;
  losers: number;
  win_rate: number;
  total_gross_pnl: number;
  total_net_pnl: number;
  total_costs: number;
  avg_win: number;
  avg_loss: number;
  profit_factor: number | null;
  avg_hold_minutes: number;
  max_drawdown: number;
  max_drawdown_pct: number;
  best_day: PaperDashboardDailyPoint | null;
  worst_day: PaperDashboardDailyPoint | null;
}

export interface PaperDashboardDailyPoint {
  date: string;
  net_pnl: number;
  trades: number;
  winners: number;
  losers: number;
}

export interface PaperDashboardEquityPoint {
  date: string;
  cumulative_pnl: number;
}

export interface PaperDashboardDrawdownPoint {
  date: string;
  drawdown: number;
  drawdown_pct: number;
}

export interface PaperDashboardBotRanking {
  bot_id: string;
  bot_name: string;
  running: boolean;
  total_net_pnl: number;
  total_trades: number;
  win_rate: number;
  profit_factor: number | null;
  max_drawdown: number;
  max_drawdown_pct: number;
  avg_hold_minutes: number;
}

export interface PaperDashboardStrategyRanking {
  bot_id: string;
  bot_name: string;
  strategy_id: number;
  strategy_name: string;
  total_net_pnl: number;
  total_trades: number;
  /** Backend-emitted win count; breakeven membership follows the backend analytics definition at emission time. */
  winners?: number;
  /** Backend-emitted loss count; breakeven membership follows the backend analytics definition at emission time. */
  losers?: number;
  win_rate: number;
  profit_factor: number | null;
  avg_hold_minutes: number;
}

export interface PaperDashboardTradeItem {
  trade_id: string;
  symbol: string;
  bot_id: string | null;
  bot_name: string;
  strategy_id: number | null;
  strategy_name: string;
  side: string;
  entry_time: string | null;
  exit_time: string | null;
  net_pnl: number;
  pnl_pct: number;
  exit_reason: string;
  hold_duration_minutes: number | null;
}

export interface PaperDashboardSymbolPerformance {
  symbol: string;
  total_net_pnl: number;
  total_trades: number;
  win_rate: number;
}

export interface PaperDashboardExitReason {
  reason: string;
  count: number;
  pct: number;
}

export interface PaperDashboardAnalyticsData {
  period: PaperDashboardPeriod;
  summary: PaperDashboardSummary;
  bot_rankings: PaperDashboardBotRanking[];
  strategy_rankings: PaperDashboardStrategyRanking[];
  daily_pnl: PaperDashboardDailyPoint[];
  equity_curve: PaperDashboardEquityPoint[];
  drawdown: PaperDashboardDrawdownPoint[];
  biggest_winners: PaperDashboardTradeItem[];
  biggest_losers: PaperDashboardTradeItem[];
  symbol_performance: PaperDashboardSymbolPerformance[];
  exit_reasons: PaperDashboardExitReason[];
}

export interface BotSummaryStrategy {
  id: string;
  name: string;
  strategy_type: string;
}

export interface BotSummary {
  id: string;
  name: string;
  is_active: boolean;
  live_trading: boolean;
  running: boolean;
  pid: number | null;
  status: string;
  position_count: number;
  strategies: BotSummaryStrategy[];
}
