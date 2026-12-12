import { batch, createEffect, createMemo, createSignal, mergeProps, onCleanup } from "solid-js";
import { useMediaQuery } from "@/ui";
import { fetchPatternImages } from "@/api/patternImages";
import { buildAppliedFilterChips } from "@/components/patterns/AppliedFilters";
import { formatTfLabel, lastNHitsPerTimeframe, matrixTfOrder, type PatternMatrixRow } from "@/components/patterns/symbolMatrix";
import { ALL_TIMEFRAMES_VALUE, FALLBACK_TIMEFRAMES, TIMEFRAME_ORDER } from "@/config/patterns";
import { filterByIndexGroup, type IndexGroup } from "@/config/indexGroups";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import { useCopyFeedback } from "@/hooks/useCopyFeedback";
import type { PatternFullscreenViewProps } from "@/components/patterns/PatternFullscreenView";
import type { PatternFilters, PatternHitDTO } from "@/types/chartPatterns";
import { createPatternMatrixCache, usePatternMatrix, usePatternMatrixAll } from "../patternMatrix";
import {
  fullscreenDedupeKey,
  usePatternFullscreen,
} from "../patternsFullscreen";
import {
  buildMatrixRows,
  sameFilters,
  sameSequenceFilterArgs,
  sequenceFilterArgs,
  sequenceHits,
  stepIndex,
  summarizeDisplay,
  usedMatrixTimeframes,
} from "../patternsDerived";
import { PATTERNS_CSV_COLUMNS } from "./csvColumns";
import type { PatternsPageProps, ViewMode } from "./types";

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
  const total = () => props.total;
  const streaming = () => props.streaming ?? false;
  const loading = () => props.loading;
  const error = () => props.error;
  const scan = props.scan;
  const refresh = props.refresh;
  const forceRefresh = props.forceRefresh;
  const scanReplay = props.scanReplay;
  const replayAsOf = () => props.replayAsOf ?? null;
  const {
    fullscreen,
    openFromCard,
    openFromSymbol,
    prefetchSymbolChart,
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
    // Universe/timeframe/chart-option identity only — filter edits (search,
    // direction…) must not close the open chart. Changing the lookback produces
    // a different payload, so it is a scope change.
    scopeKey: () =>
      `${universe()}|${timeframe()}|${lookbackBars() ?? "d"}`,
    // Exactly one re-resolution per completed scan: the timestamp changes
    // once when the job finishes, not once per rendered item.
    resolutionKey: () => summary()?.last_scan_at ?? job()?.finished_at ?? null,
  });

  const isDesktop = useMediaQuery("(min-width: 1200px)");
  const [chartMaximized, setChartMaximized] = createSignal(false);

  // A chart closed by something other than the maximize toggle (resolution
  // change, 404, scope change) must not leave the next open stuck in modal.
  createEffect(() => {
    if (!fullscreen()) setChartMaximized(false);
  });

  const closeChart = () => batch(() => {
    setChartMaximized(false);
    closeFullscreen();
  });
  const openChartHit = (hit: PatternHitDTO | null) => {
      if (!hit) return;
      openFromCard(hit);
    };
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
  const [internalView, setInternalView] = createSignal<ViewMode>(props.defaultView ?? "matrix");
  const view = createMemo(() => props.view ?? internalView());
  const changeView = (next: ViewMode) => {
      if (props.setView) props.setView(next);
      else setInternalView(next);
    };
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
  // Matrix-only All selection (container/URL or internal); a legacy "all"
  // inside the concrete selection also activates it, never as a concrete TF.
  const matrixAllTimeframes = createMemo(
    () =>
      (props.matrixAllTimeframes ?? internalMatrixAll()) ||
      selectedTimeframes().includes(ALL_TIMEFRAMES_VALUE),
  );
  const setMatrixAllTimeframes = (next: boolean) => {
    if (props.setMatrixAllTimeframes) props.setMatrixAllTimeframes(next);
    else setInternalMatrixAll(next);
  };
  const matrixAllActive = createMemo(() => view() === "matrix" && matrixAllTimeframes());
  const allRegistryTimeframes = createMemo(() => {
    const source = timeframes().length > 0 ? timeframes() : FALLBACK_TIMEFRAMES;
    return [...new Set(source.map((tf) => tf.id))].filter((id) => id !== ALL_TIMEFRAMES_VALUE);
  });
  const tfSelection = createMemo(() => {
    const concrete = selectedTimeframes().filter((tf) => tf !== ALL_TIMEFRAMES_VALUE);
    return concrete.length > 0 ? concrete : [timeframe()];
  });
  // Shared by the single and All hooks of this mount: a timeframe loaded in
  // one mode is reused (not refetched) when switching to the other.
  const matrixCache = createPatternMatrixCache();
  const { data: matrixData, loading: matrixLoading, error: matrixError } =
    usePatternMatrix(
      () => universe(),
      () => view() === "matrix" && !matrixAllTimeframes(),
      () => summary()?.last_scan_at ?? summary()?.data_through ?? null,
      () => tfSelection(),
      matrixCache,
    );
  const { sections: matrixAllRawSections, loading: matrixAllLoading } =
    usePatternMatrixAll(
      () => universe(),
      () => view() === "matrix" && matrixAllTimeframes(),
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
  const sequencedResults = createMemo(() => sequenceHits(results(), sequenceArgs()));

  // The matrix endpoint ignores the filters (it returns the whole universe), so
  // narrow its rows to the filtered/sequenced symbols and show their hits.
  const matrixRows = createMemo(() =>
    buildMatrixRows(matrixData()?.rows ?? [], sequencedResults(), historyN()),
  );
  const latestResults = createMemo(() => lastNHitsPerTimeframe(sequencedResults(), historyN()));
  const activeIndexGroup = createMemo((): IndexGroup => universe() === "indices" ? indexGroup() : "all");
  // One headed section per registry timeframe in All mode. The primary
  // timeframe reuses the enriched/filtered results feed exactly like the
  // single-TF matrix; other timeframes have no results feed, so their rows
  // come from that timeframe's own matrix payload, narrowed to the symbols
  // the filtered feed keeps (existing matrix narrowing).
  const matrixAllSections = createMemo(() => {
    const feed = sequencedResults();
    const feedSymbols = new Set(feed.map((hit) => hit.symbol));
    return matrixAllRawSections().map((section) => {
      const tf = section.timeframe;
      const payloadRows = section.data?.rows ?? [];
      const payloadHits = payloadRows
        .flatMap((row) => row.hits ?? [])
        .filter((hit) => hit.timeframe === tf);
      const feedHits = feed.filter((hit) => hit.timeframe === tf);
      const sectionHits =
        tf === timeframe() && feedHits.length > 0
          ? feedHits
          : payloadHits.filter((hit) => feed.length === 0 || feedSymbols.has(hit.symbol));
      const rows = filterByIndexGroup(
        buildMatrixRows(payloadRows, sectionHits, historyN()),
        activeIndexGroup(),
      );
      return {
        timeframe: tf,
        label: formatTfLabel(tf),
        rows,
        count: rows.reduce((sum, row) => sum + row.hit_count, 0),
        loading: section.loading,
        error: section.error,
      };
    });
  });
  const filteredLatest = createMemo(() => filterByIndexGroup(latestResults(), activeIndexGroup()));
  const filteredMatrixRows = createMemo(() => {
    if (matrixAllActive()) return matrixAllSections().flatMap((section) => section.rows);
    return filterByIndexGroup(matrixRows(), activeIndexGroup());
  });
  const displaySummary = createMemo(() =>
    summarizeDisplay(summary(), filteredLatest(), resultCount(), total()),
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
  const hasRows = createMemo(() => view() === "matrix" ? filteredMatrixRows().length > 0 : filteredLatest().length > 0);
  const emptyCustom = createMemo(() => universe() === customUniverse() && customSymbolCount() === 0);
  const [internalTab, setInternalTab] = createSignal<"scan" | "watch">("scan");
  const activeTab = createMemo(() => props.tab ?? internalTab());
  const handleTabChange = (value: string | null) => {
      if (value !== "scan" && value !== "watch") return;
      if (props.setTab) props.setTab(value);
      else setInternalTab(value);
    };
  const [draftFilters, setDraftFilters] = createSignal<PatternFilters>(filters());
  createEffect(() => {
    if (filtersOpen()) setDraftFilters(filters());
  });
  const setDraftFilter = (key: string, value: unknown): void => {
    setDraftFilters((prev) => ({ ...prev, [key]: value }) as PatternFilters);
  };
  const resetDraft = (): void => {
    setDraftFilters(DEFAULT_PATTERN_FILTERS);
  };
  const applyDraftPreset = (patch: Partial<PatternFilters>): void => {
    // A preset is a complete filter state: merge onto defaults so keys it does
    // not mention are reset (matching the rail's documented contract) instead
    // of inheriting whatever was staged before. The symbol scope is exempt —
    // applying a preset must not silently empty a custom universe.
    setDraftFilters((prev) => ({
      ...DEFAULT_PATTERN_FILTERS,
      ...patch,
      symbols: prev.symbols,
      symbol: prev.symbol,
    }));
  };
  const applyDraft = (): void => batch(() => {
    applyFilters(draftFilters());
    setFiltersOpen(false);
  });
  const cancelDraft = (): void => batch(() => {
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
          applyFilters(draftFiltersRef.current);
          setFiltersOpen(false);
        });
        return;
      }
      // Filters / paste / fullscreen dialogs own the keyboard while open.
      if (target?.closest('[role="dialog"]')) return;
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
    return () => window.removeEventListener("keydown", onKey);
  });
  const [patternImages, setPatternImages] = createSignal<Record<string, string>>({});
  // Single source of truth for the badge: the same chips rendered below the
  // toolbar, so "Filters (n)" can never disagree with what is on screen.
  const activeChips = createMemo(() => buildAppliedFilterChips(filters(), patterns()));
  const activeFilterCount = createMemo(() => activeChips().length);
  const activeFilterGroups = createMemo(() => Array.from(new Set(activeChips().map((chip) => chip.group))));
  const draftDirty = createMemo(() => !sameFilters(draftFilters(), filters()));
  const draftChipCount = createMemo(() => buildAppliedFilterChips(draftFilters(), patterns()).length);
  const scanActive = createMemo(() => scanning() || job()?.status === "running" || job()?.status === "queued");
  const refreshing = createMemo(() =>
    view() === "matrix" ? (matrixAllActive() ? matrixAllLoading() : matrixLoading()) : loading(),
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
  const handleCopyCsv = (): void => {
    void copyRows(filteredLatest(), PATTERNS_CSV_COLUMNS);
  };
  const handleCopySymbols = (): void => {
    void copySymbols(filteredLatest());
  };

  createEffect(() => {
    if (!filtersOpen()) return;
    let active = true;
    fetchPatternImages()
      .then((map) => {
        if (active) setPatternImages(map);
      })
      .catch(() => {
        /* non-fatal: tiles fall back to placeholders */
      });
    return () => {
      active = false;
    };
  });

  // ---- Docked chart sequence: prev/next + keyboard -----------------------
  // The table re-sorts internally when a header is clicked, so step through
  // the rows it actually rendered (emitted by TanStackTable) rather than the
  // server order. The matrix emits its filtered+sorted rows, which also makes
  // the multi-timeframe `row.best` match the hit the click opens.
  const [listOrder, setListOrder] = createSignal<PatternHitDTO[] | null>(null);
  const [matrixOrder, setMatrixOrder] = createSignal<PatternMatrixRow[] | null>(null);
  const dockSequence = createMemo(() => {
    if (view() === "matrix") {
      if (matrixAllActive()) {
        return matrixAllSections().flatMap((section) =>
          section.rows.flatMap((row) => (row.best ? [row.best] : [])),
        );
      }
      return (matrixOrder() ?? filteredMatrixRows()).flatMap((row) =>
        row.best ? [row.best] : [],
      );
    }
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

  const openSymbolPinned = (symbol: string) => {
      openFromSymbol(symbol);
    };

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
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  createEffect(() => {
    if (activeIndex() < 0) return;
    const row = document.querySelector('[data-active="true"]');
    row?.scrollIntoView?.({ block: "nearest" });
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
    batch(() => {
      setChartMaximized(false);
      closeFullscreen();
    });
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
    job,
    scanning,
    queuePosition,
    summary,
    results,
    total,
    streaming,
    loading,
    error,
    scan,
    refresh,
    forceRefresh,
    scanReplay,
    replayAsOf,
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
    matrixLoading,
    matrixError,
    matrixAllTimeframes,
    setMatrixAllTimeframes,
    matrixAllActive,
    matrixAllSections,
    matrixAllLoading,
    filteredLatest,
    filteredMatrixRows,
    matrixVisibleTimeframes,
    displaySummary,
    hasRows,
    emptyCustom,
    fullscreen,
    chartViewProps,
    chartMaximized,
    setChartMaximized,
    openChartHit,
    openFromCard,
    openFromSymbol,
    prefetchSymbolChart,
    pinFullscreen,
    changeFullscreenAsOf,
    closeChart,
    stepChart,
    activeIndex,
    dockSequence,
    openSymbolPinned,
    setMatrixOrder,
    setListOrder,
    copyMsg,
    copyFailed,
    handleCopyCsv,
    handleCopySymbols,
    isDesktop,
    toggleFilterValue,
  };
}

export type PatternsPageModel = ReturnType<typeof usePatternsPage>;
