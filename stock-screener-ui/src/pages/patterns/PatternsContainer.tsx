import { createEffect, createSignal, onMount, onCleanup } from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";
import {
  subscribeToFields,
  getChartPatternsState,
  loadCatalog,
  triggerReplayScan,
  selectTimeframe,
  selectTimeframes,
  selectUniverse,
  selectSymbols,
  setFilter,
  setLookbackBars,
  resetFilters,
  applyFilters,
  batchSelectionLoads,
  triggerScan,
  refresh,
  forceRefresh,
  DEFAULT_TIMEFRAME,
  CUSTOM_UNIVERSE,
  DEFAULT_PATTERN_FILTERS,
  isKnownPatternUniverse,
} from "@/state/chartPatterns";
import {
  parsePatternParams,
  filterValuesEqual,
  serializeTableSortParam,
  serializePatternDockParams,
  sameDockSelection,
  type ParsedPatternParams,
  type PatternDockSelection,
} from "@/hooks/usePatternUrlSync";
import { useStoreFields } from "@/hooks/useStoreSubscription";
import { usePatternListSorting } from "@/components/patterns/usePatternListSorting";
import { sortingFor } from "@/components/patterns/patternListSort";
import type { SortEntry } from "@/components/common/TanStackTable";
import { PatternsPage } from "./PatternsPage";
import type { ReplayScanArgs } from "@/components/patterns/ReplayScanControl";
import type { PatternFilters } from "@/types/chartPatterns";
import type { IndexGroup } from "@/config/indexGroups";

const PATTERN_PARAM_KEYS = [
  "universe",
  "tf",
  "lookback",
  "pattern",
  "family",
  "direction",
  "status",
  // Compact plural aliases on parse: delete them on write so canonicalization
  // never leaves stale duplicate params alongside the singular reps.
  "patterns",
  "families",
  "directions",
  "statuses",
  "symbols",
  "setup",
  "quality",
  "within",
  "volume_confirmed",
  "min_rr",
  "base",
  "range",
  "gap52",
  "pos",
  "score",
  "breakout",
  "relvol",
  "volm",
  "avgvol",
  "seq",
  "seqgap",
  "seqbars",
  "seqstatus",
  "hist",
  "from",
  "to",
  "sort",
  "symbol",
  "q",
  "tab",
  "view",
  "igroup",
  "members",
  "tsort",
  "chart",
  "ctf",
  "asof",
  "cfrom",
] as const;

