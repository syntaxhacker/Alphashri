import type {
  ChartCandle,
  ChartIndicators,
  JobDTO,
  PatternFilters,
  PatternHitDTO,
  PatternMatrixRow,
  PatternSummary,
  SRZone,
  TFSpec,
  Universe,
} from "@/types/chartPatterns";
import type { TVRect } from "@/components/patterns/patternTVData";
import type { ChartIndicatorId } from "@/config/chartIndicators";
import * as palette from "@/ui/palette";

/**
 * Frozen pattern-story fixtures. Shapes mirror the component tests
 * (patternTestFixtures.ts / PatternCard.test.tsx) without importing the
 * test-only module, so Storybook never pulls vitest into the bundle.
 */

const dayIso = (index: number) => {
  const date = new Date(Date.UTC(2026, 0, 5 + index));
  return date.toISOString().slice(0, 10);
};

/** Deterministic daily bars: a gentle uptrend with a mid-window dip. */
export function makeCandles(count = 80, start = 100): ChartCandle[] {
  return Array.from({ length: count }, (_, i) => {
    const drift = i * 0.22;
    const wave = Math.sin(i / 6) * 2.4;
    const dip = i >= 38 && i <= 52 ? -3.5 : 0;
    const open = start + drift + wave + dip;
    const close = open + (i % 5 === 3 ? -1.2 : 1.6);
    const high = Math.max(open, close) + 1.1;
    const low = Math.min(open, close) - 1.1;
    return { t: dayIso(i), o: +open.toFixed(2), h: +high.toFixed(2), l: +low.toFixed(2), c: +close.toFixed(2), v: 900 + ((i * 37) % 700) };
  });
}

export const STORY_CANDLES: ChartCandle[] = makeCandles(80, 100);
const FIRST = STORY_CANDLES[0]!.t;
const LAST = STORY_CANDLES[STORY_CANDLES.length - 1]!.t;

export function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "IRCON",
    name: "IRCON International Ltd.",
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 78.4,
    start_date: STORY_CANDLES[4]!.t,
    end_date: LAST,
    start_price: 104,
    end_price: 116.4,
    breakout_level: 117,
    target: 130,
    stop: 102.5,
    rr: 1.7,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [
      [
        { t: FIRST, price: 106 },
        { t: LAST, price: 118 },
      ],
      [
        { t: FIRST, price: 99 },
        { t: LAST, price: 103 },
      ],
    ],
    notes: "Breakout above the wedge high on volume",
    pivots: [
      { t: STORY_CANDLES[6]!.t, price: 105.4, kind: "high" },
      { t: STORY_CANDLES[18]!.t, price: 101.2, kind: "low" },
      { t: STORY_CANDLES[31]!.t, price: 104.8, kind: "high" },
      { t: STORY_CANDLES[45]!.t, price: 103.1, kind: "low" },
    ],
    last_close: 116.4,
    day_change_pct: 1.42,
    to_52w_high: 9.2,
    range_pos: 68,
    breakout_score: 73.4,
    candles: STORY_CANDLES.slice(-40),
    ...overrides,
  };
}

export const HIT_IRCON = makeHit();

export const HIT_TCS_CONSOLIDATION = makeHit({
  id: 2,
  symbol: "TCS",
  name: "Tata Consultancy Services Ltd.",
  pattern_id: "consolidation",
  pattern_name: "Consolidation",
  family: "continuation",
  direction: "neutral",
  status: "forming",
  quality: "fair",
  confidence: 64.1,
  breakout_level: 130,
  target: 150,
  stop: 110,
  rr: 1.5,
  bars_ago: 5,
  base_days: 120,
  range_pct: 13,
  range_pos: 42,
  last_close: 121.5,
  day_change_pct: -0.38,
  to_52w_high: 14.6,
  breakout_score: 41.6,
  trendlines: [
    [
      { t: FIRST, price: 130 },
      { t: LAST, price: 130 },
    ],
    [
      { t: FIRST, price: 100 },
      { t: LAST, price: 100 },
    ],
  ],
});

