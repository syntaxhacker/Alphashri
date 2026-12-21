import { For, Show, createMemo, createSignal, useContext } from "solid-js";
import { RouterContext, useNavigate } from "@solidjs/router";
import { Box, SegmentedControl, Text } from "@/ui";
import { VIZ_BG, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_SCALE_PNL, VIZ_TEXT } from "@/ui/palette";
import type { VisRenderProps } from "./MarketMapView";
import { VisEmpty, VisFrame, VisToolbar } from "./vis/VisFrame";
import { formatSignedPct, isFiniteNumber, robustScaleMax } from "./vis/visScale";

/**
 * Market → Vis "52W breadth": a horizontal bar chart (the D3 gallery "Bar
 * chart" form) drawn with ECharts-style CSS bars. One bar per sector, ranked
 * by the share of names sitting near a 52-week extreme. Colour comes from the
 * ECharts-style diverging P&L ramp in the palette — never a literal hue.
 */

export type BreadthMode = "high" | "low";

export const SECTOR_52W_BREADTH_OPTIONS = [
  { value: "high", label: "Near high", hint: "near high ≤5% of the 52-week high" },
  { value: "low", label: "Near low", hint: "near low ≤10% of the 52-week low" },
] as const;

export interface SectorBreadthRow {
  sector: string;
  /** Cohort the backend counted for both shares (names with a usable 52W reading). */
  n: number;
  /** Share of the cohort within 5% of its 52-week high, in percent (backend-defined cutoff). */
  nearHighPct: number;
  /** Share of the cohort within 10% of its 52-week low, in percent (backend-defined cutoff). */
  nearLowPct: number;
  medianChange: number | null;
}