function buildParamsObject(
  state: {
    universe: string;
    timeframe: string;
    selectedTimeframes?: string[];
    matrixAllTimeframes?: boolean;
    lookbackBars: number | null;
    tab?: "scan" | "watch";
    view?: "matrix" | "list" | "grid";
    indexGroup?: IndexGroup;
    members?: string | null;
    tableSort?: readonly SortEntry[];
    dock?: PatternDockSelection | null;
    filters: import("@/types/chartPatterns").PatternFilters;
  },
): Record<string, string | string[] | null> {
  const { filters } = state;
  const next: Record<string, string | string[] | null> = {};
  next.universe = state.universe ? state.universe : null;
  next.view = state.view && state.view !== "matrix" ? state.view : null;
  next.igroup = state.indexGroup && state.indexGroup !== "all" ? state.indexGroup : null;
  next.members = state.members ?? null;
  const selected = state.selectedTimeframes ?? [state.timeframe];
  if (state.matrixAllTimeframes) {
    // Keep the concrete primary after the sentinel (tf=all,5m) so a reload
    // under Matrix-All restores the List/Grid primary instead of the default.
    const concrete = selected.filter((tf) => tf !== "all");
    next.tf =
      concrete.length > 0 &&
      !(concrete.length === 1 && concrete[0] === DEFAULT_TIMEFRAME)
        ? `all,${concrete.join(",")}`
        : "all";
  } else if (selected.length > 1) {
    next.tf = selected.join(",");
  } else if (state.timeframe && state.timeframe !== DEFAULT_TIMEFRAME) {
    next.tf = state.timeframe;
  } else {
    next.tf = null;
  }
  next.lookback = state.lookbackBars != null ? String(state.lookbackBars) : null;

  next.pattern = (filters.pattern_id?.length ?? 0) > 0 ? [...filters.pattern_id!] : null;
  next.family = (filters.family?.length ?? 0) > 0 ? [...filters.family!] : null;
  next.direction = (filters.direction?.length ?? 0) > 0 ? [...filters.direction!] : null;
  next.status = (filters.status?.length ?? 0) > 0 ? [...filters.status!] : null;
  next.setup =
    (filters.display_statuses?.length ?? 0) > 0 ? filters.display_statuses!.join(",") : null;

  next.quality = filters.quality || null;
  next.within = filters.formed_within_bars != null ? String(filters.formed_within_bars) : null;
  next.volume_confirmed =
    filters.volume_confirmed != null ? String(filters.volume_confirmed) : null;
  next.min_rr = filters.min_rr != null ? String(filters.min_rr) : null;
  next.base = filters.min_base_days != null ? String(filters.min_base_days) : null;
  next.range = filters.max_range_pct != null ? String(filters.max_range_pct) : null;
  next.gap52 = filters.max_52w_gap != null ? String(filters.max_52w_gap) : null;
  next.pos = filters.min_range_pos != null ? String(filters.min_range_pos) : null;
  next.score = filters.min_confidence != null ? String(filters.min_confidence) : null;
  next.breakout = filters.min_breakout_score != null ? String(filters.min_breakout_score) : null;
  next.relvol = filters.min_rel_volume != null ? String(filters.min_rel_volume) : null;
  next.volm = filters.min_volume_m != null ? String(filters.min_volume_m) : null;
  next.avgvol = filters.min_avg_volume_10d != null ? String(filters.min_avg_volume_10d) : null;
  // Sequence sub-fields are only meaningful while the toggle is on; turning it
  // off drops the whole group from the URL.
  next.seq = filters.sequence ? "1" : null;
  next.seqgap =
    filters.sequence && filters.sequence_gap_days != null
      ? String(filters.sequence_gap_days)
      : null;
  next.seqbars =
    filters.sequence && filters.sequence_max_bars != null
      ? String(filters.sequence_max_bars)
      : null;
  next.seqstatus =
    filters.sequence && (filters.sequence_step_status?.length ?? 0) > 0
      ? filters.sequence_step_status!.join(",")
      : null;
  next.from = filters.from_date ? filters.from_date : null;
  next.to = filters.to_date ? filters.to_date : null;
  next.sort = filters.sort && filters.sort !== DEFAULT_PATTERN_FILTERS.sort ? filters.sort : null;
  next.hist =
    filters.history != null && filters.history !== DEFAULT_PATTERN_FILTERS.history
      ? String(filters.history)
      : null;
  next.q = filters.q?.trim() || null;
  next.tab = state.tab === "watch" ? "watch" : null;
  if ((filters.symbols?.length ?? 0) > 0) {
    next.symbol = [...filters.symbols!];
  } else {
    next.symbol = filters.symbol || null;
  }
  next.tsort = serializeTableSortParam(state.tableSort, filters.sort);
  const dock = serializePatternDockParams(state.dock, state.timeframe);
  next.chart = dock.chart;
  next.ctf = dock.ctf;
  next.asof = dock.asof;
  next.cfrom = dock.cfrom;
  return next;
}

function mergeWithSearch(
  search: string,
  owned: Record<string, string | string[] | null>,
): string {
  const merged = new URLSearchParams(search);
  for (const key of PATTERN_PARAM_KEYS) {
    const value = owned[key];
    if (value == null || (Array.isArray(value) && value.length === 0)) {
      merged.delete(key);
    } else if (Array.isArray(value)) {
      merged.delete(key);
      for (const v of value) merged.append(key, v);
    } else {
      merged.set(key, value);
    }
  }
  const s = merged.toString();
  return s ? `?${s}` : "";
}

function normalizeSearch(search: string): string {
  return search.startsWith("?") ? search.slice(1) : search;
}

/** Order-insensitive "is this filter set still the defaults?" (popstate reset). */
function filtersMatchDefaults(filters: PatternFilters): boolean {
  for (const key of Object.keys(DEFAULT_PATTERN_FILTERS) as Array<keyof PatternFilters>) {
    const value = filters[key] === undefined ? DEFAULT_PATTERN_FILTERS[key] : filters[key];
    if (!filterValuesEqual(value, DEFAULT_PATTERN_FILTERS[key])) return false;
  }
  return true;
}

