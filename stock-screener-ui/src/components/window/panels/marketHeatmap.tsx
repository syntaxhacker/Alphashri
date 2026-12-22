import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type Accessor } from "solid-js";
import { ActionIcon, Box, Button, Select, Text, ToolbarRow, useDebouncedValue } from "@/ui";
import { IconRefresh } from "@/ui/icons";
import { homeMarketDescriptor, normalizeHomeMarket, type HomeApiMarket } from "@/config/homeMarket";
import { MARKET_UNIVERSE_DESCRIPTORS, marketUniverseDescriptor } from "@/config/marketUniverses";
import { fetchMarketSnapshot } from "@/api/marketScreener";
import type { MarketSnapshot, MarketUniverse } from "@/types/marketScreener";
import type { DockPanelContext, DockPanelSpec } from "../../dock/types";
import { useSymbolDock } from "../../common/symbolDockContext";
import { MarketMapView } from "../../market/MarketMapView";
import {
  DEFAULT_MARKET_SIZE_METRIC,
  isMarketSizeMetric,
  MARKET_COLOR_SCALE_NOTE,
  marketColorDomain,
  marketMetricOptions,
  marketTileColor,
  marketTileTextColor,
  marketTreemapMetrics,
  toTreemapRow,
  type MarketColorDomains,
  type MarketSizeMetric,
  type MarketSnapshotAggregates,
} from "../../market/marketTreemap";
import { getRawMetricValue } from "@/components/heatmap/heatmapUtils";
import { treemapSizeWeight } from "@/components/heatmap/stockTreemap";
import type { UseMarketSnapshotResult } from "../../market/useMarketSnapshotSolid";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  type MarketSnapshotEntry,
} from "./marketSnapshotHub";
import {
  buildSnapshotFilterParams,
  defaultMarketFilters,
  MARKET_SORT_OPTIONS,
  resetUniverseSpecificFilters,
  type MarketFilterState,
  type MarketSortKey,
} from "../../market/marketFilters";
import { HeatmapFiltersControl } from "./heatmapFilters";
import { isRecord } from "@/utils/isRecord";

const HEATMAP_UNIVERSE: MarketUniverse = "all_equity";

const UNIVERSE_OPTIONS = MARKET_UNIVERSE_DESCRIPTORS.map(({ value, label }) => ({ value, label }));
const UNIVERSE_VALUES = new Set<string>(MARKET_UNIVERSE_DESCRIPTORS.map((d) => d.value));
// The subtitle borrows the legend's own direction phrase so the two cannot drift.
const LEGEND_DIRECTION = MARKET_COLOR_SCALE_NOTE.split(" · ")[0] ?? MARKET_COLOR_SCALE_NOTE;

/** A value this small is a genuine flat day, not a tile with a spread. */
const FLAT_EPSILON = 1e-9;
/** A real zero gets 1% of the smallest moving tile, matching the shared builder. */
const ZERO_TILE_AREA_RATIO = 0.01;
/**
 * Settle window for the filtered-slice refetch. The snapshot hub bumps its
 * version on every stream frame; without a settle each frame aborts and
 * restarts this request. The slice stays at parity with the shared snapshot
 * within one window, and a frame burst costs a single request.
 */
export const FILTERED_SLICE_DEBOUNCE_MS = 300;

interface ImmediateTile {
  symbol: string;
  name: string;
  weight: number;
  fill: string;
  ink: string;
  detail: string;
}

function readUniverse(data: Record<string, unknown> | undefined): MarketUniverse {
  return (data?.universe ?? HEATMAP_UNIVERSE) as MarketUniverse;
}

const SORT_KEYS = new Set<string>(MARKET_SORT_OPTIONS.map((option) => option.value));
const finiteOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const boolOr = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The panel-owned slice of the window bag. Unknown keys (e.g. a removed
 * `colorBy` from an older build) are ignored here, not written back. */
export interface PersistedHeatmapSettings {
  universe?: MarketUniverse;
  sizeBy?: MarketSizeMetric;
  filters?: MarketFilterState;
}

