import { PATTERN_SERIES_COLORS } from "@/config/patterns";
import { formatConfidence } from "@/components/patterns/patternAnatomy";
import * as palette from "@/ui/palette";
import type {
  PatternBoundaryPoint,
  PatternOverlayGeometry,
  PatternOverlayTrade,
} from "../../types/backtest";
import { parseTradeTimeMs } from "./tradePnl";

/** Aligned line series ready for TradingViewChart's `emaData` prop. */
export interface PatternChartLine {
  label: string;
  color: string;
  data: (number | null)[];
  width: number;
  dashed: boolean;
  /** Descriptive hover text (pattern name/id, direction, status, dates, line). */
  tooltip: string;
}

/** Hover details for one pattern boundary line. */
export function formatPatternLineTooltip(
  pattern: PatternOverlayGeometry,
  patternIndex: number,
  lineIndex: number,
  lineCount: number,
): string {
  const id = pattern.pattern_id?.trim() ?? "";
  const name = pattern.pattern_name?.trim() ?? "";
  const title = name || id || `Pattern ${patternIndex + 1}`;
  const parts = [id && id !== title ? `${title} (${id})` : title];
  if (lineCount > 1) parts.push(`line ${lineIndex + 1}/${lineCount}`);
  const meta = [
    pattern.direction?.trim() || null,
    pattern.status?.trim() || null,
    pattern.quality?.trim() || null,
    pattern.confidence != null && Number.isFinite(pattern.confidence)
      ? `conf ${formatConfidence(pattern.confidence)}`
      : null,
  ].filter((v): v is string => Boolean(v));
  if (meta.length) parts.push(meta.join(" · "));
  const dates = [pattern.start_date?.slice(0, 10), pattern.end_date?.slice(0, 10)].filter(
    (v): v is string => Boolean(v),
  );
  if (dates.length) parts.push(dates.join(" → "));
  return parts.join(" · ");
}

/** Parse a detector trendline timestamp to epoch seconds. */
export function overlayTimestampSeconds(value: string | null | undefined): number | null {
  if (!value) return null;
  // Same IST rule as tradePnl.parseTradeTimeMs (naive = IST, date-only = IST
  // session date); this only floors the instant to the epoch-seconds unit.
  const ms = parseTradeTimeMs(String(value));
  return ms == null ? null : Math.floor(ms / 1000);
}

/** IST calendar date key (`YYYY-MM-DD`) for an epoch-seconds value. */
export function istDateKey(sec: number | null): string | null {
  if (sec == null || !Number.isFinite(sec)) return null;
  return new Date((sec + 19800) * 1000).toISOString().slice(0, 10);
}

/** Parse candle timestamp (`YYYY-MM-DDTHH:MM:SS` naive IST or offset ISO). */
export function candleTimestampSeconds(value: string): number | null {
  return overlayTimestampSeconds(value);
}

function candleDateKey(time: string): string | null {
  const sec = candleTimestampSeconds(time);
  return sec == null ? null : istDateKey(sec);
}

function medianBarSeconds(secs: number[]): number {
  if (secs.length < 2) return 86400;
  const diffs: number[] = [];
  for (let i = 1; i < Math.min(secs.length, 20); i++) {
    const d = secs[i]! - secs[i - 1]!;
    if (d > 0) diffs.push(d);
  }
  if (diffs.length === 0) return 86400;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)] ?? 86400;
}

/**
 * Map one trendline's `{t, price}` points onto the visible candle bars.
 * Matches exact epochs, then same IST session date (handles daily detector
 * points drawn on intraday candles), then the nearest bar within a small
 * tolerance for weekly/monthly resamples. Returns `null` if fewer than two
 * points land on the chart.
 */
export function mapTrendlineToCandleValues(
  line: PatternBoundaryPoint[],
  candleTimes: string[],
  epochs: number[],
  epochToIndex: Map<number, number>,
  dateToIndex: Map<string, number>,
  toleranceSec: number,
): (number | null)[] | null {
  if (!Array.isArray(line) || line.length < 2 || candleTimes.length === 0) return null;
  const mapped: Array<{ index: number; price: number }> = [];
  for (const point of line) {
    const price = Number(point?.price);
    if (!Number.isFinite(price)) continue;
    const sec = overlayTimestampSeconds(point?.t);
    if (sec == null) continue;
    let idx: number | undefined = epochToIndex.get(sec);
    if (idx === undefined) {
      const date = istDateKey(sec);
      if (date) idx = dateToIndex.get(date);
    }
    if (idx === undefined) {
      let best = -1;
      let bestDiff = Number.POSITIVE_INFINITY;
      for (let i = 0; i < epochs.length; i++) {
        const diff = Math.abs(epochs[i]! - sec);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = i;
        }
      }
      if (best >= 0 && bestDiff <= toleranceSec) idx = best;
    }
    if (idx == null || idx < 0 || idx >= candleTimes.length) continue;
    mapped.push({ index: idx, price });
  }
  if (mapped.length < 2) return null;
  mapped.sort((a, b) => a.index - b.index);

  const data: (number | null)[] = Array.from({ length: candleTimes.length }, () => null);
  for (let i = 0; i < mapped.length - 1; i++) {
    const a = mapped[i]!;
    const b = mapped[i + 1]!;
    if (b.index === a.index) {
      data[a.index] = b.price;
      continue;
    }
    for (let j = a.index; j <= b.index; j++) {
      const f = (j - a.index) / (b.index - a.index);
      data[j] = a.price + (b.price - a.price) * f;
    }
  }
  return data;
}

