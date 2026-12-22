import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Box, Button, SegmentedControl, Select, Text, ToolbarRow } from "@/ui";
import { alpha, VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { fetchWeek52Bulk, type Week52BulkResponse } from "@/api/levels";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VisTitle, VIS_EMPTY_CLASS } from "./vis/VisFrame";
import { isFiniteNumber as finite, robustScaleMax } from "./vis/visScale";
import {
  DEFAULT_RANGE52_SORT_MODE,
  RANGE52_FILTERS,
  RANGE52_PRESETS,
  RANGE52_SIDES,
  asOfCivilDate,
  atCloseWindowLabel,
  buildRange52QuadrantOption,
  dateWindowCounts,
  dateWindowForTouch,
  filterAtLevelToday,
  filterByDateWindow,
  filterDistanceRows,
  filterTouchRows,
  formatPlainDate,
  freshnessLabel,
  mergeRange52Rows,
  quadrantLegendEntries,
  range52SortEntries,
  range52SortLabel,
  selectRange52Points,
  sortRange52EntriesByMode,
  sideLastTouchDate,
  touchCoverage,
  type Range52DateWindow,
  type Range52Filter,
  type Range52Mode,
  type Range52Preset,
  type Range52Side,
  type Range52SortEntry,
  type Range52SortMode,
} from "./range52Metrics";
import { displaySymbol } from "@/config/tvSymbols";
import { hasLogo, symbolLogoUrl } from "@/config/logos";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import { Range52QuadrantCanvas } from "./Range52QuadrantCanvas";
import { Range52Histogram } from "./Range52Histogram";
import { Range52ListItem } from "./Range52ListItem";

export { dotOffsetPct, formatPct, sortRangeRows } from "./range52Metrics";
export { vizPnlColor as pnlScaleColor } from "./vis/visScale";

const EMPTY: MarketRow[] = [];
const INITIAL_ROWS = 150;
const LOAD_STEP = 150;
const MAX_CEILING = 600;

/**
 * Touch selector values: the date windows partition the selected side's touch
 * date, while "bothEnds" is the metrics both10 predicate (both sides >10d
 * untouched) — a filter over the same segment, not a date partition.
 */
type TouchWindowSelection = Range52DateWindow | "bothEnds";

