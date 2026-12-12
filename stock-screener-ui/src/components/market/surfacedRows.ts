/**
 * Central client-side predicate over already-surfaced market rows.
 *
 * Dimensions AND across, OR within. Pure: inputs are never mutated and the
 * input order is preserved in the returned (new) array.
 *
 * Missing-membership rule (deliberate, fail-closed): an active `themes` /
 * `indexId` dimension whose membership input is `null`/`undefined` passes
 * NO rows. Membership that is merely unknown must not read as "everything
 * matches" — the same fail-closed stance as the snapshot pct gates
 * (`src/types/marketScreener.ts`, `pctAvail`), and the same stance the
 * `breadthKind` predicate below takes on missing row fields. A theme name absent from the
 * map contributes an empty set. Inactive dimensions never consult their map.
 *
 * `symbolQuery` replicates the panel's free-text search path exactly:
 * the panel sends trimmed `search` as the snapshot `q` param
 * (`MarketScreenerPanel.tsx` snapshotFilterParams memo;
 * `marketFilters.ts` `buildSnapshotFilterParams` trims to `q`), and the
 * backend matches it as a lowercased substring over
 * `"${symbol} ${name} ${sector}"` (`api/market_screen/snapshot.py`
 * `apply_snapshot_filters`, needle stripped+lowered). This is NOT the
 * committed-token path (exact, uppercased `symbols=`; panel
 * `commitSearchTokens`, `buildSnapshotFilterParams` `options.symbols`),
 * which a single query string cannot express. `name` is read
 * opportunistically when a row carries it (`MarketRow` always does);
 * rows typed at the minimal `{symbol, sector}` bound match on
 * symbol+sector only.
 */

/** Session-local breadth predicates (see `matchesBreadthKind`). */
export type SurfacedBreadthKind = "newHighs" | "newLows" | "upVolume" | "downVolume";

export interface SurfacedRowsFilters {
  sectors?: string[];
  themes?: string[];
  indexId?: string | null;
  symbolQuery?: string;
  /**
   * At most one session-local breadth predicate. Row fields are read
   * opportunistically (they are on `MarketRow`; minimal rows simply fail
   * closed while a kind is active).
   */
  breadthKind?: SurfacedBreadthKind | null;
}

const finiteNum = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * Per-row breadth membership mirroring the backend aggregates definition
 * (`api/market_screen/snapshot.py` `_breadth`, snapshot.py:1303-1321) so the
 * filtered set matches the count the strip shows:
 * - newHighs: close ≥ 52W high (non-inverted range, high52 > 0), or the
 *   server-derived `to52wHighPct` ≥ 0. NOT the session high — the backend
 *   counts the close touching the level.
 * - newLows: mirror (close ≤ 52W low, or `from52wLowPct` ≤ 0).
 * - up/downVolume: signed day change with volume ≥ average volume.
 * Missing/non-finite inputs never match (fail-closed, like every other
 * active dimension here).
 */
function matchesBreadthKind(row: Record<string, unknown>, kind: SurfacedBreadthKind): boolean {
  const close = finiteNum(row.close);
  const high52 = finiteNum(row.high52w);
  const low52 = finiteNum(row.low52w);
  const inverted = high52 != null && low52 != null && high52 <= low52;
  switch (kind) {
    case "newHighs": {
      const toHigh = finiteNum(row.to52wHighPct);
      return (
        (!inverted && close != null && high52 != null && high52 > 0 && close >= high52) ||
        (toHigh != null && toHigh >= 0)
      );
    }
    case "newLows": {
      const fromLow = finiteNum(row.from52wLowPct);
      return (
        (!inverted && close != null && low52 != null && low52 > 0 && close <= low52) ||
        (fromLow != null && fromLow <= 0)
      );
    }
    case "upVolume":
    case "downVolume": {
      const change = finiteNum(row.change);
      const volume = finiteNum(row.volume);
      const avgVolume = finiteNum(row.avgVolume);
      if (change == null || volume == null || avgVolume == null || volume < avgVolume) return false;
      return kind === "upVolume" ? change > 0 : change < 0;
    }
  }
}

export function surfacedRows<T extends { symbol: string; sector?: string | null }>(
  rows: readonly T[],
  filters: SurfacedRowsFilters,
  themeMembers?: ReadonlyMap<string, ReadonlySet<string>> | null,
  indexMembers?: ReadonlySet<string> | null,
): T[] {
  const sectorsActive = filters.sectors != null && filters.sectors.length > 0;
  const sectorSet = sectorsActive ? new Set(filters.sectors) : null;

  const themesActive = filters.themes != null && filters.themes.length > 0;
  let themeUnion: ReadonlySet<string> | null = null;
  if (themesActive) {
    if (themeMembers == null) return [];
    const union = new Set<string>();
    for (const name of filters.themes ?? []) {
      for (const symbol of themeMembers.get(name) ?? []) union.add(symbol);
    }
    themeUnion = union;
  }

  const indexActive = filters.indexId != null && filters.indexId !== "";
  if (indexActive && indexMembers == null) return [];

  const needle = (filters.symbolQuery ?? "").trim().toLowerCase();

  return rows.filter((row) => {
    // A null/absent sector is never a member of the active sector set.
    if (sectorSet && !(row.sector != null && sectorSet.has(row.sector))) return false;
    if (themeUnion && !themeUnion.has(row.symbol)) return false;
    if (indexActive && !indexMembers!.has(row.symbol)) return false;
    if (needle) {
      const name = (row as { name?: unknown }).name;
      const haystack =
        `${row.symbol ?? ""} ${typeof name === "string" ? name : ""} ${row.sector ?? ""}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    if (filters.breadthKind != null) {
      if (!matchesBreadthKind(row as unknown as Record<string, unknown>, filters.breadthKind)) return false;
    }
    return true;
  });
}
