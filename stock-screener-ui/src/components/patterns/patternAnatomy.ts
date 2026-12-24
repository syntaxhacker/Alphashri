import type { PatternHitDTO, PatternMatrixHitDTO } from "@/types/chartPatterns";
import type { ChartMarket } from "@/utils/chart/time";
import { formatPercentage } from "@/utils/ui-helpers";
import { formatChartPrice } from "./chartFormat";
import { displayStatusForHit, type DisplayStatus } from "./patternDisplayStatus";
import { formatScore, hitChangePct, hitLastPrice } from "./patternFormat";
import { displayToneToBadgeTone, type BadgeTone } from "./patternTone";

/**
 * One anatomy for every pattern card variant (grid card, list row, matrix
 * chip, live hit card, dock header). Slots read in this order wherever the
 * variant has room; dense variants omit values they cannot fit rather than
 * printing them in a different format. A missing value is always `—`.
 *
 * - identity: avatar + symbol
 * - pattern: pattern name (+ timeframe)
 * - direction: glyph, direction-tinted (bullish/bearish/neutral)
 * - status: display-status pill (forming/confirmed/…), status-tinted
 * - confidence: one decimal + `%` (fit confidence, not breakout conviction)
 * - price: currency symbol + two decimals (enriched close, else end price)
 * - change: signed two decimals + `%`, sign-tinted
 * - age: relative freshness label (date/time rides the tooltip)
 * - actions: Details disclosure / open
 */
export const PATTERN_ANATOMY = [
  "identity",
  "pattern",
  "direction",
  "status",
  "confidence",
  "price",
  "change",
  "age",
  "actions",
] as const;

export type PatternAnatomySlot = (typeof PATTERN_ANATOMY)[number];

/** Em dash used for every unavailable pattern value. */
export const PATTERN_MISSING_VALUE = "—";

/** Canonical explanation of fit confidence (not breakout conviction). */
export const PATTERN_CONFIDENCE_TOOLTIP =
  "Pattern-fit confidence (geometry fit, R², volume) — not breakout conviction.";

/**
 * Fixed-width numeric slots shared by card variants whose values change on a
 * live update. `tabular-nums` keeps digit advances equal and the fixed width
 * keeps the following slot from shifting when a value grows or shrinks.
 */
export const PATTERN_SLOT_CLASS = {
  confidence: "inline-block w-11 shrink-0 text-right font-mono tabular-nums",
  price: "inline-block w-20 shrink-0 text-right font-mono tabular-nums",
  change: "inline-block w-14 shrink-0 text-right font-mono tabular-nums",
  age: "inline-block w-28 shrink-0 truncate text-right font-mono tabular-nums",
} as const;

/**
 * Confidence display policy: one decimal with an explicit `%` unit on every
 * surface (never a rounded raw number, never a fabricated 0). Missing/non-
 * finite values render `—`. `formatScore` stays the raw one-decimal number
 * for non-percent scores such as breakout conviction (`BO`).
 */
export function formatConfidence(value: number | null | undefined): string {
  const score = formatScore(value);
  return score === PATTERN_MISSING_VALUE ? PATTERN_MISSING_VALUE : `${score}%`;
}

/** Consistent tooltip/label for a confidence value. */
export function confidenceTitle(value: number | null | undefined): string {
  const formatted = formatConfidence(value);
  return formatted === PATTERN_MISSING_VALUE
    ? `${PATTERN_CONFIDENCE_TOOLTIP} Confidence unavailable.`
    : `Confidence ${formatted} — ${PATTERN_CONFIDENCE_TOOLTIP}`;
}

/** Price display policy: market currency, two decimals, em dash when missing. */
export function formatPatternPrice(
  value: number | null | undefined,
  market?: ChartMarket,
): string {
  return formatChartPrice(value, market);
}

/** Card price source: enriched last close, else the pattern's end price. */
export function patternPriceValue(hit: { last_close?: number | null; end_price?: number | null }): number | null {
  return hitLastPrice(hit);
}

/** Format a hit's price through the shared card-anatomy policy. */
export function formatHitPrice(
  hit: { last_close?: number | null; end_price?: number | null },
  market?: ChartMarket,
): string {
  return formatPatternPrice(patternPriceValue(hit), market);
}

/** Day-change display policy: signed, two decimals, `%`, em dash when missing. */
export function formatPatternChange(value: number | null | undefined): string {
  return formatPercentage(value, 2);
}

/** Format a hit's day change (never a pattern-window move). */
export function formatHitChange(hit: { day_change_pct?: number | null }): string {
  return formatPatternChange(hitChangePct(hit));
}

type StatusHit =
  | Pick<PatternHitDTO, "status" | "display_status">
  | Pick<PatternMatrixHitDTO, "status" | "display_status">;

/** Status display policy: backend display_status wins, raw status is fallback. */
export function patternStatus(hit: StatusHit): DisplayStatus {
  return displayStatusForHit(hit);
}

/** Status badge tone for a hit (chips/pills tint from status, never direction). */
export function patternStatusBadgeTone(hit: StatusHit): BadgeTone {
  return displayToneToBadgeTone(patternStatus(hit).tone);
}
