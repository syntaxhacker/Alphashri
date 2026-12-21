/**
 * Wire-boundary parsers shared by the API clients. Upstream JSON is untrusted:
 * an absent, blank or non-finite value means "unknown", not zero. One contract
 * here stops each client from growing its own subtly different definition.
 */

/** Finite numbers and numeric strings only; everything else is `null`, never `0`. */
export function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Non-blank strings only; the original text is kept so callers can trim/case-fold. */
export function finiteText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Plain object (not null, not an array) as a string-keyed record; everything else is `null`. */
export function plainObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Lenient numeric coercion used by the older payload readers: an explicit
 * `""` is absent, but any other number/numeric string is kept when finite.
 * Unlike {@link finiteNumber}, a whitespace-only string is not filtered, so
 * `Number("  ")` (0) survives.
 */
export function lenientNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** First non-null/undefined value; `0`, `false` and `""` are real values. */
export function firstPresent(...values: unknown[]): unknown {
  for (const value of values) {
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}
