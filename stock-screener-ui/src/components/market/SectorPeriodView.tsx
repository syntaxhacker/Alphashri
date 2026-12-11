/**
 * Market → Vis "Sector × period".
 *
 * Chart form: the D3 gallery "Heatmap" — one row per sector, one column per
 * return window, cell hue = the signed median of that cohort. Reference:
 * https://observablehq.com/@d3/gallery (Heatmap). One global extent spans
 * every period so columns stay comparable; the square-root fill curve keeps
 * small moves visible beside a large one while dimmed composites keep only
 * the extremes saturated. The number itself stays linear.
 */
import { For, Show, createMemo } from "solid-js";
import { Box, Text, ToolbarRow, useMediaQuery } from "@/ui";
import { alpha, VIZ_BG, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_SCALE_PNL, VIZ_TEXT } from "@/ui/palette";
import { compositeOver } from "@/utils/contrast";
import type { VisRenderProps } from "./MarketMapView";
import { VIS_EMPTY_CLASS } from "./vis/VisFrame";
import { formatSignedPct, medianFinite, vizPnlIndex } from "./vis/visScale";
import type { MarketRow } from "@/types/marketScreener";

const NEUTRAL_STOP = 4;
const EXTENT_FLOOR = 0.5;
/**
 * Dimming envelope: fills composite the raw stop over VIZ_PANEL at an alpha
 * that grows with |median|/extent. 0.65 is the strongest alpha emitted —
 * VIZ_TEXT still clears 4.5:1 on every stop there (worst case ≈4.95:1, the
 * saturated green stop), so one ink serves every cell with no scrim.
 */
export const SECTOR_PERIOD_ALPHA_MIN = 0.3;
export const SECTOR_PERIOD_ALPHA_MAX = 0.65;
/** "Communications" is the longest single sector word at the 390px label budget. */
export const SECTOR_LABEL_MAX_CHARS = 14;

export const SECTOR_PERIODS = [
  { id: "1D", label: "1D" },
  { id: "1W", label: "1W" },
  { id: "1M", label: "1M" },
] as const;
export type SectorPeriodId = (typeof SECTOR_PERIODS)[number]["id"];
const SECTOR_PERIOD_IDS: ReadonlySet<string> = new Set(SECTOR_PERIODS.map((p) => p.id));

export interface SectorPeriodCell {
  period: SectorPeriodId;
  /** Null when the cohort has no finite reading for this window. */
  median: number | null;
  /** Names actually used in the median, not the sector's full membership. */
  n: number;
}

export interface SectorPeriodRow {
  sector: string;
  /** Full sector membership, including rows with no usable reading. */
  n: number;
  cells: SectorPeriodCell[];
}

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

/** 1D median desc, nulls last, then name — backend `_sector_period` day_key order, shared by both paths. */
function sortSectorPeriodRows(rows: SectorPeriodRow[]): SectorPeriodRow[] {
  const day = (row: SectorPeriodRow) => row.cells[0]?.median ?? null;
  return rows.sort((a, b) => {
    const av = day(a);
    const bv = day(b);
    if (av === null) return bv === null ? a.sector.localeCompare(b.sector) : 1;
    if (bv === null) return -1;
    return bv - av || a.sector.localeCompare(b.sector);
  });
}

/**
 * Presentation mapping of the backend's `sector_period` aggregates (bare
 * rows array, a `{ rows, extent }` block, or the whole aggregates object
 * carrying `sector_period` — all shipped shapes). No median is computed
 * from rows here: cells render exactly as shipped, in the fixed 1D/1W/1M
 * column order, with a missing period as an honest null cell. Absent
 * aggregates yield no rows on this unfiltered path; the filtered path
 * re-aggregates rows via `sectorPeriodRowsFromRows` below instead.
 */
export function sectorPeriodRowsFromAggregates(input: unknown): SectorPeriodRow[] {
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
      if (SECTOR_PERIOD_IDS.has(period) && !byPeriod.has(period)) byPeriod.set(period, cell);
    }
    result.push({
      sector,
      n: countOf(raw.n),
      cells: SECTOR_PERIODS.map((period) => {
        const cell = byPeriod.get(period.id);
        return {
          period: period.id,
          median: cell && finite(cell.median) ? cell.median : null,
          n: cell ? countOf(cell.n) : 0,
        };
      }),
    });
  }

  return sortSectorPeriodRows(result);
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
): SectorPeriodRow[] {
  const bySector = new Map<string, MarketRow[]>();
  for (const row of rows ?? []) {
    if (!row || typeof row !== "object") continue;
    const sector = typeof row.sector === "string" ? row.sector.trim() : "";
    if (!sector) continue;
    const members = bySector.get(sector);
    if (members) members.push(row);
    else bySector.set(sector, [row]);
  }
  const periodValue = (period: SectorPeriodId, row: MarketRow): number | null | undefined =>
    period === "1D" ? row.change : period === "1W" ? row.perfW : row.perf1m;
  const result: SectorPeriodRow[] = [];
  for (const [sector, members] of bySector) {
    result.push({
      sector,
      n: members.length,
      cells: SECTOR_PERIODS.map((period) => {
        const values = members.map((row) => periodValue(period.id, row));
        return {
          period: period.id,
          median: medianFinite(values),
          n: values.filter((value): value is number => finite(value)).length,
        };
      }),
    });
  }
  return sortSectorPeriodRows(result);
}

