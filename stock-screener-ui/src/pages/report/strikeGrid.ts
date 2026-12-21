/**
 * Chain strike grid — one derivation of an underlying's strike step.
 *
 * The step is the smallest positive gap between listed strikes (NIFTY 50,
 * SENSEX 100, a stock 2.5/5/10…), so every consumer that scales a tolerance or
 * a window by it reads the same number instead of hard-coding an index step.
 */

export const DEFAULT_STRIKE_STEP = 50;

/**
 * Smallest positive gap between the listed strikes, or
 * {@link DEFAULT_STRIKE_STEP} when the chain cannot tell (fewer than two
 * strikes, or no positive gap).
 */
export function strikeStepFromStrikes(
  strikes: readonly { strike: number }[] | null | undefined,
): number {
  const unique = Array.from(new Set((strikes ?? []).map((s) => s.strike)))
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  if (unique.length < 2) return DEFAULT_STRIKE_STEP;
  let minDiff = Infinity;
  for (let i = 1; i < unique.length; i++) {
    const diff = unique[i] - unique[i - 1];
    if (diff > 0 && diff < minDiff) minDiff = diff;
  }
  return Number.isFinite(minDiff) && minDiff > 0 ? minDiff : DEFAULT_STRIKE_STEP;
}
