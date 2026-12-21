/**
 * X/A/B/C/D lettering for harmonic key points, shared by the ECharts
 * fullscreen panel and the TradingView chart so the two surfaces cannot
 * disagree. The backend sends the key points; harmonic lettering is a UI
 * convention on top of them (`chart_patterns/store.py` keeps the generic
 * `H1`/`L1` labels).
 */
export const HARMONIC_PIVOT_LETTERS: readonly string[] = ["X", "A", "B", "C", "D"];

/**
 * Letters for `count` harmonic key points: five-point harmonics read
 * X-A-B-C-D, four-point ones A-B-C-D. Below four points there is no harmonic
 * map; callers fall back to the backend labels unless they opt into
 * `padShort`, which keeps the historical A-B-C-D tail for the ECharts legend.
 */
export function harmonicKeyPointLabels(
  count: number,
  options: { padShort?: boolean } = {},
): string[] {
  if (count >= 5) return [...HARMONIC_PIVOT_LETTERS];
  if (count === 4) return HARMONIC_PIVOT_LETTERS.slice(1);
  return options.padShort ? HARMONIC_PIVOT_LETTERS.slice(1) : [];
}
