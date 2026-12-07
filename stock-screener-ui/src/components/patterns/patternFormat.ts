
import { formatPercentage } from "@/utils/ui-helpers";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { formatChartTimestamp } from "./datetime";

function isFiniteNumber(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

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
): number {
  return hit.last_close ?? hit.end_price;
}

export function hitChangePct(
  hit: Pick<PatternHitDTO, "day_change_pct" | "start_price" | "end_price">,
): number {
  if (hit.day_change_pct != null) return hit.day_change_pct;
  return hit.start_price !== 0 ? ((hit.end_price - hit.start_price) / hit.start_price) * 100 : 0;
}

export function formatMatrixPrice(v: number | null | undefined): string {
  if (!isFiniteNumber(v)) return "—";
  return `₹${v.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatMatrixPct(v: number | null | undefined): string {
  if (!isFiniteNumber(v)) return "—";
  return formatPercentage(v, 2);
}

type PatternAgeInput = Pick<PatternHitDTO, "bars_ago" | "timeframe" | "end_date">;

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
  // `en-GB` abbreviates September as "Sept"; the compact anchor uses the
  // three-letter form the rest of the patterns UI uses ("26 Sep").
  const compact = formatted
    .replace(/^(\d{1,2})\s+([A-Za-z]+)(?:\s+\d{4})?$/, (_m, day: string, month: string) => `${day} ${month.slice(0, 3)}`);
  return { anchor: compact, formatted };
}

/** Human age of a pattern relative to the latest scanned bar, with a date anchor. */
export function patternAgeLabel(hit: PatternAgeInput): string {
  const bars = hit.bars_ago;
  if (!isFiniteNumber(bars)) return "—";
  const relative = relativeAgeLabel(bars, hit.timeframe);
  const { anchor } = ageAnchor(hit);
  return anchor ? `${anchor} · ${relative}` : relative;
}

/** Full explanation for the age label's tooltip. */
export function patternAgeTooltip(hit: PatternAgeInput): string {
  const bars = hit.bars_ago;
  if (!isFiniteNumber(bars)) return "Pattern age unavailable";
  const { formatted } = ageAnchor(hit);
  if (!formatted) return "Pattern age unavailable";
  if (bars === 0) return `Pattern completed ${formatted} — on the latest scanned bar`;
  const timeframe = String(hit.timeframe ?? "").trim();
  return `Pattern completed ${formatted} — ${bars} ${timeframe} bar${bars === 1 ? "" : "s"} before the latest scanned bar`;
}
