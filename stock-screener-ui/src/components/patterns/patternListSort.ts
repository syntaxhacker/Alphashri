import type { SortEntry } from "@/components/common/TanStackTable";

/** Rail-sort key → seeded header sort for the pattern list table. */
export function sortingFor(sort?: string): SortEntry[] {
  if (sort === "newest") return [{ id: "bars_ago", desc: false }];
  if (sort === "range_pos") return [{ id: "range_pos", desc: true }];
  if (sort === "breakout") return [{ id: "breakout_score", desc: true }];
  // `distance` is client-ordered by absolute distance in `sortStreamedHits`;
  // seed no header sort so the table keeps that order.
  if (sort === "distance") return [];
  return [{ id: "confidence", desc: true }];
}

/** The rail Sort select's options, in display order. */
export const PATTERN_RAIL_SORT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "confidence", label: "Confidence" },
  { value: "newest", label: "Latest formed" },
  { value: "range_pos", label: "Near breakout" },
  { value: "breakout", label: "High conviction" },
  { value: "distance", label: "Closest to trigger" },
];

/**
 * Header column id → the label its header shows. Only used to name a
 * table-only sort honestly in the Filters modal; unknown ids fall back to
 * the raw id.
 */
const HEADER_COLUMN_LABELS: Record<string, string> = {
  symbol: "Symbol",
  pattern: "Pattern",
  confidence: "Score",
  breakout_score: "BO",
  direction: "Dir",
  status: "Status",
  quality: "Q",
  gap52w: "52W gap %",
  range_pos: "Pos %",
  bars_ago: "Age",
  price: "Price",
  chg: "Chg %",
  to_trigger: "To trigger",
};

/** True for a sortable pattern-list header column id (the URL `tsort=` allowlist). */
export function isHeaderSortColumn(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(HEADER_COLUMN_LABELS, id);
}

/**
 * Primary header sort → rail sort key, where one exists. This is the exact
 * inverse of `sortingFor` (seeded direction only); everything else is lossy:
 *
 * | header (primary)            | rail key     |
 * |-----------------------------|--------------|
 * | confidence desc             | confidence   |
 * | bars_ago asc                | newest       |
 * | range_pos desc              | range_pos    |
 * | breakout_score desc         | breakout     |
 * | (none)                      | distance     |
 * | confidence asc, bars_ago desc, range_pos asc, breakout_score asc, and
 *   every other column (symbol/pattern/price/chg/to_trigger/…) | — (no rail key) |
 *
 * Secondary sorters are dropped whenever a header sort is expressed as a
 * rail key: the rail has no multi-sort concept.
 */
export function railSortForSorting(sorting: readonly SortEntry[] | undefined): string | undefined {
  if (!sorting) return undefined;
  if (sorting.length === 0) return "distance";
  const primary = sorting[0];
  if (primary.id === "confidence" && primary.desc) return "confidence";
  if (primary.id === "bars_ago" && !primary.desc) return "newest";
  if (primary.id === "range_pos" && primary.desc) return "range_pos";
  if (primary.id === "breakout_score" && primary.desc) return "breakout";
  return undefined;
}

/** "`Age ▼`" / "`Score ▲`" for one header sort entry. */
export function headerSortLabel(entry: SortEntry): string {
  const label = HEADER_COLUMN_LABELS[entry.id] ?? entry.id;
  return `${label} ${entry.desc ? "▼" : "▲"}`;
}

/**
 * Pseudo rail-sort values for header sorts with no rail equivalent. They
 * exist only inside the Filters modal draft (never written to
 * `filters.sort` or the URL `tsort=` — see `resolvedRailSort`), so the modal
 * can show the table's current sort today instead of pretending the rail sort
 * is live.
 */
export const HEADER_SORT_PSEUDO_PREFIX = "__header__:";

export function headerSortPseudoValue(entry: SortEntry): string {
  return `${HEADER_SORT_PSEUDO_PREFIX}${entry.id}:${entry.desc ? "desc" : "asc"}`;
}

export function parseHeaderSortPseudo(value: string | undefined): SortEntry | undefined {
  if (!value || !value.startsWith(HEADER_SORT_PSEUDO_PREFIX)) return undefined;
  const rest = value.slice(HEADER_SORT_PSEUDO_PREFIX.length);
  const sep = rest.lastIndexOf(":");
  if (sep <= 0) return undefined;
  const direction = rest.slice(sep + 1);
  if (direction !== "desc" && direction !== "asc") return undefined;
  return { id: rest.slice(0, sep), desc: direction === "desc" };
}

export function isHeaderSortPseudo(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(HEADER_SORT_PSEUDO_PREFIX);
}

/** Honest label for a pseudo value, e.g. "`Age ▼ (table only)`". */
export function headerSortPseudoLabel(value: string): string {
  const entry = parseHeaderSortPseudo(value);
  return entry ? `${headerSortLabel(entry)} (table only)` : value;
}

/**
 * The Sort select option the Filters modal should show for a live header
 * sort: the rail key where the header maps exactly, otherwise a pseudo
 * option naming the header sort ("table only" — applying the modal keeps
 * the rail sort and the header sort as they are).
 */
export function sortOptionForSorting(
  sorting: readonly SortEntry[] | undefined,
): { value: string; label: string } {
  const rail = railSortForSorting(sorting);
  if (rail) {
    const option = PATTERN_RAIL_SORT_OPTIONS.find((o) => o.value === rail);
    return { value: rail, label: option?.label ?? rail };
  }
  const primary = sorting![0];
  return { value: headerSortPseudoValue(primary), label: `${headerSortLabel(primary)} (table only)` };
}

/**
 * The rail sort a modal draft may actually write on Apply. An untouched
 * seeded sort (the user never picked Sort in the modal) and a pseudo
 * table-only value both resolve back to the current rail sort, so applying
 * unrelated filters preserves the header sort instead of reseeding it; only
 * an explicitly picked rail key writes `filters.sort` (which reseeds the
 * header through the usual rail-change path in `usePatternListSorting`).
 */
export function resolvedRailSort(
  draftSort: string | undefined,
  currentSort: string | undefined,
  sortTouched: boolean,
): string | undefined {
  if (!sortTouched) return currentSort;
  return isHeaderSortPseudo(draftSort) ? currentSort : draftSort;
}
