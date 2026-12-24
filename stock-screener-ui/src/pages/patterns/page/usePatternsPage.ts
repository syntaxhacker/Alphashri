import { batch, createEffect, createMemo, createSignal, mergeProps, on, onCleanup } from "solid-js";
import { useMediaQuery } from "@/ui";
import { fetchPatternImages } from "@/api/patternImages";
import { buildAppliedFilterChips } from "@/components/patterns/AppliedFilters";
import { formatTfLabel, lastNHitsPerTimeframe, matrixTfOrder, type PatternMatrixRow } from "@/components/patterns/symbolMatrix";
import { ALL_TIMEFRAMES_VALUE, FALLBACK_TIMEFRAMES, TIMEFRAME_ORDER } from "@/config/patterns";
import { filterByIndexGroup, type IndexGroup } from "@/config/indexGroups";
import { DEFAULT_PATTERN_FILTERS, getChartPatternsState, hasRestrictiveFilter, isLiveUniverse, LIVE_UNIVERSE, loadLiveFallbackHits, loadMoreResults, normalizeSearchQuery, subscribeToFields, availableUsPatternUniverses, isUsPatternUniverse, preferredUsPatternUniverse } from "@/state/chartPatterns";
import { useCopyFeedback } from "@/hooks/useCopyFeedback";
import { useStoreSnapshot } from "@/hooks/useStoreSubscription";
import type { PatternFullscreenViewProps } from "@/components/patterns/PatternFullscreenView";
import type { PatternFilters, PatternHitDTO, PatternMatrixHitDTO, PatternSummary } from "@/types/chartPatterns";
import { getSharedPatternMatrixCache, useLiveMatrixHits, usePatternMatrix, usePatternMatrixAll } from "../patternMatrix";
import {
  fullscreenDedupeKey,
  mergeFetchedHit,
  usePatternFullscreen,
} from "../patternsFullscreen";
import {
  buildMatrixRows,
  mergeNewestFirst,
  mergePresetOntoFilters,
  sameFilters,
  sameSequenceFilterArgs,
  sequenceFilterArgs,
  sequenceHits,
  stepIndex,
  summarizeDisplay,
  summarizeMatrixAllDisplay,
  usedMatrixTimeframes,
} from "../patternsDerived";
import { csvExportFilename, downloadCsv, toCsv } from "@/utils/copyCsv";
import { PATTERNS_CSV_COLUMNS, PATTERNS_MATRIX_CSV_COLUMNS } from "./csvColumns";
import { selectPatternExportHits } from "./patternExport";
import { useLiveResultsStream } from "./useLiveResultsStream";
import { usePatternListSorting } from "@/components/patterns/usePatternListSorting";
import { resolvedRailSort, sortOptionForSorting } from "@/components/patterns/patternListSort";
import { sortHitsNewest } from "@/components/patterns/selectLastN";
import { useLiveStatus } from "@/components/patterns/useLiveStatus";
import { sameDockSelection, type PatternDockSelection } from "@/hooks/usePatternUrlSync";
import type { SortEntry } from "@/components/common/TanStackTable";
import type { PatternsPageProps, ViewMode } from "./types";
import { liveLoopPhase } from "./livePlaceholder";
import { normalizeHomeMarket, type HomeMarket } from "@/config/homeMarket";

/** Single calm copy for the USA guard (no scan/filter error can compete with it). */
export const PATTERNS_USA_GUIDANCE =
  "Patterns scanning covers Indian listings only — switch the home market to India to see patterns.";

/**
 * Watch-tab copy when the active market is US. Watch stays India-only even
 * while Scan serves the US index universes, so it says so on its own instead
 * of inheriting the whole-page USA guard.
 */
export const PATTERNS_WATCH_INDIA_ONLY_GUIDANCE =
  "Breakout watch covers Indian listings only — switch the home market to India or pick an Indian universe to use Watch.";

/**
 * Hover/focus chart prefetch quiet window. Sweeping the pointer across result
 * rows would otherwise fire the two-phase chart warm-up for every row
 * crossed; only the row the user rests on is worth warming.
 */
export const PREFETCH_HOVER_DEBOUNCE_MS = 150;

/**
 * Transport for the live matrix overlay. The API module is imported lazily so
 * the page's static graph is unchanged when the overlay is off (the live scope
 * has its own results feed) and a partial API double cannot break the page at
 * import time. Failures resolve empty: the overlay ages out instead of
 * surfacing an error beside the batch matrix.
 */
async function loadLiveMatrixHits(): Promise<PatternHitDTO[]> {
  try {
    const api = await import("@/api/chartPatterns");
    const page = await api.fetchResults({ universe: LIVE_UNIVERSE });
    return page?.items ?? [];
  } catch {
    return [];
  }
}

/** True for the USA spellings of the home market (`us`/`usa`/`america`, any case). */
export function isUsaPatternUniverse(value: unknown): boolean {
  return normalizeHomeMarket(value) === "usa";
}

/**
 * The home market the user last picked, mirroring HomePage's precedence:
 * `?market=` in the URL wins over `localStorage["home.market"]`, else India.
 */
export function readHomeMarket(): HomeMarket {
  try {
    return normalizeHomeMarket(
      new URLSearchParams(window.location.search).get("market") ||
        window.localStorage.getItem("home.market"),
    );
  } catch {
    return "india";
  }
}

/**
 * Content equality for the header summary. A poll rebuilds the summary object
 * even when every displayed count is unchanged; keeping the previous object
 * when the content matches stops the header's stat bindings from re-running
 * (and writing the same values back) on every tick.
 */
function sameSummary(a: PatternSummary | null, b: PatternSummary | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aRecord = a as unknown as Record<string, unknown>;
  const bRecord = b as unknown as Record<string, unknown>;
  const aKeys = Object.keys(aRecord);
  if (aKeys.length !== Object.keys(bRecord).length) return false;
  for (const key of aKeys) {
    const before = aRecord[key];
    const after = bRecord[key];
    if (Object.is(before, after)) continue;
    if (
      typeof before !== "object" ||
      typeof after !== "object" ||
      before === null ||
      after === null
    ) {
      return false;
    }
    const beforeRecord = before as Record<string, unknown>;
    const afterRecord = after as Record<string, unknown>;
    const keys = Object.keys(beforeRecord);
    if (keys.length !== Object.keys(afterRecord).length) return false;
    for (const nested of keys) {
      if (!Object.is(beforeRecord[nested], afterRecord[nested])) return false;
    }
  }
  return true;
}

/**
 * Owns the Patterns page's local state, reactive derivations and event wiring.
 * `patternsDerived.ts` stays pure; everything with a signal or a DOM listener
 * lives here so the view layer can be assembled from narrow-props sections.
 */
