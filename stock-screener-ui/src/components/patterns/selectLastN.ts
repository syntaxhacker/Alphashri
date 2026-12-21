import type { PatternHitDTO } from "@/types/chartPatterns";

type SelectableHit = Pick<PatternHitDTO, "pattern_id" | "start_date" | "end_date" | "confidence">;
/**
 * Fields the newest-first order reads: `end_date` DESC, then `bars_ago` ASC,
 * then `confidence` DESC. `bars_ago` stays optional because selection-only
 * callers carry no scan metadata.
 */
type NewestOrderable = Pick<PatternHitDTO, "end_date" | "confidence"> & {
  bars_ago?: number | null;
};

export function hitsOverlap(a: SelectableHit, b: SelectableHit): boolean {
  const { start_date: as, end_date: ae } = a;
  const { start_date: bs, end_date: be } = b;
  if (!as || !ae || !bs || !be) return false;
  return as <= be && bs <= ae;
}

function samePatternKind(a: SelectableHit, b: SelectableHit): boolean {
  return a.pattern_id === b.pattern_id;
}

/**
 * The one newest-first order for fullscreen lists and hit selection.
 *
 * Documented tie-break: `end_date` DESC (missing last), then `bars_ago` ASC
 * (missing last), then `confidence` DESC (missing last). A full tie keeps the
 * input order, so the first occurrence wins (stable sort / strict max scan).
 */
export function compareHitsNewest(a: NewestOrderable, b: NewestOrderable): number {
  const ea = a.end_date ?? "";
  const eb = b.end_date ?? "";
  if (ea !== eb) return ea < eb ? 1 : -1;
  const ba = a.bars_ago ?? Number.POSITIVE_INFINITY;
  const bb = b.bars_ago ?? Number.POSITIVE_INFINITY;
  if (ba !== bb) return ba - bb;
  return (b.confidence ?? Number.NEGATIVE_INFINITY) - (a.confidence ?? Number.NEGATIVE_INFINITY);
}

/** True when `hits` already satisfies the newest-first order (O(n), no copy). */
export function isHitsNewestFirst(hits: readonly SelectableHit[]): boolean {
  for (let i = 1; i < hits.length; i += 1) {
    if (compareHitsNewest(hits[i - 1], hits[i]) > 0) return false;
  }
  return true;
}

/** Copy of `hits` in newest-first order (stable, never mutates the input). */
export function sortHitsNewest<T extends SelectableHit>(hits: readonly T[]): T[] {
  return [...hits].sort(compareHitsNewest);
}

/**
 * First hit in newest-first order without sorting: the stable sort's first
 * element is the maximum under `compareHitsNewest`, and strict comparisons
 * keep the first occurrence on a full tie.
 */
export function newestHit<T extends NewestOrderable>(hits: readonly T[]): T | null {
  let best: T | null = null;
  for (const hit of hits) {
    if (best === null || compareHitsNewest(hit, best) < 0) best = hit;
  }
  return best;
}

export function selectLastN<T extends SelectableHit>(
  hits: readonly T[],
  n: number,
  nonOverlapping = true,
): T[] {
  if (n <= 0) return [];
  // One slot needs only the newest hit: reuse an already-sorted head, else
  // scan once for the maximum instead of sorting the whole payload.
  if (n === 1) {
    if (hits.length === 0) return [];
    const best = isHitsNewestFirst(hits) ? hits[0] : newestHit(hits);
    return best ? [best] : [];
  }
  // A newest-first payload (the boundary invariant) is already ordered; only
  // sort when the input actually violates it.
  const ordered = isHitsNewestFirst(hits) ? hits : sortHitsNewest(hits);
  const out: T[] = [];
  for (const hit of ordered) {
    if (nonOverlapping && out.some((kept) => samePatternKind(hit, kept) && hitsOverlap(hit, kept))) {
      continue;
    }
    out.push(hit);
    if (out.length >= n) break;
  }
  return out;
}