/**
 * Backend extent when shipped (`aggregates.sector_period_extent`, an
 * `extent` sibling, or one on the `{ rows, extent }` block); `null` when
 * absent so the caller falls back to the max |median| over shipped cells.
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

/** The single zero-centred domain for every period column: max |median| over the shipped cells. */
export function sectorPeriodExtent(rows: readonly SectorPeriodRow[] | null | undefined): number {
  let extent = EXTENT_FLOOR;
  for (const row of rows ?? []) {
    for (const cell of row.cells ?? []) {
      if (finite(cell.median)) extent = Math.max(extent, Math.abs(cell.median));
    }
  }
  return extent;
}

/**
 * Dimmed VIZ_SCALE_PNL fill for a √-scaled median on the global extent.
 * Alpha grows with the curved magnitude (0.30 at centre → 0.65 at the
 * extremes), so near-zero cells sit close to the panel and only extremes
 * approach saturation. A missing median gets the page fill — the component
 * pairs it with a dashed border and "n/a" so it cannot read as a true zero.
 */
export function sectorPeriodColor(median: number | null, extent: number): string {
  if (!finite(median)) return VIZ_BG;
  const span = finite(extent) && extent > 0 ? extent : EXTENT_FLOOR;
  const magnitude = Math.sqrt(Math.min(Math.abs(median) / span, 1));
  const t = Math.sign(median) * magnitude;
  const index = vizPnlIndex(t);
  const alpha = SECTOR_PERIOD_ALPHA_MIN + (SECTOR_PERIOD_ALPHA_MAX - SECTOR_PERIOD_ALPHA_MIN) * magnitude;
  return compositeOver(VIZ_SCALE_PNL[index]!, VIZ_PANEL, alpha);
}

/** Legend gradient stops: the same dimmed family, alpha by distance from neutral. */
export function sectorPeriodLegendStops(): string[] {
  return VIZ_SCALE_PNL.map((stop, index) =>
    compositeOver(
      stop,
      VIZ_PANEL,
      SECTOR_PERIOD_ALPHA_MIN +
        (SECTOR_PERIOD_ALPHA_MAX - SECTOR_PERIOD_ALPHA_MIN) *
          (Math.abs(index - NEUTRAL_STOP) / NEUTRAL_STOP),
    ),
  );
}

/** Visible/title median text: "n/a" for a missing cohort, never a fabricated zero. */
const medianText = (median: number | null): string =>
  median === null ? "n/a" : formatSignedPct(median);

const rowKey = (sector: string): string => sector.toLowerCase().replace(/[^a-z0-9]+/g, "-");

const rowTitle = (row: SectorPeriodRow): string =>
  `${row.sector} · n ${row.n} · ` +
  row.cells.map((cell) => `${cell.period} median ${medianText(cell.median)} (n ${cell.n})`).join(" · ");

/**
 * Wrap at spaces only. A word wider than the budget stays whole on its own line:
 * the label column is sized to the longest real sector word, so no ellipsis is
 * needed — and the row title always carries the full name regardless.
 */
