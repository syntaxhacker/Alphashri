import { alpha } from "@/ui/alpha";
import { parseColor } from "@/utils/contrast";

export { alpha } from "@/ui/alpha";

/**
 * @deprecated Delegate to `alpha` from `@/ui/alpha` (re-exported above).
 * Kept for the existing call sites; inputs were valid hex with in-range
 * alphas, for which the canonical implementation is byte-identical.
 */
export function withAlpha(hex: string, opacity: number): string {
  return alpha(hex, opacity);
}

export function hexToRgba(hex: string, opacity: number): string {
  return alpha(hex, opacity);
}

/** Linear RGB interpolation; `t` is clamped to 0..1. */
export function interpolateHex(a: string, b: string, t: number): string {
  const from = parseColor(a);
  const to = parseColor(b);
  const mix = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  const channels = [
    from.r + (to.r - from.r) * mix,
    from.g + (to.g - from.g) * mix,
    from.b + (to.b - from.b) * mix,
  ];
  return `#${channels
    .map((channel) =>
      Math.round(Math.max(0, Math.min(255, channel)))
        .toString(16)
        .padStart(2, "0")
        .toUpperCase(),
    )
    .join("")}`;
}
