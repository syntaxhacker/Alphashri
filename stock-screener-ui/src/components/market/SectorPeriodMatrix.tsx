/**
 * Shared Sector × Period DOM grid behind Market "Sector × period" and the
 * Rotation multi-period heatmap. One row per sector/group, one column per
 * return period; the signed value is printed in every cell (self-legending)
 * and each column is normalised to its own extent — shown as "±x%" in the
 * column header — so a wide 1Y column cannot wash a quiet 1D column pale.
 *
 * Colour is the solid VIZ_SCALE_PNL ramp: a linear position between the
 * per-period max |median| bounds picks a stop directly (no √ curve, no
 * alpha compositing). Cells backed by fewer than three names fade their
 * fill layer to {@link SECTOR_PERIOD_SMALL_N_ALPHA} so singletons do not
 * shout; the value ink is re-picked against the faded fill and stays at
 * full strength.
 */
import { For, Show, createMemo, createSignal } from "solid-js";
import {
  alpha,
  PRIMARY,
  TEXT_ON_ACCENT,
  VIZ_BG,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_SCALE_PNL,
  VIZ_TEXT,
} from "@/ui/palette";
import { compositeOver, pickTextColor } from "@/utils/contrast";
import { formatSignedPct, robustScaleMax, vizPnlIndex } from "./vis/visScale";
import { ROTATION_PERIODS, type RotationRow } from "@/types/rotation";
import { useVerticalScrollCue } from "@/components/sector/rotation/useVerticalScrollCue";

export const SECTOR_PERIOD_EXTENT_FLOOR = 0.5;
/** Fill opacity for cells whose median rests on fewer than three names. */
export const SECTOR_PERIOD_SMALL_N_ALPHA = 0.45;
/** "Communications" is the longest single sector word at the label budget. */
export const SECTOR_LABEL_MAX_CHARS = 14;

export interface SectorPeriodCell {
  period: string;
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
  /** Stable row id (RotationRow.id); Market rows leave this unset. */
  id?: string;
}

export interface SectorPeriodColumn {
  id: string;
  label: string;
}

export type SectorPeriodColumnInput = string | { id: string; label?: string };
export type SectorPeriodSortDirection = "asc" | "desc";
export type SectorPeriodExtentMode = "per-period" | "shared";

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const countOf = (value: unknown): number =>
  finite(value) ? Math.max(0, Math.trunc(value)) : 0;

export function normalizeSectorPeriods(
  periods: readonly SectorPeriodColumnInput[] | null | undefined,
): SectorPeriodColumn[] {
  const seen = new Set<string>();
  const cols: SectorPeriodColumn[] = [];
  for (const period of periods ?? []) {
    const id = typeof period === "string" ? period.trim().toUpperCase() : period?.id?.trim().toUpperCase() ?? "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    cols.push({ id, label: typeof period === "string" ? id : period.label?.trim() || id });
  }
  return cols.length > 0 ? cols : [{ id: "1D", label: "1D" }];
}

/** Global max |median| over every cell (the shared-mode domain); floor 0.5. */
export function sectorPeriodExtent(rows: readonly SectorPeriodRow[] | null | undefined): number {
  let extent = SECTOR_PERIOD_EXTENT_FLOOR;
  for (const row of rows ?? []) {
    for (const cell of row.cells ?? []) {
      if (finite(cell.median)) extent = Math.max(extent, Math.abs(cell.median));
    }
  }
  return extent;
}

/** Per-column max |median|: each period normalised to its own domain. */
export function sectorPeriodExtents(
  rows: readonly SectorPeriodRow[] | null | undefined,
  periods: readonly SectorPeriodColumnInput[] | null | undefined,
): Record<string, number> {
  const extents: Record<string, number> = {};
  for (const col of normalizeSectorPeriods(periods)) extents[col.id] = SECTOR_PERIOD_EXTENT_FLOOR;
  for (const row of rows ?? []) {
    for (const cell of row.cells ?? []) {
      if (!finite(cell.median)) continue;
      const id = cell.period.toUpperCase();
      if (id in extents) extents[id] = Math.max(extents[id]!, Math.abs(cell.median));
    }
  }
  return extents;
}

/**
 * Anti-dominance variant of {@link sectorPeriodExtents}: a column's extent is
 * clamped to a robust ceiling (p90 of its |medians|) when one sector's median
 * dwarfs the rest, so the other cells keep their colour spread. Without a
 * dominating cell each column keeps its exact max. Cell text is untouched.
 */
