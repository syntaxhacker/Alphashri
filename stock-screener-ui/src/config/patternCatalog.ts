/**
 * Chart Patterns catalog — the single source of truth for the pattern list.
 *
 * The filter rail renders per-pattern sub-filters from this file, and the
 * quality/status help tooltips read their copy from here. Keep it in sync with
 * the backend detector registry (`chart_patterns/`).
 */

import type { PatternFilters } from "../types/chartPatterns";

/** One selectable pattern in the catalog. */
export interface PatternCatalogEntry {
  /** Backend `pattern_id` used as the filter/query value. */
  id: string;
  /** Human display name. */
  name: string;
  /** Owning family id (`reversal` | `continuation` | `curve_cup` | `candlestick` | `harmonic`). */
  family: string;
}

/** An ordered family group holding its patterns. */
export interface PatternFamilyGroup {
  id: string;
  label: string;
  patterns: PatternCatalogEntry[];
}

/** Ordered families with the full pattern catalog. */
export const PATTERN_FAMILIES: PatternFamilyGroup[] = [
  {
    id: "reversal",
    label: "Reversal",
    patterns: [
      { id: "falling_wedge", name: "Falling Wedge", family: "reversal" },
      { id: "rising_wedge", name: "Rising Wedge", family: "reversal" },
      { id: "diamond_bottom", name: "Diamond Bottom", family: "reversal" },
      { id: "triple_bottom", name: "Triple Bottom", family: "reversal" },
      { id: "double_bottom", name: "Double Bottom", family: "reversal" },
      { id: "w_pattern", name: "W Pattern", family: "reversal" },
      { id: "inverse_w", name: "Inverse W", family: "reversal" },
      { id: "head_shoulders", name: "Head & Shoulders", family: "reversal" },
      { id: "inverse_head_shoulders", name: "Inverse H&S", family: "reversal" },
      { id: "rounding_bottom", name: "Rounding Bottom", family: "reversal" },
      { id: "triple_top", name: "Triple Top", family: "reversal" },
      { id: "diamond_top", name: "Diamond Top", family: "reversal" },
      { id: "v_bottom", name: "V Bottom", family: "reversal" },
      { id: "v_top", name: "V Top", family: "reversal" },
      { id: "one_two_three_reversal", name: "1-2-3 Reversal", family: "reversal" },
      { id: "broadening_formation", name: "Broadening Formation", family: "reversal" },
      { id: "island_reversal", name: "Island Reversal", family: "reversal" },
      { id: "exhaustion_gap", name: "Exhaustion Gap", family: "reversal" },
    ],
  },
  {
    id: "continuation",
    label: "Continuation",
    patterns: [
      { id: "ascending_channel", name: "Ascending Channel", family: "continuation" },
      { id: "descending_channel", name: "Descending Channel", family: "continuation" },
      { id: "bull_flag", name: "Bull Flag", family: "continuation" },
      { id: "bear_flag", name: "Bear Flag", family: "continuation" },
      { id: "pennant", name: "Pennant", family: "continuation" },
      { id: "rectangle", name: "Rectangle", family: "continuation" },
      { id: "ascending_triangle", name: "Ascending Triangle", family: "continuation" },
      { id: "descending_triangle", name: "Descending Triangle", family: "continuation" },
      { id: "consolidation", name: "Consolidation", family: "continuation" },
      { id: "symmetric_triangle", name: "Symmetric Triangle", family: "continuation" },
      { id: "breakaway_gap", name: "Breakaway Gap", family: "continuation" },
    ],
  },
  {
    id: "curve_cup",
    label: "Curve & Cup",
    patterns: [
      { id: "curve_bearish", name: "Curve Pattern (Bearish)", family: "curve_cup" },
      { id: "cup_handle", name: "Cup & Handle", family: "curve_cup" },
      { id: "inverse_cup_handle", name: "Inverse Cup & Handle", family: "curve_cup" },
    ],
  },
  {
    id: "candlestick",
    label: "Candlestick",
    patterns: [
      { id: "hammer", name: "Hammer", family: "candlestick" },
      { id: "shooting_star", name: "Shooting Star", family: "candlestick" },
      { id: "bullish_engulfing", name: "Bullish Engulfing", family: "candlestick" },
      { id: "bearish_engulfing", name: "Bearish Engulfing", family: "candlestick" },
      { id: "morning_star", name: "Morning Star", family: "candlestick" },
      { id: "evening_star", name: "Evening Star", family: "candlestick" },
      { id: "bullish_harami", name: "Bullish Harami", family: "candlestick" },
      { id: "bearish_harami", name: "Bearish Harami", family: "candlestick" },
      { id: "piercing_line", name: "Piercing Line", family: "candlestick" },
      { id: "dark_cloud_cover", name: "Dark Cloud Cover", family: "candlestick" },
      { id: "three_white_soldiers", name: "Three White Soldiers", family: "candlestick" },
      { id: "black_crows", name: "Three Black Crows", family: "candlestick" },
    ],
  },
  {
    id: "harmonic",
    label: "Harmonic",
    patterns: [
      { id: "abcd", name: "ABCD", family: "harmonic" },
      { id: "gartley", name: "Gartley", family: "harmonic" },
      { id: "bat", name: "Bat", family: "harmonic" },
      { id: "butterfly", name: "Butterfly", family: "harmonic" },
      { id: "crab", name: "Crab", family: "harmonic" },
    ],
  },
];