export function usePatternsPage(props: PatternsPageProps) {
  // Solid props are getters — never destructure. Local accessors keep call
  // sites terse while staying lazy; the parent store drives reactivity.
  const timeframes = () => props.timeframes;
  const universes = () => props.universes;
  const patterns = () => props.patterns;
  const timeframe = () => props.timeframe;
  const setTimeframe = props.setTimeframe;
  const selectedTimeframes = () => props.selectedTimeframes ?? [props.timeframe];
  const setSelectedTimeframes = props.setSelectedTimeframes;
  const lookbackBars = () => props.lookbackBars;
  const setLookbackBars = props.setLookbackBars;
  const universe = () => props.universe;
  const setUniverse = props.setUniverse;
  // USA handling: pattern scanning used to be India-only, so a USA home
  // market (or a USA spelling arriving as the patterns universe) showed one
  // calm guidance state instead of Indian rows, 422 matrix/scan errors, or
  // dead scan controls. The backend now registers the US index universes
  // (`us_sp500`/`us_nasdaq`/`us_dow`), so the guard is conditioned on that
  // list: once one is served, a USA request is mapped onto it and the page
  // runs normally; until then the guard remains the fallback. The `storage`
  // listener is what lets a Home switch made in another tab recover this page
  // in place.
  const [homeMarket, setHomeMarket] = createSignal<HomeMarket>(readHomeMarket());
  createEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === "home.market" || event.key === null) setHomeMarket(readHomeMarket());
    };
    window.addEventListener("storage", onStorage);
    onCleanup(() => window.removeEventListener("storage", onStorage));
  });
  const usPatternUniverses = createMemo(() => availableUsPatternUniverses(universes()));
  const hasUsPatternUniverses = createMemo(() => usPatternUniverses().length > 0);
  // The requested market is US when the home market says so or the selected
  // universe is a US spelling/index. Watch stays India-only off this same flag.
  const usMarketActive = createMemo(
    () =>
      homeMarket() === "usa" ||
      isUsaPatternUniverse(universe()) ||
      isUsPatternUniverse(universe()),
  );
  const usaUnavailable = createMemo(() => usMarketActive() && !hasUsPatternUniverses());
  // Map a USA request onto a served US universe: the user's picked US
  // universe wins, else us_sp500. Writing the store selection (rather than
  // only remapping locally) keeps results, summary, scan and the URL on the
  // same universe the page displays.
  const requestedUsPatternUniverse = createMemo(() =>
    usMarketActive() ? preferredUsPatternUniverse(universe(), usPatternUniverses()) : null,
  );
  createEffect(() => {
    const target = requestedUsPatternUniverse();
    if (target && target !== universe()) setUniverse(target);
  });
  const filters = () => props.filters;
  const setFilter = props.setFilter;
  const resetFilters = props.resetFilters;
  const applyFilters = props.applyFilters;
  const customUniverse = () => props.customUniverse;
  const selectSymbols = props.selectSymbols;
  const job = () => props.job;
  const scanning = () => props.scanning;
  const queuePosition = () => props.queuePosition;
  const summary = () => props.summary;
  const results = () => props.results;
  // Paging window: the loaded-window cursor and has-more flag live in the
  // chart-patterns store (the same singleton the container snapshots), so read
  // them reactively instead of inferring them from results().length, which a
  // client-side filter or a streamed flush can skew.
  const resultsOffset = useStoreSnapshot(
    (cb) => subscribeToFields(["resultsOffset"], cb),
    () => getChartPatternsState().resultsOffset ?? 0,
  );
  const resultsHasMore = useStoreSnapshot(
    (cb) => subscribeToFields(["resultsHasMore"], cb),
    () => getChartPatternsState().resultsHasMore ?? false,
  );
  const loadMore = (): void => {
    void loadMoreResults();
  };
  const total = () => props.total;
  const streaming = () => props.streaming ?? false;
  const loading = () => props.loading;
  const error = () => props.error;
  const apiError = () => props.apiError ?? null;
  const scan = props.scan;
  const refresh = props.refresh;
  const forceRefresh = props.forceRefresh;
  const scanReplay = props.scanReplay;
  const replayAsOf = () => props.replayAsOf ?? null;
  const {
    fullscreen,
    openFromCard,
    openFromSymbol,
    prefetchSymbolChart: prefetchForHost,
    pinFullscreen,
    changeFullscreenTimeframe,
    changeFullscreenAsOf,
    refreshSymbolChart,
    selectFullscreenHit,
    closeFullscreen,
  } = usePatternFullscreen({
    // Accessors, not snapshots: Bars/TF changes after mount must reach the
    // next card open and as-of fetch.
    timeframe: () => timeframe(),
    lookbackBars: () => lookbackBars(),
    // Stored hits resolve within this universe (the /results row), not newest overall.
    universe: () => universe(),
    // Universe/timeframe/chart-option identity only — filter edits (search,
    // direction…) must not close the open chart. Changing the lookback produces
    // a different payload, so it is a scope change.
    scopeKey: () =>
      `${universe()}|${timeframe()}|${lookbackBars() ?? "d"}`,
    // Exactly one re-resolution per completed scan: the timestamp changes
    // once when the job finishes, not once per rendered item.
    resolutionKey: () => summary()?.last_scan_at ?? job()?.finished_at ?? null,
  });

  // Live refreshes replace row objects while the dock holds its snapshot:
  // resolve the open hit against the current results by stable identity
  // and write a refreshed row into the dock, so a refresh updates dock
  // content instead of leaving it stale. Only a row reference newer than
  // the one the snapshot was opened from is applied (unchanged re-sends
  // keep the previous row object; the first sight of a row is the source
  // the snapshot already derived from, and applying it would pin the row
  // as an explicit pick, blocking newest-hit promotion on reloads). A
  // scan-completion re-fetch therefore is never regressed by a stale row.
  // Identities absent from results (chart-detected/matrix opens) keep
  // their snapshot untouched.
  let appliedRow: { key: string; row: PatternHitDTO } | null = null;
  createEffect(() => {
    const hit = fullscreen()?.hit;
    if (!hit) {
      appliedRow = null;
      return;
    }
    const key = fullscreenDedupeKey(hit);
    const row = results().find((candidate) => fullscreenDedupeKey(candidate) === key);
    if (!row || appliedRow?.row === row) return;
    if (!appliedRow || appliedRow.key !== key) {
      appliedRow = { key, row };
      return;
    }
    appliedRow = { key, row };
    selectFullscreenHit(mergeFetchedHit(hit, row));
  });

  const isDesktop = useMediaQuery("(min-width: 1200px)");
  const [chartMaximized, setChartMaximized] = createSignal(false);

  // A chart closed by something other than the maximize toggle (resolution
  // change, 404, scope change) must not leave the next open stuck in modal.
  createEffect(() => {
    if (!fullscreen()) setChartMaximized(false);
  });

  // Focus management for explicit dock opens, mirroring SymbolDockProvider:
  // Enter/click on a card/chip asks for the dock, so focus moves into its
  // shell instead of staying on the opener behind it; hover/prefetch never
  // arm this. The opener is remembered so Esc/close returns focus to it, but
  // only when focus is still in (or was dropped by) the dock. The maximized
  // modal owns its own focus (and ResultsView refocuses the expand control
  // on collapse), so an armed focus is dropped there, never carried across.
  let dockOpener: HTMLElement | null = null;
  let dockFocusPending = false;
  const captureDockOpener = () => {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      active !== document.body &&
      document.body.contains(active) &&
      !(typeof active.closest === "function" &&
        active.closest('[data-testid="patterns-chart-dock-shell"]'))
    ) {
      dockOpener = active;
    }
  };
  const focusDockContainer = (): boolean => {
    const el = document.querySelector<HTMLElement>('[data-testid="patterns-chart-dock-shell"]');
    if (el) el.focus({ preventScroll: true });
    // A not-yet-connected container silently drops focus; only report success
    // once focus actually landed so the pending flag survives for a retry.
    return Boolean(el) && document.activeElement === el;
  };
  // Arm the post-open focus: the retry effect below covers later dock-state
  // changes, this microtask covers the render flush right after the open.
  const armDockFocus = () => {
    captureDockOpener();
    dockFocusPending = true;
    queueMicrotask(() => {
      if (dockFocusPending && focusDockContainer()) dockFocusPending = false;
    });
  };
  const restoreDockFocus = () => {
    const opener = dockOpener;
    dockOpener = null;
    dockFocusPending = false;
    if (!opener?.isConnected) return;
    const active = document.activeElement as HTMLElement | null;
    const inDock =
      active && typeof active.closest === "function"
        ? active.closest('[data-testid="patterns-chart-dock-shell"]')
        : null;
    if (!active || active === document.body || inDock || !document.body.contains(active)) {
      opener.focus({ preventScroll: true });
    }
  };

  const closeChart = () => {
    // Restore first: the batch below flushes the hidden-dock effect, which
    // clears the captured opener — restoring after it would find it gone.
    restoreDockFocus();
    batch(() => {
      setChartMaximized(false);
      closeFullscreen();
    });
  };
  const openChartHit = (hit: PatternHitDTO | PatternMatrixHitDTO | null) => {
      if (!hit || usaUnavailable()) return;
      armDockFocus();
      openFromCard(hit);
    };
  // Entering the USA guard (incl. a mid-session home switch) closes any
  // docked/modal Indian chart and the filter draft, so no wrong-universe
  // chart survives beside the guidance; switching back re-enables the page
  // derivations without a reload (the dock simply stays closed).
  createEffect(() => {
    if (!usaUnavailable()) return;
    if (fullscreen()) {
      restoreDockFocus();
      batch(() => {
        setChartMaximized(false);
        closeFullscreen();
      });
    }
  });
  const chartViewProps: Omit<PatternFullscreenViewProps, "opened" | "onClose"> = mergeProps(() => ({
    symbol: fullscreen()?.symbol ?? null,
    hit: fullscreen()?.hit ?? null,
    hits: fullscreen()?.hits ?? [],
    onSelectHit: selectFullscreenHit,
    candles: fullscreen()?.candles ?? [],
    overlays: [],
    indicators: fullscreen()?.indicators ?? null,
    srZones: fullscreen()?.srZones ?? [],
    timeframe: fullscreen()?.timeframe,
    timeframes: timeframes(),
    onTimeframeChange: changeFullscreenTimeframe,
    loading: fullscreen()?.loading ?? false,
    patternsLoading: fullscreen()?.patternsLoading ?? false,
    asOf: fullscreen()?.asOf ?? null,
    appliedAsOf: fullscreen()?.appliedAsOf ?? null,
    fromDate: fullscreen()?.fromDate ?? null,
    onAsOfChange: changeFullscreenAsOf,
    onRefresh: refreshSymbolChart,
    chartError: fullscreen()?.chartError ?? null,
    chartNote: fullscreen()?.chartNote ?? null,
    livePrice: fullscreen()?.livePrice ?? null,
    liveChange: fullscreen()?.liveChange ?? null,
    market: fullscreen()?.market,
  }));
  const [filtersOpen, setFiltersOpen] = createSignal(false);
  createEffect(() => {
    if (usaUnavailable() && filtersOpen()) setFiltersOpen(false);
  });
  const [internalView, setInternalView] = createSignal<ViewMode>(props.defaultView ?? "matrix");
  const rawView = () => props.view ?? internalView();
  // The live pseudo-universe is read-only and absent from the backend
  // registry, so the matrix endpoint (registry universes only) is unavailable
  // there — `/results`/`/summary` are free-form, so grid/list still work.
  const liveScope = () => isLiveUniverse(universe());
  // Live-loop health for the placeholder's honest paused/disabled state and
  // its read-only stored-hits fallback. The hook polls only while the live
  // scope is active and owns its own 60s interval.
  const liveStatus = useLiveStatus(liveScope);
  createEffect(() => {
    if (!liveScope()) return;
    const phase = liveLoopPhase(liveStatus());
    if (phase === "paused" || phase === "disabled") void loadLiveFallbackHits();
  });
  // The live pseudo-universe has no push stream of its own: newly saved hits
  // would otherwise only appear on reload. The store tail keeps one
  // /results/stream open while the scope is visible and merges by identity.
  useLiveResultsStream(liveScope);
  const liveFallbackHits = useStoreSnapshot(
    (cb) => subscribeToFields(["liveFallbackHits"], cb),
    () => getChartPatternsState().liveFallbackHits,
  );
  const view = createMemo<ViewMode>(() =>
    liveScope() && rawView() === "matrix" ? "grid" : rawView(),
  );
  // Header sort lifted above the results surface: a timeframe switch that
  // passes through the empty/loading placeholder remounts the list table,
  // and an unlifted sort would silently reset to the rail seed there. When
  // PatternsContainer owns the URL it passes controlled sorting props; the
  // local hook remains the standalone fallback.
  const {
    sorting: localListSorting,
    onSortingChange: setLocalListSorting,
    reseedSorting: reseedLocalListSorting,
  } = usePatternListSorting(
    () => filters().sort,
    () => view(),
  );
  const listSorting = () => props.listSorting ?? localListSorting();
  const setListSorting = (next: SortEntry[]) => {
    if (props.setListSorting) props.setListSorting(next);
    else setLocalListSorting(next);
  };
  const reseedListSorting = (railSort?: string) => {
    if (props.reseedListSorting) props.reseedListSorting(railSort);
    else reseedLocalListSorting(railSort);
  };
  const changeView = (next: ViewMode) => {
      if (next === "matrix" && liveScope()) return;
      if (props.setView) props.setView(next);
      else setInternalView(next);
    };
  // Persist the fallback so toggle/container state agree with the derived
  // view above (which covers the interim tick). Self-invalidating: once the
  // raw view is no longer "matrix" the guard is false, so this cannot loop.
  createEffect(() => {
    if (liveScope() && rawView() === "matrix") changeView("grid");
  });
  const [internalIndexGroup, setInternalIndexGroup] = createSignal<IndexGroup>("all");
  const indexGroup = createMemo(() => props.indexGroup ?? internalIndexGroup());
  const changeIndexGroup = (next: IndexGroup) => {
      if (props.setIndexGroup) props.setIndexGroup(next);
      else setInternalIndexGroup(next);
    };
  const [internalMembers, setInternalMembers] = createSignal<string | null>(null);
  const members = createMemo(() => props.members ?? internalMembers());
  const changeMembers = (indexId: string | null) => {
      if (props.setMembers) props.setMembers(indexId);
      else setInternalMembers(indexId);
    };
  const [internalMatrixAll, setInternalMatrixAll] = createSignal(false);
  // All-timeframes selection (container/URL or internal), rendered in place
  // in any view; a legacy "all" inside the concrete selection also activates
  // it, never as a concrete TF.
  const matrixAllTimeframes = createMemo(
    () =>
      (props.matrixAllTimeframes ?? internalMatrixAll()) ||
      selectedTimeframes().includes(ALL_TIMEFRAMES_VALUE),
  );
  const setMatrixAllTimeframes = (next: boolean) => {
    if (props.setMatrixAllTimeframes) props.setMatrixAllTimeframes(next);
    else setInternalMatrixAll(next);
  };
  const matrixAllActive = createMemo(() => matrixAllTimeframes() && !liveScope());
  const allRegistryTimeframes = createMemo(() => {
    const source = timeframes().length > 0 ? timeframes() : FALLBACK_TIMEFRAMES;
    return [...new Set(source.map((tf) => tf.id))].filter((id) => id !== ALL_TIMEFRAMES_VALUE);
  });
  const tfSelection = createMemo(() => {
    const concrete = selectedTimeframes().filter((tf) => tf !== ALL_TIMEFRAMES_VALUE);
    return concrete.length > 0 ? concrete : [timeframe()];
  });
  // Module-wide shared cache: a timeframe loaded in one mode (or a previous
  // mount) is reused within the 60s TTL instead of refetched when switching
  // modes or remounting the page.
  const matrixCache = getSharedPatternMatrixCache();
  const {
    data: matrixData,
    loading: matrixLoading,
    error: matrixError,
    apiError: matrixApiError,
    retry: retryMatrix,
  } = usePatternMatrix(
      () => universe(),
      () => !usaUnavailable() && !liveScope() && view() === "matrix" && !matrixAllTimeframes(),
      () => summary()?.last_scan_at ?? summary()?.data_through ?? null,
      () => tfSelection(),
      matrixCache,
    );
  const {
    sections: matrixAllRawSections,
    loading: matrixAllLoading,
    retrySection: retryMatrixSection,
    retryFailedSections: retryFailedMatrixSections,
  } = usePatternMatrixAll(
      () => universe(),
      () => !usaUnavailable() && matrixAllTimeframes() && !liveScope(),
      () => summary()?.last_scan_at ?? summary()?.data_through ?? null,
      () => allRegistryTimeframes(),
      matrixCache,
    );
  // Narrow filter slices: an edit to `q`/`sort` must not invalidate the
  // result-scanning memos below. The sequence slice uses structural equality
  // so its identity survives irrelevant filter edits.
  const sequenceArgs = createMemo(
    () => sequenceFilterArgs(filters()),
    undefined,
    { equals: sameSequenceFilterArgs },
  );
  const historyN = createMemo(() => filters().history ?? 1);
  const resultCount = createMemo(() => results().length);
  const customSymbolCount = createMemo(() => filters().symbols?.length ?? 0);
  // Data boundary: every downstream selection (list history, matrix rows,
  // All sections) consumes hits newest-first, so sort once here instead of
  // re-sorting per symbol group in selectLastN. Sequence matching runs first
  // because it walks the feed order.
  //
  // The order is maintained incrementally across stream flushes: between
  // query/filter changes the feed only grows, so each flush orders just its
  // new hits and merges them into the previous order instead of re-sorting
  // the whole accumulated list on every 50ms tick (O(n log n) → O(n + k log k)
  // per flush). A replaced feed (query change, filter, GET fallback) or an
  // active sequence filter (a full-set match) falls back to one full sort.
  let newestFirst: { source: readonly PatternHitDTO[]; sorted: PatternHitDTO[] } | null = null;
  const sequencedResults = createMemo(() => {
    if (usaUnavailable()) return [];
    const filtered = sequenceHits(results(), sequenceArgs());
    if (newestFirst) {
      const merged = mergeNewestFirst(newestFirst.source, newestFirst.sorted, filtered);
      if (merged) {
        newestFirst = { source: filtered, sorted: merged };
        return merged;
      }
    }
    const sorted = sortHitsNewest(filtered);
    newestFirst = { source: filtered, sorted };
    return sorted;
  });
  // The empty-feed gate for All sections, shared with the TF-columns empty
  // recovery row: sequence-only narrowing counts even though
  // `hasRestrictiveFilter` alone would miss it.
  const restrictiveFilters = createMemo(
    () => hasRestrictiveFilter(filters()) || filters().sequence === true,
  );

  // The matrix endpoint ignores the filters (it returns the whole universe), so
  // narrow its rows to the filtered/sequenced symbols and show their hits.
  const matrixRows = createMemo(
    (previous: PatternMatrixRow[] = []) =>
      buildMatrixRows(
        matrixData()?.rows ?? [],
        sequencedResults(),
        historyN(),
        tfSelection(),
        previous,
      ),
  );
  const latestResults = createMemo(() => lastNHitsPerTimeframe(sequencedResults(), historyN()));
  const activeIndexGroup = createMemo((): IndexGroup => universe() === "indices" ? indexGroup() : "all");
  // One column per registry timeframe in All mode (rendered as a single
  // TF-columns matrix). The primary timeframe reuses the enriched/filtered
  // results feed exactly like the single-TF matrix; other timeframes have no
  // results feed, so their rows come from that timeframe's own matrix
  // payload, unioned across sections by the TF-columns component.
  //
  // The matrix endpoint accepts no filter params (universe/limit/timeframes
  // only), so secondary sections cannot honour the pattern-level filters
  // (direction/status/pattern_id/min_*, sequence, …): with a non-empty feed
  // they show the full payload, filtered only by the symbol-level search
  // below. That is the pre-existing approximation, widened on purpose —
  // the old feed∩payload narrowing silently dropped symbols whose hits
  // exist only on secondary timeframes (no primary-TF hit puts them in the
  // feed), so a 15m-only symbol vanished from every column and the header
  // counts fell short of the payload counts. Search (`q`) is per-symbol —
  // symbol/name substring, case-insensitive, the same predicate the backend
  // applies to /results — so it is re-applied here to the payload hits: a
  // secondary-only symbol matching `q` stays visible, one that does not
  // stays hidden. Pattern-level filters remain unapplied to secondary
  // payload hits (the primary column still uses the filtered feed); closing
  // that gap needs filter support on the matrix endpoint, not a narrower
  // symbol union.
  //
  // The empty-feed gate is unchanged: an empty filtered feed under
  // restrictive filters (incl. sequence-only) keeps every section empty —
  // falling back to payload hits would show patterns the active
  // search/filters just excluded. With no restrictive filter the payload is
  // the true set and stays browsable. Sequence is the one pattern-level
  // filter also applied to secondary payloads (symbol-level): a sequenced
  // subset must not leak unsequenced symbols through other columns.
  const matrixAllSections = createMemo(() => {
    if (usaUnavailable()) return [];
    const feed = sequencedResults();
    const restrictive = restrictiveFilters();
    const sequencedSymbols =
      filters().sequence === true ? new Set(feed.map((hit) => hit.symbol)) : null;
    const q = normalizeSearchQuery(filters().q).toLowerCase();
    return matrixAllRawSections().map((section) => {
      const tf = section.timeframe;
      const payloadRows = section.data?.rows ?? [];
      const payloadHits = payloadRows
        .flatMap((row) => row.hits ?? [])
        .filter((hit) => hit.timeframe === tf);
      const feedHits = feed.filter((hit) => hit.timeframe === tf);
      const nameBySymbol = new Map<string, string | null>();
      for (const row of payloadRows) {
        if (!nameBySymbol.has(row.symbol)) nameBySymbol.set(row.symbol, row.name ?? null);
      }
      const qVisiblePayloadHits =
        q === ""
          ? payloadHits
          : payloadHits.filter((hit) => {
              const name = hit.name ?? nameBySymbol.get(hit.symbol) ?? null;
              return (
                hit.symbol.toLowerCase().includes(q) ||
                (name ?? "").toLowerCase().includes(q)
              );
            });
      const visiblePayloadHits = sequencedSymbols
        ? qVisiblePayloadHits.filter((hit) => sequencedSymbols.has(hit.symbol))
        : qVisiblePayloadHits;
      const sectionHits: Array<PatternHitDTO | PatternMatrixHitDTO> =
        tf === timeframe() && feedHits.length > 0
          ? feedHits
          : feed.length === 0 && restrictive
            ? []
            : visiblePayloadHits;
      // buildMatrixRows keeps rows whose TF cell exists even without a slim
      // hit, so only rows surviving the section's own filters are eligible:
      // the feed scope for the primary column, the q/sequence-narrowed
      // payload otherwise, and nothing while the restrictive gate is closed
      // (the unfiltered cell map must not resurrect filtered-out symbols).
      const gated = feed.length === 0 && restrictive;
      const feedDriven = tf === timeframe() && feedHits.length > 0;
      const payloadNarrowed = q !== "" || sequencedSymbols !== null;
      const eligibleRows = gated
        ? []
        : feedDriven
          ? payloadRows.filter((row) => feedHits.some((hit) => hit.symbol === row.symbol))
          : payloadNarrowed
            ? payloadRows.filter((row) =>
                visiblePayloadHits.some((hit) => hit.symbol === row.symbol),
              )
            : payloadRows;
      const rows = filterByIndexGroup(
        buildMatrixRows(eligibleRows, sectionHits, historyN(), [tf]),
        activeIndexGroup(),
      );
      return {
        timeframe: tf,
        label: formatTfLabel(tf),
        rows,
        count: rows.reduce((sum, row) => sum + row.hit_count, 0),
        loading: section.loading,
        error: section.error,
        apiError: section.apiError ?? null,
      };
    });
  });
  const filteredLatest = createMemo(() => filterByIndexGroup(latestResults(), activeIndexGroup()));
  const filteredMatrixRows = createMemo(() => {
    if (matrixAllActive()) return matrixAllSections().flatMap((section) => section.rows);
    return filterByIndexGroup(matrixRows(), activeIndexGroup());
  });
  const displaySummary = createMemo(
    () => {
      if (usaUnavailable()) return null;
      const baseDisplay = summarizeDisplay(summary(), filteredLatest(), resultCount(), total());
      if (!matrixAllActive()) return baseDisplay;
      // Stats honesty in All mode: whenever the TF-columns sections carry
      // visible hits, the header derives from those sections (union-symbol
      // counts — see `summarizeMatrixAllDisplay`) instead of recounting the
      // primary-TF feed beside live multi-TF column headers, on the success
      // path as much as when the feed errored/absent. Sections with no hits
      // (e.g. the restrictive empty-feed gate) keep the existing summary.
      const sections = matrixAllSections();
      const hasSectionHits = sections.some((section) =>
        section.rows.some((row) => (row.hits?.length ?? 0) > 0),
      );
      if (!hasSectionHits) return baseDisplay;
      const fallbackDataThrough =
        matrixAllRawSections().find((section) => section.data?.data_through)?.data
          ?.data_through ?? null;
      return summarizeMatrixAllDisplay(summary(), sections, fallbackDataThrough) ?? baseDisplay;
    },
    undefined,
    { equals: sameSummary },
  );
  const matrixTimeframes = createMemo(() => usedMatrixTimeframes(matrixData()));
  // Merged-mode glyph columns: every selected TF keeps a column even when it
  // has zero cells in the payload (rendered blank), so a selection is never
  // silently dropped. "Known" is the server registry ∪ the canonical matrix
  // ladder (the pre-catalog fallback omits ladder TFs such as 3m/2h); a TF
  // known to neither keeps a column only when the data carries cells for it.
  // Unselected data TFs never add a column (stale-data guard, as before).
  // All mode is untouched.
  const matrixVisibleTimeframes = createMemo(() => {
    if (matrixAllTimeframes()) return allRegistryTimeframes();
    const selected = tfSelection();
    const known = new Set([...allRegistryTimeframes(), ...TIMEFRAME_ORDER]);
    const knownSelected = selected.filter((tf) => known.has(tf));
    const usedSelected = matrixTimeframes().filter((tf) => selected.includes(tf));
    return matrixTfOrder([...new Set([...knownSelected, ...usedSelected])]);
  });
  /**
   * Retry for a failed results load: refetch results+summary AND re-request
   * the matrix scope. The matrix hooks key off `summary.last_scan_at`, which a
   * plain refresh does not change, so a matrix failure would otherwise survive
   * every Retry click. Each matrix retry is a no-op in the views where its
   * hook is disabled, so this is safe to fire unconditionally.
   */
  const retryLoad = (): void => {
    refresh();
    retryMatrix();
    retryFailedMatrixSections();
  };
  const hasRows = createMemo(() =>
    matrixAllActive()
      ? filteredMatrixRows().length > 0
      : view() === "matrix"
        ? filteredMatrixRows().length > 0
        : filteredLatest().length > 0,
  );
  const emptyCustom = createMemo(() => universe() === customUniverse() && customSymbolCount() === 0);
  const [internalTab, setInternalTab] = createSignal<"scan" | "watch">("scan");
  const activeTab = createMemo(() => props.tab ?? internalTab());
  const handleTabChange = (value: string | null) => {
      if (value !== "scan" && value !== "watch") return;
      if (props.setTab) props.setTab(value);
      else setInternalTab(value);
    };
  // Live overlay for the All-timeframes matrix: the matrix is the last batch
  // scan, so poll the live pseudo-universe while it is actually on screen
  // (Scan tab) and badge fresh detections over the batch cells. A hidden
  // matrix disables the hook, which clears its pollers.
  const liveMatrix = useLiveMatrixHits({
    enabled: () => matrixAllActive() && activeTab() === "scan",
    load: loadLiveMatrixHits,
  });
  const [draftFilters, setDraftFilters] = createSignal<PatternFilters>(filters());
  // Sort is seeded from the lifted header sort, not copied from the rail:
  // header clicks are table-local (never `filters.sort`), so a rail copy
  // would show "Confidence" while Age▼ is painted behind the modal. The
  // seed is a rail key where the header maps exactly, else a `__header__:`
  // pseudo value naming the column+direction (resolved back to the rail
  // sort on Apply — it never reaches `filters.sort`/URL).
  const [draftSortTouched, setDraftSortTouched] = createSignal(false);
  const [draftSortSeed, setDraftSortSeed] = createSignal<string | undefined>(undefined);
  let wasFiltersOpen = false;
  createEffect(() => {
    const open = filtersOpen();
    const entering = open && !wasFiltersOpen;
    wasFiltersOpen = open;
    if (!entering) return;
    setDraftSortTouched(false);
    const seed = sortOptionForSorting(listSorting()).value;
    setDraftSortSeed(seed);
    setDraftFilters({
      ...filters(),
      sort: seed as PatternFilters["sort"],
    });
  });
  const withResolvedSort = (draft: PatternFilters): PatternFilters => ({
    ...draft,
    sort: resolvedRailSort(draft.sort, filters().sort, draftSortTouched()) as PatternFilters["sort"],
  });
  const setDraftFilter = (key: string, value: unknown): void => {
    if (key === "sort") setDraftSortTouched(true);
    setDraftFilters((prev) => ({ ...prev, [key]: value }) as PatternFilters);
  };
  const resetDraft = (): void => {
    setDraftSortTouched(true);
    setDraftFilters(DEFAULT_PATTERN_FILTERS);
  };
  const applyDraftPreset = (patch: Partial<PatternFilters>): void => {
    // A preset is a complete filter state: merge onto defaults so keys it does
    // not mention are reset (matching the rail's documented contract) instead
    // of inheriting whatever was staged before. The symbol scope — and the
    // results search `q`, invisible inside this modal — are exempt.
    setDraftSortTouched(true);
    setDraftFilters((prev) => mergePresetOntoFilters(prev, patch));
  };
  // An unchanged draft (post-preset-merge) must not reload: applyFilters refetches
  // results + summary, so Done on an untouched modal would be a wasted round-trip.
  const applyDraftFilters = (draft: PatternFilters): void => {
    const resolved = withResolvedSort(draft);
    // An explicit Sort pick that differs from the seeded display must
    // reseed the header even when it re-selects the current rail key: the
    // rail string is unchanged then, so the hook's rail-change effect alone
    // would leave the diverged header sort painted.
    if (draftSortTouched() && draft.sort !== draftSortSeed()) {
      reseedListSorting(resolved.sort);
    }
    if (!sameFilters({ ...resolved, q: normalizeSearchQuery(resolved.q) }, filters())) {
      applyFilters(resolved);
    }
  };
  const applyDraft = (): void => batch(() => {
    applyDraftFilters(draftFilters());
    setFiltersOpen(false);
  });
  const cancelDraft = (): void => batch(() => {
    setDraftSortTouched(false);
    setDraftFilters(filters());
    setFiltersOpen(false);
  });
  // Keyboard: `/` focuses results search, `f` opens the filter modal,
  // ⌘/Ctrl+Enter applies the staged filters. Ignored while typing.
  // Latest draft in a ref so typing inside the modal does not re-register the
  // window listener on every keystroke.
  const draftFiltersRef = { current: draftFilters() };
  // Keep the ref in sync in its own effect: the keydown effect must not depend
  // on `draftFilters()` or it would re-register the window listener each edit.
  createEffect(() => {
    draftFiltersRef.current = draftFilters();
  });
  createEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (filtersOpen() && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        batch(() => {
          applyDraftFilters(draftFiltersRef.current);
          setFiltersOpen(false);
        });
        return;
      }
      if (event.defaultPrevented) return;
      // Scan-only shortcuts, like the dock handler below: on the Watch tab
      // there is no results search to focus and Filters belong to Scan.
      if (activeTab() !== "scan") return;
      // Dialogs and open popups own the keyboard while open. The presence
      // check covers focus sitting on a popup's trigger, outside the popup.
      if (
        target?.closest(
          '[role="dialog"], [role="menu"], [role="listbox"], [role="combobox"], [role="textbox"], [role="searchbox"]',
        )
      ) {
        return;
      }
      if (document.querySelector('[role="menu"], [role="listbox"]')) return;
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "/") {
        event.preventDefault();
        document
          .querySelector<HTMLInputElement>('[data-testid="patterns-results-search"]')
          ?.focus();
        return;
      }
      if (event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFiltersOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });
  const [patternImages, setPatternImages] = createSignal<Record<string, string>>({});
  // Single source of truth for the badge: the same chips rendered below the
  // toolbar, so "Filters (n)" can never disagree with what is on screen.
  const activeChips = createMemo(() => buildAppliedFilterChips(filters(), patterns()));
  const activeFilterCount = createMemo(() => activeChips().length);
  const activeFilterGroups = createMemo(() => Array.from(new Set(activeChips().map((chip) => chip.group))));
  const draftDirty = createMemo(() => !sameFilters(withResolvedSort(draftFilters()), filters()));
  const draftChipCount = createMemo(() =>
    buildAppliedFilterChips(withResolvedSort(draftFilters()), patterns()).length,
  );
  const scanActive = createMemo(() =>
    !usaUnavailable() &&
    (scanning() || job()?.status === "running" || job()?.status === "queued"),
  );
  const refreshing = createMemo(() =>
    !usaUnavailable() &&
    (matrixAllActive()
      ? matrixAllLoading()
      : view() === "matrix"
        ? matrixLoading()
        : loading()),
  );
  const [showRefresh, setShowRefresh] = createSignal(false);
  createEffect(() => {
    if (!refreshing()) {
      setShowRefresh(false);
      return;
    }
    const timer = window.setTimeout(() => setShowRefresh(true), 200);
    onCleanup(() => window.clearTimeout(timer));
  });

  const toggleFilterValue = (key: "status" | "direction", value: string): void => {
      const current = (filters()[key] ?? []) as string[];
      setFilter(key, current.includes(value) ? current.filter((v) => v !== value) : [...current, value]);
    };

  const { copyMsg, copyFailed, copyRows, copySymbols } = useCopyFeedback();
  // Rows emitted by the rendered tables/cards in their post-sort, post-filter
  // order. Export consumes them so a header sort or live filter is respected.
  const [listOrder, setListOrder] = createSignal<PatternHitDTO[] | null>(null);
  const [matrixOrder, setMatrixOrder] = createSignal<PatternMatrixRow[] | null>(null);
  const [gridOrder, setGridOrder] = createSignal<PatternHitDTO[] | null>(null);
  // Export what you see: List/Grid export the hit list; Matrix flattens the
  // rendered rows' hits. All renders the TF-columns matrix in any view, so
  // its section-flattened export (Timeframe first) wins over the view gate.
  const exportHits = (): Array<PatternHitDTO | PatternMatrixHitDTO> =>
    selectPatternExportHits({
      matrixAllActive: matrixAllActive(),
      view: view(),
      matrixAllSections: matrixAllSections(),
      filteredLatest: filteredLatest(),
      filteredMatrixRows: filteredMatrixRows(),
      listOrder: listOrder(),
      matrixOrder: matrixOrder(),
      gridOrder: gridOrder(),
    });
  const exportColumns = () =>
    matrixAllActive() || view() === "matrix"
      ? PATTERNS_MATRIX_CSV_COLUMNS
      : PATTERNS_CSV_COLUMNS;
  const exportFilePrefix = (): string => {
    if (matrixAllActive()) return "patterns-matrix-all";
    if (view() === "matrix") return "patterns-matrix";
    if (view() === "grid") return "patterns-grid";
    return "patterns-list";
  };
  const handleCopyCsv = (): void => {
    void copyRows(exportHits(), exportColumns());
  };
  const handleDownloadCsv = (): void => {
    const rows = exportHits();
    if (rows.length === 0) return;
    downloadCsv(
      csvExportFilename(exportFilePrefix()),
      toCsv(rows as Array<Record<string, unknown>>, exportColumns()),
    );
  };
  const handleCopySymbols = (): void => {
    void copySymbols(exportHits());
  };

  createEffect(() => {
    if (!filtersOpen() || usaUnavailable()) return;
    let active = true;
    fetchPatternImages()
      .then((map) => {
        if (active) setPatternImages(map);
      })
      .catch(() => {
        /* non-fatal: tiles fall back to placeholders */
      });
    onCleanup(() => {
      active = false;
    });
  });

  // ---- Docked chart sequence: prev/next + keyboard -----------------------
  // The table re-sorts internally when a header is clicked, so step through
  // the rows it actually rendered (emitted by TanStackTable) rather than the
  // server order. The matrix emits its filtered+sorted rows, which also makes
  // the multi-timeframe `row.best` match the hit the click opens.
  const dockSequence = createMemo(() => {
    // All renders in any view: step the union of section bests, so a
    // secondary-TF chip hit is in the sequence the stepper walks.
    if (matrixAllActive()) {
      return matrixAllSections().flatMap((section) =>
        section.rows.flatMap((row) => (row.best ? [row.best] : [])),
      );
    }
    if (view() === "matrix") {
      return (matrixOrder() ?? filteredMatrixRows()).flatMap((row) =>
        row.best ? [row.best] : [],
      );
    }
    if (view() === "grid") return gridOrder() ?? filteredLatest();
    return view() === "list" ? (listOrder() ?? filteredLatest()) : filteredLatest();
  });
  const activeHitKey = createMemo(() => fullscreen()?.hit ? fullscreenDedupeKey(fullscreen()!.hit!) : null);
  const activeIndex = createMemo(() =>
      activeHitKey()
        ? dockSequence().findIndex((hit) => fullscreenDedupeKey(hit) === activeHitKey())
        : -1);
  const stepChart = (delta: number) => {
      const sequence = dockSequence();
      const next = stepIndex(sequence.length, activeIndex(), delta);
      const hit = sequence[next];
      if (hit) openFromCard(hit);
    };

  // TF-aware so a Matrix-All section icon opens its own section frame
  // instead of silently falling back to the page primary timeframe.
  const openSymbolPinned = (symbol: string, timeframe?: string) => {
      if (!usaUnavailable()) {
        armDockFocus();
        openFromSymbol(symbol, timeframe);
      }
    };

  // Hover/focus prefetch fires per row as the pointer sweeps the list (two
  // chart requests per row). Keep only the row the user rests on: one trailing
  // warm-up after a short quiet window, cancelled on unmount.
  let prefetchTimer: number | null = null;
  let pendingPrefetch: Parameters<typeof prefetchForHost> | null = null;
  const schedulePrefetch = (...args: Parameters<typeof prefetchForHost>): void => {
    if (usaUnavailable()) return;
    pendingPrefetch = args;
    if (prefetchTimer !== null) window.clearTimeout(prefetchTimer);
    prefetchTimer = window.setTimeout(() => {
      prefetchTimer = null;
      const pending = pendingPrefetch;
      pendingPrefetch = null;
      if (pending && !usaUnavailable()) prefetchForHost(...pending);
    }, PREFETCH_HOVER_DEBOUNCE_MS);
  };
  onCleanup(() => {
    if (prefetchTimer !== null) window.clearTimeout(prefetchTimer);
    prefetchTimer = null;
    pendingPrefetch = null;
  });

  // Land focus in the dock shell once an explicit open has rendered it.
  // Keeping the pending flag while the shell is unmounted lets the next
  // dock-state change retry; a maximized/non-scan/mobile chart is the
  // modal's, so the armed focus is dropped there instead of being carried
  // back to the dock on collapse. A settled hidden dock clears the opener
  // so a later external close cannot restore focus to a stale element.
  createEffect(() => {
    const dockVisible =
      isDesktop() && activeTab() === "scan" && !!fullscreen() && !chartMaximized();
    if (dockVisible) {
      if (dockFocusPending && focusDockContainer()) dockFocusPending = false;
    } else if (!dockFocusPending) {
      if (!fullscreen()) dockOpener = null;
    } else if (chartMaximized() || activeTab() !== "scan" || !isDesktop()) {
      dockFocusPending = false;
    }
  });

  createEffect(() => {
    if (!isDesktop() || !fullscreen() || filtersOpen() || activeTab() !== "scan") return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, [contenteditable='true'], [role='combobox'], [role='listbox'], [role='menu'], [role='option']",
        )
      ) {
        return;
      }
      // Filters / paste / members() own the keyboard. The chart modal is the
      // exception: arrows keep stepping while it is maximized.
      if (
        document.querySelector(
          '[role="dialog"]:not([data-testid="patterns-fullscreen-modal"])',
        )
      ) {
        return;
      }
      // An open menu/listbox owns Escape and arrows even when focus sits on
      // its trigger (outside the popup), so one Escape closes one layer.
      if (document.querySelector('[role="menu"], [role="listbox"]')) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        stepChart(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        stepChart(-1);
      } else if (event.key === "Escape") {
        // The maximized chart renders the Modal, which owns Escape in its own
        // capture handler (and only un-maximizes). Let it finish; closing here
        // as well would take the dock down with the modal.
        if (document.querySelector('[data-testid="patterns-fullscreen-modal"]')) return;
        event.preventDefault();
        if (chartMaximized()) setChartMaximized(false);
        else closeChart();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown, true));
  });

  // Keep the active dock row in view. The active index shifts on every
  // streamed results flush while a scan streams in, and each scrollIntoView
  // forces layout, so coalesce to one scroll per animation frame (the frame
  // reads the DOM fresh, so it always scrolls the latest row).
  let scrollFrame: number | null = null;
  createEffect(() => {
    if (activeIndex() < 0) return;
    if (scrollFrame !== null) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      const row = document.querySelector('[data-active="true"]');
      row?.scrollIntoView?.({ block: "nearest" });
    });
  });
  onCleanup(() => {
    if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
  });

  const prevTabRef = { current: (activeTab()) };
  createEffect(() => {
    const tab = activeTab();
    if (prevTabRef.current === tab) return;
    prevTabRef.current = tab;
    // A chart belongs to the tab that opened it: any tab change closes it,
    // including Scan → Watch and Watch → Scan, so a watch chart cannot survive
    // into the Scan dock.
    if (!fullscreen()) return;
    restoreDockFocus();
    batch(() => {
      setChartMaximized(false);
      closeFullscreen();
    });
  });

  // ---- URL-owned dock selection (deep link / Back / Forward) -------------
  // PatternsContainer parses `chart`/`ctf`/`asof`/`cfrom` into
  // `props.dockSelection` and serializes whatever identity we report through
  // `props.setDockSelection`. Standalone renders leave both props undefined
  // and keep the dock page-local. Adoption runs before the outward report so
  // a popped target opens/closes first and the echo comparison is a no-op.
  const dockSelectionOf = (
    chart: NonNullable<ReturnType<typeof fullscreen>>,
  ): PatternDockSelection => ({
    symbol: chart.symbol,
    timeframe: chart.timeframe,
    asOf: chart.asOf ?? null,
    fromDate: chart.fromDate ?? null,
  });
  createEffect(
    on(
      () => props.dockSelection,
      (target) => {
        if (target === undefined) return;
        const current = fullscreen();
        const currentSelection = current ? dockSelectionOf(current) : null;
        if (sameDockSelection(currentSelection, target, timeframe())) return;
        if (target === null) {
          if (current) {
            batch(() => {
              setChartMaximized(false);
              closeFullscreen();
            });
          }
          return;
        }
        if (usaUnavailable() || activeTab() !== "scan") {
          // A docked chart belongs to the Scan tab and India scope; a URL
          // pairing a locked scope/tab with `chart=` normalizes to no dock.
          props.setDockSelection?.(null);
          return;
        }
        openFromSymbol(target.symbol, target.timeframe ?? undefined, undefined, undefined, {
          ...(target.asOf ? { asOf: target.asOf } : {}),
          ...(target.fromDate ? { fromDate: target.fromDate } : {}),
        });
      },
    ),
  );
  createEffect(() => {
    if (!props.setDockSelection) return;
    const current = fullscreen();
    const next = current ? dockSelectionOf(current) : null;
    if (sameDockSelection(next, props.dockSelection ?? null, timeframe())) return;
    props.setDockSelection(next);
  });

  return {
    timeframes,
    universes,
    patterns,
    timeframe,
    setTimeframe,
    setSelectedTimeframes,
    lookbackBars,
    setLookbackBars,
    universe,
    setUniverse,
    filters,
    setFilter,
    resetFilters,
    customUniverse,
    selectSymbols,
    job: () => (usaUnavailable() ? null : job()),
    scanning,
    queuePosition,
    summary,
    results: () => (usaUnavailable() ? [] : results()),
    liveStatus,
    liveFallbackHits,
    resultsOffset: () => (usaUnavailable() ? 0 : resultsOffset()),
    resultsHasMore: () => (usaUnavailable() ? false : resultsHasMore()),
    loadMore: () => {
      if (!usaUnavailable()) loadMore();
    },
    total: () => (usaUnavailable() ? 0 : total()),
    streaming: () => (usaUnavailable() ? false : streaming()),
    loading: () => (usaUnavailable() ? false : loading()),
    error: () => (usaUnavailable() ? null : error()),
    apiError: () => (usaUnavailable() ? null : apiError()),
    scan: () => {
      if (!usaUnavailable()) scan();
    },
    refresh: () => {
      if (!usaUnavailable()) refresh();
    },
    forceRefresh: () => {
      if (!usaUnavailable()) forceRefresh();
    },
    scanReplay: (...args: Parameters<NonNullable<typeof scanReplay>>) => {
      if (!usaUnavailable()) scanReplay?.(...args);
    },
    replayAsOf,
    replayDisabled: liveScope,
    filtersOpen,
    setFiltersOpen,
    view,
    changeView,
    indexGroup,
    changeIndexGroup,
    members,
    changeMembers,
    tfSelection,
    activeTab,
    handleTabChange,
    draftFilters,
    setDraftFilter,
    resetDraft,
    applyDraftPreset,
    applyDraft,
    cancelDraft,
    draftDirty,
    draftChipCount,
    patternImages,
    activeChips,
    activeFilterCount,
    activeFilterGroups,
    scanActive,
    showRefresh,
    usaUnavailable,
    usMarketActive,
    matrixLoading: () => (usaUnavailable() ? false : matrixLoading()),
    matrixError: () => (usaUnavailable() ? null : matrixError()),
    matrixApiError: () => (usaUnavailable() ? null : matrixApiError()),
    retryLoad: () => {
      if (!usaUnavailable()) retryLoad();
    },
    retryMatrix: () => {
      if (!usaUnavailable()) retryMatrix();
    },
    retryMatrixSection: (...args: Parameters<typeof retryMatrixSection>) => {
      if (!usaUnavailable()) retryMatrixSection(...args);
    },
    retryFailedSections: () => {
      if (!usaUnavailable()) retryFailedMatrixSections();
    },
    matrixAllTimeframes,
    setMatrixAllTimeframes,
    matrixAllActive,
    matrixAllSections,
    liveMatrixHits: liveMatrix.entries,
    matrixAllLoading: () => (usaUnavailable() ? false : matrixAllLoading()),
    filteredLatest,
    filteredMatrixRows,
    listSorting,
    setListSorting,
    matrixVisibleTimeframes,
    displaySummary,
    restrictiveFilters,
    hasRows,
    emptyCustom,
    fullscreen,
    chartViewProps,
    chartMaximized,
    setChartMaximized,
    openChartHit,
    openFromCard: (...args: Parameters<typeof openFromCard>) => {
      if (!usaUnavailable()) {
        armDockFocus();
        openFromCard(...args);
      }
    },
    openFromSymbol: (...args: Parameters<typeof openFromSymbol>) => {
      if (!usaUnavailable()) openFromSymbol(...args);
    },
    prefetchSymbolChart: schedulePrefetch,
    pinFullscreen: (...args: Parameters<typeof pinFullscreen>) => {
      if (!usaUnavailable()) pinFullscreen(...args);
    },
    changeFullscreenAsOf,
    closeChart,
    stepChart,
    activeIndex,
    dockSequence,
    openSymbolPinned,
    setMatrixOrder,
    setListOrder,
    setGridOrder,
    copyMsg,
    copyFailed,
    handleCopyCsv,
    handleDownloadCsv,
    handleCopySymbols,
    isDesktop,
    toggleFilterValue,
  };
}

export type PatternsPageModel = ReturnType<typeof usePatternsPage>;