/** One shipped `aggregates.sector_52w` row (backend B8, universe-level / pre-gate). */
export interface Sector52wAggregateRow {
  sector?: string | null;
  n?: number | null;
  near_high_pct?: number | null;
  nearHighPct?: number | null;
  near_low_pct?: number | null;
  nearLowPct?: number | null;
  median_change?: number | null;
  medianChange?: number | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const countOf = (value: unknown): number =>
  isFiniteNumber(value) ? Math.max(0, Math.trunc(value)) : 0;

/** Rank desc by the active mode's share; sector name asc breaks ties. */
export function sortSectorBreadth(
  rows: readonly SectorBreadthRow[],
  mode: BreadthMode,
): SectorBreadthRow[] {
  const key = mode === "low" ? "nearLowPct" : "nearHighPct";
  return [...rows].sort((a, b) => b[key] - a[key] || a.sector.localeCompare(b.sector));
}

/**
 * Presentation mapping of the backend's `sector_52w` aggregates (bare rows
 * array or the whole aggregates object carrying `sector_52w`). Shares and
 * the median render exactly as shipped — no cohort is re-filtered and no
 * share is re-derived from rows; a sector with no shipped share has no bar
 * to plot. Absent aggregates yield no rows (the view's empty state).
 */
export function sectorBreadthFromAggregates(input: unknown): SectorBreadthRow[] {
  let rawRows: unknown[] = [];
  if (Array.isArray(input)) {
    rawRows = input;
  } else if (isRecord(input)) {
    const block = input.sector_52w;
    if (Array.isArray(block)) rawRows = block;
    else if (isRecord(block) && Array.isArray(block.rows)) rawRows = block.rows;
    else if (Array.isArray(input.rows)) rawRows = input.rows;
  }

  const breadth: SectorBreadthRow[] = [];
  for (const raw of rawRows) {
    if (!isRecord(raw)) continue;
    const sector = typeof raw.sector === "string" ? raw.sector.trim() : "";
    if (!sector) continue;
    const nearHigh = isFiniteNumber(raw.near_high_pct)
      ? raw.near_high_pct
      : isFiniteNumber(raw.nearHighPct)
        ? raw.nearHighPct
        : null;
    const nearLow = isFiniteNumber(raw.near_low_pct)
      ? raw.near_low_pct
      : isFiniteNumber(raw.nearLowPct)
        ? raw.nearLowPct
        : null;
    // No shipped share on either side: nothing honest to plot (never 0/0).
    if (nearHigh === null && nearLow === null) continue;
    const medianChange = isFiniteNumber(raw.median_change)
      ? raw.median_change
      : isFiniteNumber(raw.medianChange)
        ? raw.medianChange
        : null;
    breadth.push({
      sector,
      n: countOf(raw.n),
      nearHighPct: nearHigh ?? 0,
      nearLowPct: nearLow ?? 0,
      medianChange,
    });
  }
  return sortSectorBreadth(breadth, "high");
}

/** Green half of the P&L ramp for "near high", red half for "near low". */
export function breadthBarColor(mode: BreadthMode, ratio: number): string {
  const t = isFiniteNumber(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const step = Math.round(t * 3);
  return mode === "high" ? VIZ_SCALE_PNL[5 + step]! : VIZ_SCALE_PNL[3 - step]!;
}

const pctText = (value: number): string => `${value.toFixed(1)}%`;
const rowKey = (sector: string): string => sector.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/**
 * Shared bar-length extent for the active measure: the largest shipped share
 * (floor 1), with a robust ceiling so one sector pinned near an extreme cannot
 * flatten every other bar. No dominating share leaves the plain max, so normal
 * data is unchanged; a bar past the ceiling clamps to the rail while its
 * printed percentage stays exact.
 */
export function sectorBreadthExtent(
  rows: readonly SectorBreadthRow[],
  mode: BreadthMode,
): number {
  const value = (row: SectorBreadthRow) => (mode === "high" ? row.nearHighPct : row.nearLowPct);
  return Math.max(1, robustScaleMax(rows.map(value)) ?? 0);
}

export function Sector52BreadthView(props: VisRenderProps) {
  // Same ruling as the sector-tailwind rows: `useNavigate` throws without a
  // Router ancestor, so bare renders (unit tests) get inert rows instead of
  // crashing; inside the app a row click drills into that sector's screener.
  const router = useContext(RouterContext);
  const navigate = router ? useNavigate() : undefined;
  const onSelectSector = navigate
    ? (sector: string) => navigate(`/screener/market?sector=${encodeURIComponent(sector)}`)
    : undefined;
  const [mode, setMode] = createSignal<BreadthMode>("high");
  // Universe-level aggregates only — the filtered rows are never re-aggregated.
  const breadth = createMemo(() => sectorBreadthFromAggregates(props.aggregates));
  const sortedBreadth = createMemo(() => sortSectorBreadth(breadth(), mode()));
  const rawExtent = createMemo(() =>
    Math.max(
      1,
      ...sortedBreadth().map((row) => (mode() === "high" ? row.nearHighPct : row.nearLowPct)),
    ),
  );
  const extent = createMemo(() => sectorBreadthExtent(sortedBreadth(), mode()));
  /** True only while the anti-dominance ceiling actually shortens the scale. */
  const extentCapped = createMemo(() => extent() < rawExtent());

  return (
    <VisFrame testId="sector-52w-breadth-view">
      <VisToolbar testId="sector-52w-breadth-toolbar">
        <SegmentedControl
          size="xs"
          value={mode()}
          data={SECTOR_52W_BREADTH_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          onChange={(value) => {
            if (value === "high" || value === "low") setMode(value);
          }}
          aria-label={`52-week breadth measure — ${SECTOR_52W_BREADTH_OPTIONS.map((option) => option.hint).join("; ")}`}
          data-testid="sector-52w-breadth-toggle"
        />
        <Box className="flex-1 min-w-0" />
        <Show when={extentCapped()}>
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            className="whitespace-nowrap"
            data-testid="sector-52w-breadth-scale-note"
          >
            scale capped at {pctText(extent())}
          </Text>
        </Show>
        <Text span size="xs" c={VIZ_MUTED} data-testid="sector-52w-breadth-count">
          {breadth().length} sectors
        </Text>
      </VisToolbar>

      <Show
        when={breadth().length > 0}
        fallback={<VisEmpty message="No 52-week breadth data." testId="sector-52w-breadth-empty" />}
      >
        <Box
          className="flex-1 min-w-0 min-h-0 flex flex-col overflow-auto gap-1 p-2"
          style={{ "background-color": VIZ_PANEL }}
          data-testid="sector-52w-breadth"
        >
          {/* Sector aggregates only — no single symbol exists to brand, so no logo is fabricated here. */}
          <For each={sortedBreadth()}>
            {(row) => {
              const key = () => rowKey(row.sector);
              const value = () => (mode() === "high" ? row.nearHighPct : row.nearLowPct);
              const ratio = () => value() / extent();
              const title = () =>
                `${row.sector} · n ${row.n} · near high ${pctText(row.nearHighPct)} · ` +
                `near low ${pctText(row.nearLowPct)} · median ${formatSignedPct(row.medianChange)}`;
              const selectSector = () => onSelectSector?.(row.sector);
              // Native button activation covers Enter/Space in a browser; the
              // keydown fires the drill exactly once (and in happy-dom tests).
              const onRowKeyDown = (event: KeyboardEvent) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                selectSector();
              };
              const rowContent = () => (
                <>
                  <Text
                    span
                    size="xs"
                    fw={600}
                    c={VIZ_TEXT}
                    title={row.sector}
                    className="w-[96px] sm:w-[140px] flex-shrink-0 whitespace-normal break-words leading-tight"
                  >
                    {row.sector}
                  </Text>
                  <Box className="relative h-4 min-w-[48px] flex-1">
                    <Box
                      className="absolute inset-y-1 rounded-fin"
                      style={{
                        left: "0%",
                        width: `${(ratio() * 100).toFixed(3)}%`,
                        "background-color": breadthBarColor(mode(), ratio()),
                      }}
                      data-testid={`sector-52w-bar-${key()}`}
                    />
                  </Box>
                  <Text
                    span
                    size="xs"
                    c={VIZ_TEXT}
                    className="w-12 flex-shrink-0 text-right font-mono tabular-nums"
                    data-testid={`sector-52w-pct-${key()}`}
                  >
                    {pctText(value())}
                  </Text>
                  <Text
                    span
                    size="xs"
                    c={VIZ_MUTED}
                    title={title()}
                    className="basis-full sm:basis-auto flex-shrink-0 text-right font-mono tabular-nums sm:text-left"
                    data-testid={`sector-52w-detail-${key()}`}
                  >
                    n={row.n} · near-low {pctText(row.nearLowPct)}
                  </Text>
                </>
              );
              const rowClass =
                "flex w-full flex-wrap items-center gap-2 rounded-fin border px-2 py-1";
              const rowStyle = { "border-color": VIZ_GRID, "background-color": VIZ_BG };
              return onSelectSector ? (
                <button
                  type="button"
                  title={title()}
                  class={`${rowClass} cursor-pointer text-left`}
                  style={rowStyle}
                  data-testid={`sector-52w-row-${key()}`}
                  onClick={selectSector}
                  onKeyDown={onRowKeyDown}
                >
                  {rowContent()}
                </button>
              ) : (
                <Box
                  title={title()}
                  className={rowClass}
                  style={rowStyle}
                  data-testid={`sector-52w-row-${key()}`}
                >
                  {rowContent()}
                </Box>
              );
            }}
          </For>
        </Box>
      </Show>
    </VisFrame>
  );
}
