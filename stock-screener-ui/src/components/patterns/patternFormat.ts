
import { formatPercentage } from "@/utils/ui-helpers";
import { currencyFor } from "@/config/currency";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { formatChartTimestamp } from "./datetime";

function isFiniteNumber(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

/**
 * Confidence display policy: every surface prints fit confidence through
 * `formatScore` (one decimal, no `%`) — card, list, narrow results, matrix and
 * the fullscreen dock (which appends `%` to the formatted score). Never round
 * the raw number, and never print a fabricated `0` for a missing score.
 */
export function formatScore(value: number | null | undefined): string {
  return isFiniteNumber(value) ? value.toFixed(1) : "—";
}

export function formatRangePos(value: number | null | undefined): string {
  return isFiniteNumber(value) ? `${Math.round(value)}%` : "—";
}

export function formatOneDecimal(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** Two-decimal plain number (ratios/multiples): `toFixed(2)` semantics preserved. */
export function formatFixed2(value: number | null | undefined): string {
  return isFiniteNumber(value) ? value.toFixed(2) : "—";
}

/** Two-decimal number with Indian grouping (large plain readings, e.g. OBV slope). */
export function formatGroupedFixed2(value: number | null | undefined): string {
  return isFiniteNumber(value) ? currencyFor("INR").formatGrouped(value, 2) : "—";
}

export function formatSignedPct1(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return "—";
  const magnitude = Math.abs(value).toFixed(1);
  // Below display precision a move rounds to zero; a signed "−0.0%" invents a
  // direction the number cannot support.
  if (magnitude === "0.0") return "0.0%";
  return `${value >= 0 ? "+" : "−"}${magnitude}%`;
}

export function hitLastPrice(
  hit: Pick<PatternHitDTO, "last_close" | "end_price">,
): number | null {
  return hit.last_close ?? hit.end_price ?? null;
}

/** True for consolidation boxes: range_pct/range_pos only describe a base. */
export function isBaseHit(
  hit: Pick<PatternHitDTO, "pattern_id" | "base_days"> | null | undefined,
): boolean {
  return hit?.pattern_id === "consolidation" || (hit?.base_days ?? 0) > 0;
}

/** No chart data to draw: missing/empty candles (a missing hit is not "no data"). */
export function hitMissingCandles(
  hit: Pick<PatternHitDTO, "candles"> | null | undefined,
): boolean {
  return hit != null && (hit.candles ?? []).length === 0;
}

/**
 * The day's move, or null when the backend did not report one.
 *
 * `day_change_pct` is the only truthful source: a pattern-window move
 * (start→end price) is a different measurement and must never stand in for the
 * day change. Missing values are null, never a fabricated `0`.
 */
export function hitChangePct(
  hit: Pick<PatternHitDTO, "day_change_pct">,
): number | null {
  const value = hit.day_change_pct;
  return value != null && Number.isFinite(value) ? value : null;
}

export function formatMatrixPrice(v: number | null | undefined): string {
  if (!isFiniteNumber(v)) return "—";
  // Indian grouping (the INR descriptor's locale), two decimals — the matrix
  // keeps grouped prices even though card prices use the legacy ungrouped
  // `formatChartPrice` path (see `currency.ts` formatFixed note).
  return `₹${currencyFor("INR").formatGrouped(v, 2)}`;
}

export function formatMatrixPct(v: number | null | undefined): string {
  if (!isFiniteNumber(v)) return "—";
  return formatPercentage(v, 2);
}

type PatternAgeInput = Pick<PatternHitDTO, "bars_ago" | "timeframe" | "end_date">;

function isUsableBars(bars: number | null | undefined): bars is number {
  return isFiniteNumber(bars) && Number.isInteger(bars) && bars >= 0;
}

function relativeAgeLabel(bars: number, timeframe: string | null | undefined): string {
  if (bars === 0) return "latest";
  const tf = String(timeframe ?? "").trim().toUpperCase();
  if (tf === "1D") return `${bars}d ago`;
  if (tf === "1W") return `${bars}w ago`;
  return `${bars} bar${bars === 1 ? "" : "s"} ago`;
}

/**
 * Anchor shown before the relative age: the bar's time for intraday hits, the
 * compact date otherwise. `formatChartTimestamp` returns its input unchanged
 * for unparseable values, which is how we detect a missing anchor.
 */
function ageAnchor(hit: PatternAgeInput): { anchor: string | null; formatted: string | null } {
  const raw = String(hit.end_date ?? "").trim();
  if (!raw) return { anchor: null, formatted: null };
  const formatted = formatChartTimestamp(raw);
  if (!formatted || formatted === raw) return { anchor: null, formatted: null };
  const tf = String(hit.timeframe ?? "").trim().toUpperCase();
  const wantsTime = tf !== "1D" && tf !== "1W" && /[T ]\d{1,2}:\d{2}/.test(raw);
  if (wantsTime) {
    const time = formatted.match(/\d{1,2}:\d{2}/)?.[0];
    if (time) return { anchor: time, formatted };
  }
  // Compact anchor drops the year ("26 Sep"); the month token is already the
  // three-letter form `formatChartTimestamp` normalises.
  const compact = formatted
    .replace(/^(\d{1,2})\s+([A-Za-z]+)(?:\s+\d{4})?$/, (_m, day: string, month: string) => `${day} ${month}`);
  return { anchor: compact, formatted };
}

/** Human age of a pattern relative to the latest scanned bar, with a date anchor. */
export function patternAgeLabel(hit: PatternAgeInput): string {
  const bars = hit.bars_ago;
  if (!isUsableBars(bars)) return "—";
  const relative = relativeAgeLabel(bars, hit.timeframe);
  const { anchor } = ageAnchor(hit);
  return anchor ? `${anchor} · ${relative}` : relative;
}

/** Full explanation for the age label's tooltip. */
export function patternAgeTooltip(hit: PatternAgeInput): string {
  const bars = hit.bars_ago;
  if (!isUsableBars(bars)) return "Pattern age unavailable";
  const { formatted } = ageAnchor(hit);
  if (!formatted) return "Pattern age unavailable";
  if (bars === 0) return `Pattern completed ${formatted} — on the latest scanned bar`;
  const timeframe = String(hit.timeframe ?? "").trim();
  return `Pattern completed ${formatted} — ${bars} ${timeframe} bar${bars === 1 ? "" : "s"} before the latest scanned bar`;
}
