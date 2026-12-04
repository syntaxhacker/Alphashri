import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Box, Button, SegmentedControl, Select, Text, ToolbarRow } from "@/ui";
import { VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { fetchWeek52Bulk, type Week52BulkResponse } from "@/api/levels";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VisTitle, VIS_EMPTY_CLASS } from "./vis/VisFrame";
import { isFiniteNumber as finite } from "./vis/visScale";
import {
  RANGE52_FILTERS,
  RANGE52_SIDES,
  buildRange52QuadrantOption,
  distanceAbsPct,
  filterDistanceRows,
  freshnessLabel,
  mergeRange52Rows,
  selectRange52Points,
  sideDaysAgo,
  touchCoverage,
  type Range52Filter,
  type Range52Mode,
  type Range52Row,
  type Range52Side,
  type Range52TouchWindow,
} from "./range52Metrics";
import { Range52QuadrantCanvas } from "./Range52QuadrantCanvas";
import { Range52Histogram } from "./Range52Histogram";
import { Range52ListItem } from "./Range52ListItem";

export { dotOffsetPct, formatPct, sortRangeRows } from "./range52Metrics";
export { vizPnlColor as pnlScaleColor } from "./vis/visScale";

const EMPTY: MarketRow[] = [];
const INITIAL_ROWS = 150;
const LOAD_STEP = 150;
const MAX_CEILING = 600;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function shortDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const month = MONTHS[Number(match[2]) - 1] ?? match[2];
  return `${match[3]} ${month}`;
}