export function sectorPeriodCappedExtents(
  rows: readonly SectorPeriodRow[] | null | undefined,
  periods: readonly SectorPeriodColumnInput[] | null | undefined,
): Record<string, number> {
  const extents = sectorPeriodExtents(rows, periods);
  for (const col of normalizeSectorPeriods(periods)) {
    const magnitudes: number[] = [];
    for (const row of rows ?? []) {
      for (const cell of row.cells ?? []) {
        if (cell.period.toUpperCase() === col.id && finite(cell.median)) {
          magnitudes.push(Math.abs(cell.median));
        }
      }
    }
    const robust = robustScaleMax(magnitudes);
    if (robust !== null) {
      extents[col.id] = Math.max(SECTOR_PERIOD_EXTENT_FLOOR, robust);
    }
  }
  return extents;
}

/**
 * Solid VIZ_SCALE_PNL fill: linear position of `median` inside
 * ±`extent`, clamped, mapped straight to a stop. A missing median gets
 * the page fill — the cell pairs it with a dashed border and "n/a" so it
 * cannot read as a true zero.
 */
export function sectorPeriodColor(median: number | null, extent: number): string {
  if (!finite(median)) return VIZ_BG;
  const span = finite(extent) && extent > 0 ? extent : SECTOR_PERIOD_EXTENT_FLOOR;
  const t = Math.max(-1, Math.min(1, median / span));
  return VIZ_SCALE_PNL[vizPnlIndex(t)]!;
}

/**
 * Value ink for a cell fill. Pure-white TEXT_ON_ACCENT is the light anchor
 * (the market-treemap / sector-heatmap pattern): on the mid ramp stops it
 * is the only light ink clearing 4.5:1, where VIZ_TEXT falls just short.
 * Faded small-n fills are judged at their composited colour over the panel.
 */
export function sectorPeriodInkFor(fill: string, faded: boolean): string {
  const effective = faded ? compositeOver(fill, VIZ_PANEL, SECTOR_PERIOD_SMALL_N_ALPHA) : fill;
  return pickTextColor(effective, TEXT_ON_ACCENT, VIZ_BG);
}

/** Sort by one period column: nulls last in both directions, then name, then input order. */
export function sortSectorPeriodRows(
  rows: readonly SectorPeriodRow[],
  periodId = "1D",
  direction: SectorPeriodSortDirection = "desc",
): SectorPeriodRow[] {
  const valueOf = (row: SectorPeriodRow): number | null => {
    const cell =
      row.cells?.find((entry) => entry.period.toUpperCase() === periodId.toUpperCase()) ??
      row.cells?.[0];
    return cell && finite(cell.median) ? cell.median : null;
  };
  return rows
    .map((row, index) => ({ row, index, value: valueOf(row) }))
    .sort((a, b) => {
      if (a.value === null && b.value === null) {
        return a.row.sector.localeCompare(b.row.sector) || a.index - b.index;
      }
      if (a.value === null) return 1;
      if (b.value === null) return -1;
      if (a.value !== b.value) return direction === "desc" ? b.value - a.value : a.value - b.value;
      return a.row.sector.localeCompare(b.row.sector) || a.index - b.index;
    })
    .map((entry) => entry.row);
}

/**
 * Rotation adapter: RotationRow returns (1D…1Y) become matrix cells in
 * `ROTATION_PERIODS` order, sector = group name, row n = members, cell n =
 * covered (falling back to members) when the return is finite. Missing or
 * non-finite returns become honest null cells. Input order is preserved;
 * the matrix applies its default-period sort on render.
 */
export function sectorPeriodRowsFromReturns(
  rows: readonly RotationRow[] | null | undefined,
): SectorPeriodRow[] {
  const result: SectorPeriodRow[] = [];
  for (const row of rows ?? []) {
    if (!row || typeof row !== "object") continue;
    const sector = typeof row.name === "string" ? row.name.trim() : "";
    if (!sector) continue;
    const n = countOf(row.members);
    const covered = finite(row.covered) ? countOf(row.covered) : null;
    const cellN = covered ?? n;
    result.push({
      sector,
      n,
      id: typeof row.id === "string" && row.id ? row.id : undefined,
      cells: ROTATION_PERIODS.map((period) => {
        const value = row.returns?.[period];
        return finite(value)
          ? { period, median: value, n: cellN }
          : { period, median: null, n: 0 };
      }),
    });
  }
  return result;
}

