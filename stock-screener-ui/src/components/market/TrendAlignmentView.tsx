/**
 * Market → Vis "Trend alignment".
 *
 * Chart form: the D3 gallery "Dot matrix" / "Heatmap" — a compact matrix of
 * discrete states, one row per stock, with three MA-status dots, a rank count
 * and a signed day change. Reference:
 * https://observablehq.com/@d3/gallery (Dot matrix plot and Heatmap).
 * Data inks come from VIZ_*; none of the app's amber chrome is reused here.
 */
import { For, Show, createMemo, createSignal } from "solid-js";
import { Box, Text, ToolbarRow } from "@/ui";
import { VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { displaySymbol } from "@/config/tvSymbols";
import { hasLogo, symbolLogoUrl } from "@/config/logos";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VIS_EMPTY_CLASS } from "./vis/VisFrame";
import { formatSignedPct } from "./vis/visScale";

export { formatSignedPct as formatTrendChange } from "./vis/visScale";

export type MaState = "above" | "below" | "null";
export type TrendFilter = "all" | "3/3" | "2+" | "below200";

export const MA_PERIODS = [20, 50, 200] as const;
export const TREND_ROW_LIMIT = 150;
/** Hard ceiling for the incremental reveal — beyond this the matrix stops growing. */
export const TREND_ROW_MAX = 600;

export const TREND_FILTERS: ReadonlyArray<{ value: TrendFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "3/3", label: "3/3" },
  { value: "2+", label: "2+" },
  { value: "below200", label: "below 200" },
];

export interface TrendAlignmentRow {
  symbol: string;
  /** TradingView logoid (slug) for the stored logo; null when absent. */
  logoid: string | null;
  /** Finite day change in percent; null when the source has no quote. */
  change: number | null;
  /** MA states in MA_PERIODS order: 20-day, 50-day, 200-day. */
  states: MaState[];
  /** How many MAs the close sits above; a missing MA counts as neither. */
  count: number;
  label: string;
  /** False when all three MAs are missing — there is nothing to align. */
  hasData: boolean;
}

const EMPTY: MarketRow[] = [];

const finite = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function maState(close: number | null | undefined, ma: number | null | undefined): MaState {
  const price = finite(close);
  const average = finite(ma);
  if (price === null || average === null) return "null";
  return price > average ? "above" : "below";
}

export function toAlignmentRow(row: MarketRow): TrendAlignmentRow {
  const states = MA_PERIODS.map((period) =>
    maState(row?.close, row?.[`sma${period}` as "sma20" | "sma50" | "sma200"]),
  );
  const count = states.filter((state) => state === "above").length;
  return {
    symbol: typeof row?.symbol === "string" ? row.symbol : "",
    logoid: typeof row?.logoid === "string" ? row.logoid : null,
    change: finite(row?.change),
    states,
    count,
    label: `${count}/${MA_PERIODS.length}`,
    hasData: states.some((state) => state !== "null"),
  };
}

/** Count desc, then 1D change desc; symbol breaks ties so the order is stable. */
export function sortTrendRows(rows: TrendAlignmentRow[]): TrendAlignmentRow[] {
  const changeOf = (value: number | null) => (value === null ? Number.NEGATIVE_INFINITY : value);
  return [...(rows ?? [])].sort(
    (a, b) =>
      b.count - a.count ||
      changeOf(b.change) - changeOf(a.change) ||
      String(a.symbol ?? "").localeCompare(String(b.symbol ?? "")),
  );
}

export function filterTrendRows(rows: TrendAlignmentRow[], filter: TrendFilter): TrendAlignmentRow[] {
  const safe = rows ?? [];
  switch (filter) {
    case "3/3":
      return safe.filter((row) => row.count === MA_PERIODS.length);
    case "2+":
      return safe.filter((row) => row.count >= 2);
    // "below 200" is the bearish leg: close at or under the 200-day average.
    case "below200":
      return safe.filter((row) => row.states[MA_PERIODS.length - 1] === "below");
    default:
      return safe;
  }
}

export function trendDotColor(state: MaState): string {
  if (state === "above") return VIZ_UP;
  if (state === "below") return VIZ_DOWN;
  return VIZ_MUTED;
}

/** Tier ink for breadth bars/headers: majority-above tiers read bullish. */
export function tierColor(count: number): string {
  return count >= 2 ? VIZ_UP : VIZ_DOWN;
}

