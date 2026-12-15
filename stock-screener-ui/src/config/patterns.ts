export const LOOKBACK_OPTIONS: number[] = [60, 120, 250, 500, 1000];
/** Backend scan bounds (`chart_patterns/config.py: LOOKBACK_MIN/MAX`). */
export const LOOKBACK_MIN_BARS = 60;
export const LOOKBACK_MAX_BARS = 5000;
/** Fetch-window ceiling (days) the backend derives per-TF caps from. */
export const LOOKBACK_WINDOW_DAYS = 3650;
export const MINI_CHART_HEIGHT = 88;

/** Legend name for the swing-pivot marker toggle (single on/off entry). */
export const PIVOT_LEGEND_NAME = "Pivots";

/** Legend name for the pattern key-point circles (shoulders/head/neckline…). */
export const KEY_POINTS_LEGEND_NAME = "Key points";

import { PATTERN_LINE_COLORS } from "@/ui/palette";
import type { TFSpec } from "@/types/chartPatterns";

/** Sentinel for the matrix-only "All timeframes" selection. */
export const ALL_TIMEFRAMES_VALUE = "all";

/**
 * Full timeframe ladder fallback. The server (`GET /timeframes`) is the source
 * of truth; this is only used before the catalog resolves so selectors are
 * never empty. Mirrors CONTRACT §1.
 */
export const FALLBACK_TIMEFRAMES: TFSpec[] = [
  { id: "1m", label: "1m", minutes: 1, native: true, source_tf: null, max_lookback_days: 30, min_bars: 60 },
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "10m", label: "10m", minutes: 10, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "30m", label: "30m", minutes: 30, native: true, source_tf: null, max_lookback_days: 180, min_bars: 60 },
  { id: "1h", label: "1h", minutes: 60, native: true, source_tf: null, max_lookback_days: 365, min_bars: 60 },
  { id: "3h", label: "3h", minutes: 180, native: false, source_tf: "1h", max_lookback_days: 365, min_bars: 60 },
  { id: "4h", label: "4h", minutes: 240, native: false, source_tf: "1h", max_lookback_days: 365, min_bars: 60 },
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "1W", label: "1W", minutes: 10080, native: true, source_tf: null, max_lookback_days: 1825, min_bars: 52 },
  { id: "1M", label: "1M", minutes: 43200, native: true, source_tf: null, max_lookback_days: 3650, min_bars: 24 },
];

/** Builtin minutes by id: fallback ladder plus resampled-only 3m/2h (backend registry). */
const BUILTIN_TF_MINUTES: Record<string, number> = {
  ...Object.fromEntries(FALLBACK_TIMEFRAMES.map((tf) => [tf.id, tf.minutes])),
  "3m": 3,
  "2h": 120,
};

/** Bar length in minutes for a TF id/spec; catalog wins, then the builtin map. */
export function lookbackMinutesForTimeframe(
  timeframe: string | TFSpec | null | undefined,
  catalog?: TFSpec[],
): number | null {
  if (timeframe == null) return null;
  if (typeof timeframe !== "string") {
    return Number.isFinite(timeframe.minutes) && timeframe.minutes > 0 ? timeframe.minutes : null;
  }
  const fromCatalog = catalog?.find((tf) => tf.id === timeframe)?.minutes;
  if (typeof fromCatalog === "number" && Number.isFinite(fromCatalog) && fromCatalog > 0) {
    return fromCatalog;
  }
  return BUILTIN_TF_MINUTES[timeframe] ?? null;
}

/**
 * Per-TF lookback ceiling mirroring backend `_achievable_bars` +
 * `_lookback_max_for_timeframe` (`api/chart_patterns.py`): bars achievable in
 * the 3650d window (monthly 1/30/day, weekly 1/7, daily 5/7, intraday
 * 375/minutes), clamped to [60, 5000]. Unknown TFs fall back to the global
 * cap (backend `_timeframe_minutes` unknown → 5m → 5000).
 */
export function lookbackCapForMinutes(minutes: number | null | undefined): number {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return LOOKBACK_MAX_BARS;
  const perDay =
    minutes >= 43200 ? 1 / 30 : minutes >= 10080 ? 1 / 7 : minutes >= 1440 ? 5 / 7 : 375 / minutes;
  const cap = Math.floor(LOOKBACK_WINDOW_DAYS * perDay);
  return Math.min(LOOKBACK_MAX_BARS, Math.max(LOOKBACK_MIN_BARS, cap));
}

export function lookbackCapForTimeframe(
  timeframe: string | TFSpec | null | undefined,
  catalog?: TFSpec[],
): number {
  return lookbackCapForMinutes(lookbackMinutesForTimeframe(timeframe, catalog));
}

/** Ladder options the backend accepts for the timeframe (≤ per-TF cap). */
export function lookbackOptionsForTimeframe(
  timeframe: string | TFSpec | null | undefined,
  catalog?: TFSpec[],
): number[] {
  const cap = lookbackCapForTimeframe(timeframe, catalog);
  return LOOKBACK_OPTIONS.filter((n) => n <= cap);
}

/** Largest ladder option within cap when `value` exceeds it; null/non-finite → null. */
export function clampLookbackBars(
  value: number | null | undefined,
  timeframe: string | TFSpec | null | undefined,
  catalog?: TFSpec[],
): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (value <= lookbackCapForTimeframe(timeframe, catalog)) return value;
  const allowed = lookbackOptionsForTimeframe(timeframe, catalog);
  return allowed.length > 0 ? allowed[allowed.length - 1] : LOOKBACK_MIN_BARS;
}

export const PATTERN_SERIES_COLORS: string[] = PATTERN_LINE_COLORS;

/**
 * Matrix column order for every timeframe the detector can emit: the fallback
 * ladder (`TimeframeSelect`'s FALLBACK_TIMEFRAMES) plus matrix-only
 * 3m/2h/6M/1Y, in ladder order (the common ids keep fallback relative order).
 */
export const TIMEFRAME_ORDER: string[] = [
  "1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h", "1D", "1W", "1M", "6M", "1Y",
];

/** Display label per timeframe id; labels are the ids on every surface. */
export const TIMEFRAME_LABELS: Record<string, string> = Object.fromEntries(
  TIMEFRAME_ORDER.map((id) => [id, id]),
);
