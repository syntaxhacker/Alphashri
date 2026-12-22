/**
 * Chart Patterns — DTOs mirroring `chart_patterns/CONTRACT.md` §5 exactly.
 *
 * Keep these in sync with the frozen contract. These are transport types only;
 * no runtime state lives here.
 */

import type { ChartMarket } from "@/utils/chart/time";

/** Timeframe registry entry (`chart_patterns/timeframes.py:TFSpec`). */
export interface TFSpec {
  id: string;
  label: string;
  minutes: number;
  /** True when Upstox serves this TF natively; false when produced via resample. */
  native: boolean;
  /** Source timeframe used for resampling (e.g. `1m` → `3m`). Null when native. */
  source_tf: string | null;
  max_lookback_days: number;
  min_bars: number;
}

/** Selectable scan universe (`GET /universes`). */
export interface Universe {
  id: string;
  label: string;
  count: number;
}

export type PatternDirection = "bullish" | "bearish" | "neutral";
export type PatternStatus = "forming" | "confirmed" | "failed" | "marginal";
export type PatternQuality = "textbook" | "strong" | "fair" | "marginal";

/** Pattern family (`GET /patterns`). */
export interface PatternFamily {
  id: string;
  label: string;
}

/** Pattern definition (`GET /patterns`). */
export interface PatternDef {
  pattern_id: string;
  name: string;
  family: string;
  direction: PatternDirection;
  description: string;
}

export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/**
 * Per-layer cache provenance for a scan job. Added alongside the scan-reuse
 * markers; always treat as optional — older backends omit it entirely.
 */
export interface ScanProvenance {
  /** True when the scan reused a previous scan without re-detecting. */
  scan_reused: boolean;
  /** Candle payloads served from the disk cache (never hit the vendor). */
  candles_cached: number;
  /** Candle payloads freshly fetched from the vendor. */
  candles_fetched: number;
  /** Symbols dropped by the volume pre-filter (null when unknown). */
  prefilter_dropped: number | null;
  /** Detector version that produced the results. */
  detector_version: number;
  /** Data cutoff timestamp (null when unknown). */
  data_through: string | null;
  /**
   * Hit-persist failure markers (`chart_patterns/scan.py`). The human message
   * is safe to show; the code is for actions/hints, never for display alone.
   */
  hits_flush_failed?: boolean;
  hits_flush_error?: string;
  hits_flush_error_code?: string;
  /** Cancelled-job partial-hit cleanup failure markers. */
  hits_cleanup_failed?: boolean;
  hits_cleanup_error?: string;
  hits_cleanup_error_code?: string;
  /** Supersede (stale-hit delete) failure markers after a completed scan. */
  delete_failed?: boolean;
  delete_error?: string;
  delete_error_code?: string;
}

/** Compute job state (`JobDTO`, `GET /jobs/{id}`). */
export interface JobDTO {
  job_id: string;
  universe: string;
  timeframe: string;
  status: JobStatus;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  queue_position: number | null;
  started_at: string | null;
  finished_at: string | null;
  data_through: string | null;
  error: string | null;
  /**
   * Stable machine-readable failure code (`market_data_unavailable`,
   * `hit_persist_failed`, …). Use it to pick a hint/action; never render the
   * raw code in place of `error`.
   */
  error_code?: string;
  /** True when retrying the scan can plausibly clear the failure. */
  retryable?: boolean;
  /**
   * True when a non-forced scan reused a previous scan without re-detecting
   * (data unchanged). Absent/false = freshly computed.
   */
  reused?: boolean;
  /** Job id of the previous scan that was reused (null when not reused). */
  reused_from?: string | null;
  /** Age of the reused scan in seconds (null when not reused/unknown). */
  reused_age_sec?: number | null;
  /** Finish timestamp of the reused scan (null when not reused/unknown). */
  reused_finished_at?: string | null;
  /**
   * Per-layer cache provenance (`scan_reused`, candle hit/miss counts,
   * prefilter drops, detector version). Absent/null on older backends —
   * always code defensively against a missing value.
   */
  provenance?: ScanProvenance | null;
}

/** Market open state (`GET /api/chart-patterns/market-status`, holiday-aware). */
export interface MarketStatus {
  open: boolean;
  holiday: boolean;
  now_ist: string;
  reason: string;
}

/** A pattern-boundary trendline: a list of `{t, price}` points. */
export type Trendline = Array<{ t: string; price: number }>;

