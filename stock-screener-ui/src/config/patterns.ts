export const LOOKBACK_OPTIONS: number[] = [60, 120, 250, 500, 1000];
export const MINI_CHART_HEIGHT = 88;
export const CHART_MAX_BARS = 2000;

/** Legend name for the swing-pivot marker toggle (single on/off entry). */
export const PIVOT_LEGEND_NAME = "Pivots";

/** Legend name for the pattern key-point circles (shoulders/head/neckline…). */
export const KEY_POINTS_LEGEND_NAME = "Key points";

import { PATTERN_LINE_COLORS } from "@/ui/palette";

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
