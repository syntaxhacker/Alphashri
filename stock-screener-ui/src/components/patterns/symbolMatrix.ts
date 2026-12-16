import { TIMEFRAME_LABELS, TIMEFRAME_ORDER } from "@/config/patterns";
import { selectLastN } from "./selectLastN";
import type { PatternHitDTO, PatternMatrixCell, PatternMatrixRow } from "@/types/chartPatterns";

export type MatrixCell = PatternMatrixCell;
export type { PatternMatrixRow };

export function formatTfLabel(tf: string): string {
  if (!tf) return "";
  const raw = tf.trim();
  const exact = TIMEFRAME_LABELS[raw];
  if (exact) return exact;
  if (/^\d+[mh]$/.test(raw)) return raw;
  return raw.toUpperCase();
}

// Canonical home is `./patternFormat`; re-exported so existing imports keep working.
export { formatMatrixPrice, formatMatrixPct } from "./patternFormat";

function tfRank(tf: string): number {
  const exact = TIMEFRAME_ORDER.indexOf(tf);
  if (exact >= 0) return exact;
  const lower = tf.toLowerCase();
  const loose = TIMEFRAME_ORDER.findIndex((t) => t.toLowerCase() === lower);
  return loose >= 0 ? loose : TIMEFRAME_ORDER.length;
}

export function matrixTfOrder(timeframes: string[]): string[] {
  return [...timeframes].sort((a, b) => tfRank(a) - tfRank(b));
}

export function isFresherHit(
  a: Pick<PatternHitDTO, "bars_ago" | "end_date" | "id">,
  b: Pick<PatternHitDTO, "bars_ago" | "end_date" | "id">,
): boolean {
  const barsA = a.bars_ago ?? Number.POSITIVE_INFINITY;
  const barsB = b.bars_ago ?? Number.POSITIVE_INFINITY;
  if (barsA !== barsB) return barsA < barsB;
  const endA = a.end_date ?? "";
  const endB = b.end_date ?? "";
  if (endA !== endB) return endA > endB;
  return (a.id ?? 0) > (b.id ?? 0);
}

export function lastNHitsPerTimeframe(hits: PatternHitDTO[], n: number): PatternHitDTO[] {
  const byKey = new Map<string, PatternHitDTO[]>();
  for (const hit of hits) {
    const key = `${hit.symbol}|${hit.timeframe}`;
    const group = byKey.get(key);
    if (group) group.push(hit);
    else byKey.set(key, [hit]);
  }
  const indexOf = new Map<PatternHitDTO, number>();
  hits.forEach((hit, index) => indexOf.set(hit, index));
  const picked = [...byKey.values()]
    .map((group) => selectLastN(group, n))
    .filter((group) => group.length > 0);
  // Order rows by the hit that is actually displayed, not by the group's best
  // hit. Otherwise a symbol whose newest hit sits further from the trigger can
  // jump ahead of a closer one just because an older duplicate sorted earlier.
  picked.sort((a, b) => (indexOf.get(a[0]) ?? 0) - (indexOf.get(b[0]) ?? 0));
  return picked.flat();
}
