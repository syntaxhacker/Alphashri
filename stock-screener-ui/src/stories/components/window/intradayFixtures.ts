import type {
  PatternHitDTO,
  PatternMatrixResponse,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import type { MarketRow } from "@/types/marketScreener";
import type { PatternMatrixSectionState } from "@/pages/patterns/patternMatrix";
import {
  buildIntradayMatrixData,
  type IntradayMatrixData,
  type IntradayTf,
} from "@/components/window/panels/intradayMatrix";

/**
 * Frozen intraday-desk matrix fixtures for stories (Lane F).
 *
 * One merged 5m+15m pool feeds the Setup Board, Patterns and Sector
 * Tailwind stories, so the three panels stage the same market:
 * - `LEAD` — both TFs; its 5m consolidation best hit passes 6/6 board
 *   criteria (fresh, score 82, bullish, day +2.3%, volume, both TFs).
 * - `PULL5` — 5m only, passes 5/6 (no `multiTf`).
 * - `MID15` — 15m only, passes 3/6 (below the ≥4 board gate, still a
 *   pattern hit and a tailwind constituent).
 * - `WEAK` — 15m only, bearish/stale, passes 0/6.
 * Matrix `day_change_pct` deliberately differs from the snapshot join's
 * `change` for LEAD (+2.3% vs +9%) so stories show the matrix-first
 * resolution the panels document.
 */

export function storyHit(over: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "LEAD",
    name: "Lead Ltd",
    timeframe: "5m",
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "forming",
    quality: "strong",
    confidence: 82,
    start_date: "2026-12-12T09:30:00+05:30",
    end_date: "2026-12-12T10:00:00+05:30",
    start_price: 98,
    end_price: 102,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...over,
  };
}

export function storyMatrixRow(
  symbol: string,
  tf: IntradayTf,
  hitOver: Partial<PatternHitDTO> = {},
  rowOver: Partial<PatternMatrixRow> = {},
): PatternMatrixRow {
  const hit = storyHit({ id: tf === "5m" ? 11 : 12, symbol, timeframe: tf, ...hitOver });
  return {
    symbol,
    name: `${symbol} Ltd`,
    ltp: 100,
    day_change_pct: 2.3,
    timeframes: {
      [tf]: {
        direction: hit.direction,
        status: hit.status,
        count: 1,
        confidence: hit.confidence,
        patterns: [hit.pattern_id],
        best_id: hit.id,
      },
    },
    hits: [hit],
    best: hit,
    hit_count: 1,
    ...rowOver,
  };
}

export function storySection(
  tf: IntradayTf,
  rows: PatternMatrixRow[],
  over: Partial<PatternMatrixSectionState> = {},
): PatternMatrixSectionState {
  const data: PatternMatrixResponse = {
    universe: "nifty500",
    timeframes: [tf],
    rows,
    data_through: "2026-12-12T10:00:00+05:30",
  };
  return { timeframe: tf, loading: false, error: null, data, ...over };
}

/** Full snapshot-row shape (mirrors the swing story row) — only the join fields vary. */
export function storySnapshotRow(symbol: string, over: Partial<MarketRow>): MarketRow {
  return {
    symbol,
    name: `${symbol} Snapshot Ltd`,
    sector: "Energy",
    exchange: "NSE",
    close: 100,
    change: 2,
    relativeVolume: 2,
    marketCapCr: 100_000,
    capTier: "large",
    rsi: 60,
    adx: 25,
    sma20: 110,
    sma50: 100,
    sma200: 90,
    perfW: 3,
    perf1m: 9,
    high52w: 122,
    low52w: 60,
    pos52w: 90,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
    psRatio: null,
    fcfYield: null,
    revenue: null,
    netIncome: null,
    debtToEquity: null,
    currentRatio: null,
    grossMargin: null,
    operatingMargin: null,
    revYoy: null,
    epsYoy: null,
    volume: null,
    avgVolume: null,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: -2,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    aboveSma20: true,
    aboveSma50: true,
    aboveSma200: true,
    smaCount: 3,
    ...over,
  };
}

export const STORY_SNAPSHOT_ROWS: MarketRow[] = [
  storySnapshotRow("LEAD", { name: "Lead Snapshot Name", change: 9 }),
  storySnapshotRow("PULL5", { sector: "Banking", change: -4 }),
  storySnapshotRow("MID15", { sector: "Energy" }),
  storySnapshotRow("WEAK", { sector: "Energy" }),
];

export const STORY_ROWS_5M: PatternMatrixRow[] = [
  storyMatrixRow(
    "LEAD",
    "5m",
    {
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      confidence: 82,
      bars_ago: 2,
      volume_confirmed: true,
      base_days: 30,
      range_pos: 0.62,
    },
    { name: "Lead Industries", day_change_pct: 2.3 },
  ),
  storyMatrixRow(
    "PULL5",
    "5m",
    { confidence: 72, bars_ago: 4, volume_confirmed: true },
    { name: "Pullback Ltd", day_change_pct: 1.1, ltp: 240 },
  ),
];

export const STORY_ROWS_15M: PatternMatrixRow[] = [
  storyMatrixRow(
    "LEAD",
    "15m",
    { confidence: 75, bars_ago: 3, volume_confirmed: false },
    { name: "Lead Industries", day_change_pct: 2.3 },
  ),
  storyMatrixRow(
    "MID15",
    "15m",
    {
      pattern_id: "ascending_triangle",
      pattern_name: "Ascending Triangle",
      confidence: 68,
      bars_ago: 3,
      volume_confirmed: false,
    },
    { day_change_pct: 3.0 },
  ),
  storyMatrixRow(
    "WEAK",
    "15m",
    {
      pattern_id: "double_top",
      pattern_name: "Double Top",
      confidence: 55,
      bars_ago: 12,
      direction: "bearish",
      volume_confirmed: false,
    },
    { day_change_pct: -1.2 },
  ),
];

/** Ready pool: LEAD (both TFs), PULL5 (5m), MID15 + WEAK (15m). */
export const STORY_MATRIX_DATA: IntradayMatrixData = buildIntradayMatrixData({
  universe: "nifty500",
  sections: [storySection("5m", STORY_ROWS_5M), storySection("15m", STORY_ROWS_15M)],
  snapshotRows: STORY_SNAPSHOT_ROWS,
});

/** Both TF sections settled with no stored hits (the scan-needed empty state). */
export const STORY_EMPTY_MATRIX_DATA: IntradayMatrixData = buildIntradayMatrixData({
  universe: "nifty500",
  sections: [storySection("5m", []), storySection("15m", [])],
  snapshotRows: STORY_SNAPSHOT_ROWS,
});

/** 5m settled, 15m failed — the surviving TF still pools (spec §3.4). */
export const STORY_PARTIAL_MATRIX_DATA: IntradayMatrixData = buildIntradayMatrixData({
  universe: "nifty500",
  sections: [
    storySection("5m", STORY_ROWS_5M),
    storySection("15m", [], { data: null, error: "15m matrix request failed" }),
  ],
  snapshotRows: STORY_SNAPSHOT_ROWS,
});
