import type { PatternHitDTO } from "@/types/chartPatterns";

type SelectableHit = Pick<PatternHitDTO, "pattern_id" | "start_date" | "end_date" | "confidence">;

export function hitsOverlap(a: SelectableHit, b: SelectableHit): boolean {
  const { start_date: as, end_date: ae } = a;
  const { start_date: bs, end_date: be } = b;
  if (!as || !ae || !bs || !be) return false;
  return as <= be && bs <= ae;
}

function samePatternKind(a: SelectableHit, b: SelectableHit): boolean {
  return a.pattern_id === b.pattern_id;
}

export function selectLastN<T extends SelectableHit>(
  hits: readonly T[],
  n: number,
  nonOverlapping = true,
): T[] {
  if (n <= 0) return [];
  const ordered = [...hits].sort((a, b) => {
    const ea = a.end_date ?? "";
    const eb = b.end_date ?? "";
    if (ea !== eb) return ea < eb ? 1 : -1;
    return (b.confidence ?? 0) - (a.confidence ?? 0);
  });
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
