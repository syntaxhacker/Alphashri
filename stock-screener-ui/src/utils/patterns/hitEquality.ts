/**
 * Content equality for pattern DTOs.
 *
 * The results page re-creates every DTO (and its nested candle/trendline
 * arrays) on each poll, so object identity is false for a row whose content is
 * unchanged. Consumers that memoise rows on identity compare content instead:
 * an equal poll keeps the previous object and downstream memos never wake.
 */

/** Structural equality: identity first, then arrays element-wise, objects key-wise. */
export function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!sameContent(a[i], b[i])) return false;
    return true;
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(aRecord), ...Object.keys(bRecord)]);
  for (const key of keys) {
    if (!sameContent(aRecord[key], bRecord[key])) return false;
  }
  return true;
}

/**
 * Content equality for two hits, generic over the record so a new display
 * field is covered without a hand-kept field list.
 */
export function sameHitContent<T extends object>(
  a: T | null | undefined,
  b: T | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return sameContent(a, b);
}