/** Server-computed overlay lines (`ChartPayload.indicators`). */
export type IndicatorSeriesId =
  | "sma20"
  | "sma50"
  | "sma200"
  | "bbUpper"
  | "bbMiddle"
  | "bbLower"
  | "vwap";

/**
 * One indicator line. `values` aligns 1:1 with the payload's `candles` order
 * (`ChartIndicators.aligned === "candles"`); `null` marks a warm-up gap.
 */
export interface IndicatorSeries {
  id: IndicatorSeriesId;
  values: (number | null)[];
}

/** Golden/death cross between the fast and slow averages. */
export interface IndicatorCross {
  t: string;
  kind: "golden" | "death";
}

/** Server-computed indicator bundle attached to a symbol chart payload. */
export interface ChartIndicators {
  aligned: "candles";
  timeframe: string;
  session: string;
  partial_last: boolean;
  series: IndicatorSeries[];
  crosses: IndicatorCross[];
}

/** Server-computed horizontal support/resistance band. */
export interface SRZone {
  kind: "support" | "resistance" | "sr";
  top: number;
  bottom: number;
  start_date: string;
  end_date: string;
  touches: number;
  score: number;
  /** Bars since the last confirmed touch; absent on older backends. */
  bars_since_touch?: number;
  /** Exact first-touch bar timestamp on intraday charts (ISO 8601). */
  start_time?: string;
  /** Exact last-touch bar timestamp on intraday charts (ISO 8601). */
  end_time?: string;
}

/** One backend-computed key point on a pattern hit (`key_points[]`). */
export interface PatternKeyPoint {
  t: string;
  price: number;
  label: string;
  tone: "bull" | "bear" | "neutral";
  kind: "high" | "low";
}

/** Pattern hit row (`PatternHitDTO`, `GET /results`). */
export interface PatternHitDTO {
  id: number;
  symbol: string;
  name: string | null;
  timeframe: string;
  pattern_id: string;
  pattern_name: string;
  family: string;
  direction: PatternDirection;
  status: PatternStatus;
  /** Null on legacy rows — the DB column is nullable. */
  quality: PatternQuality | null;
  /** Fit confidence 0–100; null when the scan did not compute one. */
  confidence: number | null;
  /** Null on legacy rows — the DB columns are nullable (`PatternHit.start_date/end_date`). */
  start_date: string | null;
  end_date: string | null;
  /** Null when the stored row has no start price (nullable DB columns). */
  start_price: number | null;
  end_price: number | null;
  /**
   * Risk price levels. Stripped from stored hits on the `/results` family
   * (absent); present (possibly null) only on `GET /hit/{id}`, which does not
   * strip them. Never assume a number is present.
   */
  breakout_level?: number | null;
  target?: number | null;
  stop?: number | null;
  rr?: number | null;
  /**
   * Backend-computed key points defining the pattern (LS/H/RS, B1.., rim..).
   * Always attached (`[]` when none) on full stored/live hits; absent on
   * matrix slim hits, which exclude it by whitelist. The UI renders the
   * legend from this field only, never from pivots.
   */
  key_points?: PatternKeyPoint[];
  /**
   * Backend trigger (box top) level. Always attached on full hits (null when
   * no trigger geometry); slim matrix hits carry it as null when absent.
   */
  trigger_upper?: number | null;
  /** Backend trigger (box bottom) level; null/absent when unavailable. */
  trigger_lower?: number | null;
  /**
   * Signed % from the last close to `trigger_upper`, computed by the backend
   * (negative = below the trigger). Rendered verbatim; null/absent = unknown.
   */
  pct_to_trigger?: number | null;
  /**
   * Backend display status for the setup pill: `armed|breakout|extended|invalid`
   * or null (non-base / no close). Rendered verbatim (formatted only); the FE
   * falls back to the raw `status` label/tone when null/absent.
   */
  display_status?: string | null;
  /** Bars between the pattern's last bar and the latest scanned bar. */
  bars_ago: number | null;
  volume_confirmed: boolean;
  trendlines: Trendline[];
  notes: string;
  /** Backend symbol tags (e.g. `F&O`); absent on older payloads. */
  tags?: string[];
  /** Swing pivots used to define the pattern: on-chart markers + manual audit. */
  pivots?: Array<{ t: string; price: number; kind?: "high" | "low" }>;
  /**
   * Real OHLCV window covering the pattern (enriched by the API for card
   * charts). Enriched paths always attach it — `[]` when no frame was
   * available (with `last_close`/`day_change_pct`/`close_bar_date` null);
   * absent on non-enriched payloads (matrix slim hits). `/hit/{id}` is
   * enriched like a one-item `/results` page.
   */
  candles?: ChartCandle[];
  /** Latest close for the symbol/timeframe (enriched). */
  last_close?: number | null;
  /** Latest bar change % for the symbol/timeframe (enriched). */
  day_change_pct?: number | null;
  /**
   * Session date of the bar `last_close`/`day_change_pct` were computed from.
   * `end_date` is the pattern formation date, not the close's bar date — never
   * use it as a proxy. Absent = the enrichment cannot be dated, so chart
   * candles win. Added by the backend on enriched items (optional for old rows).
   */
  close_bar_date?: string | null;
  /** Consolidation base length in bars/days; null for non-consolidation hits. */
  base_days?: number | null;
  /** Consolidation range as a percentage of price; null for non-consolidation hits. */
  range_pct?: number | null;
  /** Distance to the 52-week high as a percentage (null when unavailable). */
  to_52w_high?: number | null;
  /** Position within the consolidation range, 0..1; null for non-consolidation hits. */
  range_pos?: number | null;
  /**
   * Breakout conviction score (0–100, server-computed from stored columns
   * only: range_pos/confidence/status/direction — not pattern-fit geometry).
   */
  breakout_score?: number | null;
  /**
   * True for provisional WS detections on the still-forming bar (may retract
   * or change when the bar closes); absent/false = closed-bar detection.
   * Stored in `payload_json` by the backend; older payloads omit it.
   */
  provisional?: boolean;
}

