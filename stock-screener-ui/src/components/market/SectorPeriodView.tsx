/**
 * Market → Vis "Sector × period": a thin wrapper over the shared
 * {@link SectorPeriodMatrix} grid (also behind the Rotation heatmap).
 *
 * This file owns only the Market data paths — backend `sector_period`
 * aggregates (unfiltered) and the filtered-rows recompute mirroring
 * backend `_sector_period` — plus the toolbar/footnote chrome. Colour,
 * per-period extents, sorting and the grid itself live in the matrix:
 * each column is normalised to its own max |median| (printed as "±x%" in
 * its header), there is no legend ramp, and cells backed by <3 names fade.
 */
import { Show, createMemo } from "solid-js";
import { Box, Text, ToolbarRow } from "@/ui";
import { VIZ_BG, VIZ_GRID, VIZ_MUTED, VIZ_TEXT } from "@/ui/palette";
import type { VisRenderProps } from "./MarketMapView";
import { VIS_EMPTY_CLASS } from "./vis/VisFrame";
import { medianFinite } from "./vis/visScale";
import type { MarketRow } from "@/types/marketScreener";
import {
  SectorPeriodMatrix,
  normalizeSectorPeriods,
  sortSectorPeriodRows,
  type SectorPeriodColumnInput,
  type SectorPeriodRow,
} from "./SectorPeriodMatrix";

export {
  SECTOR_LABEL_MAX_CHARS,
  SECTOR_PERIOD_EXTENT_FLOOR,
  SECTOR_PERIOD_SMALL_N_ALPHA,
  sectorLabelLines,
  sectorPeriodColor,
  sectorPeriodExtent,
  sectorPeriodExtents,
  sectorPeriodInkFor,
  sectorPeriodRowsFromReturns,
  sortSectorPeriodRows,
  type SectorPeriodCell,
  type SectorPeriodColumn,
  type SectorPeriodColumnInput,
  type SectorPeriodExtentMode,
  type SectorPeriodRow,
  type SectorPeriodSortDirection,
} from "./SectorPeriodMatrix";

export const SECTOR_PERIODS = [
  { id: "1D", label: "1D" },
  { id: "1W", label: "1W" },
  { id: "1M", label: "1M" },
] as const;
export type SectorPeriodId = (typeof SECTOR_PERIODS)[number]["id"];

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const countOf = (value: unknown): number =>
  finite(value) ? Math.max(0, Math.trunc(value)) : 0;

/**
 * One shipped `aggregates.sector_period` row (backend B8, universe-level /
 * pre-gate). `n` is the sector membership the backend counted; each cell's
 * `n` is the names actually used in that cell's median.
 */
export interface SectorPeriodAggregateRow {
  sector?: string | null;
  n?: number | null;
  cells?: readonly SectorPeriodAggregateCell[] | null;
}

export interface SectorPeriodAggregateCell {
  period?: string | null;
  median?: number | null;
  n?: number | null;
}

/**
 * Presentation mapping of the backend's `sector_period` aggregates (bare
 * rows array, a `{ rows, extent }` block, or the whole aggregates object
 * carrying `sector_period` — all shipped shapes). No median is computed
 * from rows here: cells render exactly as shipped, in the requested
 * column order (default 1D/1W/1M), with a missing period as an honest
 * null cell. Absent aggregates yield no rows on this unfiltered path;
 * the filtered path re-aggregates rows via `sectorPeriodRowsFromRows`.
 * Output is pre-sorted 1D desc (the Market default); the matrix re-sorts
 * interactively from there.
 */
export function sectorPeriodRowsFromAggregates(
  input: unknown,
  periods: readonly SectorPeriodColumnInput[] = SECTOR_PERIODS,
): SectorPeriodRow[] {
  const cols = normalizeSectorPeriods(periods);
  const ids: ReadonlySet<string> = new Set(cols.map((col) => col.id));
  let rawRows: unknown[] = [];
  if (Array.isArray(input)) {
    rawRows = input;
  } else if (isRecord(input)) {
    const block = input.sector_period;
    if (Array.isArray(block)) rawRows = block;
    else if (isRecord(block)) {
      if (Array.isArray(block.rows)) rawRows = block.rows;
      else if (Array.isArray(block.sector_period)) rawRows = block.sector_period;
      else if (Array.isArray(block.data)) rawRows = block.data;
    } else if (Array.isArray(input.rows)) rawRows = input.rows;
    else if (Array.isArray(input.data)) rawRows = input.data;
  }

  const result: SectorPeriodRow[] = [];
  for (const raw of rawRows) {
    if (!isRecord(raw)) continue;
    const sector = typeof raw.sector === "string" ? raw.sector.trim() : "";
    if (!sector) continue;
    const rawCells = Array.isArray(raw.cells) ? raw.cells : [];
    const byPeriod = new Map<string, Record<string, unknown>>();
    for (const cell of rawCells) {
      if (!isRecord(cell)) continue;
      const period = typeof cell.period === "string" ? cell.period.trim().toUpperCase() : "";
      if (ids.has(period) && !byPeriod.has(period)) byPeriod.set(period, cell);
    }
    result.push({
      sector,
      n: countOf(raw.n),
      cells: cols.map((col) => {
        const cell = byPeriod.get(col.id);
        return {
          period: col.id,
          median: cell && finite(cell.median) ? cell.median : null,
          n: cell ? countOf(cell.n) : 0,
        };
      }),
    });
  }

  return sortSectorPeriodRows(result, "1D", "desc");
}