export const Range52View = (props: VisRenderProps) => {
  const [mode, setMode] = createSignal<Range52Mode>("range");
  const [side, setSide] = createSignal<Range52Side>("high");
  const [distance, setDistance] = createSignal<Range52Filter>("all");
  const [touchWindow, setTouchWindow] = createSignal<Range52TouchWindow>("all");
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
        setBulkError(true);
      });
    onCleanup(() => {
      live = false;
      controller?.abort();
    });
  });

  const merged = createMemo(() => mergeRange52Rows(props.rows ?? EMPTY, bulk()));
  const asOf = createMemo(() => {
    const value = bulk()?.as_of;
    return typeof value === "string" ? value : null;
  });

  const datesAvailable = createMemo(() =>
    merged().some((row) => sideDaysAgo(row, side()) !== null),
  );
  const undatedCount = createMemo(() =>
    merged().filter((row) => sideDaysAgo(row, side()) === null).length,
  );

  const loading = createMemo(() => bulk() === null && !bulkError());
  const freshnessIssue = createMemo(() => bulkError() || (bulk() !== null && !datesAvailable()));

  const touchFiltered = createMemo(() => {
    if (!datesAvailable()) {
      return merged();
    }
    switch (touchWindow()) {
      case "today":
        return merged().filter((row) => sideDaysAgo(row, side()) === 0);
      case "yesterday":
        return merged().filter((row) => sideDaysAgo(row, side()) === 1);
      case "last7":
        return merged().filter((row) => {
          const value = sideDaysAgo(row, side());
          return value !== null && value >= 0 && value < 7;
        });
      case "last30":
        return merged().filter((row) => {
          const value = sideDaysAgo(row, side());
          return value !== null && value >= 0 && value < 30;
        });
      case "30d+":
        return merged().filter((row) => {
          const value = sideDaysAgo(row, side());
          return value !== null && value >= 30;
        });
      case "untouched":
        return merged().filter((row) => sideDaysAgo(row, side()) === null);
      default:
        return merged();
    }
  });

  const filtered = createMemo(() => filterDistanceRows(touchFiltered(), distance(), side()));
  const coverage = createMemo(() => touchCoverage(merged(), side()));
  const sorted = createMemo(() => {
    const rows = [...filtered()];
    const window = touchWindow();
    const nearestFirst = window === "30d+" || window === "untouched";
    if (nearestFirst) {
      rows.sort((a, b) => {
        const av = distanceAbsPct(a, side());
        const bv = distanceAbsPct(b, side());
        if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
        if (av === null) return 1;
        if (bv === null) return -1;
        if (av !== bv) return av - bv;
        return a.symbol.localeCompare(b.symbol);
      });
      return rows;
    }
    rows.sort((a, b) => {
      const aDays = sideDaysAgo(a, side());
      const bDays = sideDaysAgo(b, side());
      const aHas = aDays !== null;
      const bHas = bDays !== null;
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (aHas && bHas) {
        const diff = (aDays as number) - (bDays as number);
        if (diff !== 0) return diff;
      }
      const av = distanceAbsPct(a, side());
      const bv = distanceAbsPct(b, side());
      if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av !== bv) return av - bv;
      return a.symbol.localeCompare(b.symbol);
    });
    return rows;
  });
  const visible = createMemo(() => sorted().slice(0, cap()));
  const moreAvailable = createMemo(() => sorted().length > visible().length);
  const atCeiling = createMemo(() => cap() >= MAX_CEILING);

  const resetCap = () => setCap(INITIAL_ROWS);
  const changeDistance = (value: string) => {
    setDistance(value as Range52Filter);
    resetCap();
  };
  const changeSide = (value: string) => {
    setSide(value as Range52Side);
    resetCap();
  };
  const changeWindow = (value: string) => {
    setTouchWindow(value as Range52TouchWindow);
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


  const countWhere = (predicate: (value: number) => boolean) =>
    merged().filter((row) => {
      const value = sideDaysAgo(row, side());
      return value !== null && predicate(value);
    }).length;
  const untouchedCount = createMemo(() =>
    merged().filter((row) => sideDaysAgo(row, side()) === null).length,
  );
  const stale30Count = createMemo(() =>
    merged().filter((row) => {
      const value = sideDaysAgo(row, side());
      return value !== null && value >= 30;
    }).length,
  );
  const windowCounts = createMemo(() => ({
    today: countWhere((value) => value === 0),
    yesterday: countWhere((value) => value === 1),
    last7: countWhere((value) => value >= 0 && value < 7),
    last30: countWhere((value) => value >= 0 && value < 30),
    "30d+": stale30Count(),
    untouched: untouchedCount(),
    all: merged().length,
  }));

  const timelineOptions = createMemo(() => [
    { value: "today", label: `Today (${windowCounts().today})` },
    { value: "yesterday", label: `Yesterday (${windowCounts().yesterday})` },
    { value: "last7", label: `Last 7d (${windowCounts().last7})` },
    { value: "last30", label: `Last 30d (${windowCounts().last30})` },
    { value: "30d+", label: `30d+ (${windowCounts()["30d+"]})` },
    { value: "untouched", label: `Untouched (${windowCounts().untouched})` },
    { value: "all", label: `All (${windowCounts().all})` },
  ]);

  const sessionDateLabel = (age: number) => {
    const base = asOf()?.slice(0, 10);
    if (!base) return null;
    const date = new Date(`${base}T00:00:00Z`);
    let remaining = age;
    while (remaining > 0) {
      date.setUTCDate(date.getUTCDate() - 1);
      const day = date.getUTCDay();
      if (day !== 0 && day !== 6) remaining -= 1;
    }
    const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
    return shortDate(key);
  };

  const grouped = createMemo(() => {
    const groups = new Map<string, { age: number | null; rows: Range52Row[] }>();
    for (const row of visible()) {
      const age = sideDaysAgo(row, side());
      const key = age === null ? "undated" : String(age);
      if (!groups.has(key)) groups.set(key, { age, rows: [] });
      groups.get(key)!.rows.push(row);
    }
    const entries = [...groups.entries()];
    const dated = entries
      .filter(([key]) => key !== "undated")
      .sort((a, b) => Number(a[0]) - Number(b[0]));
    const result = dated.map(([key, value]) => {
      const age = value.age as number;
      const dateLabel = sessionDateLabel(age);
      const title =
        age === 0
          ? `Today${dateLabel ? ` · ${dateLabel}` : ""}`
          : age === 1
            ? `Yesterday${dateLabel ? ` · ${dateLabel}` : ""}`
            : `${age} sessions ago${dateLabel ? ` · ${dateLabel}` : ""}`;
      return { date: key, title, rows: value.rows };
    });
    const undated = groups.get("undated");
    if (undated) {
      result.push({ date: "undated", title: "Undated", rows: undated.rows });
    }
    return result;
  });

  const nearestAge = createMemo(() => {
    if (!datesAvailable()) return null;
    const ages = merged()
      .map((row) => sideDaysAgo(row, side()))
      .filter((value): value is number => value !== null)
      .sort((a, b) => a - b);
    return ages[0] ?? null;
  });

  const nearestCount = createMemo(() => {
    const age = nearestAge();
    if (age === null) return 0;
    return merged().filter((row) => sideDaysAgo(row, side()) === age).length;
  });

  const countTitle = () =>
    `Showing ${visible().length} of ${sorted().length} matches · visible cap ${cap()} (max ${MAX_CEILING}).`;

  const freshness = createMemo(() =>
    bulk() === null && !bulkError() ? "Levels · loading…" : freshnessLabel(bulk()?.as_of),
  );

  const sideLabel = () => (side() === "high" ? "highs" : "lows");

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
          data-testid="range52-count"
          title={countTitle()}
        >
          showing {visible().length} of {sorted().length}
        </Text>
      </ToolbarRow>

      <ToolbarRow
        gap={8}
        wrap
        className="px-2 py-1 flex-shrink-0"
        style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
        data-testid="range52-timeline-row"
      >
        <Box className="flex-1 min-w-0">
          <SegmentedControl
            value={touchWindow()}
            onChange={changeWindow}
            data={timelineOptions()}
            size="xs"
            scrollable
            scrollLabel="Scroll touch timeline"
            scrollTestId="range52-touch-scroll"
            aria-label="Touch timeline"
            data-testid="range52-touch-selector"
          />
        </Box>
        <Show when={undatedCount() > 0}>
          <button
            type="button"
            onClick={() => {
              setTouchWindow("untouched");
              resetCap();
            }}
            class="text-xs whitespace-nowrap font-mono tabular-nums flex-shrink-0 underline cursor-pointer"
            style={{ color: VIZ_MUTED }}
            data-testid="range52-undated-note"
            title="Show never-touched rows"
          >
            {undatedCount()} undated
          </button>
        </Show>
        <Text
          size="xs"
          c={VIZ_MUTED}
          className="whitespace-nowrap font-mono tabular-nums flex-shrink-0"
          title={`${coverage().known} of ${coverage().total} rows have a known ${side()} touch`}
          data-testid="range52-touch-count"
        >
          {loading() ? "Loading touch data…" : `${coverage().known.toLocaleString()} with touch · ${coverage().missing.toLocaleString()} n/a`}
        </Text>
      </ToolbarRow>

      <ToolbarRow
        gap={8}
        wrap
        className="px-2 py-1 flex-shrink-0"
        style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
        data-testid="range52-secondary-row"
      >
        <Box className="min-w-0 flex-1" title="Distance to the 52-week level">
          <Select
            size="xs"
            value={distance()}
            onChange={(value) => changeDistance((value ?? "all") as string)}
            data={RANGE52_FILTERS.map((option) => ({ value: option.id, label: option.label }))}
            aria-label="Nearness"
            data-testid="range52-nearness-select"
          />
        </Box>
        <Box className="flex-shrink-0">
          <Button
            size="xs"
            variant="outline"
            onClick={() => setMode((current) => (current === "range" ? "quadrant" : "range"))}
            data-testid="range52-map-toggle"
            title="Toggle list / quadrant map"
          >
            {mode() === "range" ? "Map" : "List"}
          </Button>
        </Box>
      </ToolbarRow>

      <Show when={freshnessIssue()}>
        <ToolbarRow
          gap={8}
          className="px-2 py-1 flex-shrink-0"
          style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
          data-testid="range52-freshness-warning"
        >
          <Text size="xs" c={VIZ_MUTED} className="whitespace-normal break-words">
            LevelBook touch dates unavailable — showing range-only list.
          </Text>
        </ToolbarRow>
      </Show>

      <Show
        when={filtered().length > 0}
        fallback={
          <Box className={VIS_EMPTY_CLASS} data-testid="range52-empty">
            <Show
              when={datesAvailable() && touchFiltered().length === 0 && nearestAge() !== null}
              fallback={
                <Text size="sm" c={VIZ_MUTED}>
                  No 52-week data in the current filter.
                </Text>
              }
            >
              <button
                type="button"
                onClick={() => {
                  const age = nearestAge();
                  if (age === 0) setTouchWindow("today");
                  else if (age === 1) setTouchWindow("yesterday");
                  else if (age !== null && age < 7) setTouchWindow("last7");
                  else if (age !== null && age < 30) setTouchWindow("last30");
                  else setTouchWindow("all");
                  resetCap();
                }}
                className="text-sm underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
                style={{ color: VIZ_TEXT }}
                data-testid="range52-empty-suggestion"
              >
                No {sideLabel()} touched today — {nearestCount()} {nearestCount() === 1 ? "stock" : "stocks"} touched {nearestAge() === 1 ? "yesterday" : `${nearestAge()} sessions ago`}
              </button>
            </Show>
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
                  </span>
                </Text>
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
            <For each={grouped()}>
              {(group) => (
                <Box
                  className="flex flex-col gap-1"
                  data-testid="range52-group"
                  data-group-date={group.date}
                >
                  <ToolbarRow
                    gap={6}
                    className="px-1 py-0.5 flex-shrink-0"
                    data-testid={`range52-group-header-${group.date}`}
                  >
                    <Text
                      span
                      size="xs"
                      fw={700}
                      c={group.date === "0" || group.date === "1" ? VIZ_UP : VIZ_TEXT}
                      className="whitespace-nowrap"
                    >
                      {group.title} · {group.rows.length} {group.rows.length === 1 ? "stock" : "stocks"}
                    </Text>
                  </ToolbarRow>
                  <For each={group.rows}>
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
