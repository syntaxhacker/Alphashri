/**
 * Structural defined-risk check for option legs, shared by every surface that
 * warns about naked shorts so the rule cannot drift between tickets.
 *
 * Coverage is direction-symmetric: a same-right long at any other strike caps
 * the short's unbounded payoff tail, whether it sits above the short (debit
 * vertical) or below it (credit vertical) — so either side covers. The check
 * is deliberately structural rather than payoff-derived: a naked short put is
 * finite at S=0 but still undefined-risk, and a payoff-null test alone would
 * call it safe. A synthetic future fails here because its long is the opposite
 * right, leaving the sold right with no same-right cap.
 * Sound only for same-expiry legs (no expiry/symbol carried; expressed order contracts are single-expiry) — do not reuse for multi-expiry payoff surfaces without expiry keying.
 */
export interface OptionsRiskLeg {
  side: "buy" | "sell";
  right: "C" | "P";
  strike: number;
  qty?: number;
}

function qtyOf(leg: OptionsRiskLeg): number {
  const qty = leg.qty ?? 1;
  return Number.isFinite(qty) && qty > 0 ? qty : 0;
}

/**
 * Number of SELL legs whose short quantity is not fully covered by long
 * quantity of the same right at a different strike. Covering quantity is a
 * pool each short spends from, so one long cannot cover two shorts. A leg
 * covered on either side counts as covered; a short with no same-right long,
 * only a same-strike long, or insufficient remaining quantity counts uncovered.
 */
export function uncoveredShortCount(legs: readonly OptionsRiskLeg[]): number {
  const covers = (short: OptionsRiskLeg, long: OptionsRiskLeg): boolean =>
    long.side === "buy" &&
    long.right === short.right &&
    Number.isFinite(long.strike) &&
    Number.isFinite(short.strike) &&
    long.strike !== short.strike;

  const pool = legs.map((leg) => (leg.side === "buy" ? qtyOf(leg) : 0));
  const shortIndexes = legs.flatMap((leg, index) => (leg.side === "sell" && qtyOf(leg) > 0 ? [index] : []));
  // Most-constrained first: a flexible short must not spend the only long a
  // constrained short can use (its other longs may be same-strike for it).
  const eligibleQty = new Map(
    shortIndexes.map((index) => [
      index,
      legs.reduce((sum, long, longIndex) => (covers(legs[index], long) ? sum + pool[longIndex] : sum), 0),
    ]),
  );
  shortIndexes.sort((a, b) => (eligibleQty.get(a) ?? 0) - (eligibleQty.get(b) ?? 0) || a - b);

  let uncovered = 0;
  for (const shortIndex of shortIndexes) {
    const short = legs[shortIndex];
    let needed = qtyOf(short);
    for (let longIndex = 0; longIndex < legs.length && needed > 0; longIndex++) {
      if (!covers(short, legs[longIndex])) continue;
      const available = pool[longIndex] ?? 0;
      const take = Math.min(needed, available);
      pool[longIndex] = available - take;
      needed -= take;
    }
    if (needed > 0) uncovered += 1;
  }
  return uncovered;
}

/** True when no SELL leg is uncovered — vacuously true with no sells at all. */
export function legsAreDefinedRisk(legs: readonly OptionsRiskLeg[]): boolean {
  return uncoveredShortCount(legs) === 0;
}
