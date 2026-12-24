export interface VariationIdLike {
  id: string;
  internal_id?: number | null;
}

/** Stable compact id for links and selected state, falling back to the UUID. */
export function shortVariationId(v: VariationIdLike): string {
  return v.internal_id != null ? String(v.internal_id) : v.id;
}

/** Accept both the short id and the legacy UUID of a variation. */
export function variationMatches(v: VariationIdLike, id: string | null | undefined): boolean {
  return id === v.id || id === shortVariationId(v);
}

export function resolveVariation<T extends VariationIdLike>(
  variations: ReadonlyArray<T>,
  id: string | null | undefined,
): T | undefined {
  return variations.find((v) => variationMatches(v, id));
}