/**
 * Slim matrix hit (`GET /api/chart-patterns/matrix`): the whitelist subset of
 * `PatternHitDTO` the backend sends per hit (`_MATRIX_HIT_KEYS` +
 * `_matrix_slim` in `api/chart_patterns.py`). Fields outside this Pick
 * (e.g. `trendlines`, `notes`, `key_points`, enrichment candles/closes, risk
 * levels, `pivots`, `breakout_score`, `base_days`/`range_pct`) are absent on
 * the wire — never read them off a matrix hit. Matrix-row consumers type
 * hits as this slim DTO; the dock re-loads the full hit by id on open.
 */
export type PatternMatrixHitDTO = Pick<
  PatternHitDTO,
  | "id"
  | "symbol"
  | "name"
  | "timeframe"
  | "pattern_id"
  | "pattern_name"
  | "family"
  | "direction"
  | "status"
  | "quality"
  | "confidence"
  | "start_date"
  | "end_date"
  | "start_price"
  | "end_price"
  | "bars_ago"
  | "volume_confirmed"
  | "range_pos"
  | "to_52w_high"
  | "tags"
  | "trigger_upper"
  | "trigger_lower"
  | "pct_to_trigger"
  | "display_status"
>;

/**
 * Client-only filters the server received but did not apply (echoed as
 * `ignored_filters` on `/results` and `/summary`). Applied client-side in
 * `passesResultFilters`; present here only so callers can surface the echo.
 */
export interface IgnoredFilters {
  display_statuses?: string[];
  min_confidence?: number;
}

/** Aggregate counts (`GET /summary`). */
export interface PatternSummary {
  /**
   * Symbols scanned in this universe, or null when the scan-level facts are
   * unknown (e.g. a client-derived summary built before `/summary` answers).
   * Null renders as `—`; it must never be replaced with a real-looking 0.
   */
  scanned: number | null;
  patterns: number;
  in_view: number;
  confirmed: number;
  /** Patterns still forming; null means unknown, exactly like `scanned`. */
  forming: number | null;
  bullish: number;
  bearish: number;
  data_through: string | null;
  /**
   * ISO timestamp of the latest completed scan for the active universe+timeframe
   * (null when none / no combo in the query). Drives the stale-scan auto-refresh.
   */
  last_scan_at?: string | null;
  /** Hit count per `pattern_id` across the whole filtered set (no page limit). */
  pattern_counts?: Record<string, number>;
  /** Hit count per family across the whole filtered set (no page limit). */
  family_counts?: Record<string, number>;
  /** Client-only filters supplied but not applied server-side (see {@link IgnoredFilters}). */
  ignored_filters?: IgnoredFilters;
}

/**
 * Per-timeframe availability for a symbol. Contract §5 only shows `timeframes:[...]`
 * for `SymbolDetail`, so the exact element shape is a documented gap. Chosen shape:
 * `{ timeframe, count }`.
 */
export interface SymbolTimeframeInfo {
  timeframe: string;
  count: number;
}