/** Head-and-shoulders hit carrying the five key pivots KeyPointLegend labels. */
export const HIT_HEAD_SHOULDERS = makeHit({
  id: 3,
  symbol: "INFY",
  name: "Infosys Ltd.",
  pattern_id: "head_shoulders",
  pattern_name: "Head and Shoulders",
  direction: "bearish",
  status: "forming",
  quality: "textbook",
  confidence: 82.5,
  bars_ago: 1,
  day_change_pct: -1.05,
  range_pos: 31,
  pivots: [
    { t: STORY_CANDLES[10]!.t, price: 110, kind: "high" },
    { t: STORY_CANDLES[24]!.t, price: 100, kind: "low" },
    { t: STORY_CANDLES[40]!.t, price: 118, kind: "high" },
    { t: STORY_CANDLES[55]!.t, price: 101, kind: "low" },
    { t: STORY_CANDLES[70]!.t, price: 109, kind: "high" },
  ],
  // Mirrors the pivots above with the backend H&S labels/tones KeyPointLegend
  // consumes (LS/H/RS bear highs, N1/N2 neutral neckline lows).
  key_points: [
    { t: STORY_CANDLES[10]!.t, price: 110, label: "LS", tone: "bear", kind: "high" },
    { t: STORY_CANDLES[24]!.t, price: 100, label: "N1", tone: "neutral", kind: "low" },
    { t: STORY_CANDLES[40]!.t, price: 118, label: "H", tone: "bear", kind: "high" },
    { t: STORY_CANDLES[55]!.t, price: 101, label: "N2", tone: "neutral", kind: "low" },
    { t: STORY_CANDLES[70]!.t, price: 109, label: "RS", tone: "bear", kind: "high" },
  ],
});

export const HIT_NIFTY_INDEX = makeHit({
  id: 4,
  symbol: "NIFTY",
  name: "Nifty 50",
  pattern_id: "bull_flag",
  pattern_name: "Bull Flag",
  family: "continuation",
  status: "confirmed",
  quality: "textbook",
  confidence: 88.2,
  start_price: 23412,
  end_price: 23544.7,
  breakout_level: 23550,
  target: 23800,
  stop: 23380,
  last_close: 23544.7,
  day_change_pct: 0.56,
});

/** IRCON variant with no embedded candles, for the card "No chart" flag. */
export const HIT_NO_CHART = makeHit({ id: 5, candles: undefined });

export const STORY_HITS: PatternHitDTO[] = [
  HIT_IRCON,
  HIT_TCS_CONSOLIDATION,
  HIT_HEAD_SHOULDERS,
  HIT_NIFTY_INDEX,
];

export const STORY_TIMEFRAMES: TFSpec[] = [
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "1h", label: "1h", minutes: 60, native: true, source_tf: null, max_lookback_days: 180, min_bars: 60 },
  { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
];

export function makeFilters(overrides: Partial<PatternFilters> = {}): PatternFilters {
  return {
    family: [],
    pattern_id: [],
    direction: [],
    status: [],
    quality: null,
    formed_within_bars: null,
    volume_confirmed: null,
    min_rr: null,
    symbol: null,
    symbols: [],
    q: "",
    min_base_days: null,
    max_range_pct: null,
    from_date: null,
    to_date: null,
    sort: "confidence",
    ...overrides,
  };
}

export const STORY_UNIVERSES: Universe[] = [
  { id: "nifty50", label: "Nifty 50", count: 50 },
  { id: "nifty500", label: "Nifty 500", count: 500 },
  { id: "all_equity", label: "All NSE Equity", count: 1974 },
];

export function makeJob(overrides: Partial<JobDTO> = {}): JobDTO {
  return {
    job_id: "cpj_story_1",
    universe: "nifty500",
    timeframe: "1D",
    status: "running",
    total: 500,
    done: 210,
    failed: 3,
    skipped: 40,
    queue_position: null,
    started_at: "2026-09-30T09:15:00+05:30",
    finished_at: null,
    data_through: null,
    error: null,
    ...overrides,
  };
}