export const Range52View = (props: VisRenderProps & { rangeMode?: Range52Mode }) => {
  const [modeState, setModeState] = createSignal<Range52Mode>(props.rangeMode ?? "range");
  const mode = () => props.rangeMode ?? modeState();
  const setMode = (next: Range52Mode | ((current: Range52Mode) => Range52Mode)) => {
    if (props.rangeMode) return;
    setModeState((current) => (typeof next === "function" ? next(current) : next));
  };
  const [side, setSide] = createSignal<Range52Side>("high");
  const [distance, setDistance] = createSignal<Range52Filter>("all");
  // Session default sort: closest to the selected level first, until the
  // user explicitly picks "Most recently touched" in the sort selector.
  const [sortMode, setSortMode] = createSignal<Range52SortMode>(DEFAULT_RANGE52_SORT_MODE);
  const [preset, setPreset] = createSignal<Range52Preset | null>("all");
  const [touchWindow, setTouchWindow] = createSignal<TouchWindowSelection>("all");
  const [pinnedPosBin, setPinnedPosBin] = createSignal<number | null>(null);
  const [cap, setCap] = createSignal(INITIAL_ROWS);
  const [bulk, setBulk] = createSignal<Week52BulkResponse | null>(null);
  const [bulkError, setBulkError] = createSignal(false);
  const [narrow, setNarrow] = createSignal(false);
  const [listAtBottom, setListAtBottom] = createSignal(false);
  const [listOverflows, setListOverflows] = createSignal(false);

  let bulkController: AbortController | null = null;
  const loadBulk = () => {
    bulkController?.abort();
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    bulkController = controller;
    setBulkError(false);
    fetchWeek52Bulk(controller ? { signal: controller.signal } : undefined)
      .then((response) => {
        if (controller?.signal.aborted || bulkController !== controller) return;
        setBulk(response);
      })
      .catch((reason: unknown) => {
        if (controller?.signal.aborted || bulkController !== controller) return;
        console.error("[Range52View] Failed to load LevelBook touch dates", reason);
        setBulkError(true);
      });
  };
  onMount(loadBulk);
  onCleanup(() => bulkController?.abort());

  // An API outage at mount leaves the range-only list + warning behind; returning
  // to the tab is the user-driven retry signal (loadBulk's abort guard above
  // makes re-entry safe). No interval polling — visibility only.
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible" && bulkError()) loadBulk();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  onCleanup(() => {
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  });

  const merged = createMemo(() => mergeRange52Rows(props.rows ?? EMPTY, bulk()));
  const asOf = createMemo(() => {
    const value = bulk()?.as_of;
    return typeof value === "string" ? value : null;
  });

  const asOfPlain = createMemo(() => formatPlainDate(asOfCivilDate(asOf())));
  const datesAvailable = createMemo(() =>
    merged().some((row) => sideLastTouchDate(row, side()) !== null),
  );
  const undatedCount = createMemo(() =>
    merged().filter((row) => sideLastTouchDate(row, side()) === null).length,
  );

  const loading = createMemo(() => bulk() === null && !bulkError());
  const freshnessIssue = createMemo(() => bulkError() || (bulk() !== null && !datesAvailable()));

  // Windows partition the selected side's exact touch DATE by calendar days
  // vs as-of (see dateWindowForTouch) — the same source as row statements and
  // group headers, so selector counts match the rows they show. Without an
  // as-of date or any dated touches, fall back to the range-only list.
  const touchFiltered = createMemo(() => {
    if (touchWindow() === "bothEnds") {
      // No bulk yet means no touch ages to test: keep the range-only fallback
      // the date windows use instead of filtering everything out.
      return bulk() === null ? merged() : filterTouchRows(merged(), "both10", side());
    }
    if (!datesAvailable() || asOfCivilDate(asOf()) === null) {
      return merged();
    }
    return filterByDateWindow(merged(), side(), touchWindow() as Range52DateWindow, asOf());
  });

  const filtered = createMemo(() => {
    const byDistance = filterDistanceRows(touchFiltered(), distance(), side());
    // At-high preset: snapshot-session touch (or 0.0% gap) on the high side.
    // It sets distance to "all" itself, so no distance narrowing stacks here.
    return preset() === "atHigh" && side() === "high"
      ? filterAtLevelToday(byDistance, "high", asOf())
      : byDistance;
  });
  // Decorate once per (rows, side, window, distance) change: touch ordinal,
  // distance and position bin are precomputed per row, so pinning a histogram
  // bin below is a predicate over sortEntries — it never re-sorts or
  // re-derives from raw rows. The histogram itself always reads `filtered()`
  // so pinning a bin does not collapse the other bins to zero.
  const sortEntries = createMemo(() => range52SortEntries(filtered(), side(), asOf()));
  // Legacy windows stay nearest-first even under the recent sort (their
  // date grouping is a single bucket, so distance was always the order).
  const effectiveSortMode = createMemo<Range52SortMode>(
    () =>
      sortMode() === "closest" || touchWindow() === "older30" || touchWindow() === "undated"
        ? "closest"
        : "recent",
  );
  const sortedEntries = createMemo(() =>
    sortRange52EntriesByMode(sortEntries(), effectiveSortMode()),
  );
  const pinnedEntries = createMemo(() => {
    const bin = pinnedPosBin();
    const all = sortedEntries();
    return bin === null ? all : all.filter((entry) => entry.posBin === bin);
  });
  createEffect(() => {
    if (pinnedPosBin() !== null && pinnedEntries().length === 0) {
      setPinnedPosBin(null);
    }
  });
  const coverage = createMemo(() => touchCoverage(merged(), side()));
  const sorted = createMemo(() => pinnedEntries().map((entry) => entry.row));
  const visibleEntries = createMemo(() => pinnedEntries().slice(0, cap()));
  const visible = createMemo(() => visibleEntries().map((entry) => entry.row));
  const moreAvailable = createMemo(() => sorted().length > visible().length);
  const atCeiling = createMemo(() => cap() >= MAX_CEILING);

  const resetCap = () => setCap(INITIAL_ROWS);
  const changeDistance = (value: string) => {
    const next = value as Range52Filter;
    setDistance(next);
    // Keep the preset chips honest: a manual distance picks the matching
    // chip (or none) and always drops the at-high predicate.
    setPreset(
      next === "all"
        ? "all"
        : next === "1"
          ? "within1"
          : next === "3"
            ? "within3"
            : null,
    );
    resetCap();
  };
  const changeSide = (value: string) => {
    const next = value as Range52Side;
    setSide(next);
    // Presets are high-side fast-glance shortcuts; the at-high predicate
    // must not silently filter the low list.
    if (next === "low" && preset() === "atHigh") setPreset(null);
    resetCap();
  };
  const changeSort = (value: string) => {
    setSortMode(value as Range52SortMode);
    resetCap();
  };
  const applyPreset = (id: Range52Preset) => {
    setSide("high");
    setPreset(id);
    if (id === "atHigh") {
      // No distance narrowing stacks on the predicate, and a stale touch
      // window (e.g. older30) must not hide today's touches.
      setDistance("all");
      setTouchWindow("all");
    } else {
      const option = RANGE52_PRESETS.find((entry) => entry.id === id);
      if (option?.distance) setDistance(option.distance as Range52Filter);
    }
    resetCap();
  };
  const changeWindow = (value: string) => {
    setTouchWindow(value as TouchWindowSelection);
    resetCap();
  };
  const loadMore = () => setCap((current) => Math.min(MAX_CEILING, current + LOAD_STEP));
  const changePinnedPosBin = (bin: number | null) => {
    setPinnedPosBin(bin);
    resetCap();
  };

  const rawExtent = createMemo(() => {
    let max = 1;
    for (const row of filtered()) {
      if (finite(row.change)) max = Math.max(max, Math.abs(row.change));
    }
    return max;
  });
  const extent = createMemo(() =>
    Math.max(
      1,
      robustScaleMax(
        filtered().map((row) => (finite(row.change) ? Math.abs(row.change) : null)),
      ) ?? 0,
    ),
  );
  /** True only while the anti-dominance ceiling actually shortens the dot-colour scale. */
  const extentCapped = createMemo(() => extent() < rawExtent());
  const quadrantOption = createMemo(() => buildRange52QuadrantOption(sorted(), side(), narrow()));
  const quadrantStats = createMemo(() => selectRange52Points(sorted(), side()));
  const quadrantLegend = createMemo(() => quadrantLegendEntries(quadrantStats().points));
  // Point-key entries carry only {number, sym, label}; the plotted points carry
  // the logoid, so key avatars resolve stored logos from the same points.
  const quadrantLogoidBySym = createMemo(() => {
    const map = new Map<string, string | null>();
    for (const point of quadrantStats().points) {
      if (!map.has(point.sym)) map.set(point.sym, point.logoid ?? null);
    }
    return map;
  });
  const quadrantLabel = createMemo(() => {
    const stats = quadrantStats();
    const sideName = side();
    return (
      `Quadrant scatter: distance to ${sideName} (0 to 20 percent) versus days since ${sideName} touch (0 to ${stats.yMax}). ` +
      `${stats.plotted.toLocaleString()} of ${sorted().length.toLocaleString()} stocks plotted; ` +
      `${stats.beyondDistance.toLocaleString()} beyond 20 percent; ` +
      `${stats.beyondDays.toLocaleString()} beyond 365 days; ` +
      `${stats.missing.toLocaleString()} missing touch data. ` +
      `Every plotted point is labelled on the chart, and the point key lists each numbered point against its symbol.`
    );
  });


  const windowCounts = createMemo(() => dateWindowCounts(merged(), side(), asOf()));
  const bothEndsCount = createMemo(() => filterTouchRows(merged(), "both10", side()).length);

  const timelineOptions = createMemo(() => {
    const counts = windowCounts();
    return [
      { value: "atClose", label: `${atCloseWindowLabel(asOf())} (${counts.atClose})` },
      { value: "recent7", label: `2–7 days ago (${counts.recent7})` },
      { value: "recent30", label: `8–29 days ago (${counts.recent30})` },
      { value: "older30", label: `30+ days ago (${counts.older30})` },
      { value: "bothEnds", label: `Both ends >10d (${bothEndsCount()})` },
      { value: "undated", label: `No dated touch (${counts.undated})` },
      { value: "all", label: `All (${counts.all})` },
    ];
  });

  // Recent sort groups by the selected side's delivered touch DATE (newest
  // first). The numeric days_ago is calendar days in one unit end-to-end,
  // but the date is still the grouping key, and the header names it as the
  // LAST-touch date — even when it equals the snapshot as-of date, because
  // the snapshot close can be away from the level. Wall-clock "today" never
  // appears in headers (the row badge's "today" is the snapshot session).
  // Closest sort is one flat group: date buckets would interleave the gap
  // order and hide the nearest rows below newer-touch groups.
  const grouped = createMemo(() => {
    const sideName = side() === "high" ? "High" : "Low";
    if (effectiveSortMode() === "closest") {
      return visibleEntries().length === 0
        ? []
        : [
            {
              date: "closest",
              title: side() === "high" ? "Closest to high first" : "Closest to low first",
              rows: visibleEntries(),
            },
          ];
    }
    const groups = new Map<string, Range52SortEntry[]>();
    for (const entry of visibleEntries()) {
      const key = entry.touchDate ?? "undated";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(entry);
    }
    const datedKeys = [...groups.keys()]
      .filter((key) => key !== "undated")
      .sort((a, b) => b.localeCompare(a));
    const result = datedKeys.map((key) => {
      const plain = formatPlainDate(key);
      const title =
        plain === null
          ? "No dated touch"
          : `${sideName} last touched · ${plain}`;
      return { date: key, title, rows: groups.get(key)! };
    });
    const undated = groups.get("undated");
    if (undated) {
      result.push({ date: "undated", title: "No dated touch", rows: undated });
    }
    return result;
  });

  // Overflow is measured on the scrollport itself (scrollHeight vs
  // clientHeight): the scroll cue keys off real overflow at every width,
  // so a fitting list (single-group timeline frames) never shows it and a
  // clipped grouped list at desktop widths always does.
  const measureListOverflow = (el?: HTMLElement | null) => {
    const target =
      el ?? document.querySelector<HTMLElement>('[data-testid="range52-list"]');
    if (target) setListOverflows(target.scrollHeight > target.clientHeight + 1);
  };
  // Resize and scroll are high-frequency event streams and each tick forces a
  // synchronous layout read (scrollHeight/clientHeight on the scrollport), so
  // they coalesce into one read per animation frame instead of one per event.
  // The pending scrollport is kept so a scroll that lands after a resize still
  // measures the element (and its bottom position) rather than re-querying.
  let measureFrame = 0;
  let pendingMeasureEl: HTMLElement | null = null;
  const scheduleListMeasure = (el?: HTMLElement | null) => {
    if (el) pendingMeasureEl = el;
    if (measureFrame) return;
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      const target = pendingMeasureEl;
      pendingMeasureEl = null;
      measureListOverflow(target);
      if (target) {
        setListAtBottom(target.scrollTop + target.clientHeight >= target.scrollHeight - 4);
      }
    });
  };
  const onListResize = () => scheduleListMeasure();
  onMount(() => window.addEventListener("resize", onListResize));
  onCleanup(() => {
    window.removeEventListener("resize", onListResize);
    if (measureFrame) cancelAnimationFrame(measureFrame);
  });

  createEffect(() => {
    grouped();
    setListAtBottom(false);
    measureListOverflow();
  });

  // A poll replaces every decorated entry, so Solid's keyed For rebuilds the
  // rows and drops focus to <body>. Restore it to the same symbol, but never
  // steal focus from another control the user moved to.
  let focusedRowSymbol: string | null = null;
  createEffect(() => {
    grouped();
    const symbol = focusedRowSymbol;
    if (symbol === null) return;
    queueMicrotask(() => {
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body && active.isConnected) return;
      const rows = document.querySelectorAll<HTMLElement>(
        '[data-testid="range52-list"] [data-row-symbol]',
      );
      for (const row of rows) {
        if (row.dataset.rowSymbol === symbol) {
          row.focus();
          return;
        }
      }
    });
  });

  const nearestDate = createMemo(() => {
    if (!datesAvailable()) return null;
    const dates = merged()
      .map((row) => sideLastTouchDate(row, side()))
      .filter((value): value is string => value !== null)
      .sort((a, b) => b.localeCompare(a));
    return dates[0] ?? null;
  });

  const nearestCount = createMemo(() => {
    const date = nearestDate();
    if (date === null) return 0;
    return merged().filter((row) => sideLastTouchDate(row, side()) === date).length;
  });

  const countTitle = () =>
    `Showing ${visible().length} of ${sorted().length} matches · visible cap ${cap()} (max ${MAX_CEILING}).`;

  const freshness = createMemo(() =>
    bulk() === null && !bulkError() ? "Levels · loading…" : freshnessLabel(bulk()?.as_of, bulk()),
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
        <Box className="flex-shrink-0">
          <SegmentedControl
            value={side()}
            onChange={changeSide}
            data={RANGE52_SIDES.map((option) => ({ value: option.value, label: option.label }))}
            size="xs"
            aria-label="52-week level side"
            data-testid="range52-side-selector"
          />
        </Box>
        <Box className="flex-1 min-w-0" />
        <Box
          role="status"
          aria-atomic="true"
          data-testid="range52-count"
          title={countTitle()}
        >
          <Text size="xs" c={VIZ_MUTED} className="whitespace-nowrap font-mono tabular-nums">
            showing {visible().length} of {sorted().length}
          </Text>
        </Box>
      </ToolbarRow>

      <ToolbarRow
        gap={8}
        wrap
        className="px-2 py-1 flex-shrink-0"
        style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
        data-testid="range52-timeline-row"
      >
        {/* 390px: the rail owns a full-width line and clips to it (scrolling
            internally), so it never squeezes over the "as of …" note beside
            it. sm+ restores the inline rail sharing the row. */}
        <Box className="basis-full min-w-0 max-w-full overflow-hidden sm:flex-1 sm:basis-0 sm:overflow-visible">
          <SegmentedControl
            value={touchWindow()}
            onChange={changeWindow}
            data={timelineOptions()}
            size="xs"
            scrollable
            scrollLabel="Scroll touch timeline"
            scrollTestId="range52-touch-scroll"
            aria-label="Touch timeline window"
            data-testid="range52-touch-selector"
          />
        </Box>
        <Show when={asOfPlain()}>
          <Text
            size="xs"
            c={VIZ_MUTED}
            className="whitespace-nowrap font-mono tabular-nums flex-shrink-0"
            data-testid="range52-asof-note"
            title="Calendar days are counted back from this snapshot date"
          >
            as of {asOfPlain()}
          </Text>
        </Show>
        <Show when={undatedCount() > 0}>
          <button
            type="button"
            onClick={() => {
              setTouchWindow("undated");
              resetCap();
            }}
            class="text-xs whitespace-nowrap font-mono tabular-nums flex-shrink-0 underline cursor-pointer"
            style={{ color: VIZ_MUTED }}
            data-testid="range52-undated-note"
            title="Show rows with no dated touch"
            aria-label={`Show ${undatedCount()} undated ${undatedCount() === 1 ? "row" : "rows"}`}
          >
            {undatedCount()} undated
          </button>
        </Show>
        <Text
          size="xs"
          c={VIZ_MUTED}
          className="hidden whitespace-nowrap font-mono tabular-nums flex-shrink-0 sm:block"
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
        <Show when={side() === "high"}>
          <Box
            className="flex flex-shrink-0 flex-wrap items-center gap-1"
            role="group"
            aria-label="High presets"
            data-testid="range52-presets"
          >
            <For each={RANGE52_PRESETS}>
              {(option) => {
                const isActive = () => preset() === option.id && side() === "high";
                const optionTitle = () =>
                  option.id === "atHigh"
                    ? "Touched the 52-week high on the snapshot date, or closing at the high (0.0% gap)"
                    : option.id === "all"
                      ? "All distances to the 52-week high"
                      : `Within ${option.id === "within1" ? "1%" : "3%"} of the 52-week high`;
                return (
                  <button
                    type="button"
                    class="inline-flex h-6 items-center whitespace-nowrap rounded-fin border px-2 text-xs cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
                    style={{
                      "border-color": isActive() ? VIZ_UP : VIZ_GRID,
                      "background-color": isActive() ? alpha(VIZ_UP, 0.18) : VIZ_PANEL,
                      color: isActive() ? VIZ_TEXT : VIZ_MUTED,
                    }}
                    aria-pressed={isActive()}
                    aria-label={option.label}
                    title={optionTitle()}
                    data-testid={`range52-preset-${option.id}`}
                    onClick={() => applyPreset(option.id)}
                  >
                    {option.label}
                  </button>
                );
              }}
            </For>
          </Box>
        </Show>
        <Box className="min-w-0 flex-1">
          <Select
            size="xs"
            value={distance()}
            onChange={(value) => changeDistance((value ?? "all") as string)}
            data={RANGE52_FILTERS.map((option) => ({ value: option.id, label: option.label }))}
            aria-label="Distance to 52-week level"
            data-testid="range52-nearness-select"
          />
        </Box>
        <Box className="flex-shrink-0">
          <Select
            size="xs"
            h={24}
            w={168}
            value={sortMode()}
            onChange={(value) => changeSort((value ?? DEFAULT_RANGE52_SORT_MODE) as string)}
            data={[
              { value: "closest", label: range52SortLabel("closest", side()) },
              { value: "recent", label: range52SortLabel("recent", side()) },
            ]}
            aria-label="Sort 52-week range"
            data-testid="range52-sort-select"
          />
        </Box>
        <Show when={!props.rangeMode}>
          <Box className="flex-shrink-0">
            <Button
              size="xs"
              variant="outline"
              onClick={() => setMode((current) => (current === "range" ? "quadrant" : "range"))}
              data-testid="range52-map-toggle"
              title="Toggle list / quadrant map"
              aria-label={mode() === "range" ? "Show quadrant map" : "Show range list"}
            >
              {mode() === "range" ? "Map" : "List"}
            </Button>
          </Box>
        </Show>
      </ToolbarRow>

      <Show when={freshnessIssue()}>
        <ToolbarRow
          gap={8}
          className="px-2 py-1 flex-shrink-0"
          style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
          data-testid="range52-freshness-warning"
        >
          <Box role="alert" className="flex flex-wrap items-center gap-2">
            <Show
              when={bulkError()}
              fallback={
                <Text size="xs" c={VIZ_MUTED} className="whitespace-normal break-words">
                  No dated touch data in this snapshot. Showing the range-only list.
                </Text>
              }
            >
              <Text size="xs" c={VIZ_MUTED} className="whitespace-normal break-words">
                LevelBook touch dates unavailable. They could not be loaded. Showing the
                range-only list.
              </Text>
              <Button size="xs" variant="outline" onClick={loadBulk} data-testid="range52-retry">
                Retry
              </Button>
            </Show>
          </Box>
        </ToolbarRow>
      </Show>

      <Show
        when={filtered().length > 0}
        fallback={
          <Box className={VIS_EMPTY_CLASS} data-testid="range52-empty">
            <Show
              when={datesAvailable() && touchFiltered().length === 0 && nearestDate() !== null}
              fallback={
                <Text size="sm" c={VIZ_MUTED}>
                  No 52-week data in the current filter.
                </Text>
              }
            >
              <button
                type="button"
                onClick={() => {
                  const date = nearestDate();
                  setTouchWindow(date === null ? "all" : dateWindowForTouch(date, asOf()));
                  resetCap();
                }}
                className="text-sm underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
                style={{ color: VIZ_TEXT }}
                data-testid="range52-empty-suggestion"
              >
                No {sideLabel()} in this window: {nearestCount()} {nearestCount() === 1 ? "stock" : "stocks"} most recently touched {formatPlainDate(nearestDate())}
              </button>
            </Show>
          </Box>
        }
      >
        <Show
          when={mode() === "range"}
          fallback={
            <Box className="flex-1 min-w-0 min-h-0 flex flex-col min-[900px]:flex-none" data-testid="range52-quadrant">
              <ToolbarRow gap={8} wrap className="px-2 py-1 flex-shrink-0">
                <Text
                  size="xs"
                  c={VIZ_TEXT}
                  className="min-w-0 flex-1 whitespace-normal break-words font-mono tabular-nums"
                  data-testid="range52-quadrant-count"
                >
                  <span class="sm:hidden">
                    {/* Zero segments omitted at narrow so the count stays on
                        one line and the plot+key keep their height. */}
                    plotted {quadrantStats().plotted.toLocaleString()}
                    <Show when={quadrantStats().beyondDistance > 0}>
                      {" "}· {quadrantStats().beyondDistance.toLocaleString()} off-axis
                    </Show>
                    <Show when={quadrantStats().beyondDays > 0}>
                      {" "}· {quadrantStats().beyondDays.toLocaleString()} &gt;365d
                    </Show>
                    <Show when={quadrantStats().missing > 0}>
                      {" "}· {quadrantStats().missing.toLocaleString()} n/a
                    </Show>
                    {" "}· x 0–20% · y 0–{quadrantStats().yMax}d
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
                  distance × days since {side()} touch
                </Text>
              </ToolbarRow>
              <Box
                className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden min-[900px]:flex-row min-[900px]:flex-none"
                data-testid="range52-quadrant-chart-row"
              >
                <Range52QuadrantCanvas
                  option={quadrantOption()}
                  label={quadrantLabel()}
                  onSymbolClick={props.onSymbolClick}
                  onWidthChange={(width) => setNarrow(width <= 480)}
                />
                <Box
                  className="flex-none overflow-visible border-t px-2 py-1 min-[900px]:w-44 min-[900px]:overflow-y-auto min-[900px]:border-t-0 min-[900px]:border-l min-[900px]:max-h-[min(460px,54vh)]"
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
                  {/* Point key first (below): at narrow widths it must stay
                      in-frame inside the capped legend, ahead of the
                      descriptive notes that follow it. */}
                  <Text span size="xs" c={VIZ_MUTED} className="block leading-5">
                    Point key: chart labels without hover
                  </Text>
                  <Box
                    className="flex flex-wrap gap-x-3 gap-y-0.5 min-[900px]:flex-col min-[900px]:flex-nowrap min-[900px]:gap-x-0"
                    data-testid="range52-quadrant-point-key"
                  >
                    <For each={quadrantLegend().entries}>
                      {(entry) => {
                        const logoid = () => quadrantLogoidBySym().get(entry.sym) ?? null;
                        return (
                          <button
                            type="button"
                            class="inline-flex items-center gap-1 text-xs whitespace-nowrap text-left cursor-pointer hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
                            style={{ color: VIZ_TEXT }}
                            data-testid={`range52-point-key-${entry.number}`}
                            onClick={() => props.onSymbolClick?.(entry.sym)}
                          >
                            <span aria-hidden="true" className="flex flex-shrink-0">
                              <SymbolAvatar
                                size={18}
                                symbol={entry.sym}
                                name={displaySymbol(entry.sym)}
                                logo={
                                  hasLogo(logoid())
                                    ? undefined
                                    : symbolLogoUrl(displaySymbol(entry.sym))
                                }
                                logoid={logoid() ?? undefined}
                              />
                            </span>
                            {entry.number} {entry.label}
                          </button>
                        );
                      }}
                    </For>
                  </Box>
                  <Show when={quadrantLegend().total > quadrantLegend().entries.length}>
                    <Text span size="xs" c={VIZ_MUTED} className="block leading-5">
                      +{quadrantLegend().total - quadrantLegend().entries.length} more points. Hover to identify
                    </Text>
                  </Show>
                  <Text
                    span
                    size="xs"
                    c={VIZ_MUTED}
                    className="hidden leading-5 min-[900px]:block"
                    data-testid="range52-quadrant-area-note"
                  >
                    area ∝ √market cap
                    <Show when={quadrantStats().sizeCapped}>
                      {` · capped at ₹${Math.round(quadrantStats().sizePeak).toLocaleString("en-IN")} Cr`}
                    </Show>
                  </Text>
                  <Text
                    span
                    size="xs"
                    c={VIZ_MUTED}
                    className="hidden leading-5 min-[900px]:block"
                  >
                    lines: 5% · 10 days
                  </Text>
                  <Text
                    span
                    size="xs"
                    c={VIZ_MUTED}
                    className="hidden leading-5 whitespace-normal break-words min-[900px]:block"
                    data-testid="range52-quadrant-logo-note"
                  >
                    Logos: top 40 by mkt cap
                  </Text>
                </Box>
              </Box>
              {/* Desktop-only strip: below 900px the axis ranges fold into
                  the count line above and this strip reserves no height, so
                  the canvas/legend column can never paint over it. */}
              <Box
                className="hidden px-2 py-1 border-t flex-shrink-0 min-[900px]:block"
                style={{ "border-color": VIZ_GRID }}
              >
                <Text
                  size="xs"
                  c={VIZ_MUTED}
                  className="font-mono tabular-nums"
                  data-testid="range52-quadrant-caption"
                >
                  x: distance to {side()} (0–20%) · y: days since touch (0–{quadrantStats().yMax})
                </Text>
              </Box>
            </Box>
          }
        >
          <Range52Histogram
            rows={filtered()}
            pinnedBin={pinnedPosBin()}
            onPinnedBinChange={changePinnedPosBin}
          />

          <ToolbarRow
            gap={8}
            className="px-4 h-7 flex-shrink-0"
            style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
            data-testid="range52-header"
          >
            <Text span size="xs" c={VIZ_MUTED} className="w-30 flex-shrink-0">
              Symbol
            </Text>
            <Text span size="xs" c={VIZ_MUTED} className="flex-1 min-w-0">
              Low → high
            </Text>
            <Text
              span
              size="xs"
              c={VIZ_MUTED}
              className="w-28 flex-shrink-0 text-right sm:w-36"
            >
              {side() === "high" ? "Distance to high" : "Distance to low"}
            </Text>
            <Text
              span
              size="xs"
              c={VIZ_MUTED}
              className="hidden flex-shrink-0 text-right sm:block sm:w-44"
            >
              {touchWindow() === "bothEnds" ? "Last touches H · L" : "Last touch"}
            </Text>
          </ToolbarRow>

          {/* F11 empty-panel policy (1600px): panels shrink to content and
              rows never stretch. Below 900px the list flexes/scrolls; at
              >=900px it sizes to its rows (capped at 58vh, then scrolling)
              so a short subset pulls the footer up instead of letterboxing
              empty panel space between the last row and the footer. The
              >=900px chain is shrinkable (grow-0/shrink/basis-auto), not
              flex-none: a tall grouped list shrinks into the panel and
              scrolls internally instead of clipping past the footer —
              shrink-to-content still holds whenever the content fits.
              Any residual space below the footer is parent-owned frame
              height: MarketScreenerPanel.tsx mounts this vis via Dynamic
              inside its flex row (renderer roots are flex-1), so the panel
              height itself is that file's, not this view's. */}
          <Box
            className="relative flex-1 min-w-0 min-h-0 flex flex-col min-[900px]:grow-0 min-[900px]:shrink min-[900px]:basis-auto"
            data-testid="range52-list-region"
          >
          <Box
            className="flex-1 min-w-0 min-h-0 flex flex-col gap-1 overflow-auto p-2 min-[900px]:grow-0 min-[900px]:shrink min-[900px]:basis-auto min-[900px]:max-h-[58vh]"
            data-testid="range52-list"
            onScroll={(event: Event) => {
              scheduleListMeasure(event.currentTarget as HTMLElement);
            }}
          >
            {/* While the bulk fetch is pending the rows below still read
                "No dated touch" (no touch data merged yet), which is
                indistinguishable from a genuinely untouched snapshot. This
                line, visible at every width, names the loading state. */}
            <Show when={loading()}>
              <Box role="status" className="px-1 py-0.5 flex-shrink-0" data-testid="range52-loading">
                <Text size="xs" c={VIZ_MUTED} className="whitespace-nowrap font-mono tabular-nums">
                  Loading touch dates…
                </Text>
              </Box>
            </Show>
            <For each={grouped()}>
              {(group) => (
                <Box
                  className="flex flex-col gap-1"
                  role="group"
                  aria-labelledby={`range52-group-label-${group.date}`}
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
                      id={`range52-group-label-${group.date}`}
                      c={group.date !== "undated" && group.date === asOfCivilDate(asOf()) ? VIZ_UP : VIZ_TEXT}
                      className="whitespace-nowrap"
                      title={`Last date the price touched the 52-week ${side()} level; the snapshot close can be away from the level`}
                    >
                      {group.title} · {group.rows.length} {group.rows.length === 1 ? "stock" : "stocks"}
                    </Text>
                  </ToolbarRow>
                  <For each={group.rows}>
                    {(entry, index) => (
                      <Range52ListItem
                        row={entry.row}
                        display={entry.display}
                        rowKey={`${index()}-${entry.symbol}`}
                        side={side()}
                        extent={extent()}
                        showBothTouches={touchWindow() === "bothEnds"}
                        onSymbolClick={props.onSymbolClick}
                        onRowFocus={(symbol) => {
                          focusedRowSymbol = symbol;
                        }}
                      />
                    )}
                  </For>
                </Box>
              )}
            </For>
          </Box>
          {/* Overflow-conditioned scroll cue (every width) in a RESERVED
              strip below the scrollport (in-flow sibling, so the list
              shrinks by the cue height): never an overlay painting over
              the last visible card's meta line. Shows only while the
              scrollport actually overflows and is not scrolled to its
              end; a fitting list shows no cue at any width. */}
          <Show when={listOverflows() && !listAtBottom() && pinnedEntries().length > 3}>
            <Box
              className="flex h-6 flex-shrink-0 items-center justify-center border-t px-2"
              style={{ "border-color": VIZ_GRID, "background-color": VIZ_PANEL }}
              data-testid="range52-scroll-cue"
            >
              <Text span size="xs" c={VIZ_MUTED} className="font-mono tabular-nums">
                Scroll for more ↓
              </Text>
            </Box>
          </Show>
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
            <Show when={extentCapped()}>
              <Text
                size="xs"
                c={VIZ_MUTED}
                className="whitespace-nowrap font-mono tabular-nums"
                data-testid="range52-dot-scale-note"
              >
                dot colour capped at ±{extent().toFixed(2)}%
              </Text>
            </Show>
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