export function parseHeatmapSettings(raw: unknown): PersistedHeatmapSettings {
  if (!isRecord(raw)) return {};
  const out: PersistedHeatmapSettings = {};
  const universe = typeof raw.universe === "string" && UNIVERSE_VALUES.has(raw.universe)
    ? (raw.universe as MarketUniverse)
    : undefined;
  if (universe) out.universe = universe;
  if (isMarketSizeMetric(raw.sizeBy)) out.sizeBy = raw.sizeBy;

  const rf = raw.filters;
  if (isRecord(rf)) {
    const base = defaultMarketFilters(universe ?? HEATMAP_UNIVERSE);
    out.filters = {
      ...base,
      search: typeof rf.search === "string" ? rf.search : base.search,
      capTiers: new Set(stringList(rf.capTiers)),
      priceMin: finiteOrNull(rf.priceMin),
      priceMax: finiteOrNull(rf.priceMax),
      dayChangeMin: finiteOrNull(rf.dayChangeMin),
      dayChangeMax: finiteOrNull(rf.dayChangeMax),
      mcapMinCr: finiteOrNull(rf.mcapMinCr),
      mcapMaxCr: finiteOrNull(rf.mcapMaxCr),
      rsiMin: finiteOrNull(rf.rsiMin),
      rsiMax: finiteOrNull(rf.rsiMax),
      relVolMin: finiteOrNull(rf.relVolMin),
      relVolMax: finiteOrNull(rf.relVolMax),
      aboveSma20: boolOr(rf.aboveSma20, false),
      aboveSma50: boolOr(rf.aboveSma50, false),
      aboveSma200: boolOr(rf.aboveSma200, false),
      fnoOnly: boolOr(rf.fnoOnly, false),
      sectors: stringList(rf.sectors),
      sort: typeof rf.sort === "string" && SORT_KEYS.has(rf.sort)
        ? (rf.sort as MarketSortKey)
        : base.sort,
    };
  }
  return out;
}

/** A Set is not JSON-safe; send it as an array and let the parser rebuild it. */
export function serializeFilters(filters: MarketFilterState): Record<string, unknown> {
  return { ...filters, capTiers: [...filters.capTiers] };
}

export function serializeHeatmapSettings(input: {
  universe: MarketUniverse;
  sizeBy: MarketSizeMetric;
  filters: MarketFilterState;
}): Record<string, unknown> {
  return {
    universe: input.universe,
    sizeBy: input.sizeBy,
    filters: serializeFilters(input.filters),
  };
}