/**
 * Wrap at spaces only. A word wider than the budget stays whole on its own
 * line; kept as the shared pure helper for label budgets and tests.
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

const medianText = (median: number | null): string =>
  finite(median) ? formatSignedPct(median) : "n/a";

const slugKey = (sector: string): string =>
  sector.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export interface SectorPeriodMatrixProps {
  rows: readonly SectorPeriodRow[];
  periods: readonly SectorPeriodColumnInput[];
  /** Column sorted desc on mount when neither sort signal has been touched. */
  defaultPeriod?: string;
  /** "per-period" (default) normalises each column to its own max |median|. */
  extentMode?: SectorPeriodExtentMode;
  /** Clamp each per-period extent to a robust ceiling (Market's anti-dominance). */
  capExtent?: boolean;
  /** Shared-mode domain override; absence computes the global max over rows. */
  sharedExtent?: number | null;
  testIdPrefix?: string;
  /** Scroller testid override (Rotation keeps its `…-rows` id). */
  scrollerTestId?: string;
  /** Label testid prefix override (Rotation keeps its `…-name-…` id). */
  labelTestIdPrefix?: string;
  /** Row testid key; defaults to row.id, else the slugified sector name. */
  rowKey?: (row: SectorPeriodRow) => string;
  firstColumnLabel?: string;
  emptyText?: string;
  className?: string;
  /** Rotation selection: rows become buttons keyed by row.id. */
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  showScrollCue?: boolean;
}