/**
 * Filtered-path mirror of backend `_sector_period`
 * (`api/market_screen/snapshot.py`): rows group by trimmed sector
 * (`_rows_by_sector` — blank/non-string sectors are dropped entirely,
 * never bucketed "Unclassified" as `_sector_flow` does). Per period the
 * median runs over finite readings only — 1D: `change`, 1W: `perfW`
 * (backend `perf_w`, from TV `Perf.W`), 1M: `perf1m` (backend `perf_1m`,
 * from TV `Perf.1M`) — via `medianFinite`, whose semantics match backend
 * `_median_of`: sorted ascending, empty → null, even counts average the
 * two middles. Cell `n` is the finite count used in that median; row `n`
 * is full sector membership including non-finite readings.
 */
export function sectorPeriodRowsFromRows(
  rows: readonly MarketRow[] | null | undefined,
  periods: readonly SectorPeriodColumnInput[] = SECTOR_PERIODS,
): SectorPeriodRow[] {
  const cols = normalizeSectorPeriods(periods);
  const bySector = new Map<string, MarketRow[]>();
  for (const row of rows ?? []) {
    if (!row || typeof row !== "object") continue;
    const sector = typeof row.sector === "string" ? row.sector.trim() : "";
    if (!sector) continue;
    const members = bySector.get(sector);
    if (members) members.push(row);
    else bySector.set(sector, [row]);
  }
  const periodValue = (period: string, row: MarketRow): number | null | undefined =>
    period === "1D" ? row.change : period === "1W" ? row.perfW : period === "1M" ? row.perf1m : null;
  const result: SectorPeriodRow[] = [];
  for (const [sector, members] of bySector) {
    result.push({
      sector,
      n: members.length,
      cells: cols.map((col) => {
        const values = members.map((row) => periodValue(col.id, row));
        return {
          period: col.id,
          median: medianFinite(values),
          n: values.filter((value): value is number => finite(value)).length,
        };
      }),
    });
  }
  return sortSectorPeriodRows(result, "1D", "desc");
}

/**
 * Backend global extent when shipped (`aggregates.sector_period_extent`, an
 * `extent` sibling, or one on the `{ rows, extent }` block); `null` when
 * absent. Retained as a parser for shared-extent callers: the default
 * per-period colouring supersedes it — each column now scales to its own
 * max |median| over the displayed rows.
 */
export function sectorPeriodAggregateExtent(input: unknown): number | null {
  if (!isRecord(input)) return null;
  const candidates: unknown[] = [input.sector_period_extent, input.extent];
  if (isRecord(input.sector_period)) candidates.push(input.sector_period.extent);
  for (const value of candidates) {
    if (finite(value) && value > 0) return value;
  }
  return null;
}

export interface SectorPeriodViewProps extends VisRenderProps {
  /** Columns to show; defaults to the Market 1D/1W/1M trio. */
  periods?: readonly SectorPeriodColumnInput[];
  /** Initial sort column; defaults to "1D" desc (the historic Market order). */
  defaultPeriod?: string;
}

export function SectorPeriodView(props: SectorPeriodViewProps) {
  // Unfiltered: universe-level aggregates. Filtered (left rail active):
  // re-aggregate the filtered rows, mirroring backend `_sector_period`.
  // Per-period extents are recomputed by the matrix over whichever rows
  // are displayed, so both paths stay self-consistent.
  const cols = createMemo(() => normalizeSectorPeriods(props.periods ?? SECTOR_PERIODS));
  const sectors = createMemo(() =>
    props.hasActiveFilters
      ? sectorPeriodRowsFromRows(props.rows ?? [], cols())
      : sectorPeriodRowsFromAggregates(props.aggregates, cols()),
  );
  const stockCount = createMemo(() => sectors().reduce((sum, row) => sum + row.n, 0));

  return (
    <Box
      className="flex-1 min-w-0 min-h-0 flex flex-col"
      style={{ "background-color": VIZ_BG, color: VIZ_TEXT }}
      data-testid="sector-period-view"
    >
      <ToolbarRow
        gap={8}
        wrap={false}
        clip
        className="h-10 flex-shrink-0 border-b px-2"
        style={{ "border-color": VIZ_GRID }}
        data-testid="sector-period-toolbar"
      >
        <Text span size="xs" fw={600} c={VIZ_TEXT} className="whitespace-nowrap">
          Sector × period
        </Text>
        <Show when={props.hasActiveFilters && sectors().length > 0}>
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            className="whitespace-nowrap shrink-0"
            data-testid="sector-period-filtered-note"
          >
            Filtered subset · {props.rows?.length ?? 0} stocks
          </Text>
        </Show>
        <Box className="flex-1 min-w-0" />
        <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap" data-testid="sector-period-count">
          {sectors().length} sectors · {stockCount()} stocks
        </Text>
      </ToolbarRow>

      <Show
        when={sectors().length > 0}
        fallback={
          <Box className={VIS_EMPTY_CLASS} data-testid="sector-period-empty">
            <Text span size="sm" c={VIZ_MUTED}>
              No sector period data.
            </Text>
          </Box>
        }
      >
        <SectorPeriodMatrix
          rows={sectors()}
          periods={cols()}
          defaultPeriod={props.defaultPeriod ?? "1D"}
          testIdPrefix="sector-period"
          firstColumnLabel="Sector"
          className="flex-1 min-h-0"
          capExtent
        />
      </Show>

      <Box
        className="flex flex-shrink-0 items-center gap-2 border-t px-2 py-1"
        style={{ "border-color": VIZ_GRID }}
        data-testid="sector-period-note"
      >
        <Text span size="xs" c={VIZ_MUTED} data-testid="sector-period-note-text">
          median by sector · n = quoted names · colour scaled per column (see ± in headers) · (cap) = scale capped at p90
        </Text>
      </Box>
    </Box>
  );
}
