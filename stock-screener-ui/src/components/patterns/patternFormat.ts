
import { formatPercentage } from "@/utils/ui-helpers";
import { currencyFor } from "@/config/currency";
import type { PatternHitDTO, PatternMatrixHitDTO } from "@/types/chartPatterns";
import { formatChartTimestamp } from "./datetime";

/** One copy source for every patterns surface's no-results state (mirrors `INTRADAY_NO_HITS_COPY`). */
export const PATTERNS_EMPTY_COPY = "No patterns match the current filters.";

export interface PatternsEmptyHeadlineInput {
  /** The empty feed is caused by active result-narrowing filters. */
  restrictiveFilters?: boolean;
  /** Active filter count, used only in the restrictive headline. */
  filterCount?: number;
  /** Live scope updates on its own; there is no scan to run. */
  live?: boolean;
  /** The custom universe has no symbols, so a scan cannot run at all. */
  emptyCustom?: boolean;
  /** A scan already completed for this scope; "No scan yet" would be false. */
  scanned?: boolean;
}

/**
 * Headline for the results placeholder. The old single string always blamed
 * the filters, even on a first run with none (where the detail correctly says
 * to run a scan), in the live scope (which updates by itself) and after a
 * finished scan (which said "No scan yet"). Name the actual cause instead;
 * `PATTERNS_EMPTY_COPY` stays for the matrix/other surfaces that have no cause
 * input.
 */
export function patternsEmptyHeadline(input: PatternsEmptyHeadlineInput = {}): string {
  if (input.restrictiveFilters) {
    const count = Math.max(1, Math.floor(input.filterCount ?? 0));
    return `No matches for ${count} filter${count === 1 ? "" : "s"}`;
  }
  if (input.emptyCustom) return "No symbols in custom scope";
  if (input.live) return "Waiting for live hits";
  if (input.scanned) return "Scan finished — no matches";
  return "No scan yet";
}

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

/**
 * Bounded memo for the Intl-backed grouped formatter (same rationale as
 * `chartFormat`'s price cache): matrix/list cells re-render with repeating
 * values, and `formatGrouped` builds a formatter on every call.
 */
const GROUPED_CACHE_MAX = 4096;
const groupedFormats = new Map<string, string>();

function groupedFixedCached(value: number, precision: number): string {
  // `String(-0)` is "0" but the formatter renders -0 as "-0.00", so keep it.
  const key = `${precision}|${Object.is(value, -0) ? "-0" : value}`;
  const hit = groupedFormats.get(key);
  if (hit !== undefined) return hit;
  const formatted = currencyFor("INR").formatGrouped(value, precision);
  if (groupedFormats.size >= GROUPED_CACHE_MAX) groupedFormats.clear();
  groupedFormats.set(key, formatted);
  return formatted;
}

/** Two-decimal number with Indian grouping (large plain readings, e.g. OBV slope). */
export function formatGroupedFixed2(value: number | null | undefined): string {
  return isFiniteNumber(value) ? groupedFixedCached(value, 2) : "—";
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
  hit: { last_close?: number | null; end_price?: number | null },
): number | null {
  return hit.last_close ?? hit.end_price ?? null;
}

/**
 * True for consolidation boxes: range_pct/range_pos only describe a base.
 * Slim matrix hits carry `pattern_id` but no `base_days`, so the id check is
 * their signal; full hits keep the reported-base-days signal as well.
 */