function MarketHeatmapPanel(props: {
  context?: Accessor<DockPanelContext>;
  data: Accessor<Record<string, unknown> | undefined>;
  settings?: Accessor<Record<string, unknown>>;
  onSettingsChange?: (patch: Record<string, unknown>) => void;
}) {
  const dock = useSymbolDock();
  const stored = createMemo(() => parseHeatmapSettings(props.settings?.()));
  // The desk market (when the host supplies one) resolves through the one
  // home-market descriptor; no ctx market means this panel keeps its own
  // selector/default exactly as before.
  const ctxDescriptor = createMemo(() => {
    const market = props.context?.().market;
    return market === undefined ? undefined : homeMarketDescriptor(normalizeHomeMarket(market));
  });
  const view = createMemo(() => readUniverse(props.data()));
  const [universe, setUniverse] = createSignal<MarketUniverse>(
    stored().universe ?? ctxDescriptor()?.universe ?? view(),
  );
  // A late data arrival is authoritative only when the window bag carries no
  // universe of its own and no ctx market owns the scope — one saved value
  // per concept.
  createEffect(on(view, (value) => {
    if (stored().universe === undefined && ctxDescriptor() === undefined) setUniverse(value);
  }));

  // The snapshot hook is shared across windows showing the same universe. The
  // revision signal re-points this panel's facade when the shared entry changes.
  const [revision, setRevision] = createSignal(0);
  let entry: MarketSnapshotEntry | null = null;
  const attach = () => {
    const next = acquireMarketSnapshot(universe(), { deferCacheUntilEnabled: true });
    if (next === entry) {
      // acquire() already took a ref; the effect and onMount both call attach.
      releaseMarketSnapshot(next);
      return;
    }
    releaseMarketSnapshot(entry);
    entry = next;
    setRevision((n) => n + 1);
  };
  onMount(attach);
  createEffect(on(universe, () => attach()));
  onCleanup(() => {
    releaseMarketSnapshot(entry);
    entry = null;
  });
  const live = () => {
    revision();
    return entry?.hook;
  };
  // Backend-filtered slice, fetched only while filter params are active (see
  // the filterParams effect below); empty params reuse the hub frame above.
  const [filteredSnap, setFilteredSnap] = createSignal<MarketSnapshot | null>(null);
  const [filteredLoading, setFilteredLoading] = createSignal(false);
  const [filteredError, setFilteredError] = createSignal<Error | null>(null);
  const [filteredNonce, setFilteredNonce] = createSignal(0);
  let filteredForce = false;
  const snapshot: UseMarketSnapshotResult = {
    snapshot: () => live()?.snapshot() ?? null,
    rows: () => live()?.rows() ?? [],
    total: () => live()?.total() ?? 0,
    updateMode: () => live()?.updateMode() ?? null,
    asOf: () => live()?.asOf() ?? null,
    isLoading: () => live()?.isLoading() ?? false,
    error: () => live()?.error() ?? null,
    refresh: (force) => {
      live()?.refresh(force);
      if (force) filteredForce = true;
      setFilteredNonce((n) => n + 1);
    },
    lastUpdated: () => live()?.lastUpdated() ?? null,
    stale: () => live()?.stale() ?? false,
    ageSec: () => live()?.ageSec() ?? null,
    warming: () => live()?.warming() ?? false,
    snapshotVersion: () => live()?.snapshotVersion?.() ?? null,
    applyExternalFrame: (frame) => live()?.applyExternalFrame?.(frame) ?? false,
  };
  const [sizeBy, setSizeBy] = createSignal<MarketSizeMetric>(
    stored().sizeBy ?? DEFAULT_MARKET_SIZE_METRIC,
  );

  const currency = () => marketUniverseDescriptor(universe()).currency;
  const rows = () => snapshot.rows();
  const [filters, setFilters] = createSignal<MarketFilterState>(
    stored().filters ?? defaultMarketFilters(universe()),
  );
  const report = (patch: Record<string, unknown>) => props.onSettingsChange?.(patch);
  const patchFilters = (patch: Partial<MarketFilterState>) => {
    const next = { ...filters(), ...patch };
    setFilters(next);
    report({ filters: serializeFilters(next) });
  };
  // A late hydration or a tab switch swaps this already-mounted panel's bag.
  // Applying it here (without reporting) keeps the save path one-way.
  createEffect(on(stored, (value) => {
    if (value.universe !== undefined && value.universe !== universe()) setUniverse(value.universe);
    if (value.sizeBy !== undefined && value.sizeBy !== sizeBy()) setSizeBy(value.sizeBy);
    if (value.filters !== undefined) setFilters(value.filters);
  }));
  // A desk market flip re-seeds the universe: a US heatmap must not keep
  // showing the India universe (and vice versa). The first run only records
  // the starting market — mount-time precedence (settings bag, then ctx)
  // already chose the initial universe above.
  let previousApiMarket: HomeApiMarket | undefined;
  let ctxMarketSeen = false;
  createEffect(() => {
    const descriptor = ctxDescriptor();
    const apiMarket = descriptor?.apiMarket;
    if (!ctxMarketSeen) {
      ctxMarketSeen = true;
      previousApiMarket = apiMarket;
      return;
    }
    if (apiMarket === previousApiMarket) return;
    previousApiMarket = apiMarket;
    if (!descriptor || descriptor.universe === universe()) return;
    const nextFilters = resetUniverseSpecificFilters(filters(), descriptor.universe);
    setFilters(nextFilters);
    setUniverse(descriptor.universe);
    report({ universe: descriptor.universe, filters: serializeFilters(nextFilters) });
  });
  // Server-side filtering: the builder's params are the only filter input and
  // displayed rows are the backend's filtered rows — no client predicate over
  // the frame. Empty params are the hub request verbatim, so the shared frame
  // is reused instead of refetching it; active params refetch on change and
  // on each new hub frame version (freshness parity with the shared
  // snapshot). The version — not row/array identity — is the tick: a
  // delta-applied frame reuses unchanged row refs but bumps the version,
  // and an unchanged frame bumps neither.
  const filterParams = createMemo(() => buildSnapshotFilterParams(filters(), universe()));
  const paramsActive = () => Object.keys(filterParams()).length > 0;
  // Version bumps arrive on every stream frame; debounce them so a burst does
  // not abort/restart the filtered slice request once per frame.
  const [settledVersion] = useDebouncedValue(snapshot.snapshotVersion, FILTERED_SLICE_DEBOUNCE_MS);
  const activeFilteredSnap = (): MarketSnapshot | null => {
    const snap = filteredSnap();
    return snap && snap.universe === universe() ? snap : null;
  };
  createEffect(() => {
    const params = filterParams();
    const u = universe();
    void filteredNonce();
    // Reactive on the settled version only; the current version is read
    // untracked for the pre-version fallback below.
    void settledVersion();
    // Pre-version hooks/mocks have no version signal; fall back to row
    // identity there so the slice still tracks hub ticks until one lands.
    const version = untrack(snapshot.snapshotVersion);
    if (version === null || version === undefined) void rows();
    if (Object.keys(params).length === 0) {
      setFilteredLoading(false);
      setFilteredError(null);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setFilteredLoading(true);
    setFilteredError(null);
    const force = filteredForce;
    filteredForce = false;
    fetchMarketSnapshot(
      { universe: u, filters: params, ...(force ? { force: true } : {}) },
      { signal: controller.signal },
    )
      .then((res) => {
        if (cancelled || controller.signal.aborted) return;
        setFilteredSnap(res);
        setFilteredLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setFilteredError(e instanceof Error ? e : new Error(String(e)));
        setFilteredLoading(false);
      });
    onCleanup(() => {
      cancelled = true;
      controller.abort();
    });
  });
  const filteredRows = createMemo(() =>
    paramsActive() ? (activeFilteredSnap()?.rows ?? []) : rows(),
  );
  // Presentation tally over the shipped (backend-filtered) rows.
  const etfCount = createMemo(() => {
    let etfs = 0;
    for (const row of filteredRows()) if (row.etf) etfs += 1;
    return etfs;
  });
  const total = () => {
    if (paramsActive()) {
      const before = activeFilteredSnap()?.totalBeforeFilter;
      if (typeof before === "number") return Math.max(before, filteredRows().length);
    }
    return Math.max(snapshot.total(), rows().length);
  };
  // Backend pre-gate aggregates from the active response. `color_domains`
  // present → the shared domain; absent → its disclosed visible min/max
  // fallback (see `marketColorDomain` in marketTreemap.ts).
  const filteredAggregates = createMemo<MarketSnapshotAggregates | null>(() => {
    const agg = paramsActive()
      ? activeFilteredSnap()?.aggregates
      : snapshot.snapshot()?.aggregates;
    if (!isRecord(agg)) return null;
    const domains = agg.color_domains;
    return { color_domains: isRecord(domains) ? (domains as MarketColorDomains) : undefined };
  });
  const displayError = () => (paramsActive() ? filteredError() : snapshot.error());
  const displayLoading = () => (paramsActive() ? filteredLoading() : snapshot.isLoading());
  const formatCount = (count: number) =>
    count.toLocaleString(marketUniverseDescriptor(universe()).priceLocale);
  // The screener page and this panel share one vocabulary: a single Size by
  // control whose metric owns both tile area and colour. No local list, no
  // data-aware disable step — the registry is the only source of options.
  const metricOptions = createMemo(() => marketMetricOptions(currency()));
  const labelFor = (metric: MarketSizeMetric) =>
    metricOptions().find((option) => option.value === metric)?.label ?? metric;

  /**
   * Synchronous tiles for the window desk. ECharts is lazy-loaded, so a fresh
   * panel (or a slow module fetch) used to show the count with an empty body
   * for seconds. These tiles use the same metric/domain/zero-area rules as the
   * shared builder and are removed only once a real canvas has painted. The
   * domain is the backend `aggregates.color_domains` bound when present (the
   * shared builder's disclosed visible min/max fallback otherwise).
   */
  const immediateTiles = createMemo<{ tiles: ImmediateTile[]; flat: boolean }>(() => {
    const metric = sizeBy();
    const fmt = marketTreemapMetrics(currency()).find((m) => m.value === metric)?.fmt;
    const valid: Array<{ row: ReturnType<typeof toTreemapRow>; value: number }> = [];
    for (const row of filteredRows()) {
      const converted = toTreemapRow(row, currency());
      const value = getRawMetricValue(converted, metric);
      if (value !== null && Number.isFinite(value)) valid.push({ row: converted, value });
    }
    if (valid.length === 0) return { tiles: [], flat: false };
    const flat = valid.every((entry) => Math.abs(entry.value) <= FLAT_EPSILON);
    const domain = marketColorDomain(
      valid.map((entry) => entry.row),
      metric,
      filteredAggregates()?.color_domains,
    );
    const moving = valid
      .map((entry) => Math.abs(entry.value))
      .filter((value) => value > FLAT_EPSILON)
      .map((value) => treemapSizeWeight(metric, value));
    const smallest = moving.length > 0 ? Math.min(...moving) : 0;
    const zeroArea = smallest > 0 ? smallest * ZERO_TILE_AREA_RATIO : 1;
    const tiles = valid
      .map(({ row, value }) => ({
        symbol: row.symbol,
        name: row.name,
        weight: Math.abs(value) > FLAT_EPSILON ? treemapSizeWeight(metric, value) : zeroArea,
        fill: marketTileColor(metric, value, domain.min, domain.max),
        ink: marketTileTextColor(metric, value, domain.min, domain.max),
        detail: fmt ? fmt(value) : String(value),
      }))
      .sort((a, b) => b.weight - a.weight);
    return { tiles, flat };
  });
  // Every listed value is flat: there is no area/color signal to paint. Say so
  // instead of claiming "N of N" above an empty chart.
  const noSpread = createMemo(() => {
    const { tiles, flat } = immediateTiles();
    return filteredRows().length > 0 && (tiles.length === 0 || flat);
  });

  const [chartReady, setChartReady] = createSignal(false);
  let mapObserver: MutationObserver | undefined;
  let mapResizeObserver: ResizeObserver | undefined;
  let readyFrame = 0;
  const watchMap = (el: HTMLDivElement) => {
    mapObserver?.disconnect();
    mapResizeObserver?.disconnect();
    if (readyFrame) cancelAnimationFrame(readyFrame);
    readyFrame = 0;
    const check = () => {
      const canvas = el.querySelector("canvas");
      if (!canvas || readyFrame || canvas.getBoundingClientRect().width <= 0) return;
      // setOption runs in the same task as init; two frames guarantee paint.
      readyFrame = requestAnimationFrame(() => {
        readyFrame = requestAnimationFrame(() => {
          readyFrame = 0;
          setChartReady(true);
        });
      });
    };
    if (typeof MutationObserver !== "undefined") {
      mapObserver = new MutationObserver(check);
      mapObserver.observe(el, { childList: true, subtree: true });
    }
    if (typeof ResizeObserver !== "undefined") {
      mapResizeObserver = new ResizeObserver(check);
      mapResizeObserver.observe(el);
    }
    check();
  };
  createEffect(() => {
    if (filteredRows().length === 0 || noSpread()) setChartReady(false);
  });
  onCleanup(() => {
    mapObserver?.disconnect();
    mapResizeObserver?.disconnect();
    if (readyFrame) cancelAnimationFrame(readyFrame);
  });

  const staleLabel = () => {
    const age = snapshot.ageSec();
    if (age == null) return "Stale data";
    if (age < 60) return `Stale data · ${Math.round(age)}s old`;
    return `Stale data · ${Math.round(age / 60)}m old`;
  };

  const chooseUniverse = (value: string | null) => {
    if (!value || !UNIVERSE_VALUES.has(value)) return;
    const nextFilters = resetUniverseSpecificFilters(filters(), value as MarketUniverse);
    setFilters(nextFilters);
    setUniverse(value as MarketUniverse);
    report({ universe: value, filters: serializeFilters(nextFilters) });
  };
  const chooseSizeMetric = (value: string | null) => {
    if (!isMarketSizeMetric(value)) return;
    setSizeBy(value);
    report({ sizeBy: value });
  };
  const clearFilters = () => patchFilters(defaultMarketFilters(universe()));

  return (
    <Box data-testid="market-heatmap-panel" className="flex h-full min-h-0 flex-col">
      <Box className="flex-shrink-0 border-b border-fin-border" data-testid="market-heatmap-context">
        <ToolbarRow
          gap={8}
          className="min-h-8 px-2 py-1"
          data-testid="market-heatmap-context-row"
        >
          <Select
            size="xs"
            w={112}
            value={universe()}
            onChange={chooseUniverse}
            data={UNIVERSE_OPTIONS}
            aria-label="Market universe"
            data-testid="market-heatmap-universe"
          />
          <Text size="xs" c="dimmed" className="whitespace-nowrap">
            Size by
          </Text>
          <Select
            size="xs"
            w={112}
            value={sizeBy()}
            onChange={chooseSizeMetric}
            data={metricOptions()}
            aria-label="Size the heatmap by"
            data-testid="market-heatmap-metric"
          />
          <HeatmapFiltersControl
            filters={filters()}
            rows={rows()}
            universe={universe()}
            onChange={patchFilters}
          />
          {/* Kept as one unit: a greedy flex spacer pushed the count and
              refresh onto separate rows when the toolbar wraps on narrow. */}
          <Box className="ml-auto flex items-center gap-2">
            <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="market-heatmap-count">
              {noSpread()
                ? "No spread · 0 tiles"
                : `${formatCount(immediateTiles().tiles.length)} ${
                    immediateTiles().tiles.length === 1 ? "stock" : "stocks"
                  } · ${formatCount(etfCount())} ${
                    etfCount() === 1 ? "ETF" : "ETFs"
                  }`}
            </Text>
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label="Refresh market snapshot"
              data-testid="market-heatmap-refresh"
              onClick={() => snapshot.refresh(true)}
            >
              <IconRefresh size={14} />
            </ActionIcon>
          </Box>
        </ToolbarRow>
        <Box className="px-2 pb-1" data-testid="market-heatmap-encoding-row">
          <Text size="xs" c="dimmed" className="leading-tight" data-testid="market-heatmap-encoding">
            {"Size & Colour = "}{labelFor(sizeBy())} ({LEGEND_DIRECTION}) ·{" "}
            <span data-testid="heatmap-filter-count">
              {noSpread()
                ? `0 of ${formatCount(total())} tiles`
                : `${formatCount(immediateTiles().tiles.length)} of ${formatCount(total())}`}
            </span>
          </Text>
          <Show when={snapshot.stale() || !!snapshot.error()}>
            <Text
              size="xs"
              c="warning"
              fw={600}
              data-testid="market-heatmap-stale"
              className="whitespace-nowrap"
            >
              {staleLabel()}
            </Text>
          </Show>
        </Box>
      </Box>
      <Box className="flex flex-1 min-h-0 flex-col">
        <Show
          when={displayError()}
          fallback={
            <Show
              when={displayLoading() && filteredRows().length === 0}
              fallback={
                <Show
                  when={filteredRows().length > 0}
                  fallback={
                    <Box
                      data-testid="market-heatmap-empty"
                      className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2"
                    >
                      <Text size="xs" c="dimmed">
                        {rows().length > 0
                          ? "No stocks match these filters."
                          : "No stocks in this snapshot."}
                      </Text>
                      <Button
                        size="xs"
                        variant="subtle"
                        data-testid="market-heatmap-empty-action"
                        onClick={() => (rows().length > 0 ? clearFilters() : snapshot.refresh(true))}
                      >
                        {rows().length > 0 ? "Clear filters" : "Refresh snapshot"}
                      </Button>
                    </Box>
                  }
                >
                  <Show
                    when={!noSpread()}
                    fallback={
                      <Box
                        data-testid="market-heatmap-no-spread"
                        className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-2 text-center"
                      >
                        <Text size="xs" fw={700}>No heatmap spread today</Text>
                        <Text size="xs" c="dimmed">
                          All {formatCount(filteredRows().length)} stocks are flat on{" "}
                          {labelFor(sizeBy()).toLowerCase()}. Tiles appear when values move.
                        </Text>
                      </Box>
                    }
                  >
                    <Box className="relative flex min-h-0 flex-1 flex-col">
                      {/* The shared map lazy-loads ECharts. Until its canvas has
                          actually painted, paint the same stocks synchronously
                          so the count above never sits over a blank body. */}
                      <Show when={!chartReady()}>
                        <Box
                          data-testid="market-heatmap-immediate-tiles"
                          className="absolute inset-0 z-10 flex flex-wrap content-start items-start gap-[2px] overflow-hidden bg-fin-surface p-2"
                          style={{ "pointer-events": "none" }}
                        >
                          <For each={immediateTiles().tiles}>
                            {(tile) => (
                              <div
                                data-testid={`market-heatmap-tile-${tile.symbol}`}
                                class="flex max-h-24 min-w-[28px] grow basis-[64px] flex-col items-center justify-center gap-0.5 overflow-hidden rounded-[2px] px-1 py-2 text-center"
                                style={{
                                  "flex-grow": String(tile.weight),
                                  "background-color": tile.fill,
                                  color: tile.ink,
                                }}
                                title={`${tile.name} · ${tile.detail}`}
                              >
                                <span class="w-full truncate text-ui-micro font-bold leading-tight">
                                  {tile.symbol}
                                </span>
                                <span class="w-full truncate text-ui-micro leading-tight">
                                  {tile.detail}
                                </span>
                              </div>
                            )}
                          </For>
                        </Box>
                      </Show>
                      {/* The map's own legend is built with nowrap labels; in a
                          narrow pane those clipped mid-sentence. Let the shared
                          view keep its markup while the desk wrapper wraps them. */}
                      <div
                        ref={watchMap}
                        class="flex min-h-0 flex-1 flex-col [&_[data-testid='market-map-legend']]:h-auto! [&_[data-testid='market-map-legend']]:flex-wrap! [&_[data-testid='market-map-color-direction']]:whitespace-normal! [&_[data-testid='market-map-size-note']]:whitespace-normal!"
                      >
                        <MarketMapView
                          rows={filteredRows()}
                          aggregates={filteredAggregates()}
                          currency={currency()}
                          sizeBy={sizeBy()}
                          onSizeByChange={(value) => chooseSizeMetric(value)}
                          showSizeControl={false}
                          onSymbolClick={(symbol) =>
                            dock.open(
                              symbol,
                              "chart",
                              filteredRows().find((row) => row.symbol === symbol)?.exchange ?? undefined,
                            )
                          }
                        />
                      </div>
                    </Box>
                  </Show>
                </Show>
              }
            >
              <Box
                data-testid="market-heatmap-loading"
                className="flex h-full min-h-0 items-center justify-center p-2"
              >
                <Text size="xs" c="dimmed">Loading market snapshot…</Text>
              </Box>
            </Show>
          }
        >
          {(error) => (
            <Box
              data-testid="market-heatmap-error"
              className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-2"
            >
              <Text size="xs" fw={600}>Market snapshot unavailable</Text>
              <Text size="xs" c="dimmed">{error().message}</Text>
              <Button
                size="xs"
                variant="light"
                color="error"
                data-testid="market-heatmap-error-retry"
                onClick={() => snapshot.refresh(true)}
              >
                Retry
              </Button>
            </Box>
          )}
        </Show>
      </Box>
    </Box>
  );
}

/** A real panel spec: no page-local signals, only the dock data accessor + own hook. */
export const MARKET_HEATMAP_PANEL: DockPanelSpec = {
  id: "market.heatmap",
  page: "screener",
  title: "MARKET HEATMAP",
  size: 1.2,
  minWidth: 360,
  singleton: true,
  requires: [],
  data: (ctx) => {
    const descriptor = homeMarketDescriptor(normalizeHomeMarket(ctx().market));
    return { universe: descriptor.universe, currency: descriptor.currency };
  },
  mount: (ctx, api) => (
    <MarketHeatmapPanel
      context={ctx}
      data={api.data}
      settings={api.settings}
      onSettingsChange={api.onSettingsChange}
    />
  ),
};
