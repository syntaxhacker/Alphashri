import { TIMEFRAME_LABELS, TIMEFRAME_ORDER } from "@/config/patterns";
import { selectLastN } from "./selectLastN";
import { directionGlyph as canonicalDirectionGlyph } from "./patternTone";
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

// Both helpers project the canonical direction map in `patternTone`; the
// wrappers keep the string/string signature existing matrix consumers import.
export function directionTone(
  direction: string | null | undefined,
): "success" | "error" | "dimmed" {
  return canonicalDirectionGlyph(direction).tone;
}

export function directionGlyph(direction: string | null | undefined): string {
  return canonicalDirectionGlyph(direction).glyph;
}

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

export function isFresherHit(a: PatternHitDTO, b: PatternHitDTO): boolean {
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

export function latestHitPerTimeframe(hits: PatternHitDTO[]): PatternHitDTO[] {
  const byKey = new Map<string, PatternHitDTO>();
  const order: string[] = [];
  for (const hit of hits) {
    const key = `${hit.symbol}|${hit.timeframe}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, hit);
      order.push(key);
    } else if (isFresherHit(hit, prev)) {
      byKey.set(key, hit);
    }
  }
  return order.map((key) => byKey.get(key)).filter((hit): hit is PatternHitDTO => Boolean(hit));
}