/** Symbol drill-down (`GET /symbol/{symbol}`). */
export interface SymbolDetail {
  symbol: string;
  name: string | null;
  last_close: number | null;
  day_change_pct: number | null;
  history_bars: number;
  timeframes: SymbolTimeframeInfo[];
  counts: { confirmed: number; forming: number };
  patterns: PatternHitDTO[];
}

/**
 * Where the chart candles came from. `cache+tail` means the cached frame was
 * extended with a live tail; `cache+tail-failed` means the tail fetch failed
 * and the cached frame was served stale.
 */
export type ChartDataSource =
  | "provider"
  | "cache"
  | "cache+tail"
  | "cache+tail-failed"
  | "none";

/** OHLCV candle (`GET /symbol/{symbol}/chart`). */
export interface ChartCandle {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  /** Today's daily bar built from the 1-min tape while the session is open. */
  is_partial?: boolean;
}

/**
 * Overlay drawn on the symbol chart. Contract §5 leaves `overlays` open; chosen
 * shape is a per-pattern trendline bundle.
 */
export interface PatternOverlay {
  pattern_id?: string;
  pattern_name?: string;
  direction?: PatternDirection;
  status?: PatternStatus;
  /** Nullable: stored overlays pass the hit's nullable DB dates through. */
  start_date?: string | null;
  end_date?: string | null;
  id?: number;
  trendlines: Trendline[];
}

/** Symbol chart payload (`GET /symbol/{symbol}/chart`). */
export interface ChartPayload {
  symbol: string;
  timeframe: string;
  candles: ChartCandle[];
  overlays: PatternOverlay[];
  /** Server-computed SMA/BB/VWAP overlay bundle (null/absent on older backends). */
  indicators?: ChartIndicators | null;
  /** Server-computed support/resistance bands (view-only overlay). */
  sr_zones?: SRZone[];
  /**
   * Live pattern hits detected on this timeframe (`detect_patterns=1`).
   * Absent unless detection was requested.
   */
  hits?: PatternHitDTO[];
  /**
   * Echo of the requested `as_of_date` replay cutoff (null/absent = live).
   * Candles are truncated at this timestamp and `hits` filtered to the window.
   */
  as_of?: string | null;
  /**
   * Completed-session frame date (`YYYY-MM-DD`) whose hits the detection ran on.
   * The displayed candles can legitimately be newer — a 1D chart appends
   * today's tape bar for display only, so `hits`/`bars_ago` stay pinned here.
   */
  detection_as_of?: string | null;
  /**
   * Stale-first marker: a cached disk frame served while a background
   * refresh runs. Fresh wire responses omit these (or send `cached:false`).
   */
  cached?: boolean;
  /** True when the returned series lags the expected live bar. */
  stale?: boolean;
  /**
   * Provenance of the returned candles. `cache+tail` means the cached frame
   * was merged with a live tail; `cache+tail-failed` means that merge failed
   * and the stale cache was served instead.
   */
  data_source?: ChartDataSource;
  /** Last bar timestamp covered by the cache before the tail merge. */
  cache_through?: string | null;
  /** Latest bar timestamp in the returned candle series. */
  latest_bar?: string | null;
  /** Bars the tail merge appended to the cached frame. */
  appended?: number;
  /** Bars the tail merge repaired/replaced in the cached frame. */
  updated?: number;
  /** Holiday-aware session state for the chart's market. */
  market_open?: boolean;
  /** Seconds between the latest returned bar and the response time. */
  cache_age_sec?: number | null;
  /** A background cache refresh is still running after this response. */
  refreshing?: boolean;
  /**
   * Machine-readable failure from the chart endpoint (`no_data`,
   * `fetch_timeout`, `upstream_error`). Present with empty `candles`; the UI
   * must show `note` instead of a blank chart.
   */
  error?: string | null;
  /** Human-readable explanation that accompanies `error`. */
  note?: string | null;
  /** Non-fatal data warning, e.g. a failed live-tail merge over cached bars. */
  warning?: string | null;
  /** Data market: India uses Upstox, USA uses the provider registry. */
  market?: ChartMarket;
  /** Provider feed identifier (e.g. `yahoo`, `alpaca-iex`, `upstox`). */
  feed?: string | null;
  /** Honest latency label for the UI (e.g. `~1 min (forming)`). */
  delay_label?: string | null;
  /** US session date (`YYYY-MM-DD`, ET) for the returned candles. */
  session_date?: string | null;
}