/**
 * Store fields are subscribed one field at a time: `patch()` notifies the
 * exact fields it changed, so a job-progress tick must not wake summary /
 * loading / error readers, and a universe click must not wake timeframe or
 * results readers. Grouping fields (the old SHELL/FILTER/RESULTS/JOB sets)
 * made every accessor in a group depend on all of its fields.
 */
type StoreState = ReturnType<typeof getChartPatternsState>;

/** One field-scoped accessor: re-reads the field whenever that field notifies. */
function useField<K extends keyof StoreState>(
  subscribeToFields: (fields: readonly K[], callback: () => void) => () => void,
  key: K,
): () => StoreState[K] {
  const version = useStoreFields(subscribeToFields, [key]);
  return () => {
    version();
    return getChartPatternsState()[key];
  };
}

export function PatternsContainer() {
  // ---- Store subscriptions (one per field) -----------------------------
  // A 50ms stream flush patches only results/total, a job tick only job, so
  // each reader wakes only for the field it actually renders.
  const universe = useField(subscribeToFields, "universe");
  const timeframe = useField(subscribeToFields, "timeframe");
  const selectedTimeframes = useField(subscribeToFields, "selectedTimeframes");
  const lookbackBars = useField(subscribeToFields, "lookbackBars");
  const filters = useField(subscribeToFields, "filters");
  const timeframes = useField(subscribeToFields, "timeframes");
  const universes = useField(subscribeToFields, "universes");
  const patterns = useField(subscribeToFields, "patterns");
  const job = useField(subscribeToFields, "job");
  const scanning = useField(subscribeToFields, "scanning");
  const queuePosition = useField(subscribeToFields, "queuePosition");
  const summary = useField(subscribeToFields, "summary");
  const results = useField(subscribeToFields, "results");
  const total = useField(subscribeToFields, "total");
  const streaming = useField(subscribeToFields, "streaming");
  const loading = useField(subscribeToFields, "loading");
  const error = useField(subscribeToFields, "error");
  const apiError = useField(subscribeToFields, "apiError");
  const lastScanAsOf = useField(subscribeToFields, "lastScanAsOf");

  const [tab, setTab] = createSignal<"scan" | "watch">("scan");
  const [view, setView] = createSignal<"matrix" | "list" | "grid">("matrix");
  const [indexGroup, setIndexGroup] = createSignal<IndexGroup>("all");
  const [members, setMembers] = createSignal<string | null>(null);
  // "All timeframes" (like view/tab, kept out of the chart-pattern store so
  // the concrete primary timeframe stays untouched underneath; the TF-columns
  // matrix renders in place in whatever view is selected).
  const [matrixAllTimeframes, setMatrixAllTimeframes] = createSignal(false);
  // URL-owned extras that live outside the chart-pattern store: the List
  // header sort (survives remounts and now reloads) and the open chart dock.
  const [dockSelection, setDockSelection] = createSignal<PatternDockSelection | null>(null);
  const patternSort = usePatternListSorting(
    () => filters().sort,
    () => view(),
  );

  const navigate = useNavigate();
  const location = useLocation();

  let hydrated = false;
  let firstRun = true;
  let parsed: ParsedPatternParams | null = null;

  const currentState = () => ({
    universe: universe(),
    timeframe: timeframe(),
    selectedTimeframes: selectedTimeframes(),
    matrixAllTimeframes: matrixAllTimeframes(),
    lookbackBars: lookbackBars(),
    tab: tab(),
    view: view(),
    indexGroup: indexGroup(),
    members: members(),
    tableSort: patternSort.sorting(),
    dock: dockSelection(),
    filters: filters(),
  });

  /**
   * Adopt a parsed URL into the store, ignoring fields that already match.
   * `resetMissing` (popstate only): fields the popped URL omits reset to
   * their defaults, so Back to a param-less URL does not keep the old
   * view/tab/timeframe alive for the next write to re-add.
   */
  function applyUrlState(p: ParsedPatternParams, resetMissing = false): void {
    // One adoption, one reload: batched setters patch state immediately but
    // defer their loads, so hydration/popstate fetches only the final query
    // instead of one pair per adopted field.
    batchSelectionLoads(() => {
      const universeKnown =
        universes().length === 0 ||
        isKnownPatternUniverse(p.universe, universes(), getChartPatternsState().defaultUniverse);
      if (p.universe && universeKnown && p.universe !== universe()) selectUniverse(p.universe);
      if (p.timeframes) {
        if (!filterValuesEqual(selectedTimeframes() ?? [timeframe()], p.timeframes)) {
          selectTimeframes(p.timeframes);
        }
      } else if (p.timeframe) {
        if (p.timeframe !== timeframe()) selectTimeframe(p.timeframe);
      } else if (resetMissing) {
        selectTimeframe(DEFAULT_TIMEFRAME);
      }
      if ((p.lookback ?? null) !== (lookbackBars() ?? null)) setLookbackBars(p.lookback);
      const nextTab = p.tab ?? (resetMissing ? "scan" : tab());
      if (nextTab !== tab()) setTab(nextTab);
      const nextView = p.view ?? (resetMissing ? "matrix" : view());
      if (nextView !== view()) setView(nextView);
      const nextIndexGroup = p.indexGroup ?? (resetMissing ? "all" : indexGroup());
      if (nextIndexGroup !== indexGroup()) setIndexGroup(nextIndexGroup);
      if (p.members !== (members() ?? null)) setMembers(p.members);
      if ((p.matrixAllTimeframes ?? false) !== matrixAllTimeframes()) {
        setMatrixAllTimeframes(p.matrixAllTimeframes ?? false);
      }
      const entries = Object.entries(p.filters);
      if (entries.length > 0) {
        const differs = entries.some(([key, value]) => {
          const current = (filters() as unknown as Record<string, unknown>)[key];
          return !filterValuesEqual(current, value);
        });
        if (differs) applyFilters(p.filters);
      } else if (resetMissing && !filtersMatchDefaults(filters())) {
        // Back to a filter-less history entry must drop the active filters too,
        // or the next URL write would re-add them and Back would appear stuck.
        applyFilters({});
      }
      // URL-adopted rail sort is settled above; adopt the matching header sort
      // (explicit `tsort=` wins over the rail seed in the same URL).
      const railSort = getChartPatternsState().filters.sort;
      patternSort.adoptSorting(p.tableSort ?? sortingFor(railSort), railSort);
      const nextDock = p.dock ?? null;
      if (!sameDockSelection(nextDock, dockSelection(), getChartPatternsState().timeframe)) {
        setDockSelection(nextDock);
      }
    });
  }

  createEffect(() => {
    // Mount-only: parse the incoming URL and adopt it into the store.
    if (hydrated || parsed !== null) return;
    const raw = new URLSearchParams(location.search);
    const p = parsePatternParams(raw);
    const hasParams =
      p.universe != null ||
      p.matrixAllTimeframes != null ||
      p.timeframe != null ||
      p.lookback != null ||
      p.tab != null ||
      p.view != null ||
      p.indexGroup != null ||
      p.members != null ||
      p.tableSort != null ||
      p.dock != null ||
      Object.keys(p.filters).length > 0;
    if (!hasParams) {
      hydrated = true;
      return;
    }
    parsed = p;
    applyUrlState(p);
  });

  createEffect(() => {
    const state = currentState();
    if (firstRun) {
      firstRun = false;
      return;
    }
    if (!hydrated && parsed) {
      const p = parsed;
      // Catalog-absent parsed TFs (server-disabled 3m/2h, matrix-only 6M/1Y)
      // are dropped by the store on adoption; treat them as satisfied once
      // the catalog is loaded, or the gate wedges URL writes/popstate forever.
      const catalogIds =
        timeframes().length > 0 ? new Set(timeframes().map((tf) => tf.id)) : null;
      const expectedTimeframes =
        p.timeframes && catalogIds
          ? p.timeframes.filter((id) => catalogIds.has(id))
          : p.timeframes;
      // An unknown parsed universe (with the registry loaded) is treated as
      // satisfied by the default so URL writes can canonicalize it away.
      const parsedUniverseInvalid =
        !!p.universe &&
        universes().length > 0 &&
        !isKnownPatternUniverse(p.universe, universes(), getChartPatternsState().defaultUniverse);
      const universeOk =
        parsedUniverseInvalid || !p.universe || state.universe === p.universe;
      const timeframeOk =
        !p.timeframe ||
        state.timeframe === p.timeframe ||
        (catalogIds !== null && !catalogIds.has(p.timeframe));
      const timeframesOk =
        !expectedTimeframes ||
        expectedTimeframes.length === 0 ||
        filterValuesEqual(state.selectedTimeframes ?? [state.timeframe], expectedTimeframes);
      const lookbackOk = p.lookback == null || state.lookbackBars === p.lookback;
      const tabOk = p.tab == null || (state.tab ?? "scan") === p.tab;
      const viewOk = p.view == null || (state.view ?? "matrix") === p.view;
      const indexGroupOk =
        p.indexGroup == null || (state.indexGroup ?? "all") === p.indexGroup;
      const membersOk = p.members == null || (state.members ?? null) === p.members;
      const matrixAllOk =
        p.matrixAllTimeframes == null || (state.matrixAllTimeframes ?? false) === p.matrixAllTimeframes;
      const filtersOk = Object.entries(p.filters).every(([key, value]) => {
        const current = (state.filters as unknown as Record<string, unknown>)[key];
        return filterValuesEqual(current, value);
      });
      if (
        !(
          universeOk && timeframeOk && timeframesOk && lookbackOk && tabOk &&
          viewOk && indexGroupOk && membersOk && matrixAllOk && filtersOk
        )
      ) {
        return; // wait for the store to adopt the parsed URL
      }
      hydrated = true;
    } else if (!hydrated) {
      hydrated = true;
    }

    const next = buildParamsObject(state);
    const merged = mergeWithSearch(location.search, next);
    if (normalizeSearch(location.search) === normalizeSearch(merged)) return;
    // `resolve: false` commits the query without re-resolving the route, so a
    // locally filtered desk keeps its page state (open dock, modal draft).
    // `replace: true` deliberately: this effect also fires for search typing
    // and URL canonicalisation, which must not create history entries; a push
    // here would spam Back and loop against popstate adoption.
    const query = new URLSearchParams(normalizeSearch(merged)).toString();
    navigate(location.pathname + (query ? "?" + query : ""), {
      replace: true,
      scroll: false,
      resolve: false,
    });
  });

  onMount(() => {
    // Only real back/forward navigation adopts URL state. Our own writes must
    // never read back into the store: that re-applied stale filters and reset
    // the modal draft and the open chart dock.
    const onPopState = () => {
      if (!hydrated) return;
      applyUrlState(parsePatternParams(new URLSearchParams(window.location.search)), true);
    };
    window.addEventListener("popstate", onPopState);
    onCleanup(() => window.removeEventListener("popstate", onPopState));
    void loadCatalog();
  });

  createEffect(() => {
    const list = timeframes();
    if (list.length === 0) return;
    if (list.some((tf) => tf.id === timeframe())) return;
    selectTimeframe(DEFAULT_TIMEFRAME);
  });

  return (
    <PatternsPage
      timeframes={timeframes()}
      universes={universes()}
      patterns={patterns()}
      timeframe={timeframe()}
      setTimeframe={selectTimeframe}
      selectedTimeframes={selectedTimeframes()}
      setSelectedTimeframes={selectTimeframes}
      matrixAllTimeframes={matrixAllTimeframes()}
      setMatrixAllTimeframes={setMatrixAllTimeframes}
      lookbackBars={lookbackBars()}
      setLookbackBars={setLookbackBars}
      universe={universe()}
      setUniverse={selectUniverse}
      filters={filters()}
      setFilter={(key, value) => setFilter(key as keyof PatternFilters, value)}
      resetFilters={resetFilters}
      applyFilters={applyFilters}
      customUniverse={CUSTOM_UNIVERSE}
      selectSymbols={selectSymbols}
      job={job()}
      scanning={scanning()}
      queuePosition={queuePosition()}
      summary={summary()}
      results={results()}
      total={total()}
      streaming={streaming()}
      loading={loading()}
      error={error()}
      scanRetryAfterMs={apiError()?.retryAfterMs ?? null}
      apiError={apiError()}
      scan={() => void triggerScan()}
      refresh={refresh}
      forceRefresh={forceRefresh}
      scanReplay={(args: ReplayScanArgs) => {
        void triggerReplayScan(args.asOf, args.from);
      }}
      replayAsOf={lastScanAsOf()}
      tab={tab()}
      setTab={setTab}
      view={view()}
      setView={setView}
      indexGroup={indexGroup()}
      setIndexGroup={setIndexGroup}
      members={members()}
      setMembers={setMembers}
      listSorting={patternSort.sorting()}
      setListSorting={patternSort.onSortingChange}
      reseedListSorting={patternSort.reseedSorting}
      dockSelection={dockSelection()}
      setDockSelection={setDockSelection}
    />
  );
}

export default PatternsContainer;