export const RUNNING_JOB = makeJob();
export const REUSED_JOB = makeJob({
  status: "completed",
  done: 500,
  failed: 0,
  skipped: 12,
  finished_at: "2026-09-30T15:32:00+05:30",
  data_through: "2026-09-30",
  reused: true,
  reused_age_sec: 720,
});
export const MIXED_CACHE_JOB = makeJob({
  status: "completed",
  done: 500,
  failed: 0,
  finished_at: "2026-09-30T15:32:00+05:30",
  data_through: "2026-09-30",
  provenance: {
    scan_reused: false,
    candles_cached: 360,
    candles_fetched: 140,
    prefilter_dropped: 84,
    detector_version: 7,
    data_through: "2026-09-30",
  },
});

export const STORY_SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 312,
  in_view: 48,
  confirmed: 19,
  forming: 0,
  bullish: 29,
  bearish: 14,
  data_through: "2026-09-30",
};

export const STORY_INDICATORS: ChartIndicators = {
  aligned: "candles",
  timeframe: "1D",
  session: LAST,
  partial_last: false,
  series: [
    { id: "sma20", values: STORY_CANDLES.map((c) => +(c.c * 0.99).toFixed(2)) },
    { id: "sma50", values: STORY_CANDLES.map((c) => +(c.c * 0.97).toFixed(2)) },
    { id: "bbUpper", values: STORY_CANDLES.map((c) => +(c.c * 1.04).toFixed(2)) },
    { id: "bbMiddle", values: STORY_CANDLES.map((c) => +c.c.toFixed(2)) },
    { id: "bbLower", values: STORY_CANDLES.map((c) => +(c.c * 0.96).toFixed(2)) },
  ],
  crosses: [{ t: STORY_CANDLES[40]!.t, kind: "golden" }],
};

export const STORY_SR_ZONES: SRZone[] = [
  { kind: "support", top: 104, bottom: 101, start_date: FIRST, end_date: LAST, touches: 3, score: 0.8 },
  { kind: "resistance", top: 118, bottom: 116, start_date: FIRST, end_date: LAST, touches: 2, score: 0.7 },
];

export const STORY_TV_ZONES: TVRect[] = [
  { kind: "support", top: 104, bottom: 101, start: 0, end: 79, touches: 3, score: 0.8, color: palette.POSITIVE, legendName: "Support", bars_since_touch: 2 },
  { kind: "resistance", top: 118, bottom: 116, start: 0, end: 79, touches: 2, score: 0.7, color: palette.NEGATIVE, legendName: "Resistance", bars_since_touch: 9 },
];

const matrixHit5m = makeHit({ id: 11, symbol: "AAA", timeframe: "5m", confidence: 82.5, breakout_score: 73.4, range_pos: 88 });
const matrixHit1d = makeHit({
  id: 12,
  symbol: "AAA",
  timeframe: "1D",
  pattern_id: "head_shoulders",
  pattern_name: "Head and Shoulders",
  direction: "bearish",
  status: "forming",
  confidence: 55,
  breakout_score: null,
});
const matrixHit1w = makeHit({
  id: 21,
  symbol: "BBB",
  timeframe: "1W",
  pattern_id: "ascending_triangle",
  pattern_name: "Ascending Triangle",
  status: "confirmed",
  confidence: 66.4,
  breakout_score: 41.6,
  range_pos: 61.7,
  last_close: null,
  day_change_pct: null,
});

