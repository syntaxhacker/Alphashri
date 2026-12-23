/**
 * Structural equality for re-parsed DTO rows.
 *
 * A poll or WS frame replaces the payload with fresh objects (and fresh nested
 * objects/arrays), so reference equality marks every row changed even when no
 * field moved. `contentEqual` recurses through plain containers instead;
 * `Object.is` keeps NaN equal to itself (never "changed forever") and -0
 * distinct from 0. Only plain objects and arrays are compared structurally: a
 * Date/Map/class instance compares by identity, so an enriched row is treated
 * as changed rather than falsely reused.
 */
export function contentEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (!Array.isArray(a)) {
    const proto = Object.getPrototypeOf(a);
    if ((proto !== Object.prototype && proto !== null) || Object.getPrototypeOf(b) !== proto) return false;
  }
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!contentEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
  }
  return true;
}

/**
 * Identity-preserving reconcile for a row list across ticks.
 *
 * List widgets key their row slots by object identity, so handing them fresh
 * instances rebuilt every mounted row (and all its cells) even when no field
 * changed. A row keeps its previous instance while content-equal; the previous
 * array is returned when the whole sequence is reused, so downstream memos do
 * not even re-run. A row that really changed still arrives as a new object and
 * renders. Keys must be stable across ticks (a strike, a symbol + index, ...).
 */
export function createStableRows<T>(key: (row: T, index: number) => string): (rows: readonly T[]) => T[] {
  const cache = new Map<string, T>();
  let last: T[] = [];
  return (rows) => {
    const seen = new Set<string>();
    const next = rows.map((row, index) => {
      const base = key(row, index);
      // Duplicate keys are disambiguated by index, mirroring the list's own
      // slot scheme; a duplicate must not steal its twin's cached payload.
      const unique = seen.has(base) ? `${base}#${index}` : base;
      seen.add(unique);
      const previous = cache.get(unique);
      const kept = previous !== undefined && previous !== row && contentEqual(previous, row) ? previous : row;
      cache.set(unique, kept);
      return kept;
    });
    // Rows that left the result set must not pin their payload forever.
    if (cache.size > seen.size) {
      for (const cached of cache.keys()) if (!seen.has(cached)) cache.delete(cached);
    }
    if (last.length === next.length && next.every((row, i) => row === last[i])) return last;
    last = next;
    return next;
  };
}