export function SectorPeriodMatrix(props: SectorPeriodMatrixProps) {
  const cols = createMemo(() => normalizeSectorPeriods(props.periods));
  const prefix = () => props.testIdPrefix ?? "sector-period";
  const [sortPeriod, setSortPeriod] = createSignal<string | undefined>(undefined);
  const [sortDir, setSortDir] = createSignal<SectorPeriodSortDirection>("desc");
  const activePeriod = () => {
    const list = cols();
    if (sortPeriod() && list.some((col) => col.id === sortPeriod())) return sortPeriod()!;
    if (props.defaultPeriod && list.some((col) => col.id === props.defaultPeriod)) {
      return props.defaultPeriod;
    }
    return list[0]!.id;
  };
  const sortedRows = createMemo(() =>
    sortSectorPeriodRows(props.rows ?? [], activePeriod(), sortDir()),
  );
  const extents = createMemo<Record<string, number>>(() => {
    if (props.extentMode === "shared") {
      const span =
        finite(props.sharedExtent) && props.sharedExtent! > 0
          ? props.sharedExtent!
          : sectorPeriodExtent(props.rows ?? []);
      return Object.fromEntries(cols().map((col) => [col.id, span]));
    }
    return props.capExtent
      ? sectorPeriodCappedExtents(props.rows ?? [], cols())
      : sectorPeriodExtents(props.rows ?? [], cols());
  });
  /**
   * Columns whose drawn colour domain is actually clamped (never the text):
   * only computed when the caller opts in, so Rotation stays untouched.
   */
  const cappedColumns = createMemo<Record<string, number>>(() => {
    if (!props.capExtent || props.extentMode === "shared") return {};
    const raw = sectorPeriodExtents(props.rows ?? [], cols());
    const capped = extents();
    const result: Record<string, number> = {};
    for (const col of cols()) {
      if ((capped[col.id] ?? 0) < (raw[col.id] ?? 0)) result[col.id] = raw[col.id]!;
    }
    return result;
  });
  const cue = useVerticalScrollCue();
  const template = () => `180px repeat(${cols().length}, minmax(72px, 120px))`;

  const onHeadClick = (id: string) => {
    if (id === activePeriod()) {
      setSortPeriod(id);
      setSortDir((dir) => (dir === "desc" ? "asc" : "desc"));
    } else {
      setSortPeriod(id);
      setSortDir("desc");
    }
  };

  const cellFor = (row: SectorPeriodRow, periodId: string): SectorPeriodCell =>
    row.cells?.find((cell) => cell.period.toUpperCase() === periodId.toUpperCase()) ?? {
      period: periodId,
      median: null,
      n: 0,
    };

  const rowTitle = (row: SectorPeriodRow): string =>
    `${row.sector} · n ${row.n} · ` +
    cols()
      .map((col) => {
        const cell = cellFor(row, col.id);
        return `${col.id} median ${medianText(cell.median)} (n ${cell.n})`;
      })
      .join(" · ");

  const extentText = (extent: number): string =>
    `±${formatSignedPct(extent).replace(/^\+/, "")}`;

  const cellNode = (row: SectorPeriodRow, key: string, periodId: string) => {
    const cell = cellFor(row, periodId);
    const missing = !finite(cell.median);
    const fill = sectorPeriodColor(missing ? null : cell.median, extents()[periodId]!);
    const faded = !missing && cell.n < 3;
    const ink = missing ? VIZ_MUTED : sectorPeriodInkFor(fill, faded);
    return (
      <span
        class="relative flex h-7 min-w-0 items-center justify-center overflow-hidden rounded-fin border"
        title={`${row.sector} · ${periodId} median ${medianText(cell.median)} (n ${cell.n})`}
        role={props.onSelect ? undefined : "img"}
        aria-label={
          props.onSelect
            ? undefined
            : `${row.sector} ${periodId} median ${medianText(cell.median)} of ${cell.n}`
        }
        data-testid={`${prefix()}-cell-${key}-${periodId}`}
        data-median={missing ? "n/a" : (cell.median as number).toFixed(4)}
        data-n={cell.n}
        data-fill={fill}
        data-faded={faded ? "true" : undefined}
        style={{
          "border-color": missing ? VIZ_GRID : alpha(VIZ_BG, 0.8),
          ...(missing ? { "border-style": "dashed" } : {}),
        }}
      >
        <span
          aria-hidden="true"
          class="absolute inset-0"
          style={{
            "background-color": fill,
            opacity: faded ? SECTOR_PERIOD_SMALL_N_ALPHA : 1,
          }}
        />
        <span
          class="relative whitespace-nowrap font-mono text-ui-micro font-semibold tabular-nums"
          style={{ color: ink }}
          data-testid={`${prefix()}-value-${key}-${periodId}`}
        >
          {medianText(cell.median)}
        </span>
      </span>
    );
  };

  const rowContent = (row: SectorPeriodRow, key: string) => (
    <>
      <span class="flex min-w-0 items-center gap-1">
        <span
          class="min-w-0 truncate text-ui-micro font-semibold"
          style={{ color: VIZ_TEXT }}
          title={row.sector}
          data-testid={`${props.labelTestIdPrefix ?? `${prefix()}-label`}-${key}`}
        >
          {row.sector}
        </span>
        <span
          class="flex-shrink-0 font-mono text-ui-micro tabular-nums"
          style={{ color: VIZ_MUTED }}
          data-testid={`${prefix()}-n-${key}`}
        >
          n {row.n}
        </span>
      </span>
      <For each={cols()}>{(col) => cellNode(row, key, col.id)}</For>
    </>
  );

  const rowStyle = (selected: boolean): Record<string, string> => ({
    display: "grid",
    "grid-template-columns": template(),
    "grid-column": "1 / -1",
    "align-items": "center",
    gap: "4px",
    ...(selected
      ? { "background-color": alpha(PRIMARY, 0.1), "box-shadow": `inset 2px 0 0 ${PRIMARY}` }
      : {}),
  });

  return (
    <div
      data-testid={prefix()}
      class={`relative flex min-w-0 flex-col ${props.className ?? ""}`}
      style={{ "background-color": VIZ_PANEL, color: VIZ_TEXT }}
    >
      <div
        data-testid={`${prefix()}-header`}
        class="grid shrink-0 items-center gap-1 border-b px-2 py-1"
        style={{
          "grid-template-columns": template(),
          "border-color": VIZ_GRID,
          "background-color": VIZ_PANEL,
        }}
      >
        <span
          class="min-w-0 truncate text-ui-micro font-semibold"
          style={{ color: VIZ_MUTED }}
        >
          {props.firstColumnLabel ?? "Sector"}
        </span>
        <For each={cols()}>
          {(col) => {
            const active = () => col.id === activePeriod();
            const arrow = () => (active() ? (sortDir() === "desc" ? "▼" : "▲") : "");
            return (
              <div
                class="min-w-0"
                role="columnheader"
                aria-sort={
                  active() ? (sortDir() === "desc" ? "descending" : "ascending") : undefined
                }
              >
                <button
                  type="button"
                  class="flex w-full min-w-0 cursor-pointer flex-col items-center justify-center gap-0 border-0 bg-transparent px-1 py-[2px] leading-tight"
                  style={{ color: active() ? VIZ_TEXT : VIZ_MUTED }}
                  title={`Sort by ${col.id} ${active() && sortDir() === "asc" ? "descending" : "ascending"}${
                    cappedColumns()[col.id]
                      ? ` · scale capped at ${extentText(extents()[col.id]!)}`
                      : ""
                  }`}
                  aria-label={`Sort by ${col.id}`}
                  data-sort-period={col.id}
                  data-sort-direction={active() ? sortDir() : undefined}
                  onClick={() => onHeadClick(col.id)}
                  data-testid={`${prefix()}-head-${col.id}`}
                >
                  <span class="font-mono text-ui-micro font-semibold tabular-nums">
                    {col.label} <span aria-hidden="true">{arrow()}</span>
                  </span>
                  <span
                    class="font-mono text-ui-micro tabular-nums"
                    style={{ color: VIZ_MUTED }}
                    data-testid={`${prefix()}-head-extent-${col.id}`}
                  >
                    {extentText(extents()[col.id]!)}
                    {cappedColumns()[col.id] ? " (cap)" : ""}
                  </span>
                </button>
              </div>
            );
          }}
        </For>
      </div>

      <div
        ref={cue.setRef}
        data-testid={props.scrollerTestId ?? `${prefix()}-grid`}
        class="min-h-0 flex-1 overflow-auto"
      >
        <div
          class="grid content-start gap-1 p-2"
          style={{ "grid-template-columns": template() }}
        >
          <For each={sortedRows()}>
            {(row) => {
              const key = props.rowKey?.(row) ?? row.id ?? slugKey(row.sector);
              const selected = () =>
                props.selectedId != null && row.id != null && row.id === props.selectedId;
              const select = () => {
                if (props.onSelect && row.id) props.onSelect(row.id);
              };
              const onRowKeyDown = (event: KeyboardEvent) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                // Cancel the native button activation so the selection fires exactly once.
                event.preventDefault();
                select();
              };
              return props.onSelect ? (
                <button
                  type="button"
                  class="w-full min-w-0 cursor-pointer border-0 bg-transparent px-0 py-[2px] text-left"
                  style={rowStyle(selected())}
                  title={rowTitle(row)}
                  data-testid={`${prefix()}-row-${key}`}
                  data-active={selected() ? "true" : undefined}
                  aria-pressed={selected()}
                  onClick={select}
                  onKeyDown={onRowKeyDown}
                >
                  {rowContent(row, key)}
                </button>
              ) : (
                <div
                  class="min-w-0 py-[2px]"
                  style={rowStyle(false)}
                  title={rowTitle(row)}
                  data-testid={`${prefix()}-row-${key}`}
                >
                  {rowContent(row, key)}
                </div>
              );
            }}
          </For>
          <Show when={sortedRows().length === 0}>
            <div
              class="py-3 text-center text-ui-micro"
              style={{ color: VIZ_MUTED, "grid-column": "1 / -1" }}
              data-testid={`${prefix()}-empty`}
            >
              {props.emptyText ?? "No sector period data."}
            </div>
          </Show>
        </div>
      </div>

      <Show when={Object.keys(cappedColumns()).length > 0}>
        <div
          class="px-2 pb-1 text-ui-micro leading-tight"
          style={{ color: VIZ_MUTED }}
          data-testid={`${prefix()}-scale-note`}
        >
          (cap) colour scale capped at p90 ·{" "}
          {cols()
            .filter((col) => cappedColumns()[col.id])
            .map((col) => `${col.id} raw ${extentText(cappedColumns()[col.id]!)}`)
            .join(" · ")}
        </div>
      </Show>

      <Show when={props.showScrollCue && cue.overflowing() && !cue.atEnd()}>
        <div
          data-testid={`${prefix()}-scroll-cue`}
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center bg-gradient-to-t from-fin-bg via-fin-bg/90 to-transparent pb-0.5 pt-3 text-ui-micro font-semibold"
          style={{ color: VIZ_MUTED }}
        >
          Scroll ↓
        </div>
      </Show>
    </div>
  );
}
