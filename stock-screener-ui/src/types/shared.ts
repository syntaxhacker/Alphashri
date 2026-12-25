/**
 * Shared Types
 *
 * Canonical shapes shared by the backtest and experiments chart payloads.
 * `backtest.ts` and `experiments.ts` re-export these so existing imports keep working.
 */

// Strategy configuration
export interface StrategyParam {
  key: string;
  label: string;
  type: "number" | "select" | "boolean";
  default: number | string | boolean;
  // Nullable to match the generated BACKEND_STRATEGY_PARAM_SCHEMA entries,
  // which use null for absent optionals (consumers treat null as undefined).
  min?: number | null;
  max?: number | null;
  step?: number | null;
  options?: string[] | null;
}

// Chart data types
export interface CandleData {
  time: string; // Comparable format: "YYYY-MM-DDTHH:MM"
  date: string; // Date part: "YYYY-MM-DD"
  date_raw?: string; // Raw date string
  time_str: string; // Time part: "HH:MM"
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ORBZone {
  date: string;
  /** Optional: the backend emits only `date` (chart_data.py format_orb_zones). */
  date_raw?: string;
  or_high: number;
  or_low: number;
  or_end_time: string;
}

export interface PivotLevels {
  date: string;
  date_raw: string;
  pp: number; // Pivot Point
  r1: number; // Resistance 1
  s1: number; // Support 1
  r2?: number; // Resistance 2
  s2?: number; // Support 2
  r3?: number; // Resistance 3
  s3?: number; // Support 3
}

export interface Week52Levels {
  date: string;
  date_raw: string;
  "52w_high": number;
  trailing_active?: boolean;
}

/**
 * Exit reason codes emitted by the backend across strategy families
 * (backtest/chart_data.py exit colours; stats.py exit counts).
 */
export type ExitReason =
  | "TP"
  | "SL"
  | "EOD"
  | "TARGET"
  | "WEEK_END"
  | "VOL_FAIL"
  | "TRAILING_STOP"
  | "MAX_HOLDING"
  | "NEW_52W_HIGH";

export interface ChartTrade {
  trade_id: number;
  type: "entry" | "exit";
  time: string;
  candle_idx?: number; // Index of the candle this trade marker should be placed on
  date: string;
  price: number;
  marker: {
    symbol: string;
    color: string;
    size: number;
  };
  trade: {
    entry_price: number;
    exit_price: number;
    entry_time?: string;
    exit_time?: string;
    quantity: number;
    gross_pnl: number;
    /** Emitted by the backend trade record; absent on some chart payloads. */
    gross_pnl_pct?: number;
    trading_costs: number;
    net_pnl: number;
    net_pnl_pct: number;
    exit_reason: ExitReason;
    hold_duration_minutes: number;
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
    // 52W Chaser strategy fields (chart_data.py:215/263)
    "52w_high"?: number;
    trailing_active?: boolean;
    /** Trade direction — "LONG" | "SHORT". */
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
  };
}

export interface PatternBoundaryPoint {
  t: string;
  price: number;
}

/** Detector geometry captured at signal time for one matched pattern. */
export interface PatternOverlayGeometry {
  pattern_id: string;
  pattern_name?: string | null;
  direction?: string | null;
  status?: string | null;
  quality?: string | null;
  confidence?: number | null;
  start_date?: string | null;
  end_date?: string | null;
  start_price?: number | null;
  end_price?: number | null;
  breakout_level?: number | null;
  target?: number | null;
  stop?: number | null;
  rr?: number | null;
  trendlines?: PatternBoundaryPoint[][];
  pivots?: Array<{ t: string; price: number; kind?: string }>;
}

/** Pattern drawings attached to one backtest trade (1-based trade_id). */
export interface PatternOverlayTrade {
  trade_id: number;
  pattern_id?: string | null;
  pattern_name?: string | null;
  signal_date?: string | null;
  match_mode?: string | null;
  patterns: PatternOverlayGeometry[];
}

export interface BaseChartData {
  symbol: string;
  candles: CandleData[];
  orb_zones: ORBZone[];
  pivot_levels: PivotLevels[]; // S/R Breakout pivot levels
  week52_levels: Week52Levels[]; // 52W Chaser levels
  trades: ChartTrade[];
  /** Pattern-backtest boundary drawings keyed by 1-based trade_id. */
  pattern_overlays?: PatternOverlayTrade[];
  visuals?: {
    overlays: any[];
    ema_series?: Array<{
      label: string;
      color: string;
      data: (number | null)[];
    }>;
  };
  date_range: {
    // `chart_data.py` sends null when the candle window is empty.
    start: string | null;
    end: string | null;
  };
  total_candles: number;
  total_trades: number;
  /** Backend emits int minutes (chart_data.py derives it; routes pass `int(tf)`), or the params `timeframe` passthrough (string "5"/"15" via URL round-trip, unconverted); `null` when unknown. */
  timeframe?: number | string | null;
}