export function tierOpacity(count: number): number {
  return count === 3 || count === 0 ? 1 : 0.55;
}

const stateLabel = (state: MaState) => (state === "null" ? "n/a" : state);

function changeColor(value: number | null): string {
  if (value === null) return VIZ_MUTED;
  return value > 0 ? VIZ_UP : value < 0 ? VIZ_DOWN : VIZ_TEXT;
}

/**
 * A row is a native button so Enter/Space open the chart and a screen reader
 * announces the symbol; the dots carry text alternatives, not colour alone.
 */
export function TrendAlignmentView(props: VisRenderProps) {
  const [filter, setFilter] = createSignal<TrendFilter>("all");
  const [limit, setLimit] = createSignal(TREND_ROW_LIMIT);

  const aligned = createMemo(() =>
    sortTrendRows(
      (props.rows ?? EMPTY)
        .map(toAlignmentRow)
        .filter((row) => row.hasData && row.symbol.trim() !== ""),
    ),
  );
  const filtered = createMemo(() => filterTrendRows(aligned(), filter()));
  const shown = createMemo(() => filtered().slice(0, limit()));
  const filterCounts = createMemo(() => {
    const all = aligned();
    return {
      all: all.length,
      "3/3": all.filter((row) => row.count === MA_PERIODS.length).length,
      "2+": all.filter((row) => row.count >= 2).length,
      below200: all.filter((row) => row.states[MA_PERIODS.length - 1] === "below").length,
    } as Record<TrendFilter, number>;
  });
  const breadth = createMemo(() => {
    const all = aligned();
    const byCount = [0, 0, 0, 0];
    const aboveMa = [0, 0, 0];
    for (const row of all) {
      byCount[row.count] = (byCount[row.count] ?? 0) + 1;
      row.states.forEach((state, index) => {
        if (state === "above") aboveMa[index] = (aboveMa[index] ?? 0) + 1;
      });
    }
    return { total: all.length, byCount, aboveMa };
  });
  const groups = createMemo(() => {
    const totals = new Map<number, number>();
    for (const row of filtered()) totals.set(row.count, (totals.get(row.count) ?? 0) + 1);
    const out: Array<{ count: number; total: number; rows: TrendAlignmentRow[] }> = [];
    for (const row of shown()) {
      const last = out[out.length - 1];
      if (last && last.count === row.count) last.rows.push(row);
      else out.push({ count: row.count, total: totals.get(row.count) ?? 0, rows: [row] });
    }
    return out;
  });
  const hasMore = () => limit() < Math.min(filtered().length, TREND_ROW_MAX);
  const atCeiling = () => limit() >= TREND_ROW_MAX;
  const countTitle = () =>
    `Showing ${shown().length} of ${filtered().length} · visible cap ${limit()} (max ${TREND_ROW_MAX}). ` +
    (hasMore()
      ? `Use Load more to reveal the next ${TREND_ROW_LIMIT} matches.`
      : atCeiling()
        ? `The ${TREND_ROW_MAX}-row ceiling is reached; narrow the filter to see a different slice.`
        : "All matches are shown.");
  const selectFilter = (value: TrendFilter) => {
    setFilter(value);
    setLimit(TREND_ROW_LIMIT);
  };

  return (
    <Box
      className="w-full flex-1 min-w-0 min-h-0 flex flex-col"
      data-testid="trend-alignment-view"
      style={{ "background-color": VIZ_BG, color: VIZ_TEXT }}
    >
      <ToolbarRow
        gap={8}
        wrap
        className="px-2 min-h-10 py-1 flex-shrink-0"
        style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
        data-testid="trend-toolbar"
      >
        {/* Four nowrap chips cannot be clipped: at 390 the track scrolls inside
            its own bounded cell so no filter (or the count below) disappears. */}
        <Box
          className="flex items-center gap-2 min-w-0 flex-1 overflow-x-auto"
          data-testid="trend-filters"
        >
          <For each={TREND_FILTERS}>
            {(chip) => (
              <button
                type="button"
                data-testid={`trend-filter-${chip.value}`}
                aria-pressed={filter() === chip.value}
                className={`h-6 shrink-0 rounded px-2 text-ui-micro font-semibold whitespace-nowrap ${
                  filter() === chip.value
                    ? "border border-fin-primary bg-fin-primary/12 text-fin-primary"
                    : "border border-fin-border text-fin-text-muted hover:text-fin-text"
                }`}
                onClick={() => selectFilter(chip.value)}
              >
                {chip.label} · {filterCounts()[chip.value]}
              </button>
            )}
          </For>
        </Box>
      </ToolbarRow>

      <Box
        className={
          breadth().total > 0
            ? "grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px]"
            : "grid min-h-0 flex-1 grid-cols-1"
        }
      >
        <Box className="flex min-h-0 min-w-0 flex-col">
          <Box
            className="w-full flex-shrink-0"
            style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
            data-testid="trend-head"
          >
            <Box className="flex w-full min-w-0 items-center gap-2 px-2 h-8">
              <Text size="xs" c="dimmed" className="flex-1 min-w-0">
                Symbol
              </Text>
              <Box className="flex w-[120px] shrink-0 items-center" aria-hidden="true">
                <For each={MA_PERIODS}>
                  {(period) => (
                    <Text size="xs" c="dimmed" span className="w-10 text-center font-mono">
                      {period}
                    </Text>
                  )}
                </For>
              </Box>
              <Text size="xs" c="dimmed" className="w-[76px] shrink-0 text-center">
                Align
              </Text>
              <Text size="xs" c="dimmed" className="w-16 shrink-0 text-right">
                1D
              </Text>
            </Box>
          </Box>

      <Show
        when={aligned().length > 0}
        fallback={
          <Box className={VIS_EMPTY_CLASS} data-testid="trend-empty">
            <Text size="sm" c="dimmed">
              No moving-average data.
            </Text>
          </Box>
        }
      >
        <Show
          when={shown().length > 0}
          fallback={
            <Box className={VIS_EMPTY_CLASS} data-testid="trend-empty-filter">
              <Text size="sm" c="dimmed">
                No stocks match this filter.
              </Text>
            </Box>
          }
        >
          <Box
            className="w-full flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-auto"
            data-testid="trend-scroll"
          >
            <For each={groups()}>
              {(group) => (
                <Box>
                  <Box
                    className="sticky top-0 z-10 flex items-center gap-2 px-2 py-1.5"
                    style={{
                      "border-bottom": `1px solid ${VIZ_GRID}`,
                      "background-color": VIZ_PANEL,
                    }}
                    data-testid={`trend-group-${group.count}`}
                  >
                    <Text
                      size="xs"
                      span
                      className="font-mono font-semibold"
                      style={{ color: group.count >= 2 ? VIZ_UP : VIZ_DOWN }}
                    >
                      {group.count}/3
                    </Text>
                    <Text size="xs" c="dimmed" span>
                      {group.count === 3
                        ? "full alignment"
                        : group.count === 2
                          ? "majority above"
                          : group.count === 1
                            ? "mostly below"
                            : "none above"}
                    </Text>
                    <Box className="flex-1" />
                    <Text size="xs" c="dimmed" span className="font-mono tabular-nums">
                      {group.total}
                    </Text>
                  </Box>
                  <For each={group.rows}>
              {(item) => (
                <Box
                  component="button"
                  type="button"
                  data-testid="trend-row"
                  data-symbol={item.symbol}
                  className="w-full min-w-0 flex items-center gap-2 px-2 py-1 text-left hover:bg-fin-surface-alt focus-visible:outline-none focus-visible:ring-1"
                  style={{ "border-bottom": `1px solid ${VIZ_GRID}`, color: VIZ_TEXT, cursor: "pointer" }}
                  onClick={() => props.onSymbolClick?.(item.symbol)}
                >
                  <SymbolAvatar
                    symbol={item.symbol}
                    name={displaySymbol(item.symbol)}
                    logo={hasLogo(item.logoid) ? undefined : symbolLogoUrl(displaySymbol(item.symbol))}
                    logoid={item.logoid ?? undefined}
                    size={18}
                  />
                  <Text
                    size="xs"
                    span
                    className="min-w-0 flex-1 truncate font-mono"
                    data-testid="trend-symbol"
                    title={displaySymbol(item.symbol)}
                  >
                    {displaySymbol(item.symbol)}
                  </Text>
                  <Box className="flex shrink-0 w-[120px]">
                    <For each={MA_PERIODS}>
                      {(period, index) => {
                        const state = () => item.states[index()];
                        return (
                          <Box className="flex w-10 justify-center">
                            <Box
                              component="span"
                              role="img"
                              data-testid="trend-dot"
                              data-ma={period}
                              data-state={state()}
                              aria-label={`${period}-day ${stateLabel(state())}`}
                              title={`${period}-day ${stateLabel(state())}`}
                              className="flex h-6 w-8 shrink-0 items-center justify-center rounded-md"
                              style={{
                                "background-color": trendDotColor(state()),
                                opacity: state() === "null" ? 0.35 : 1,
                                color: VIZ_BG,
                              }}
                            >
                              <span className="text-xs font-bold leading-none">
                                {state() === "above" ? "+" : state() === "below" ? "−" : "·"}
                              </span>
                            </Box>
                          </Box>
                        );
                      }}
                    </For>
                  </Box>
                  <Box className="flex w-[76px] shrink-0 items-center justify-end gap-2">
                    <Box className="flex items-center gap-[3px]" aria-hidden="true">
                      <For each={MA_PERIODS}>
                        {(_, segIndex) => (
                          <Box
                            className="h-1.5 w-2.5 rounded-[2px]"
                            style={{
                              "background-color": segIndex() < item.count ? VIZ_UP : VIZ_GRID,
                            }}
                          />
                        )}
                      </For>
                    </Box>
                    <Text
                      size="xs"
                      span
                      className="w-8 shrink-0 text-right font-mono tabular-nums"
                      data-testid="trend-count"
                    >
                      {item.label}
                    </Text>
                  </Box>
                  <Box className="flex w-16 shrink-0 justify-end">
                    <Text
                      size="xs"
                      span
                      data-testid="trend-change"
                      className="shrink-0 rounded px-1.5 py-0.5 text-right font-mono tabular-nums"
                      style={{
                        color: changeColor(item.change),
                        "background-color":
                          item.change === null || item.change === 0
                            ? "transparent"
                            : item.change > 0
                              ? `${VIZ_UP}1f`
                              : `${VIZ_DOWN}1f`,
                      }}
                    >
                      {formatSignedPct(item.change)}
                    </Text>
                  </Box>
                </Box>
              )}
                  </For>
                </Box>
              )}
            </For>
          </Box>
        </Show>
      </Show>

          <ToolbarRow
            gap={8}
            className="px-2 h-8 flex-shrink-0"
            style={{ "border-top": `1px solid ${VIZ_GRID}` }}
            data-testid="trend-footer"
          >
            <Text
              size="xs"
              c="dimmed"
              className="min-w-0 truncate"
              title={countTitle()}
              data-testid="trend-showing"
            >
              showing {shown().length} of {filtered().length}
            </Text>
            <Box className="flex-1 min-w-0" />
            <Show when={hasMore()}>
              <button
                type="button"
                data-testid="trend-load-more"
                className="h-6 shrink-0 whitespace-nowrap rounded border border-fin-border px-2 text-ui-micro font-semibold text-fin-text hover:text-fin-primary"
                onClick={() => setLimit((value) => Math.min(value + TREND_ROW_LIMIT, TREND_ROW_MAX))}
              >
                Load more
              </button>
            </Show>
          </ToolbarRow>
        </Box>

        <Show when={breadth().total > 0}>
          <Box
            className="max-h-72 min-h-0 overflow-y-auto border-t px-3 py-3 lg:max-h-none lg:border-l lg:border-t-0"
            style={{ "border-color": VIZ_GRID }}
            data-testid="trend-rail"
          >
            <Text size="xs" c="dimmed" span className="font-semibold tracking-wide">
              ALIGNMENT BREADTH
            </Text>
            <Box className="mt-2 flex flex-col gap-1.5">
              <For each={[3, 2, 1, 0]}>
                {(count) => (
                  <Box className="flex items-center gap-2">
                    <Text
                      size="xs"
                      span
                      className="w-8 shrink-0 font-mono font-semibold"
                      style={{ color: tierColor(count) }}
                    >
                      {count}/3
                    </Text>
                    <Box
                      className="h-2 min-w-0 flex-1 overflow-hidden rounded-full"
                      style={{ "background-color": VIZ_GRID }}
                      role="img"
                      aria-label={`${count}/3: ${breadth().byCount[count] ?? 0} stocks`}
                    >
                      <Box
                        className="h-full rounded-full"
                        style={{
                          width: `${breadth().total ? (((breadth().byCount[count] ?? 0) / breadth().total) * 100).toFixed(1) : 0}%`,
                          "background-color": tierColor(count),
                          opacity: tierOpacity(count),
                        }}
                      />
                    </Box>
                    <Text size="xs" c="dimmed" span className="w-16 shrink-0 text-right font-mono tabular-nums">
                      {breadth().byCount[count] ?? 0} ·{" "}
                      {breadth().total
                        ? Math.round(((breadth().byCount[count] ?? 0) / breadth().total) * 100)
                        : 0}
                      %
                    </Text>
                  </Box>
                )}
              </For>
            </Box>

            <Box className="my-3" style={{ "border-top": `1px solid ${VIZ_GRID}` }} />
            <Text size="xs" c="dimmed" span className="font-semibold tracking-wide">
              MA BREADTH — SHARE ABOVE
            </Text>
            <Box className="mt-2 flex flex-col gap-1.5">
              <For each={MA_PERIODS}>
                {(period, index) => (
                  <Box className="flex items-center gap-2">
                    <Text size="xs" span className="w-8 shrink-0 font-mono">
                      {period}D
                    </Text>
                    <Box
                      className="h-2 min-w-0 flex-1 overflow-hidden rounded-full"
                      style={{ "background-color": VIZ_GRID }}
                      role="img"
                      aria-label={`${period}-day above: ${breadth().aboveMa[index()] ?? 0} stocks`}
                    >
                      <Box
                        className="h-full rounded-full"
                        style={{
                          width: `${breadth().total ? (((breadth().aboveMa[index()] ?? 0) / breadth().total) * 100).toFixed(1) : 0}%`,
                          "background-color": VIZ_UP,
                        }}
                      />
                    </Box>
                    <Text size="xs" c="dimmed" span className="w-16 shrink-0 text-right font-mono tabular-nums">
                      {breadth().total
                        ? Math.round(((breadth().aboveMa[index()] ?? 0) / breadth().total) * 100)
                        : 0}
                      %
                    </Text>
                  </Box>
                )}
              </For>
            </Box>

            <Box className="my-3" style={{ "border-top": `1px solid ${VIZ_GRID}` }} />
            <Text size="xs" c="dimmed" span className="font-semibold tracking-wide">
              HOW TO READ
            </Text>
            <Box className="mt-2 flex flex-col gap-1.5">
              <Box className="flex items-center gap-2">
                <Box className="h-4 w-6 shrink-0 rounded" style={{ "background-color": VIZ_UP }} />
                <Text size="xs" c="dimmed">close above MA</Text>
              </Box>
              <Box className="flex items-center gap-2">
                <Box className="h-4 w-6 shrink-0 rounded" style={{ "background-color": VIZ_DOWN }} />
                <Text size="xs" c="dimmed">close below MA</Text>
              </Box>
              <Box className="flex items-center gap-2">
                <Box
                  className="h-4 w-6 shrink-0 rounded"
                  style={{ "background-color": VIZ_MUTED, opacity: 0.35 }}
                />
                <Text size="xs" c="dimmed">no data (n/a)</Text>
              </Box>
            </Box>
            <Text size="xs" c="dimmed" className="mt-2 block leading-relaxed">
              Cells left to right: 20D, 50D, 200D. Sorted by alignment, then 1D change.
            </Text>
          </Box>
        </Show>
      </Box>

      <Box
        className="flex flex-wrap items-center gap-2 px-2 min-h-8 py-1 flex-shrink-0"
        style={{ "border-top": `1px solid ${VIZ_GRID}`, "background-color": VIZ_PANEL }}
        data-testid="trend-legend"
      >
        <Text
          size="xs"
          span
          c="dimmed"
          className="hidden sm:block whitespace-nowrap"
          title="sorted by alignment, then 1D"
        >
          sorted by alignment, then 1D
        </Text>
        <For each={["above", "below", "null"] as MaState[]}>
          {(state) => (
            <Box className="flex items-center gap-1">
              <Box
                component="span"
                className="size-2 rounded-full"
                style={{ "background-color": trendDotColor(state) }}
              />
              <Text size="xs" c="dimmed">
                {stateLabel(state)}
              </Text>
            </Box>
          )}
        </For>
        <Box className="flex items-center gap-1" aria-hidden="true">
          <For each={MA_PERIODS}>
            {(_, segIndex) => (
              <Box
                className="h-1.5 w-2.5 rounded-[2px]"
                style={{ "background-color": segIndex() === 0 ? VIZ_UP : VIZ_GRID }}
              />
            )}
          </For>
          <Text size="xs" c="dimmed">
            alignment
          </Text>
        </Box>
      </Box>
    </Box>
  );
}
