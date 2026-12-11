/**
 * Scale helpers shared by the Market Vis views that read the same P&L ramp.
 * Only implementations that were byte-identical in two or more views live here:
 * the √-curved money-flow ramp, the continuous RSI×ADX lerp, the breadth bars
 * and the market map's viridis fills keep their own modules because their
 * numbers genuinely differ.
 */
import { VIZ_SCALE_PNL } from "@/ui/palette";

/** VIZ_SCALE_PNL has nine stops; stop four is the neutral midpoint. */
export const VIZ_PNL_NEUTRAL_INDEX = Math.floor(VIZ_SCALE_PNL.length / 2);

export const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/**
 * Median of the finite readings only; a missing quote is not a zero.
 * Empty/all-non-finite (or nullish) input is `null`; even counts average the
 * two middles. Extracted from SectorPeriodView, whose semantics this keeps
 * byte-for-byte — the single median export for the market Vis views. The
 * owned Sector52BreadthView / marketBreadth locals are gone (their medians
 * now ship from backend aggregates); any divergent local copies remaining
 * in non-owned F11a files are refill work for that lane, not this function.
 */
export function medianFinite(
  values: readonly (number | null | undefined)[] | null | undefined,
): number | null {
  const sorted = (values ?? []).filter(isFiniteNumber).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/**
 * Zero-pinned stop on the loss → gain ramp. Range52 and Relative volume painted
 * the same index for the same change/extent before this was extracted.
 */
/** Stop index for a signed ramp position in [-1, 1] (clamped, then rounded). */
export function vizPnlIndex(t: number): number {
  const clamped = Math.max(-1, Math.min(1, t));
  return Math.round(((clamped + 1) / 2) * (VIZ_SCALE_PNL.length - 1));
}

export function vizPnlColor(change: number | null, extent: number): string {
  if (!isFiniteNumber(change)) return VIZ_SCALE_PNL[VIZ_PNL_NEUTRAL_INDEX]!;
  const span = isFiniteNumber(extent) && extent > 0 ? extent : 1;
  const t = Math.max(-1, Math.min(1, change / span));
  return VIZ_SCALE_PNL[vizPnlIndex(t)]!;
}

/** Signed two-decimal percent, no "-0.00%", with a dash for a missing quote. */
export function formatSignedPct(value: number | null): string {
  if (!isFiniteNumber(value)) return "—";
  const rounded = Math.abs(value) < 0.005 ? 0 : value;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}%`;
}

/** The inline legend swatch used by Relative volume and RSI×ADX. */
export function pnlRampCss(): string {
  return `linear-gradient(to right, ${VIZ_SCALE_PNL.join(",")})`;
}