/** User-facing result filters (the filter rail). */
export interface PatternFilters {
  family: string[];
  /** Specific pattern ids (verified sub-filters within a family); empty = any. */
  pattern_id: string[];
  direction: string[];
  status: string[];
  /**
   * Card-pill setup state (`armed|breakout|extended|invalid`, empty = any).
   * RESULT-LEVEL, CLIENT-ONLY: applied in `passesResultFilters` against the
   * backend `display_status` field, never sent to `/results`/`/summary`.
   */
  display_statuses?: string[];
  quality: string | null;
  formed_within_bars: number | null;
  volume_confirmed: boolean | null;
  min_rr: number | null;
  symbol: string | null;
  /** Multi-symbol filter (repeat `symbol` params); empty = any. */
  symbols: string[];
  /** Free-text symbol/name search (`q` param); empty = any. */
  q: string;
  /** How many recent patterns per symbol to show (client-side, default 1). */
  history?: number;
  /** Match the selected pattern ids as an ordered sequence (current-only). */
  sequence?: boolean;
  /** Max days between steps (default 20). */
  sequence_gap_days?: number | null;
  /** The last step must be at most this many bars old (null = any). */
  sequence_max_bars?: number | null;
  /** Allowed statuses for the earlier steps (empty = any). */
  sequence_step_status?: string[];
  /** Minimum consolidation base length in bars/days (null = any). */
  min_base_days: number | null;
  /** Maximum consolidation range as % of price (null = any). */
  max_range_pct: number | null;
  /**
   * Maximum distance to the 52-week high as % of price (null = any).
   * Shows patterns whose symbol is within this % of its 52-week high.
   */
  max_52w_gap?: number | null;
  /**
   * Minimum position within the consolidation range as % (0..100, null = any).
   * Shows consolidations whose price sits at/above this % of the base range.
   */
  min_range_pos?: number | null;
  /**
   * Minimum pattern-fit confidence score (0..100, null = any). RESULT-LEVEL,
   * CLIENT-ONLY filter: applied in the store's `applyResultFilters` selector,
   * never sent to `/results`/`/summary` (not part of `baseQuery`).
   */
  min_confidence?: number | null;
  /**
   * Minimum breakout-conviction score (0..100, null = any). Sent to
   * `/results`/`/summary` so the server filters before paging; the store's
   * `passesResultFilters` selector mirrors it for instant client-side UX.
   */
  min_breakout_score?: number | null;
  /**
   * Minimum relative volume (null = any). Scan-time pre-filter: the scan
   * pre-filters the universe via TradingView before fetching candles.
   * Never sent to `/results`/`/summary` (not part of `baseQuery`).
   */
  min_rel_volume?: number | null;
  /**
   * Minimum watched volume in millions of shares (null = any). Scan-time
   * pre-filter like `min_rel_volume`; never sent to `/results`/`/summary`.
   */
  min_volume_m?: number | null;
  /**
   * Minimum 10-day average volume in thousands of shares (K) (null = any).
   * Scan-time pre-filter like `min_rel_volume`; never sent to `/results`/`/summary`.
   * Defaults to 150 (150K shares/day).
   */
  min_avg_volume_10d?: number | null;
  /**
   * Lower bound of the formation window (ISO local datetime, null = any).
   * Filters hits formed at/after this timestamp (`from_date` query param).
   */
  from_date: string | null;
  /**
   * Upper bound of the formation window (ISO local datetime, null = any).
   * Filters hits formed at/before this timestamp (`to_date` query param);
   * also doubles as the as-of replay cutoff for scans/charts.
   */
  to_date: string | null;
  /**
   * Result ordering: `"confidence"` (default), `"newest"`, `"range_pos"`,
   * `"breakout"`, or `"distance"`. `"distance"` is client-only: it sorts by the
   * backend `pct_to_trigger` field in `sortStreamedHits` but is coerced to
   * `"confidence"` before any request, so `sort=distance` is never sent to
   * `/results` or `/results/stream`.
   */
  sort: "confidence" | "newest" | "range_pos" | "breakout" | "distance";
}

/**
 * Full query accepted by `/results` and `/summary`. Filter fields are optional
 * (they map to optional query params); `universe`, `timeframe` and `job_id` are
 * also supplied by the store; `limit`/`offset` paginate results.
 */
export interface PatternsQuery extends Partial<PatternFilters> {
  job_id?: string | null;
  universe?: string | null;
  timeframe?: string | null;
  limit?: number;
  offset?: number;
  /** Card candle window in bars (omitted/null = server default). */
  lookback_bars?: number | null;
}

