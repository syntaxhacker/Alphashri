import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Box, Button, SegmentedControl, Text, ToolbarRow } from "@/ui";
import { VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { fetchWeek52Bulk, type Week52BulkResponse } from "@/api/levels";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VisTitle, VIS_EMPTY_CLASS } from "./vis/VisFrame";
import { isFiniteNumber as finite } from "./vis/visScale";
import {
  RANGE52_FILTERS,
  RANGE52_MODES,
  RANGE52_SIDES,
  RANGE52_TOUCH_FILTERS,
  applyRange52Filters,
  buildRange52QuadrantOption,
  freshnessLabel,
  hasTouchData,
  mergeRange52Rows,
  selectRange52Points,
  sortRangeRows,
  touchCoverage,
  type Range52Filter,
  type Range52Mode,
  type Range52Side,
  type Range52TouchFilter,
} from "./range52Metrics";
import { Range52QuadrantCanvas } from "./Range52QuadrantCanvas";
import { Range52Histogram } from "./Range52Histogram";
import { Range52ListItem } from "./Range52ListItem";

export { dotOffsetPct, formatPct, sortRangeRows } from "./range52Metrics";
export { vizPnlColor as pnlScaleColor } from "./vis/visScale";

/**
 * Market → Vis "52-week range lab". Two modes over one merged dataset:
 *  · Range     — the D3 Range/Dot-plot rail list, now sorted by distance to the
 *                selected high or low and annotated with last-touch age.
 *  · Quadrant  — an ECharts scatter of distance-to-level × bars-since-touch,
 *                area ∝ √market cap, hue naming the selected side.
 * Bulk LevelBook touch data is merged by symbol; a failed/empty bulk response
 * leaves the MarketRow range intact and simply reads "touch n/a".
 */

const EMPTY: MarketRow[] = [];
const INITIAL_ROWS = 150;
const LOAD_STEP = 150;
const MAX_CEILING = 600;

