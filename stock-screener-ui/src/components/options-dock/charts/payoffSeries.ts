/**
 * Split a sampled P&L curve into profit/loss series for a two-colour payoff
 * plot.
 *
 * Nulling every point on the other side of zero leaves a hole at the crossing:
 * the profit line ends at its last positive sample and the loss line starts at
 * its first negative one, so the chart shows a vertical jump (and, on a long
 * call, a profit line that appears to start at zero *at the strike* instead of
 * at the breakeven). Inserting the exact breakeven between the straddling
 * samples gives both series a 0 point at the same x, so the curve is
 * continuous and the crossing matches the BE dot and footer.
 */

export interface PayoffPoint {
  spot: number;
  pnl: number;
}

export interface SplitPayoffSeries {
  /** Ascending spot values, including every finite breakeven inside the range. */
  xs: number[];
  /** P&L for `xs`; null on the loss side. */
  profit: Array<number | null>;
  /** P&L for `xs`; null on the profit side. */
  loss: Array<number | null>;
}

export function splitPayoffSeries(
  points: readonly PayoffPoint[],
  breakevens: readonly number[] = [],
): SplitPayoffSeries {
  const clean = points
    .filter((point) => Number.isFinite(point.spot) && Number.isFinite(point.pnl))
    .slice()
    .sort((a, b) => a.spot - b.spot);
  if (clean.length === 0) return { xs: [], profit: [], loss: [] };

  const lo = clean[0].spot;
  const hi = clean[clean.length - 1].spot;
  const crossing = new Set<number>();
  for (const be of breakevens) {
    if (!Number.isFinite(be) || be < lo || be > hi) continue;
    const rounded = Math.round(be * 100) / 100;
    if (!clean.some((point) => Math.abs(point.spot - rounded) < 1e-9)) crossing.add(rounded);
  }

  const entries = [
    ...clean.map((point) => ({ spot: point.spot, pnl: point.pnl, crossing: false })),
    ...[...crossing].map((spot) => ({ spot, pnl: 0, crossing: true })),
  ].sort((a, b) => a.spot - b.spot);

  const xs: number[] = [];
  const profit: Array<number | null> = [];
  const loss: Array<number | null> = [];
  for (const entry of entries) {
    const x = Math.round(entry.spot);
    if (xs.length > 0 && xs[xs.length - 1] === x) {
      if (entry.crossing) {
        profit[profit.length - 1] = 0;
        loss[loss.length - 1] = 0;
      }
      continue;
    }
    const pnl = Math.round(entry.pnl);
    xs.push(x);
    // The crossing belongs to both series: that is what joins the two lines.
    profit.push(pnl >= 0 ? pnl : null);
    loss.push(entry.crossing || pnl < 0 ? pnl : null);
  }
  return { xs, profit, loss };
}