export function isBaseHit(
  hit: { pattern_id?: string | null; base_days?: number | null } | null | undefined,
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
 * Missing-candles claim honest about slim hits: only a hit that actually
 * carries candle info (full/enriched) can be missing candles. A slim matrix
 * hit carries none by whitelist, so its candle state is unknown, not missing.
 */
export function hitKnownMissingCandles(
  hit: PatternHitDTO | PatternMatrixHitDTO | null | undefined,
): boolean {
  return hit != null && "candles" in hit && hitMissingCandles(hit);
}

/**
 * The day's move, or null when the backend did not report one.
 *
 * `day_change_pct` is the only truthful source: a pattern-window move
 * (start→end price) is a different measurement and must never stand in for the
 * day change. Missing values are null, never a fabricated `0`.
 */
export function hitChangePct(
  hit: PatternHitDTO | PatternMatrixHitDTO | { day_change_pct?: number | null },
): number | null {
  const value = "day_change_pct" in hit ? hit.day_change_pct : null;
  return value != null && Number.isFinite(value) ? value : null;
}

export function formatMatrixPrice(v: number | null | undefined): string {
  if (!isFiniteNumber(v)) return "—";
  // Indian grouping (the INR descriptor's locale), two decimals — the matrix
  // keeps grouped prices even though card prices use the legacy ungrouped
  // `formatChartPrice` path (see `currency.ts` formatFixed note).
  return `₹${groupedFixedCached(v, 2)}`;
}

export function formatMatrixPct(v: number | null | undefined): string {
  if (!isFiniteNumber(v)) return "—";
  return formatPercentage(v, 2);
}

type PatternAgeInput = Pick<PatternHitDTO, "bars_ago" | "timeframe" | "end_date"> & {
  // Optional so bare age probes (no status) keep working; full hits carry both.
  status?: PatternHitDTO["status"] | string | null;
  display_status?: string | null;
};

function isUsableBars(bars: number | null | undefined): bars is number {
  return isFiniteNumber(bars) && Number.isInteger(bars) && bars >= 0;
}

/**
 * Still-forming = raw `forming` with no backend setup state. A consolidated
 * base awaiting its trigger carries raw status `forming` *and*
 * `display_status: "armed"` — that base has formed, so it must never read
 * "forming now" beside its FORMED pill.
 */
export function isStillFormingHit(hit: {
  status?: PatternHitDTO["status"] | string | null;
  display_status?: string | null;
}): boolean {
  if (String(hit.status ?? "").trim().toLowerCase() !== "forming") return false;
  const display = String(hit.display_status ?? "").trim().toLowerCase();
  return display === "" || display === "forming";
}

/**
 * Raw `failed` with no backend setup state overriding it. A base hit whose
 * `display_status` is a setup state (`armed|breakout|extended|invalid`) shows
 * that setup in its pill (e.g. FORMED · WAITING), so its age reads as a
 * formed base like a raw-`forming` armed hit — never as a failed pattern.
 */
export function isFailedHit(hit: {
  status?: PatternHitDTO["status"] | string | null;
  display_status?: string | null;
}): boolean {
  if (String(hit.status ?? "").trim().toLowerCase() !== "failed") return false;
  const display = String(hit.display_status ?? "").trim().toLowerCase();
  return display !== "armed" && display !== "breakout" && display !== "extended" && display !== "invalid";
}

/** Compact visible age unit (no "ago"): `2d` / `2w` / `2 bars`. */
function ageUnit(bars: number, timeframe: string | null | undefined): string {
  const tf = String(timeframe ?? "").trim().toUpperCase();
  if (tf === "1D") return `${bars}d`;
  if (tf === "1W") return `${bars}w`;
  return `${bars} bar${bars === 1 ? "" : "s"}`;
}

/** Spelled-out age unit noun (no count): `day(s)` / `week(s)` / `bar(s)`. */
function ageUnitNoun(bars: number, timeframe: string | null | undefined): string {
  const tf = String(timeframe ?? "").trim().toUpperCase();
  if (tf === "1D") return `day${bars === 1 ? "" : "s"}`;
  if (tf === "1W") return `week${bars === 1 ? "" : "s"}`;
  return `bar${bars === 1 ? "" : "s"}`;
}

/** Spelled-out age unit for screen-reader freshness text. */
function ageUnitWords(bars: number, timeframe: string | null | undefined): string {
  return `${bars} ${ageUnitNoun(bars, timeframe)}`;
}

export type PatternFreshnessBucket = "fresh" | "recent" | "stale" | "unknown" | "failed";

/**
 * Freshness buckets: ≤2 bars fresh, 3–15 recent, >15 stale, unusable unknown.
 * A raw-`failed` hit is always the muted `failed` bucket, however fresh its
 * last bar is — failure, not age, is the salient fact.
 */
export function patternFreshnessBucket(
  hit: Pick<PatternAgeInput, "bars_ago" | "status">,
): PatternFreshnessBucket {
  if (isFailedHit(hit)) return "failed";
  const bars = hit.bars_ago;
  if (!isUsableBars(bars)) return "unknown";
  if (bars <= 2) return "fresh";
  if (bars <= 15) return "recent";
  return "stale";
}

/** Screen-reader freshness sentence paired with the decorative freshness dot. */
export function patternFreshnessText(hit: PatternAgeInput): string {
  const bars = hit.bars_ago;
  if (isFailedHit(hit)) {
    if (!isUsableBars(bars)) return "failed, formation time unknown";
    return bars === 0 ? "failed just now" : `failed ${ageUnitWords(bars, hit.timeframe)} ago`;
  }
  if (!isUsableBars(bars)) return "formation time unknown";
  if (isStillFormingHit(hit)) {
    return bars === 0 ? "forming now" : `forming, last bar ${ageUnitWords(bars, hit.timeframe)} ago`;
  }
  return bars === 0 ? "just formed" : `formed ${ageUnitWords(bars, hit.timeframe)} ago`;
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

/**
 * Freshness-first age of a pattern relative to the latest scanned bar. The
 * bucket text is the whole label; the clock/date anchor lives in
 * `patternAgeTooltip` so fresh rows ("just formed") never carry the same
 * visual weight as a 129-bar-old row.
 */
export function patternAgeLabel(hit: PatternAgeInput): string {
  const bars = hit.bars_ago;
  if (!isUsableBars(bars)) return "—";
  if (isFailedHit(hit)) {
    const unit = ageUnit(bars, hit.timeframe);
    // No "ago": failure already reads as past, and dropping it keeps the
    // longest intraday label ("failed · 129 bars", 17ch) inside the list
    // Age cell where "failed · 33 bars ago" clipped (measured live).
    return bars === 0 ? "failed · just now" : `failed · ${unit}`;
  }
  if (bars === 0) return isStillFormingHit(hit) ? "forming now" : "just formed";
  const unit = ageUnit(bars, hit.timeframe);
  if (bars <= 2) {
    return isStillFormingHit(hit) ? `forming · ${unit}` : `just formed · ${unit}`;
  }
  // >2 bars keeps the verb symmetric with the ≤2 buckets so a still-forming
  // row never reads like a formed one in the Age column alone.
  return isStillFormingHit(hit) ? `forming · ${unit} ago` : `formed ${unit} ago`;
}

/** Full explanation for the age label's tooltip (carries the date/clock anchor). */
export function patternAgeTooltip(hit: PatternAgeInput): string {
  const bars = hit.bars_ago;
  if (!isUsableBars(bars)) return "Pattern age unavailable";
  const { formatted } = ageAnchor(hit);
  if (!formatted) return "Pattern age unavailable";
  const timeframe = String(hit.timeframe ?? "").trim();
  // The gap unit follows the visible label's unit (1D days, 1W weeks,
  // intraday bars) instead of always saying "bars".
  const noun = ageUnitNoun(bars, hit.timeframe);
  const gap = timeframe
    ? `${bars} ${timeframe} ${noun} before the latest scanned bar`
    : `${bars} ${noun} before the latest scanned bar`;
  if (isFailedHit(hit)) {
    return bars === 0
      ? `Pattern failed — last bar ${formatted}, the latest scanned bar`
      : `Pattern failed — last bar ${formatted} — ${gap}`;
  }
  if (isStillFormingHit(hit)) {
    return bars === 0
      ? `Still forming — last bar ${formatted}, the latest scanned bar`
      : `Still forming — last bar ${formatted} — ${gap}`;
  }
  if (bars === 0) return `Pattern completed ${formatted} — on the latest scanned bar`;
  return `Pattern completed ${formatted} — ${gap}`;
}