/** Flat, family-ordered list of every pattern. */
export const PATTERN_CATALOG: PatternCatalogEntry[] = PATTERN_FAMILIES.flatMap(
  (family) => family.patterns,
);

/** `pattern_id` → display name. */
export const PATTERN_LABELS: Record<string, string> = Object.fromEntries(
  PATTERN_CATALOG.map((pattern) => [pattern.id, pattern.name]),
);

/** Shape-quality tiers, best → weakest. */
export const QUALITY_INFO: Record<
  "textbook" | "strong" | "fair" | "marginal",
  { label: string; description: string }
> = {
  textbook: {
    label: "Textbook",
    description: "Strongest: most pivot touches, near-perfect fit and volume confirmation",
  },
  strong: {
    label: "Strong",
    description: "Clean geometry with several touches",
  },
  fair: {
    label: "Fair",
    description: "Valid shape, fewer touches",
  },
  marginal: {
    label: "Marginal",
    description: "Weak/ambiguous shape — treat with caution",
  },
};

/** Badge/display tone for a detection status (the canonical status registry). */
export type PatternStatusTone = "success" | "info" | "error" | "warning";

/** Detection status values and what they mean. */
export const STATUS_INFO: Record<
  "confirmed" | "forming" | "failed" | "marginal",
  { label: string; description: string; tone: PatternStatusTone }
> = {
  confirmed: {
    label: "Confirmed",
    description: "Price closed beyond the pattern boundary",
    tone: "success",
  },
  forming: {
    label: "Forming",
    description: "Price still inside / approaching the boundary",
    tone: "info",
  },
  failed: {
    label: "Failed",
    description: "Crossed the boundary then closed back — pattern invalidated",
    tone: "error",
  },
  marginal: {
    label: "Marginal",
    description: "Low-confidence detection",
    tone: "warning",
  },
};

/** A named, reusable combination of result filters. */
export interface PatternPreset {
  id: string;
  name: string;
  description?: string;
  filters: Partial<PatternFilters>;
}

/**
 * Ready-made filter presets shown in the rail. Applying one merges its
 * `filters` onto `DEFAULT_PATTERN_FILTERS`, so unspecified fields reset.
 */

/** ISO date (`YYYY-MM-DD`) N days ago in local time. */
function isoDateDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export const BUILTIN_PRESETS: PatternPreset[] = [
  {
    id: "fresh_reversals",
    name: "Fresh reversals",
    description: "Reversal patterns formed in the last 3 bars, newest first",
    filters: { family: ["reversal"], formed_within_bars: 3, sort: "newest" },
  },
  {
    id: "long_bases",
    name: "Long bases",
    description: "Consolidations at least 90 days long with a tight range",
    filters: { pattern_id: ["consolidation"], min_base_days: 90, max_range_pct: 20 },
  },
  {
    id: "channels",
    name: "Channels",
    description: "Ascending or descending channels",
    filters: { pattern_id: ["ascending_channel", "descending_channel"] },
  },
  {
    id: "bullish_setups",
    name: "Bullish",
    description: "Bullish-direction patterns",
    filters: { direction: ["bullish"] },
  },
  {
    id: "bearish_setups",
    name: "Bearish",
    description: "Bearish-direction patterns",
    filters: { direction: ["bearish"] },
  },
  {
    id: "latest_formed",
    name: "Latest formed",
    description: "Newest formations first (formed in the last 3 bars)",
    filters: { formed_within_bars: 3, sort: "newest" },
  },
  {
    id: "near_52w_high",
    name: "Near 52W high",
    description: "Patterns within 3% of the 52-week high",
    filters: { max_52w_gap: 3, sort: "newest" },
  },
  {
    id: "near_breakout",
    name: "Near breakout",
    description: "Long bases whose price is near the top of the range",
    filters: {
      pattern_id: ["consolidation"],
      min_base_days: 60,
      min_range_pos: 80,
      sort: "range_pos",
    },
  },
  {
    id: "high_conviction",
    name: "High conviction",
    description: "Score ≥ 70 and breakout conviction ≥ 60, breakout first",
    filters: { min_confidence: 70, min_breakout_score: 60, sort: "breakout" },
  },
  {
    id: "high_rel_vol",
    name: "High rel-vol",
    description: "Only scan symbols with strong relative volume",
    filters: { min_rel_volume: 1.5, min_volume_m: 5, min_avg_volume_10d: 150 },
  },
  {
    id: "last_30d",
    name: "Last 30 days",
    description: "Patterns formed in the last 30 days",
    filters: { from_date: isoDateDaysAgo(30), to_date: null },
  },
];