export const Range52View = (props: VisRenderProps) => {
  const [mode, setMode] = createSignal<Range52Mode>("range");
  const [side, setSide] = createSignal<Range52Side>("high");
  const [distance, setDistance] = createSignal<Range52Filter>("all");
  const [touch, setTouch] = createSignal<Range52TouchFilter>("known");
  const [cap, setCap] = createSignal(INITIAL_ROWS);
  const [bulk, setBulk] = createSignal<Week52BulkResponse | null>(null);
  const [bulkError, setBulkError] = createSignal(false);
  const [narrow, setNarrow] = createSignal(false);

  onMount(() => {
    let live = true;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    fetchWeek52Bulk(controller ? { signal: controller.signal } : undefined)
      .then((response) => {
        if (live) setBulk(response);
      })
      .catch(() => {
        // A missing bulk snapshot must not blank the list: MarketRow still has
        // high/low/close, so the view falls back to range-only data.
        setBulkError(true);
      });
    onCleanup(() => {
      live = false;
      controller?.abort();
    });
  });

  const merged = createMemo(() => mergeRange52Rows(props.rows ?? EMPTY, bulk()));
  /**
   * Before a bulk response lands, when it fails, or when it carries no touch
   * rows for this snapshot, every row reads touch n/a. Enforcing the default
   * Has-touch filter then blanks a view the snapshot can still populate, so
   * fall back to Any until at least one row has dated touch data. Once touch
   * data exists the selected filter is authoritative again.
   */
  const effectiveTouch = createMemo<Range52TouchFilter>(() => {
    if (touch() !== "known") return touch();
    return merged().some((row) => hasTouchData(row, side())) ? "known" : "any";
  });
  const filtered = createMemo(() =>
    applyRange52Filters(merged(), {
      distance: distance(),
      touch: effectiveTouch(),
      side: side(),
    }),
  );
  const coverage = createMemo(() => touchCoverage(merged(), side()));
  const sorted = createMemo(() => sortRangeRows(filtered(), side()));
  const visible = createMemo(() => sorted().slice(0, cap()));
  const moreAvailable = createMemo(() => sorted().length > visible().length);
  const atCeiling = createMemo(() => cap() >= MAX_CEILING);

  const resetCap = () => setCap(INITIAL_ROWS);
  const changeDistance = (value: string) => {
    setDistance(value as Range52Filter);
    resetCap();
  };
  const changeTouch = (value: string) => {
    setTouch(value as Range52TouchFilter);
    resetCap();
  };
  const changeSide = (value: string) => {
    setSide(value as Range52Side);
    resetCap();
  };
  const loadMore = () => setCap((current) => Math.min(MAX_CEILING, current + LOAD_STEP));

  const extent = createMemo(() => {
    let max = 1;
    for (const row of filtered()) {
      if (finite(row.change)) max = Math.max(max, Math.abs(row.change));
    }
    return max;
  });
  const quadrantOption = createMemo(() => buildRange52QuadrantOption(sorted(), side(), narrow()));
  const quadrantStats = createMemo(() => selectRange52Points(sorted(), side()));
  const countTitle = () =>
    `Showing ${visible().length} of ${sorted().length} matches · visible cap ${cap()} (max ${MAX_CEILING}). ` +
    (moreAvailable()
      ? atCeiling()
        ? "The 600-row ceiling is reached; narrow the filter to see a different slice."
        : `Use Load more to reveal the next ${LOAD_STEP} matches.`
      : "All matches are shown.");
  const freshness = createMemo(() => (bulk() === null && !bulkError() ? "Levels · loading…" : freshnessLabel(bulk()?.as_of)));

  return (
    <Box
      className="flex-1 min-w-0 min-h-0 flex flex-col"
      style={{ "background-color": VIZ_BG }}
      data-testid="range52-view"
    >
      <ToolbarRow
        gap={8}
        wrap
        className="px-2 py-1 flex-shrink-0"
        style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
        data-testid="range52-toolbar"
      >
        <VisTitle>52-week range</VisTitle>
        <Box
          className="inline-flex items-center rounded-fin border px-1.5 py-0.5 flex-shrink-0"
          style={{ "border-color": VIZ_GRID, "background-color": VIZ_PANEL }}
          data-testid="range52-freshness-chip"
        >
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            className="whitespace-nowrap font-mono tabular-nums"
            data-testid="range52-freshness"
          >
            {freshness()}
          </Text>
        </Box>
        <Box className="flex-shrink-0" title="Range list or distance × touch quadrant">
          <SegmentedControl
            value={mode()}
            onChange={(value) => setMode(value as Range52Mode)}
            data={RANGE52_MODES.map((option) => ({ value: option.value, label: option.label }))}
            size="xs"
            aria-label="52-week range mode"
            data-testid="range52-mode-selector"
          />
        </Box>
        <Box className="flex-shrink-0" title="Measure distance and touch age from this side">
          <SegmentedControl
            value={side()}
            onChange={changeSide}
            data={RANGE52_SIDES.map((option) => ({ value: option.value, label: option.label }))}
            size="xs"
            aria-label="Level side"
            data-testid="range52-side-selector"
          />
        </Box>
        <Box className="flex-1 min-w-0" />
        <Text
          size="xs"
          c={VIZ_MUTED}
          className="whitespace-nowrap font-mono tabular-nums"
          data-testid="range52-total"
        >
          {merged().length} stocks
        </Text>
      </ToolbarRow>

      <ToolbarRow
        gap={8}
        wrap
        className="px-2 py-1 flex-shrink-0"
        style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
        data-testid="range52-filters"
      >
        <Box
          className="flex-1 min-w-0"
          title={`Distance to the 52-week ${side()} — within % of that level`}
        >
          <SegmentedControl
            value={distance()}
            onChange={changeDistance}
            data={RANGE52_FILTERS.map((option) => ({ value: option.id, label: option.label }))}
            size="xs"
            scrollable
            scrollLabel="Scroll distance filters"
            scrollTestId="range52-filter-scroll"
            aria-label="Distance filters"
            data-testid="range52-filter-selector"
          />
        </Box>
        <Box
          className="flex-1 min-w-0"
          title={`Touch age on the selected ${side()} side · Known = rows with dated touch data`}
        >
          <SegmentedControl
            value={touch()}
            onChange={changeTouch}
            data={RANGE52_TOUCH_FILTERS.map((option) => ({ value: option.id, label: option.label }))}
            size="xs"
            scrollable
            scrollLabel="Scroll touch filters"
            scrollTestId="range52-touch-scroll"
            aria-label="Touch filters"
            data-testid="range52-touch-selector"
          />
        </Box>
        <Text
          size="xs"
          c={VIZ_MUTED}
          className="whitespace-nowrap font-mono tabular-nums flex-shrink-0"
          title={`${coverage().known} of ${coverage().total} rows have a known ${side()} touch`}
          data-testid="range52-touch-count"
        >
          {bulk() === null && !bulkError() ? "Loading touch data…" : `${coverage().known.toLocaleString()} with touch · ${coverage().missing.toLocaleString()} n/a`}
        </Text>
      </ToolbarRow>

      <Show
        when={filtered().length > 0}
        fallback={
          <Box className={VIS_EMPTY_CLASS} data-testid="range52-empty">
            <Text size="sm" c={VIZ_MUTED}>
              No 52-week data in the current filter.
            </Text>
          </Box>
        }
      >
        <Show
          when={mode() === "range"}
          fallback={
            <Box className="flex-1 min-w-0 min-h-0 flex flex-col" data-testid="range52-quadrant">
              <ToolbarRow gap={8} wrap className="px-2 py-1 flex-shrink-0">
                <Text
                  size="xs"
                  c={VIZ_TEXT}
                  className="min-w-0 flex-1 whitespace-normal break-words font-mono tabular-nums"
                  data-testid="range52-quadrant-count"
                >
                  <span class="sm:hidden">
                    plotted {quadrantStats().plotted.toLocaleString()} · {quadrantStats().beyondDistance.toLocaleString()} off-axis · {quadrantStats().beyondDays.toLocaleString()} &gt;365d · {quadrantStats().missing.toLocaleString()} n/a
                  </span>
                  <span class="hidden sm:inline">
                    plotted {quadrantStats().plotted.toLocaleString()} of {sorted().length.toLocaleString()} · {quadrantStats().beyondDistance.toLocaleString()} beyond 20% · {quadrantStats().beyondDays.toLocaleString()} beyond 365d · {quadrantStats().missing.toLocaleString()} n/a
                  </span>                </Text>
                <Show when={quadrantStats().missing > 0}>
                  <Text
                    size="xs"
                    c={VIZ_MUTED}
                    className="whitespace-normal break-words"
                    data-testid="range52-missing-note"
                  >
                    {quadrantStats().missing} missing touch data
                  </Text>
                </Show>
                <Box className="flex-1 min-w-0" />
                <Text size="xs" c={VIZ_MUTED} className="hidden whitespace-nowrap sm:inline">
                  distance × bars since {side()} touch
                </Text>
              </ToolbarRow>
              <Box className="flex-1 min-w-0 min-h-0 flex flex-col min-[900px]:flex-row">
                <Range52QuadrantCanvas
                  option={quadrantOption()}
                  onSymbolClick={props.onSymbolClick}
                  onWidthChange={(width) => setNarrow(width <= 480)}
                />
                <Box
                  className="flex-none overflow-y-auto border-t px-2 py-1 min-[900px]:w-44 min-[900px]:border-t-0 min-[900px]:border-l"
                  style={{ "border-color": VIZ_GRID }}
                  data-testid="range52-quadrant-legend"
                >
                  <Text span size="xs" c={VIZ_MUTED} className="block leading-5">
                    Points
                  </Text>
                  <ToolbarRow gap={6} className="h-5">
                    <Box
                      className="size-2 rounded-full flex-shrink-0"
                      style={{
                        "background-color": side() === "high" ? VIZ_UP : VIZ_DOWN,
                      }}
                    />
                    <Text span size="xs" c={VIZ_TEXT} className="whitespace-nowrap">
                      {side() === "high" ? "near high" : "near low"}
                    </Text>
                  </ToolbarRow>
                  <Text span size="xs" c={VIZ_MUTED} className="block leading-5">
                    area ∝ √market cap
                  </Text>
                  <Text span size="xs" c={VIZ_MUTED} className="block leading-5">
                    lines: 5% · 10 bars
                  </Text>
                  <Text
                    span
                    size="xs"
                    c={VIZ_MUTED}
                    className="block leading-5 whitespace-normal break-words"
                    data-testid="range52-quadrant-logo-note"
                  >
                    Logos: top 40 by mkt cap · hover any point for its logo
                  </Text>
                </Box>
              </Box>
              <Box
                className="px-2 py-1 border-t flex-shrink-0"
                style={{ "border-color": VIZ_GRID }}
              >
                <Text
                  size="xs"
                  c={VIZ_MUTED}
                  className="font-mono tabular-nums"
                  data-testid="range52-quadrant-caption"
                >
                  x: distance to {side()} (0–20%) · y: bars since touch (0–365)
                </Text>
              </Box>
            </Box>
          }
        >
          <Range52Histogram rows={filtered()} />

          <ToolbarRow
            gap={8}
            className="px-2 h-7 flex-shrink-0"
            style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
            data-testid="range52-header"
          >
            <Text span size="xs" c={VIZ_MUTED} className="w-20 flex-shrink-0 sm:w-24">
              Symbol
            </Text>
            <Text span size="xs" c={VIZ_MUTED} className="flex-1 min-w-0">
              Low → high
            </Text>
            <Text
              span
              size="xs"
              c={VIZ_MUTED}
              className="w-20 flex-shrink-0 text-right sm:w-28"
            >
              {side() === "high" ? "To high" : "To low"}
            </Text>
            <Text
              span
              size="xs"
              c={VIZ_MUTED}
              className="hidden flex-shrink-0 text-right sm:block sm:w-[34rem]"
            >
              H / L last touch
            </Text>
          </ToolbarRow>

          <Box
            className="flex-1 min-w-0 min-h-0 flex flex-col gap-1 overflow-auto p-2"
            data-testid="range52-list"
          >
            <For each={visible()}>
              {(row, index) => (
                <Range52ListItem
                  row={row}
                  rowKey={`${index()}-${row.symbol}`}
                  side={side()}
                  extent={extent()}
                  onSymbolClick={props.onSymbolClick}
                />
              )}
            </For>
          </Box>

          <ToolbarRow
            gap={8}
            wrap
            className="px-2 py-1 flex-shrink-0 w-full sm:w-auto"
            style={{ "border-top": `1px solid ${VIZ_GRID}` }}
            data-testid="range52-footer"
          >
            <Text
              size="xs"
              c={VIZ_MUTED}
              className="whitespace-nowrap font-mono tabular-nums"
              title={countTitle()}
              data-testid="range52-count"
            >
              showing {visible().length} of {sorted().length}
            </Text>
            <Show when={moreAvailable()}>
              <Button
                size="xs"
                variant="outline"
                disabled={atCeiling()}
                onClick={loadMore}
                data-testid="range52-load-more"
              >
                Load more
              </Button>
            </Show>
          </ToolbarRow>
        </Show>
      </Show>
    </Box>
  );
};