/** Breakout-watch setup (`GET /api/chart-patterns/watch/setups`). */
export interface WatchSetup {
  id: string;
  label: string;
  description: string;
  /**
   * Default gate for the time-adjusted intraday volume (`vol_adj`).
   * `min_rel_volume` applies to `vol_adj`, not the daily TradingView `rel_volume`.
   */
  default_min_rel_volume: number;
}

export type WatchState = "armed" | "triggered" | "invalidated";

/** One breakout-watch row (`GET /api/chart-patterns/watch`). */
export interface WatchRow {
  symbol: string;
  setup_id: string;
  trigger_level: number;
  invalidate_level: number;
  /** Null on `near_52w` rows (no consolidation base). */
  base_days: number | null;
  /** Null on `near_52w` rows (no consolidation base). */
  range_pct: number | null;
  /** Null when the stored hit's confidence column is null. */
  confidence: number | null;
  status: string;
  /** Null when the stored hit's end_date column is null; absent on `near_52w` rows. */
  end_date?: string | null;
  /** Backend symbol tags (e.g. `F&O`); absent on older payloads. */
  tags?: string[];
  /** IST session date (YYYY-MM-DD) of the bar that set the trigger high. */
  trigger_date?: string | null;
  /** Most recent IST session date the setup level was touched. */
  last_touch_date?: string | null;
  ltp: number | null;
  rel_volume: number | null;
  /**
   * Time-adjusted intraday relative volume = today's cumulative volume /
   * (10-day average daily volume * session_fraction), where session_fraction
   * = elapsed-minutes-since-09:15 / 375 (clamped 0.05–1.0). Null when
   * unavailable. The `triggered` state gates on price + this metric; the
   * `min_rel_volume` request param applies to it. The daily TradingView
   * `rel_volume` is kept as context only.
   */
  vol_adj?: number | null;
  pct_to_trigger: number | null;
  state: WatchState;
  /** True for a fresh cross that was already above the box on the last completed bar. */
  fresh?: boolean;
  /** Latest close (`near_52w` setup only). */
  close?: number | null;
  /** Most recent swing high (`near_52w` setup only). */
  last_high?: number | null;
  /** True when price touched the prior 52W high recently (`near_52w` only). */
  touched?: boolean;
  /** Intraday gap to the 52W high as %; <0 = exceeded (`near_52w` only). */
  high_gap?: number | null;
  /** Close gap to the 52W high as % (`near_52w` only). */
  close_gap?: number | null;
  /** OBV slope (`near_52w` accumulation only). */
  obv_slope?: number | null;
  /** Up/down volume ratio (`near_52w` accumulation only). */
  updown?: number | null;
  /** Volume ratio vs average (`near_52w` accumulation only). */
  vol_ratio?: number | null;
  /** True when recent swing lows are rising (`near_52w` accumulation only). */
  rising_lows?: boolean;
}

/** Breakout-watch payload (`GET /api/chart-patterns/watch`). */
export interface WatchPayload {
  setup: string;
  min_rel_volume: number;
  updated_at: string;
  items: WatchRow[];
}

/** Per-symbol, per-timeframe summary cell (`GET /api/chart-patterns/matrix`). */
export interface PatternMatrixCell {
  direction: PatternDirection | string;
  status: PatternStatus | string;
  count: number;
  confidence: number | null;
  patterns: string[];
  best_id: number | null;
}

/** One compact matrix row: every stored hit for a symbol across timeframes. */
export interface PatternMatrixRow {
  symbol: string;
  name: string | null;
  ltp: number | null;
  day_change_pct: number | null;
  timeframes: Record<string, PatternMatrixCell>;
  hits: PatternMatrixHitDTO[];
  best: PatternMatrixHitDTO | null;
  hit_count: number;
}

/** `GET /api/chart-patterns/index/{id}/members` payload. */
export interface IndexMembersResponse {
  index: string;
  label: string;
  count: number;
  symbols: string[];
  note?: string;
}

/** `GET /api/chart-patterns/matrix` payload. */
export interface PatternMatrixResponse {
  universe: string;
  timeframes: string[];
  rows: PatternMatrixRow[];
  data_through: string | null;
  /**
   * Per-timeframe backend failures (`{tf: "unavailable"}`), present only
   * when a timeframe's store read failed and degraded to no rows — without
   * it an empty section is indistinguishable from "no patterns".
   */
  errors?: Record<string, string>;
}
