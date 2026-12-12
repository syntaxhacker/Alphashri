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
 * (`src/types/marketScreener.ts`, `pctAvail`). A theme name absent from the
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

export interface SurfacedRowsFilters {
  sectors?: string[];
  themes?: string[];
  indexId?: string | null;
  symbolQuery?: string;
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
    return true;
  });
}