/**
 * Build aligned overlay trendlines for one or more matched patterns using the
 * same series palette as the Patterns chart dock. Primary pattern is solid;
 * additional combo patterns are dashed so overlapping drawings stay readable.
 */
export function buildPatternChartLines(
  patterns: PatternOverlayGeometry[] | null | undefined,
  candles: Array<{ time: string }>,
): PatternChartLine[] {
  if (!patterns?.length || candles.length === 0) return [];
  const epochs = candles.map((c) => candleTimestampSeconds(c.time)).map((s) => s ?? Number.NaN);
  if (epochs.every((e) => !Number.isFinite(e))) return [];
  const epochToIndex = new Map<number, number>();
  const dateToIndex = new Map<string, number>();
  candles.forEach((c, i) => {
    const sec = epochs[i]!;
    if (Number.isFinite(sec)) epochToIndex.set(sec, i);
    const date = candleDateKey(c.time);
    if (date && !dateToIndex.has(date)) dateToIndex.set(date, i);
  });
  const finiteEpochs = epochs.filter((e) => Number.isFinite(e));
  const interval = medianBarSeconds(finiteEpochs);
  const tolerance = Math.max(interval * 3, 3 * 86400);

  const lines: PatternChartLine[] = [];
  let colorCursor = 0;
  patterns.forEach((pattern, patternIndex) => {
    if (!pattern) return;
    const trendlines = pattern.trendlines ?? [];
    if (trendlines.length === 0) return;
    const color =
      PATTERN_SERIES_COLORS[colorCursor % PATTERN_SERIES_COLORS.length] ?? palette.NT_HLINE;
    colorCursor += 1;
    trendlines.forEach((line, lineIndex) => {
      const data = mapTrendlineToCandleValues(
        line,
        candles.map((c) => c.time),
        epochs,
        epochToIndex,
        dateToIndex,
        tolerance,
      );
      if (!data) return;
      lines.push({
        label: `pattern:${pattern.pattern_id || patternIndex}:${lineIndex}`,
        color,
        data,
        width: patternIndex === 0 ? 2 : 1.5,
        dashed: patternIndex > 0,
        tooltip: formatPatternLineTooltip(
          pattern,
          patternIndex,
          lineIndex,
          trendlines.length,
        ),
      });
    });
  });
  return lines;
}

/** Find the overlay bundle for a trade id (1-based trade number). */
export function patternOverlayForTrade(
  overlays: PatternOverlayTrade[] | null | undefined,
  tradeId: number | null | undefined,
): PatternOverlayTrade | null {
  if (!overlays?.length) return null;
  if (tradeId != null) {
    const exact = overlays.find((o) => o.trade_id === tradeId);
    if (exact) return exact;
  }
  return null;
}

/** Latest trade with any pattern geometry — default overlay for All trades. */
export function latestPatternOverlay(
  overlays: PatternOverlayTrade[] | null | undefined,
): PatternOverlayTrade | null {
  if (!overlays?.length) return null;
  for (let i = overlays.length - 1; i >= 0; i--) {
    const overlay = overlays[i]!;
    if ((overlay.patterns ?? []).some((p) => (p.trendlines?.length ?? 0) > 0)) return overlay;
  }
  return null;
}

/**
 * The one overlay-selection rule shared by the all-trades chart and its tab
 * header: the requested trade's overlay when it exists, else the latest trade
 * that actually carries geometry.
 */
export function resolvePatternOverlay(
  overlays: PatternOverlayTrade[] | null | undefined,
  tradeId: number | null | undefined,
): PatternOverlayTrade | null {
  return patternOverlayForTrade(overlays, tradeId) ?? latestPatternOverlay(overlays);
}

export interface PatternOverlayDateRange {
  start: string;
  end: string;
}

/** Earliest/latest IST session date touched by a trade's pattern geometry. */
export function patternOverlayDateRange(
  overlay: PatternOverlayTrade | null | undefined,
): PatternOverlayDateRange | null {
  if (!overlay?.patterns?.length) return null;
  let start: string | null = null;
  let end: string | null = null;
  const include = (date: string | null | undefined) => {
    if (!date) return;
    const key = date.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
    if (start == null || key < start) start = key;
    if (end == null || key > end) end = key;
  };
  for (const pattern of overlay.patterns) {
    include(pattern.start_date);
    include(pattern.end_date);
    for (const line of pattern.trendlines ?? []) {
      for (const point of line) {
        const key = istDateKey(overlayTimestampSeconds(point?.t));
        include(key);
      }
    }
    for (const pivot of pattern.pivots ?? []) {
      include(istDateKey(overlayTimestampSeconds(pivot?.t)));
    }
  }
  return start && end ? { start, end } : null;
}