export const STORY_MATRIX_ROWS: PatternMatrixRow[] = [
  {
    symbol: "AAA",
    name: "Alpha Industries Ltd.",
    ltp: 1234.5,
    day_change_pct: 2.5,
    timeframes: {
      "5m": { direction: "bullish", status: "confirmed", count: 1, confidence: 82.5, patterns: ["Double Bottom"], best_id: 11 },
      "1D": { direction: "bearish", status: "forming", count: 1, confidence: 55, patterns: ["Head and Shoulders"], best_id: 12 },
    },
    hits: [matrixHit1d, matrixHit5m],
    best: matrixHit5m,
    hit_count: 2,
  },
  {
    symbol: "BBB",
    name: null,
    ltp: null,
    day_change_pct: null,
    timeframes: {
      "1W": { direction: "bullish", status: "confirmed", count: 1, confidence: 66.4, patterns: ["Ascending Triangle"], best_id: 21 },
    },
    hits: [matrixHit1w],
    best: matrixHit1w,
    hit_count: 1,
  },
];

export const STORY_MATRIX_TIMEFRAMES = ["1D", "5m", "1W"];

/**
 * Post-removal drawable set mirroring ChartIndicatorsMenu.test.tsx's
 * DRAWN_SMA20. `ChartIndicatorId` has no pdh/pdl member, so this set cannot
 * name the removed session levels.
 */
export const STORY_DRAWN_INDICATORS_SMA20: ReadonlySet<ChartIndicatorId> =
  new Set<ChartIndicatorId>(["sma20"]);

/**
 * Latest-only chart fixture: array order is deliberately not selection order.
 * selectLastN(hits, 1, true) sorts by end_date desc (confidence tie-break), so
 * id101 (middle element, latest end_date) wins over the higher-confidence
 * id100/id103 and the same-end_date lower-confidence id102. The losing hits
 * carry trendline bands far outside the candle range (122-132, 134-142,
 * 84-92) so any wrong selection is visible as an extra dashed pattern.
 */
export const HIT_LATEST_ONLY = makeHit({
  id: 101,
  confidence: 62,
  start_date: STORY_CANDLES[40]!.t,
  end_date: STORY_CANDLES[70]!.t,
  trendlines: [
    [
      { t: STORY_CANDLES[40]!.t, price: 108 },
      { t: STORY_CANDLES[70]!.t, price: 114 },
    ],
    [
      { t: STORY_CANDLES[40]!.t, price: 101 },
      { t: STORY_CANDLES[70]!.t, price: 106 },
    ],
  ],
  notes: "Latest by end_date (middle array element) — the only hit drawn",
});

export const STORY_LATEST_ONLY_HITS: PatternHitDTO[] = [
  makeHit({
    id: 100,
    confidence: 91,
    start_date: STORY_CANDLES[20]!.t,
    end_date: STORY_CANDLES[52]!.t,
    trendlines: [
      [
        { t: STORY_CANDLES[20]!.t, price: 132 },
        { t: STORY_CANDLES[52]!.t, price: 128 },
      ],
      [
        { t: STORY_CANDLES[20]!.t, price: 126 },
        { t: STORY_CANDLES[52]!.t, price: 122 },
      ],
    ],
    notes: "Older end_date, higher confidence — must not be drawn",
  }),
  HIT_LATEST_ONLY,
  makeHit({
    id: 102,
    confidence: 41,
    start_date: STORY_CANDLES[30]!.t,
    end_date: STORY_CANDLES[70]!.t,
    trendlines: [
      [
        { t: STORY_CANDLES[30]!.t, price: 142 },
        { t: STORY_CANDLES[70]!.t, price: 140 },
      ],
      [
        { t: STORY_CANDLES[30]!.t, price: 136 },
        { t: STORY_CANDLES[70]!.t, price: 134 },
      ],
    ],
    notes: "Same end_date as id101, lower confidence (tie loser) — must not be drawn",
  }),
  makeHit({
    id: 103,
    confidence: 99,
    start_date: STORY_CANDLES[25]!.t,
    end_date: STORY_CANDLES[58]!.t,
    trendlines: [
      [
        { t: STORY_CANDLES[25]!.t, price: 92 },
        { t: STORY_CANDLES[58]!.t, price: 90 },
      ],
      [
        { t: STORY_CANDLES[25]!.t, price: 86 },
        { t: STORY_CANDLES[58]!.t, price: 84 },
      ],
    ],
    notes: "Last array element, highest confidence, older end_date — must not be drawn",
  }),
];
