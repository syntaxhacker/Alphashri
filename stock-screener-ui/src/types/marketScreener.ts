/** Market Screener — snapshot contract shared by api/hooks/components. */

import type { CapTierKey } from "../config/marketUniverses";

export type MarketUniverse =
  | "all_equity"
  | "nifty500"
  | "nifty200"
  | "nifty100"
  | "nifty50"
  | "nifty_midcap_150"
  | "nifty_midcap_100"
  | "nifty_smallcap_250"
  | "nifty_smallcap_100"
  | "banknifty"
  | "sensex"
  | "nse_fo"
  | "us"
  | "us_sp500"
  | "us_nasdaq"
  | "us_dow";

/** Derived from the descriptor registries; never a second literal vocabulary. */
export type MarketCapTier = CapTierKey;

/**
 * Sector-relative percentile metrics shipped per row by the snapshot
 * (backend `pct_<metric>` fields, computed once over the pre-gate frame by
 * the canonical value_scan helpers). Keys mirror the frontend metric names.
 */
export type MarketPctKey =
  | "pe"
  | "ps"
  | "pb"
  | "roe"
  | "de"
  | "fcfYield"
  | "revYoy"
  | "epsYoy"
  | "off52wHigh";

/** Optional technical/fundamental columns fetched in the same TV scan. */
export interface MarketExtraFields {
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  vwap: number | null;
  bbUpper: number | null;
  bbLower: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHist: number | null;
  stochK: number | null;
  stochD: number | null;
  stochRsiK: number | null;
  stochRsiD: number | null;
  cci20: number | null;
  momentum: number | null;
  adxPlus: number | null;
  adxMinus: number | null;
  hullMa9: number | null;
  psar: number | null;
  volatilityD: number | null;
  volatilityW: number | null;
  perf3m: number | null;
  perf6m: number | null;
  perfYtd: number | null;
  perfY: number | null;
  recommendAll: number | null;
  avgVolume30d: number | null;
}

export interface MarketRow extends Partial<MarketExtraFields> {
  symbol: string;
  /** TradingView logoid (slug) for the stored logo, when available. */
  logoid?: string | null;
  name: string;
  sector: string | null;
  exchange: string | null;
  /** Last traded price. */
  close: number | null;
  /** Day change in percent. */
  change: number | null;
  /** Intraday 1-minute change in percent (TradingView `change|1`). */
  change1m?: number | null;
  /** Intraday 5-minute change in percent (TradingView `change|5`). */
  change5m?: number | null;
  /** Today's volume vs the trailing average (x). */
  relativeVolume: number | null;
  /** Market cap in ₹ crore (derived from raw market cap server-side). Null for USD rows. */
  marketCapCr: number | null;
  /** Market cap in $ billions. Null for INR rows. */
  marketCapUsdB?: number | null;
  /** Quote currency; absent on legacy cached rows means INR. */
  currency?: "INR" | "USD";
  capTier: string | null;
  rsi: number | null;
  adx: number | null;
  sma20: number | null;
  sma50: number | null;
  sma200: number | null;
  /** Performance over the last week in percent. */
  perfW: number | null;
  /** Performance over the last month in percent. */
  perf1m: number | null;
  high52w: number | null;
  low52w: number | null;
  /** Position within the 52-week range, 0–100. */
  pos52w: number | null;
  /** Fundamentals (null when the source has no coverage). */
  peRatio: number | null;
  pbRatio: number | null;
  dividendYield: number | null;
  roe: number | null;
  /** Value-filter fundamentals; nullable on purpose — coverage is market-dependent. */
  psRatio: number | null;
  /** Free cash flow / market cap, derived server-side. Null when either is absent. */
  fcfYield: number | null;
  revenue: number | null;
  netIncome: number | null;
  debtToEquity: number | null;
  currentRatio: number | null;
  grossMargin: number | null;
  operatingMargin: number | null;
  /** Year-over-year growth in revenue / diluted EPS, in percent. */
  revYoy: number | null;
  epsYoy: number | null;
  fno: boolean;
  etf: boolean;
  /* Liquidity + mover inputs — the same scan, so the mover presets' maths is
     computable on this row without a second fetch. */
  volume: number | null;
  avgVolume: number | null;
  /** Overnight gap in percent: (open − prevClose) / prevClose × 100. */
  gap: number | null;
  atr: number | null;
  high: number | null;
  low: number | null;
  /** Traded value in the quote currency (TradingView `Value.Traded`). */
  valueTraded: number | null;
  /* Derived server-side so the client never divides two nullable operands.
     Signed to match the mover presets: at/below the 52W high is ≤ 0,
     at/above the 52W low is ≥ 0, and range÷ATR is only defined for atr > 0. */
  to52wHighPct: number | null;
  from52wLowPct: number | null;
  rangeVsAtr: number | null;
  /* Sector-relative percentile ranks (0..1 ascending) + per-metric bucket
     availability, shipped by the snapshot pre-gate. Absent on legacy cached
     payloads. `pctAvail[key] === false` means the metric was unavailable
     for the row's bucket (backend gate skipped); a missing rank with avail
     true/absent fails an active gate closed. */
  pct?: Partial<Record<MarketPctKey, number>>;
  pctAvail?: Partial<Record<MarketPctKey, boolean>>;
  /* Backend-computed SMA position flags (wire `above_sma20`/`above_sma50`/
     `above_sma200` + `sma_count`): true/false when the backend could compare
     close vs the average, null when it could not (or on legacy payloads). */
  aboveSma20?: boolean | null;
  aboveSma50?: boolean | null;
  aboveSma200?: boolean | null;
  /** How many of SMA20/50/200 the close is above (0–3); null when unknown. */
  smaCount?: number | null;
}