export function sectorLabelLines(name: string, maxCharsPerLine: number): string[] {
  const words = (typeof name === "string" ? name.trim() : "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = words[0]!;
  for (const word of words.slice(1)) {
    if (current.length + 1 + word.length <= maxCharsPerLine) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
}

export function SectorPeriodView(props: VisRenderProps) {
  // Unfiltered: universe-level aggregates. Filtered (left rail active):
  // re-aggregate the filtered rows, mirroring backend `_sector_period`,
  // with the extent recomputed over the filtered medians (the shipped
  // extent is whole-market).
  const sectors = createMemo(() =>
    props.hasActiveFilters
      ? sectorPeriodRowsFromRows(props.rows ?? [])
      : sectorPeriodRowsFromAggregates(props.aggregates),
  );
  const extent = createMemo(() =>
    props.hasActiveFilters
      ? sectorPeriodExtent(sectors())
      : (sectorPeriodAggregateExtent(props.aggregates) ?? sectorPeriodExtent(sectors())),
  );
  const stockCount = createMemo(() => sectors().reduce((sum, row) => sum + row.n, 0));
  const wide = useMediaQuery("(min-width: 640px)", true);
  const legendRampCss = `linear-gradient(to right, ${sectorPeriodLegendStops().join(", ")})`;
  const legendText = () =>
    `${formatSignedPct(-extent())} ← loss · 0 · gain → ${formatSignedPct(extent())}`;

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
          <Box
            className={VIS_EMPTY_CLASS}
            data-testid="sector-period-empty"
          >
            <Text span size="sm" c={VIZ_MUTED}>
              No sector period data.
            </Text>
          </Box>
        }
      >
        <Box
          className="grid flex-1 min-w-0 min-h-0 content-start gap-1 overflow-auto p-2"
          style={{
            "background-color": VIZ_PANEL,
            "grid-template-columns": "minmax(120px, 1.2fr) repeat(3, minmax(64px, 1fr))",
          }}
          data-testid="sector-period-grid"
        >
          <Text span size="xs" c={VIZ_MUTED} className="min-w-0 px-2">
            Sector
          </Text>
          <For each={SECTOR_PERIODS}>
            {(period) => (
              <Text
                span
                size="xs"
                c={VIZ_MUTED}
                className="min-w-0 text-center font-mono tabular-nums"
                data-testid={`sector-period-head-${period.id}`}
              >
                {period.label}
              </Text>
            )}
          </For>

          <For each={sectors()}>
            {(row) => {
              const key = () => rowKey(row.sector);
              return (
                <>
                  <Box
                    className="flex min-w-0 flex-wrap items-center gap-1 px-2"
                    title={rowTitle(row)}
                    data-testid={`sector-period-row-${key()}`}
                  >
                    <Text
                      span
                      size="xs"
                      fw={600}
                      c={VIZ_TEXT}
                      className="min-w-[104px] break-normal whitespace-normal leading-tight"
                      data-testid={`sector-period-label-${key()}`}
                    >
                      <For each={sectorLabelLines(row.sector, SECTOR_LABEL_MAX_CHARS)}>
                        {(line) => <span className="block">{line}</span>}
                      </For>
                    </Text>
                    <Text
                      span
                      size="xs"
                      c={VIZ_MUTED}
                      className="flex-shrink-0 font-mono tabular-nums"
                      data-testid={`sector-period-n-${key()}`}
                    >
                      n {row.n}
                    </Text>
                  </Box>
                  <For each={row.cells}>
                    {(cell) => {
                      const fill = () => sectorPeriodColor(cell.median, extent());
                      const missing = () => cell.median === null;
                      return (
                        <Box
                          className="flex h-9 min-w-0 items-center justify-center rounded-fin border"
                          title={`${row.sector} · ${cell.period} median ${medianText(cell.median)} (n ${cell.n})`}
                          role="img"
                          aria-label={`${row.sector} ${cell.period} median ${medianText(cell.median)} of ${cell.n}`}
                          data-testid={`sector-period-cell-${key()}-${cell.period}`}
                          data-median={cell.median === null ? "n/a" : cell.median.toFixed(4)}
                          data-n={cell.n}
                          data-fill={fill()}
                          style={{
                            "background-color": fill(),
                            "border-color": missing() ? VIZ_GRID : alpha(VIZ_BG, 0.8),
                            ...(missing() ? { "border-style": "dashed" } : {}),
                          }}
                        >
                          <Text
                            span
                            size="xs"
                            fw={600}
                            className="font-mono tabular-nums whitespace-nowrap"
                            style={{ color: VIZ_TEXT }}
                            data-testid={`sector-period-value-${key()}-${cell.period}`}
                          >
                            {medianText(cell.median)}
                          </Text>
                        </Box>
                      );
                    }}
                  </For>
                </>
              );
            }}
          </For>
        </Box>
      </Show>

      <Show
        when={wide()}
        fallback={
          <Box
            className="flex flex-shrink-0 flex-col gap-1 border-t px-2 py-1"
            style={{ "border-color": VIZ_GRID }}
            data-testid="sector-period-legend"
          >
            <Box className="flex items-center gap-2">
              <Box
                className="h-2 w-24 flex-shrink-0 rounded-fin"
                style={{ background: legendRampCss }}
                data-testid="sector-period-legend-ramp"
              />
              <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap" data-testid="sector-period-legend-text">
                {legendText()}
              </Text>
            </Box>
            <Text span size="xs" c={VIZ_MUTED} data-testid="sector-period-legend-note">
              median by sector · n = quoted names
            </Text>
          </Box>
        }
      >
        <ToolbarRow
          gap={8}
          wrap={false}
          className="h-8 flex-shrink-0 border-t px-2"
          style={{ "border-color": VIZ_GRID }}
          data-testid="sector-period-legend"
        >
          <Box
            className="h-2 w-24 flex-shrink-0 rounded-fin"
            style={{ background: legendRampCss }}
            data-testid="sector-period-legend-ramp"
          />
          <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap" data-testid="sector-period-legend-text">
            {legendText()}
          </Text>
          <Box className="flex-1 min-w-0" />
          <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap" data-testid="sector-period-legend-note">
            median by sector · n = quoted names
          </Text>
        </ToolbarRow>
      </Show>
    </Box>
  );
}