/** Backend aggregates block passthrough — F11 lanes own its interpretation. */
export type MarketAggregates = Record<string, unknown>;

/**
 * One US index quote riding beside the equity frame (wire `indices`). The
 * backend emits `close`/`change` (percent) alongside identity and its own
 * freshness metadata; the envelope's `asOf`/`updateMode` describe the stock
 * frame only, so an index row never inherits them.
 */
export interface MarketIndexQuote {
  /** Display id (e.g. "SPX"). */
  symbol?: string | null;
  name?: string | null;
  kind?: string | null;
  currency?: string | null;
  /** Index level. */
  close?: number | null;
  /** Change in percent. */
  change?: number | null;
  /** Provider id, e.g. "upstox_global" or "tradingview". */
  source?: "upstox_global" | "tradingview" | (string & {});
  /** The row's own stamp, never the envelope's `asOf`. */
  as_of?: string | null;
  latency_seconds?: number | null;
  /** True when the row is delayed (an unknown delay counts as delayed). */
  delayed?: boolean;
}

export interface MarketSnapshot {
  asOf: string | null;
  universe: string;
  total: number;
  /** e.g. "streaming" (live) vs anything else (delayed). */
  updateMode: string;
  rows: MarketRow[];
  /** The frame is being served while a refresh runs; `ageSec` bounds it. */
  stale?: boolean;
  ageSec?: number | null;
  cached?: boolean;
  /* Server-side filter facets (wire `total_before_filter`, `sectors`,
     `cap_tier_counts`): counts describe the universe before the request's
     filters ran, so the rail can label counts without the full frame.
     Absent facets stay undefined on legacy payloads. */
  totalBeforeFilter?: number | null;
  sectors?: string[];
  capTierCounts?: Record<string, number>;
  /** Opaque backend aggregates passthrough (validated as a plain record). */
  aggregates?: MarketAggregates | null;
  /**
   * US index quotes carried beside the equity frame (wire `indices`; US
   * universe only). Absent on India frames and legacy cached payloads.
   */
  indices?: MarketIndexQuote[];
}
