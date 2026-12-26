import { Alert, Text, Box, Button, ActionIcon, Center, Loader, Menu, Progress } from "@/ui";
import * as palette from "@/ui/palette";
import {
  IconAlertCircle,
  IconAdjustments,
  IconChartBar,
  IconChartDots,
  IconChevronDown,
  IconPlayerPlay,
  IconRefresh,
  IconSparkles,
  IconTimeline,
  IconTrade,
} from "@/components/common/Icons";
import { createMemo, createSignal, createEffect, Show, For, lazy, onCleanup, onMount, on } from "solid-js";
import type { JSX } from "solid-js";
import { useTablePrefs } from "../common/useTablePrefs";
import { LazyBoundary } from "@/components/common/LazyBoundary";
import { useStoreSnapshot } from "../paper-trading/storeSnapshot";
import { useBacktestQueryParams } from "./useBacktestQueryParams";
import { BacktestConfig } from ".";
import { BacktestLeftPanel, BacktestRunProgress } from "./BacktestPanels";
import { BacktestToolbar } from "./BacktestToolbar";
import { BacktestRightRail } from "./BacktestRightRail";
import { ChartErrorBoundary } from "./ChartErrorBoundary";

// L2/L3 (bundle audit): non-default panels lazy-load on first use, following
// OptionsAnalyticsPage.tsx:57-84 (panel() helper) + ReportWorkspace.tsx:23-25.
// BacktestTradeCharts renders only in per-trade mode; WalkForwardPanel only
// when its default-closed panel opens; BacktestEquityCurve only after a run
// with pooled trades — none belong in the route chunk parse for the default view.
// The same rule now covers every stage body that is not the default Results
// stage (Chart, Trades, Edge, Robustness/Monte Carlo): each is behind an
// existing Show gate, so its code only runs after the user opens it.
const BacktestTradeCharts = lazy(() =>
  import("./BacktestTradeCharts").then((m) => ({ default: m.BacktestTradeCharts })),
);
const WalkForwardPanel = lazy(() =>
  import("./WalkForwardPanel").then((m) => ({ default: m.WalkForwardPanel })),
);
const BacktestEquityCurve = lazy(() =>
  import("./BacktestEquityCurve").then((m) => ({ default: m.BacktestEquityCurve })),
);
const TradeHistoryTable = lazy(() =>
  import("./TradeHistoryTable").then((m) => ({ default: m.TradeHistoryTable })),
);
const BacktestChartTabs = lazy(() =>
  import("./BacktestChartTabs").then((m) => ({ default: m.BacktestChartTabs })),
);
const BacktestEdgePanel = lazy(() =>
  import("./BacktestEdgePanel").then((m) => ({ default: m.BacktestEdgePanel })),
);
const BacktestMonteCarloSection = lazy(() =>
  import("./BacktestMonteCarloSection").then((m) => ({ default: m.BacktestMonteCarloSection })),
);

import { DEFAULT_TRADE_FILTERS, filterTrades, type TradeFilters } from "./tradeFilters";
import { createRetryCountdown } from "@/hooks/useRetryCountdown";
import { classifyRunError } from "./runErrorClass";
import { useBacktestLayout } from "./useBacktestLayout";
import type { BacktestRobustnessTab } from "./useBacktestLayout";
import { mapTrades, zoomToTrade } from "./chartTrades";
import {
  getBacktestState,
  subscribe,
  setSelectedChartSymbol,
  setChartOptions,
  setTradeHistory,
  setError,
  setSelectedStrategy,
  setSelectedVariation,
  setParam,
  setDays,
  setIncludeCosts,
  setSelectedSymbols,
  resetBacktestState,
  applyPatternStrategy,
  setProgress,
  setChartLoading,
} from "../../state/backtest";
import { paramsToPatternStrategy, patternComboExpression } from "../../config/patternStrategy";
import { timeframeLabel } from "../../config/backtestTimeframes";
import {
  runBacktest,
  runPortfolioBacktest,
  portfolioRunParams,
  isPortfolioAlphaStrategy,
  fetchStrategies,
  fetchVariations,
  fetchChartData,
  fetchProgress,
  getLastBacktestRunCapture,
  isBacktestJobPolling,
  type PortfolioBacktestResponse,
} from "../../api/backtest";
import type { BacktestResponse, BacktestStats, PooledRawTrade, Trade } from "../../types/backtest";
import { chartTradesToTrades } from "../../api/chartBuilder";
import { getHolidayState, subscribeToHolidays, loadHolidays } from "../../state/holidays";
import { formatCurrencyCompact } from "../../utils/ui-helpers";
import { resolveVariation } from "../../utils/backtestVariationId";

/** Stable empty slice: a fresh `[]` per read would invalidate memo consumers. */
const EMPTY_POOLED_TRADES: PooledRawTrade[] = [];

/** Compact ₹ with the sign before the symbol ("-₹1.2K", not "₹-1.2K"). */
function signedCompactInr(value: number): string {
  return `${value < 0 ? "-" : ""}${formatCurrencyCompact(Math.abs(value))}`;
}

/**
 * Compact IST stamp for history provenance ("02 Nov 2026, 14:45"), or null
 * when the saved run has no usable timestamp.
 */
export function formatHistorySavedAt(savedAt: string | null | undefined): string | null {
  if (!savedAt) return null;
  const date = new Date(savedAt);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

// ---------------------------------------------------------------------------
// Stage + console primitives. The stage is a tablist with one mounted body;
// the console is three bands in the rail (done in the page body below).
// ---------------------------------------------------------------------------

type StageId = "chart" | "results" | "trades" | "edge" | "robustness";

interface TabItem {
  id: string;
  label: string;
  icon?: (props: { size?: number }) => JSX.Element;
}

/** Static identity: `For` keys by reference, so these must never be rebuilt. */
const STAGE_ITEMS: TabItem[] = [
  { id: "chart", label: "Chart", icon: IconChartBar },
  { id: "results", label: "Results", icon: IconAdjustments },
  { id: "trades", label: "Trades", icon: IconTrade },
  { id: "edge", label: "Edge", icon: IconSparkles },
  { id: "robustness", label: "Robustness", icon: IconTimeline },
];

const ROBUSTNESS_ITEMS: TabItem[] = [
  { id: "walkforward", label: "Walk-forward", icon: IconTimeline },
  { id: "montecarlo", label: "Monte Carlo", icon: IconChartDots },
];

interface IndexItem extends TabItem {
  /** 0 = stage tab, 1 = nested tool under Robustness. */
  depth?: number;
}

/** Static identity so the roving focus survives summary updates. */
const INDEX_ITEMS: IndexItem[] = [
  { id: "chart", label: "Chart", icon: IconChartBar },
  { id: "results", label: "Results", icon: IconAdjustments },
  { id: "trades", label: "Trades", icon: IconTrade },
  { id: "edge", label: "Edge", icon: IconSparkles },
  { id: "robustness", label: "Robustness", icon: IconTimeline },
  { id: "walkforward", label: "Walk-forward", icon: IconTimeline, depth: 1 },
  { id: "montecarlo", label: "Monte Carlo", icon: IconChartDots, depth: 1 },
];

/**
 * Focus a stage's heading after the reactive update that mounts it - unless the
 * freshly mounted body already took focus for itself (empty ledger, closed
 * state). Those bodies are one Tab away from their own actions, so overriding
 * them would send focus back to the heading for no reason.
 */
function focusStageHeading(id: StageId) {
  const run = () => {
    const heading = document.querySelector<HTMLElement>(`[data-testid="stage-heading-${id}"]`);
    if (!heading) return;
    const body = heading.closest('[role="tabpanel"]');
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== heading && body?.contains(active)) return;
    heading.focus({ preventScroll: true });
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else run();
}

/**
 * APG tabs with manual activation: Arrow/Home/End move a roving tab stop,
 * Enter/Space (or a click) activates. One tab stop per strip.
 */
function TabStrip(props: {
  label: string;
  testId: string;
  items: TabItem[];
  active: string;
  onSelect: (id: string) => void;
  itemTestId: (id: string) => string;
  idPrefix: string;
  panelPrefix: string;
  size?: "stage" | "sub";
  class?: string;
  /** Reactive badge per tab; called inside a tracking scope. */
  badge?: (id: string) => JSX.Element | undefined;
}) {
  let listEl: HTMLDivElement | undefined;
  const activeIndex = () => props.items.findIndex((item) => item.id === props.active);
  const [focusIndex, setFocusIndex] = createSignal(Math.max(0, activeIndex()));

  // External activation (run completes, index row, URL restore) moves the
  // roving stop with the selection.
  createEffect(() => setFocusIndex(Math.max(0, activeIndex())));

  const focusAt = (index: number) => {
    setFocusIndex(index);
    listEl?.querySelectorAll<HTMLElement>('[role="tab"]')[index]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const length = props.items.length;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % length;
    else if (event.key === "ArrowLeft") next = (index - 1 + length) % length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = length - 1;
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      props.onSelect(props.items[index].id);
      return;
    }
    if (next === null) return;
    event.preventDefault();
    focusAt(next);
  };

  const stageSize = () => props.size !== "sub";

  return (
    <div
      ref={(el) => (listEl = el)}
      role="tablist"
      aria-label={props.label}
      data-testid={props.testId}
      class={`flex shrink-0 items-stretch border-b border-fin-border bg-fin-surface px-2 ${
        stageSize() ? "h-8" : "h-7"
      }${props.class ? ` ${props.class}` : ""}`}
    >
      <For each={props.items}>
        {(item, index) => (
          <button
            type="button"
            role="tab"
            id={`${props.idPrefix}-${item.id}`}
            aria-selected={props.active === item.id}
            aria-controls={
              props.active === item.id ? `${props.panelPrefix}-${item.id}` : undefined
            }
            tabIndex={focusIndex() === index() ? 0 : -1}
            data-testid={props.itemTestId(item.id)}
            data-stage-tab={item.id}
            onClick={() => props.onSelect(item.id)}
            onKeyDown={(event) => onKeyDown(event, index())}
            class={`relative flex items-center gap-1.5 px-2 font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] motion-reduce:transition-none ${
              stageSize() ? "h-8 text-ui-body" : "h-7 text-ui-micro"
            } ${
              props.active === item.id
                ? "text-fin-text after:absolute after:inset-x-1 after:bottom-0 after:h-0.5 after:bg-fin-primary"
                : "text-fin-text-muted hover:bg-fin-state-hover hover:text-fin-text"
            }`}
            style={{ "outline-color": palette.BORDER_FOCUS }}
          >
            <Show when={item.icon}>
              {(icon) => {
                const Icon = icon();
                return (
                  <span
                    aria-hidden="true"
                    class="grid shrink-0 place-items-center"
                    style={{ color: props.active === item.id ? palette.PRIMARY : palette.TEXT_MUTED }}
                  >
                    <Icon size={stageSize() ? 14 : 12} />
                  </span>
                );
              }}
            </Show>
            <span class="min-w-0 truncate">{item.label}</span>
            <Show when={props.badge?.(item.id)}>
              {(badge) => (
                <span
                  aria-hidden="true"
                  data-testid={`stage-badge-${item.id}`}
                  class="ml-0.5 shrink-0 font-mono text-ui-micro tracking-[0.04em] text-fin-text-muted"
                >
                  {badge()}
                </span>
              )}
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}

/** One mounted stage body with the heading that receives focus on activate. */
function StageBody(props: {
  id: StageId;
  label: string;
  children: JSX.Element;
  class?: string;
  /** Escape from anywhere in the body returns focus to the stage's entry point. */
  onEscape?: () => void;
}) {
  return (
    <div
      role="tabpanel"
      id={`stage-panel-${props.id}`}
      aria-labelledby={`stage-tab-${props.id}`}
      data-testid={`stage-body-${props.id}`}
      class={`flex min-h-0 min-w-0 flex-1 flex-col ${props.class ?? ""}`}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        props.onEscape?.();
      }}
    >
      <h2
        tabIndex={-1}
        data-testid={`stage-heading-${props.id}`}
        class="sr-only outline-none"
      >
        {props.label}
      </h2>
      {props.children}
    </div>
  );
}


/** Display fallback when the strategies list has not loaded yet: never show the raw slug (D07). */
function humanizeStrategyId(id: string | null | undefined): string {
  return (id ?? "")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Map a raw error string to what the user should see. Fetch rejects with
 * "Failed to fetch" / "Load failed" on a dead connection; that is actionable
 * (retry) but unreadable as-is. Backend 400/500 details already arrive
 * human-readable and keep their exact text with no retry affordance.
 * `hint` is the one next step for errors a retry cannot fix; `fix` names the
 * control that next step lives in so the alert can offer it as an action.
 */
export function describeBacktestError(message: string): {
  text: string;
  retryable: boolean;
  hint?: string;
  fix?: "settings";
} {
  switch (classifyRunError(message)) {
    case "network":
      return {
        text: "Could not reach the backtest API. Check your connection and try again.",
        retryable: true,
      };
    case "server":
      return { text: message, retryable: true };
    case "validation":
      return {
        text: message,
        retryable: false,
        hint: "Adjust the settings and run again.",
        fix: "settings",
      };
    case "candles":
      return { text: message, retryable: false, hint: "Pick another timeframe or symbol." };
    default:
      // A 429's copy is actionable once the Retry-After wait has passed, so
      // it keeps a Retry (gated by the countdown at the alert).
      if (/try again in \d/i.test(message)) return { text: message, retryable: true };
      return { text: message, retryable: false };
  }
}

/**
 * Sort value for profit factor. `null` is the backend's "infinite" (all wins,
 * no losses), so it ranks above every finite factor; a missing/NaN value is
 * not a number and trails in both directions.
 */
function pfSortValue(value: unknown): number {
  if (value === null) return Number.POSITIVE_INFINITY;
  const n = Number(value);
  return Number.isFinite(n) ? n : Number.NaN;
}

export function sortResults(results: any[] | null, column: string, direction: "asc" | "desc") {
  if (!results) return [];
  return [...results].sort((a, b) => {
    let aVal: number | string;
    let bVal: number | string;
    switch (column) {
      case "symbol": aVal = a.symbol; bVal = b.symbol; break;
      case "net_pnl": aVal = a.net_pnl; bVal = b.net_pnl; break;
      case "trades": aVal = a.trades; bVal = b.trades; break;
      case "win_rate": aVal = a.win_rate; bVal = b.win_rate; break;
      case "pf": aVal = pfSortValue(a.pf); bVal = pfSortValue(b.pf); break;
      default: return 0;
    }
    if (typeof aVal === "string" && typeof bVal === "string") {
      return direction === "asc" ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
    }
    const aNum = aVal as number;
    const bNum = bVal as number;
    // Missing metrics trail in both directions instead of coercing to a number.
    const aMissing = Number.isNaN(aNum);
    const bMissing = Number.isNaN(bNum);
    if (aMissing || bMissing) {
      if (aMissing && bMissing) return 0;
      return aMissing ? 1 : -1;
    }
    if (aNum === bNum) return 0;
    return direction === "asc" ? aNum - bNum : bNum - aNum;
  });
}

function useSortHandlers() {
  const [column, setColumn] = createSignal("net_pnl");
  const [direction, setDirection] = createSignal<"asc" | "desc">("desc");
  const handleSort = (col: string) => {
    if (column() === col) setDirection((d) => (d === "asc" ? "desc" : "asc"));
    else { setColumn(col); setDirection("desc"); }
  };
  return { column, direction, handleSort };
}

function useTradeSortHandlers() {
  // The unified trade sort is prop-driven (not TanStack), so its persistence
  // lives beside the signals that own it, under its own table scope.
  const { prefs, setSorting, hydrated } = useTablePrefs("backtest.trades");
  const [column, setColumn] = createSignal("entry_time");
  const [direction, setDirection] = createSignal<"asc" | "desc">("desc");

  let appliedSavedSort = false;
  createEffect(() => {
    if (appliedSavedSort || !hydrated()) return;
    const sorting = prefs().sorting;
    appliedSavedSort = true;
    // Only one saved directive maps unambiguously onto the two sort props.
    if (sorting.length !== 1) return;
    setColumn(sorting[0].id);
    setDirection(sorting[0].desc ? "desc" : "asc");
  });

  const handleSort = (col: string) => {
    const nextDirection: "asc" | "desc" =
      column() === col ? (direction() === "asc" ? "desc" : "asc") : "desc";
    setColumn(col);
    setDirection(nextDirection);
    setSorting([{ id: col, desc: nextDirection === "desc" }]);
  };
  return { column, direction, handleSort };
}

function highlightTradeRow(tradeNumber: number, scope?: ParentNode | null, doScroll = true) {
  const root: ParentNode = scope ?? document;
  const row = root.querySelector(`[data-trade-number="${tradeNumber}"]`) as HTMLElement;
  if (!row) return;
  document.querySelectorAll(".trade-row-highlighted").forEach((el) => el.classList.remove("trade-row-highlighted"));
  row.classList.add("trade-row-highlighted");
  if (doScroll) row.scrollIntoView({ behavior: "smooth", block: "center" });
  setTimeout(() => row.classList.remove("trade-row-highlighted"), 3000);
}

function useBacktestEffects(
  results: () => ReturnType<typeof getBacktestState>["results"],
  selectedChartSymbol: () => string | null,
  onResultsSelection?: () => void,
) {
  createEffect(() => {
    fetchStrategies();
    fetchVariations();
    loadHolidays(2026);
  });

  // Only a results/selection change can seed the chart; an unrelated notify
  // (progress, error, …) must not re-enter this effect.
  createEffect(
    on([results, selectedChartSymbol], ([rows, selected]) => {
      if (!rows || rows.length === 0 || selected) return;
      const firstSymbol = rows[0].symbol;
      // F2: freshly arrived results reopen the trades view for the new symbol.
      onResultsSelection?.();
      setSelectedChartSymbol(firstSymbol);
      const chartData = getBacktestState().chartData.get(firstSymbol);
      setTradeHistory(chartData?.trades?.length ? chartTradesToTrades(chartData.trades) : [], firstSymbol);
    }),
  );
}

function useBacktestActions(
  state: () => ReturnType<typeof getBacktestState>,
  chartMode: () => "all" | "trades",
  tradeFilters: () => TradeFilters,
  onRunComplete?: () => void,
) {
  // Saving is unconditional for UI runs; the config chip stays checked so its
  // display agrees with what Run actually sends.
  const [saveToHistory, setSaveToHistoryRaw] = createSignal(true);
  const setSaveToHistory = (_enabled: boolean) => setSaveToHistoryRaw(true);
  const [selectedTf, setSelectedTf] = createSignal<string>("");
  const [selectedTradeId, setSelectedTradeId] = createSignal<number | null>(null);
  let tfRequestSeq = 0;
  const resultsSort = useSortHandlers();
  const tradeSort = useTradeSortHandlers();

  // Slice the results out of the coarse snapshot: sorting re-runs only when
  // the results array (or the sort) changes, not on every store notify.
  const results = createMemo(() => state().results);
  const sortedResults = createMemo(() =>
    sortResults(results(), resultsSort.column(), resultsSort.direction()),
  );

  // setResults (F12-owned state) stores only results/totals, so the top-level
  // response `stats` would be dropped; keep this run's copy page-local.
  // Everything a run adds to the page (stats, pooled trades, submitted
  // signature/provenance) is ONE artifact keyed to the results array it
  // describes. A history load or a new run replaces that array, so a previous
  // run's artifacts can never stay attached to different displayed results.
  interface SubmittedSnapshot {
    strategyId: string;
    variationId: string | null;
    symbols: string[];
    days: number;
    includeCosts: boolean;
    params: Record<string, unknown>;
    timeframe: string | null;
    runTime: string | null;
  }
  interface RunArtifacts {
    results: ReturnType<typeof getBacktestState>["results"];
    stats: BacktestStats | null;
    pooledTrades: PooledRawTrade[];
    portfolioRun: PortfolioBacktestResponse | null;
    submittedConfigKey: string | null;
    submittedSnapshot: SubmittedSnapshot | null;
    /** True when the results arrived from saved history rather than a run. */
    fromHistory: boolean;
  }
  const [runArtifacts, setRunArtifacts] = createSignal<RunArtifacts | null>(null);
  // Only artifacts describing the results currently on screen are exposed.
  const displayedArtifacts = createMemo(() => {
    const artifacts = runArtifacts();
    return artifacts && artifacts.results === results() ? artifacts : null;
  });
  const runStats = () => displayedArtifacts()?.stats ?? null;
  // Pooled raw trades preserved by the normaliser (entry-marker deduped);
  // page-local like runStats so the equity curve never reads the chart store.
  const runPooledTrades = createMemo(
    () => displayedArtifacts()?.pooledTrades ?? EMPTY_POOLED_TRADES,
  );
  // History keeps results but not the pooled per-trade P&L, so the Monte Carlo
  // section can explain its empty state instead of claiming the run had none.
  const historyLoaded = () => displayedArtifacts()?.fromHistory ?? false;
  const runConfigKey = (s: ReturnType<typeof getBacktestState>) =>
    JSON.stringify([s.selectedStrategy, s.selectedVariation, s.selectedSymbols, s.params, s.days, s.includeCosts]);
  // The key is a string: the memo absorbs unrelated notifies (same value, no
  // propagation) so the stale check below only re-runs when config changed.
  const currentConfigKey = createMemo(() => runConfigKey(state()));

  // U08: signature of the config the displayed results were produced with.
  // When the current config diverges, the page marks them stale instead of
  // presenting them as current. F3: the signature advances ONLY on a
  // non-null response — a failed re-run leaves previous results displayed,
  // so the previous key must stay (badge remains) until a run succeeds.
  // R48: the snapshot holds display parts of that submitted config, captured
  // at run start and advanced with the signature (never derived from the
  // current config, so it stays truthful while stale).
  const snapshotOf = (
    s: ReturnType<typeof getBacktestState>,
    runTime: string | null,
  ): SubmittedSnapshot => ({
    strategyId: s.selectedStrategy,
    variationId: s.selectedVariation,
    symbols: [...s.selectedSymbols],
    days: s.days,
    includeCosts: s.includeCosts,
    params: { ...s.params },
    timeframe: s.params.timeframe != null ? String(s.params.timeframe) : null,
    runTime,
  });
  const submittedSnapshot = () => displayedArtifacts()?.submittedSnapshot ?? null;
  const isResultsStale = createMemo(() => {
    const artifacts = displayedArtifacts();
    return (
      artifacts?.submittedConfigKey != null &&
      artifacts.submittedConfigKey !== currentConfigKey()
    );
  });

  // F4a: results loaded without an in-page run (history load applies the
  // saved config to the store, then setResults) seed a history artifact from
  // the just-applied config, so later edits flag stale. Because artifacts are
  // keyed to the results array, a load after an in-page run still re-seeds:
  // the run's artifact no longer matches the loaded results. Exact
  // capture-based seeding is deferred: lastRunCapture.config lacks the
  // variation and history details lack include_costs, so neither reproduces
  // this key shape faithfully.
  createEffect(
    on(results, (rows) => {
      // A null/empty results array has nothing to attach to; artifacts from a
      // previous array stay hidden by the identity check above.
      if (rows === null || !rows.length) return;
      if (runArtifacts()?.results === rows) return;
      const s = getBacktestState();
      setRunArtifacts({
        results: rows,
        stats: null,
        pooledTrades: [],
        portfolioRun: null,
        submittedConfigKey: runConfigKey(s),
        submittedSnapshot: snapshotOf(s, null),
        fromHistory: true,
      });
    }),
  );

  const runWithStats = async (save: boolean) => {
    const stateAtRun = getBacktestState();
    const keyAtRun = runConfigKey(stateAtRun);
    const snapshotAtRun = snapshotOf(stateAtRun, null);
    const selectedVariationData = resolveVariation(stateAtRun.variations, stateAtRun.selectedVariation);
    const strategyType = (selectedVariationData?.strategy_type ?? stateAtRun.selectedStrategy).toLowerCase();
    const portfolioAlpha = isPortfolioAlphaStrategy(strategyType);
    // A new run responds with native candles; drop any display-TF override so
    // the chart never shows an old intraday selector label over daily data.
    tfRequestSeq += 1;
    setSelectedTf("");
    setSelectedTradeId(null);
    const response = portfolioAlpha
      ? await runPortfolioBacktest({
          strategy: strategyType,
          symbols: [...stateAtRun.selectedSymbols],
          days: stateAtRun.days,
          params: portfolioRunParams(strategyType, stateAtRun.params),
        })
      : await runBacktest(save);
    if (response) {
      const portfolioResponse = portfolioAlpha ? (response as PortfolioBacktestResponse) : null;
      // Results for keyAtRun are now displayed (api setResults already ran):
      // attach the artifacts to that exact array so a later history load or
      // run invalidates them, and advance the signature even if the user
      // edited mid-flight — current config then correctly reads stale.
      setRunArtifacts({
        results: getBacktestState().results,
        stats: portfolioResponse ? portfolioResponse.stats ?? null : (response as BacktestResponse).stats ?? null,
        pooledTrades: portfolioResponse ? [] : (response as BacktestResponse).pooled_trades ?? [],
        portfolioRun: portfolioResponse,
        submittedConfigKey: keyAtRun,
        submittedSnapshot: {
          ...snapshotAtRun,
          runTime: getLastBacktestRunCapture()?.run_time ?? null,
        },
        fromHistory: false,
      });
      onRunComplete?.();
    }
    // Failure (null response): submitted key intentionally unchanged (F3).
  };

  // F2: trades closed via the ✕ stay closed for that symbol only until the
  // user picks a symbol tab (or new results select one) again.
  const [closedTradesSymbol, setClosedTradesSymbol] = createSignal<string | null>(null);
  const clearClosedTrades = () => setClosedTradesSymbol(null);
  const closeTrades = (symbol: string | null) => setClosedTradesSymbol(symbol);

  // F7: same derivation as the page's chartSymbol memo (selected ?? first
  // result symbol), so zoom/TF actions can never act on a divergent symbol.
  const currentChartSymbol = () => {
    const s = state();
    return s.selectedChartSymbol ?? s.results?.[0]?.symbol ?? null;
  };

  // Same ordered list the per-trade chart renders (map → filter → id sort), so
  // a trade number maps to its exact row index even though the list is windowed.
  const orderedTradeIds = (): number[] => {
    const symbol = currentChartSymbol();
    const chartData = symbol ? state().chartData.get(symbol) : undefined;
    if (!chartData) return [];
    return filterTrades(mapTrades(chartData), tradeFilters())
      .map((t) => t.id)
      .sort((a, b) => a - b);
  };

  // Guards the async window focus below: a newer zoom wins over an older one.
  let zoomSeq = 0;

  /**
   * Per-trade view: the list is windowed, so the target row may not be
   * mounted. Focus the virtual window on its index first (the window follows
   * the scroller's scrollTop), then scroll the mounted row exact. Exposed so
   * the page can run it when the Chart stage mounts after a ledger click.
   */
  const revealTradeInWindow = async (tradeNumber: number) => {
    const scroller = document.querySelector('[data-testid="trade-charts"]') as HTMLElement | null;
    const seq = ++zoomSeq;
    if (scroller) {
      const index = orderedTradeIds().indexOf(tradeNumber);
      if (index >= 0) {
        const { TRADE_CHART_ROW_HEIGHT } = await import("./BacktestTradeCharts");
        if (seq !== zoomSeq || chartMode() !== "trades") return;
        scroller.scrollTop = index * TRADE_CHART_ROW_HEIGHT;
        // Programmatic scrollTop does not emit scroll in every environment;
        // dispatch it so the window recomputes now instead of next frame.
        scroller.dispatchEvent(new Event("scroll"));
        // Let the window's <For> mount the new slice before querying it.
        await Promise.resolve();
        if (seq !== zoomSeq) return;
      }
      const el = scroller.querySelector(`[data-trade-number="${tradeNumber}"]`) as HTMLElement | null;
      if (el) {
        const delta = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        scroller.scrollTop += delta - 8;
      }
    }
    highlightTradeRow(tradeNumber, scroller, false);
  };

  const handleZoomToTrade = async (tradeNumber: number) => {
    setSelectedTradeId(tradeNumber);
    if (chartMode() === "trades") {
      await revealTradeInWindow(tradeNumber);
      return;
    }
    const symbol = currentChartSymbol();
    const chartData = symbol ? state().chartData.get(symbol) : undefined;
    zoomToTrade(symbol ?? "", tradeNumber, chartData);
    highlightTradeRow(tradeNumber, document.querySelector('[data-testid="trade-history-table"]'), false);
  };

  // Every UI run is saved so History is populated without opting in.
  const handleRunBacktest = () => runWithStats(saveToHistory());
  const handleRunAndSave = () => runWithStats(true);

  const handleViewChartAndTrades = (symbol: string) => {
    clearClosedTrades();
    setSelectedChartSymbol(symbol);
    setSelectedTradeId(null);
    const currentState = getBacktestState();
    const chartData = currentState.chartData.get(symbol);
    // Always update the history (even empty) so panels never show another symbol's trades.
    setTradeHistory(chartData?.trades?.length ? chartTradesToTrades(chartData.trades) : [], symbol);
    // Keep the timeframe selection consistent with the newly selected symbol.
    const tf = selectedTf();
    if (tf) {
      const tfNum = parseInt(tf, 10);
      if (!Number.isNaN(tfNum)) void fetchChartData(symbol, tfNum);
    }
  };

  const handleTfChange = async (tf: string | null) => {
    const val = tf ?? "";
    const symbol = currentChartSymbol();
    if (!symbol) {
      setSelectedTradeId(null);
      setSelectedTf(val);
      return;
    }
    const prev = selectedTf();
    if (val === prev) return;
    // The highlighted trade belongs to the candles being replaced.
    setSelectedTradeId(null);
    const seq = ++tfRequestSeq;
    setSelectedTf(val);
    const tfNum = val ? parseInt(val, 10) : undefined;
    // The page owns the interaction's loading state: the API module also sets
    // it, but a mocked fetch must not be the only writer or the tab strip
    // silently swaps candles with no feedback.
    setChartLoading(true);
    let result: Awaited<ReturnType<typeof fetchChartData>>;
    try {
      result = await fetchChartData(
        symbol,
        tfNum != null && !Number.isNaN(tfNum) ? tfNum : undefined,
      );
    } finally {
      setChartLoading(false);
    }
    // Ignore stale/out-of-order responses after a newer selection.
    if (seq !== tfRequestSeq) return;
    if (!result) {
      // Never leave a selector label claiming a timeframe the chart is not
      // drawing: revert to the previous selection and surface the failure.
      setSelectedTf(prev);
      const label = val ? timeframeLabel(val) : "native";
      setError(`Could not load ${label} candles for ${symbol}. Keeping the previous chart.`);
    } else {
      setError(null);
    }
  };

  return {
    saveToHistory, setSaveToHistory, resultsSort, tradeSort, sortedResults, runStats,
    runPooledTrades, portfolioRun: () => displayedArtifacts()?.portfolioRun ?? null,
    historyLoaded, isResultsStale, submittedSnapshot, closedTradesSymbol,
    clearClosedTrades, closeTrades,
    handleRunBacktest, handleRunAndSave, handleViewChartAndTrades, handleZoomToTrade,
    revealTradeInWindow,
    selectedTf, handleTfChange, selectedTradeId,
  };
}

function EmptyPanel(props: {
  children?: string;
  testId?: string;
  /** Stage bodies mount on activation, so mounting IS activation: take focus. */
  focusOnMount?: boolean;
  action?: JSX.Element;
}) {
  let container: HTMLDivElement | undefined;
  onMount(() => {
    if (props.focusOnMount) container?.focus();
  });
  return (
    <Box
      ref={(el: HTMLDivElement) => (container = el)}
      className="flex flex-col items-start gap-2 p-4 outline-none"
      data-testid={props.testId}
      tabIndex={props.focusOnMount ? -1 : undefined}
    >
      <Text size="xs" c="dimmed">{props.children}</Text>
      {props.action}
    </Box>
  );
}

type RunTone = "ready" | "running" | "stale" | "failed";

const RUN_TONE_CLASS: Record<RunTone, string> = {
  ready: "border-fin-border text-fin-text-muted",
  running: "border-fin-primary/40 text-fin-primary",
  stale: "border-fin-warning/40 text-fin-warning",
  failed: "border-fin-negative/40 text-fin-negative",
};

/**
 * Band A, 84px: what will run, its current state, and the one primary.
 * The options trigger owns the secondary actions that used to live in the
 * Config footer (Run & save / Clear setup).
 */
function RunCard(props: {
  strategyLabel: string;
  symbols: string[];
  days: number;
  includeCosts: boolean;
  status: string;
  tone: RunTone;
  isRunning: boolean;
  canRun: boolean;
  onRun: () => void;
  onRunAndSave: () => void;
  onClear: () => void;
}) {
  return (
    <section
      aria-label="Run"
      data-testid="run-card"
      class="flex h-[84px] shrink-0 flex-col justify-center gap-1 border-b border-fin-border bg-fin-surface px-2"
    >
      <div class="flex h-6 min-w-0 items-center gap-2">
        <Text
          size="sm"
          fw={600}
          truncate
          class="min-w-0 flex-1"
          data-testid="run-card-strategy"
          title={props.strategyLabel}
        >
          {props.strategyLabel || "No strategy"}
        </Text>
        <span
          data-testid="run-card-status"
          class={`flex h-5 shrink-0 items-center rounded-full border px-1.5 text-ui-micro font-semibold ${RUN_TONE_CLASS[props.tone]}`}
        >
          {props.status}
        </span>
      </div>
      <div
        class="flex h-4 min-w-0 items-center gap-1 font-mono text-ui-micro tabular-nums text-fin-text-muted"
        data-testid="run-card-meta"
        title={`${props.symbols.join(", ") || "No symbols"} · ${props.days}d · costs ${props.includeCosts ? "on" : "off"}`}
      >
        <span class="truncate">{props.symbols.length ? props.symbols.join(" · ") : "No symbols"}</span>
        <span class="shrink-0">
          · {props.days}d · costs {props.includeCosts ? "on" : "off"}
        </span>
      </div>
      <div class="flex h-8 items-center gap-1">
        <Button
          variant="filled"
          size="xs"
          className="h-8 min-h-8 flex-1"
          onClick={props.onRun}
          disabled={!props.canRun || props.isRunning}
          loading={props.isRunning}
          leftSection={props.isRunning ? undefined : <IconPlayerPlay size={12} />}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          // Legacy id kept: the E2E run helper and @smoke specs click this
          // primary by name (the Config footer copy is hidden).
          data-testid="run-backtest-btn"
        >
          {props.isRunning ? "Running…" : "Run"}
        </Button>
        <Menu position="bottom-end">
          <Menu.Target>
            <span class="inline-flex">
              <ActionIcon
                variant="light"
                size="xs"
                className="h-8 w-5"
                disabled={props.isRunning}
                aria-label="Run options"
                title="Run options"
                data-testid="run-card-menu-btn"
              >
                <IconChevronDown size={12} stroke={2.5} />
              </ActionIcon>
            </span>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item
              onClick={props.onRunAndSave}
              disabled={!props.canRun || props.isRunning}
              leftSection={<IconPlayerPlay size={14} />}
              data-testid="run-card-run-save"
            >
              Run &amp; save
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item
              onClick={props.onClear}
              disabled={props.isRunning}
              leftSection={<IconRefresh size={14} />}
              data-testid="run-card-clear"
            >
              Clear setup
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </div>
    </section>
  );
}

/**
 * Band C: a table of contents for the stage. One row per stage tab, one
 * selection, live summaries - never a table and never six peer accordions.
 * Arrow keys move a roving tab stop; Enter/Space stages the row.
 */
function RunIndex(props: {
  open: boolean;
  onToggle: () => void;
  summary: string;
  items: IndexItem[];
  rowSummary: (id: string) => string;
  /** Selected row: a stage id, or the active child id under Robustness. */
  activeId: string;
  onSelect: (id: string) => void;
  /** Low-priority right-hand cells are hidden below a 440px rail. */
  showSummary: boolean;
}) {
  let listEl: HTMLUListElement | undefined;
  const activeIndex = () =>
    Math.max(0, props.items.findIndex((row) => row.id === props.activeId));
  const [focusIndex, setFocusIndex] = createSignal(activeIndex());
  createEffect(() => setFocusIndex(activeIndex()));

  const focusAt = (index: number) => {
    setFocusIndex(index);
    listEl?.querySelectorAll<HTMLElement>("button")[index]?.focus();
  };

  const onRowKeyDown = (event: KeyboardEvent, index: number) => {
    const length = props.items.length;
    let next: number | null = null;
    if (event.key === "ArrowDown") next = (index + 1) % length;
    else if (event.key === "ArrowUp") next = (index - 1 + length) % length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = length - 1;
    if (next === null) return;
    event.preventDefault();
    focusAt(next);
  };

  return (
    <section
      aria-label="Run index"
      data-testid="run-index"
      class="flex shrink-0 flex-col border-t border-fin-border bg-fin-surface"
    >
      <button
        type="button"
        data-testid="run-index-toggle"
        aria-expanded={props.open}
        aria-controls="run-index-body"
        onClick={props.onToggle}
        class="flex h-6 w-full cursor-pointer items-center gap-2 rounded-none border-b border-fin-border bg-fin-surface px-2 text-left hover:bg-fin-state-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
        style={{ "outline-color": palette.BORDER_FOCUS }}
      >
        <span class="text-ui-micro font-semibold uppercase tracking-[0.08em] text-fin-text-muted">
          Run index
        </span>
        <span
          data-testid="run-index-summary"
          class="ml-auto min-w-0 truncate font-mono text-ui-micro text-fin-text-muted"
        >
          {props.summary}
        </span>
        <span
          aria-hidden="true"
          class="grid shrink-0 place-items-center text-fin-text-muted transition-transform duration-[120ms] motion-reduce:transition-none"
          style={{ transform: props.open ? "rotate(0deg)" : "rotate(-90deg)" }}
        >
          <IconChevronDown size={12} />
        </span>
      </button>
      <Show when={props.open}>
        <ul
          id="run-index-body"
          ref={(el) => (listEl = el)}
          data-testid="run-index-body"
          class="m-0 flex max-h-[240px] list-none flex-col overflow-y-auto p-0"
        >
          <For each={props.items}>
            {(row, index) => {
              const selected = () => props.activeId === row.id;
              return (
                <li class="m-0">
                  <button
                    type="button"
                    data-testid={`run-index-row-${row.id}`}
                    data-depth={row.depth ?? 0}
                    aria-current={selected() ? "true" : undefined}
                    tabIndex={focusIndex() === index() ? 0 : -1}
                    onClick={() => props.onSelect(row.id)}
                    onKeyDown={(event) => onRowKeyDown(event, index())}
                    class={`flex h-7 w-full cursor-pointer items-center gap-2 border-0 pr-2 text-left text-ui-micro focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] ${
                      selected()
                        ? "bg-fin-surface-alt text-fin-text"
                        : "bg-transparent text-fin-text-muted hover:bg-fin-state-hover hover:text-fin-text"
                    }`}
                    style={{
                      "padding-left": `${8 + (row.depth ?? 0) * 12}px`,
                      "box-shadow": selected() ? `inset 2px 0 0 0 ${palette.PRIMARY}` : "none",
                      "outline-color": palette.BORDER_FOCUS,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      class="grid h-3.5 w-3.5 shrink-0 place-items-center"
                      style={{ color: selected() ? palette.PRIMARY : palette.TEXT_MUTED }}
                    >
                      {row.icon?.({ size: 14 })}
                    </span>
                    <span class="shrink-0 font-semibold">{row.label}</span>
                    <Show when={props.showSummary}>
                      <span
                        data-testid={`run-index-row-summary-${row.id}`}
                        class="ml-auto min-w-0 truncate font-mono text-ui-micro text-fin-text-muted"
                        title={props.rowSummary(row.id)}
                      >
                        {props.rowSummary(row.id)}
                      </span>
                    </Show>
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </section>
  );
}


export function BacktestPage(props: { historySavedAt?: string | null }) {
  const state = useStoreSnapshot(subscribe, getBacktestState);
  const holidaySnap = useStoreSnapshot(subscribeToHolidays, getHolidayState);
  // Selector slices over the coarse snapshot. Each memo re-reads the snapshot
  // on a notify but only propagates when its own value changes, so children
  // receiving these stay quiet on an unrelated write. Only the progress UI
  // keeps reading the whole object.
  const slice = <T,>(read: (s: ReturnType<typeof getBacktestState>) => T) =>
    createMemo(() => read(state()));
  const strategies = slice((s) => s.strategies);
  const variations = slice((s) => s.variations);
  const selectedStrategy = slice((s) => s.selectedStrategy);
  const selectedVariation = slice((s) => s.selectedVariation);
  const selectedSymbols = slice((s) => s.selectedSymbols);
  const params = slice((s) => s.params);
  const days = slice((s) => s.days);
  const includeCosts = slice((s) => s.includeCosts);
  const results = slice((s) => s.results);
  const totals = slice((s) => s.totals);
  const isRunning = slice((s) => s.isRunning);
  const progress = slice((s) => s.progress);
  const selectedChartSymbol = slice((s) => s.selectedChartSymbol);
  const chartData = slice((s) => s.chartData);
  const chartLoading = slice((s) => s.chartLoading);
  const chartOptions = slice((s) => s.chartOptions);
  const tradeHistory = slice((s) => s.tradeHistory);
  const tradeHistorySymbol = slice((s) => s.tradeHistorySymbol);
  const error = slice((s) => s.error);
  const errorRetryAfterMs = slice((s) => s.errorRetryAfterMs);
  const errorRetryCountdown = createRetryCountdown(errorRetryAfterMs);
  const queryParams = useBacktestQueryParams();
  const [activeTab, setActiveTab] = createSignal<string>("results");
  const [loadedHistorySavedAt, setLoadedHistorySavedAt] = createSignal<string | null>(null);
  const historySavedAt = () => loadedHistorySavedAt() ?? props.historySavedAt;
  const [tradeFilters, setTradeFilters] = createSignal<TradeFilters>(DEFAULT_TRADE_FILTERS);
  // Default-closed: the equity strip is a summary, so it starts folded and
  // keeps whatever the user chose. It is deliberately NOT tied to chart mode.
  const [equityOpen, setEquityOpen] = createSignal(false);
  const layout = useBacktestLayout();
  const stage = layout.stage;
  // Last pointer position, so a completed run never stages Results directly
  // under a resting cursor (there the next click reads as a collapse).
  const [pointer, setPointer] = createSignal<{ x: number; y: number } | null>(null);
  onMount(() => {
    const track = (event: PointerEvent) => setPointer({ x: event.clientX, y: event.clientY });
    window.addEventListener("pointermove", track, { passive: true });
    onCleanup(() => window.removeEventListener("pointermove", track));
  });
  const pointerOver = (el: Element | null | undefined) => {
    const p = pointer();
    if (!p || !el) return false;
    const rect = el.getBoundingClientRect();
    return p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom;
  };

  const [autoOpenedResults, setAutoOpenedResults] = createSignal(false);
  // Leaving Results after an auto-open is a user decision: a later run must
  // not force it back open.
  const [resultsDismissed, setResultsDismissed] = createSignal(false);

  /** Select a stage tab; activation moves focus to that body's heading. */
  const selectStage = (id: StageId, opts?: { focus?: boolean; auto?: boolean }) => {
    if (!opts?.auto) {
      if (id === "results") setResultsDismissed(false);
      else if (autoOpenedResults()) setResultsDismissed(true);
    }
    layout.setStage(id);
    if (opts?.focus !== false) focusStageHeading(id);
  };
  const actions = useBacktestActions(state, () => layout.chartMode(), tradeFilters, () => {
    setLoadedHistorySavedAt(null);
    // A finished run stages Results only when the user was watching the chart;
    // an open analysis view is not yanked away.
    layout.setIndexOpen(true);
    setAutoOpenedResults(false);
    if (layout.stage() !== "chart" || resultsDismissed()) return;
    if (pointerOver(document.querySelector('[data-testid="panel-toggle-results"]'))) return;
    selectStage("results", { focus: false, auto: true });
    setAutoOpenedResults(true);
  });
  useBacktestEffects(results, selectedChartSymbol, actions.clearClosedTrades);

  // A ledger row zoom must not unmount the ledger. The selection is kept here;
  // the Chart stage reveals it on mount and offers "Back to trades".
  const [zoomedTrade, setZoomedTrade] = createSignal<{ symbol: string; tradeNumber: number } | null>(
    null,
  );
  const selectSymbol = (symbol: string) => {
    setZoomedTrade(null);
    actions.handleViewChartAndTrades(symbol);
  };
  // Per-trade mode windows the list: when Chart mounts, focus the window on
  // the row the ledger selected.
  createEffect(
    on([stage, zoomedTrade], ([current, zoomed]) => {
      if (current !== "chart" || !zoomed || layout.chartMode() !== "trades") return;
      void actions.revealTradeInWindow(zoomed.tradeNumber);
    }),
  );

  // Next step for a settings error: move focus to the always-visible Config
  // band, so the fix is reachable from the alert without hunting the rail.
  const focusConfig = () => {
    const band = document.querySelector<HTMLElement>('[data-testid="config-band"]');
    band?.focus({ preventScroll: true });
  };
  // The symbol picker always lives in the Config band, so it is reachable from
  // every stage's empty state.
  const focusSymbolPicker = () => {
    const input = document.querySelector<HTMLElement>(
      '[data-testid="config-band"] [data-testid="symbol-multiselect"]',
    );
    input?.focus({ preventScroll: true });
  };
  const symbols = createMemo(() => results()?.map((r: any) => r.symbol) ?? []);
  const hasResults = () => Boolean(results() && results()!.length > 0);
  const hasRun = () => results() !== null;
  // Rows can exist with every symbol at zero trades (the API now returns them
  // so the table shows what was tested). That is still a no-trades run: keep
  // the rows in Results, but do not claim there is a chart to show.
  const hasTradeRows = () => (results() ?? []).some((r: any) => (r.trades ?? 0) > 0);
  const backtestError = createMemo(() => {
    const message = error();
    return message ? describeBacktestError(message) : null;
  });

  // Header summary for the equity strip. Totals are the backend's canonical
  // cumulative net P&L and max drawdown for the displayed results, so the
  // 24px header can show them before the lazy curve mounts.
  const equitySummary = createMemo(() => {
    const t = totals();
    return {
      final: t?.net_pnl ?? 0,
      maxDrawdown: t?.max_drawdown?.abs_inr ?? t?.maxdd ?? 0,
    };
  });
  const equityAvailable = () => hasResults() && actions.runPooledTrades().length > 0;

  // Completion is otherwise silent for screen readers: Results opens and the
  // rail scrolls with no focus move. A persistent polite live region carries
  // the outcome, staying empty while running so the next completion re-announces.
  const runAnnouncement = createMemo(() => {
    if (isRunning() || !hasRun()) return "";
    const rows = results() ?? [];
    // The stage switch is otherwise silent for screen readers; say it here.
    const opened = autoOpenedResults() ? " Results opened." : "";
    if (rows.length === 0) return `Backtest finished - no trades.${opened}`;
    const scope = rows.length === 1 ? ` for ${rows[0].symbol}` : ` across ${rows.length} symbols`;
    return `Backtest finished - ${rows.length} result${rows.length === 1 ? "" : "s"}${scope}.${opened}`;
  });

  // Compact form for the corner chip shown while a re-run is in flight.
  const progressText = createMemo(() => {
    const p = progress();
    const message = !p.message || p.message === "Starting..." ? "Running backtest…" : p.message;
    return p.total > 1 ? `${p.current}/${p.total} · ${message}` : message;
  });

  // Sync runs still need the legacy progress poll; a queued job owns its own
  // progress frames, so polling /progress alongside it would overwrite them.
  // Track only the running flag: the poll writes progress, and reading it here
  // would tear down and restart the timer on every tick (~2 requests/s).
  createEffect(
    on(isRunning, (running) => {
      if (!running) return;
      let active = true;
      const poll = async () => {
        if (isBacktestJobPolling()) return;
        const p = await fetchProgress();
        // Ignore the previous run's final state until this run flips `running`.
        if (!active || !p || !p.running || !getBacktestState().isRunning) return;
        setProgress({ current: p.current, total: p.total, message: p.message });
      };
      void poll();
      const timer = setInterval(poll, 1000);
      onCleanup(() => {
        active = false;
        clearInterval(timer);
      });
    }),
  );

  // Single-symbol invariant (D12): the chart symbol is the one source. The
  // trades panel derives its symbol and rows from it instead of trusting the
  // store's separate tradeHistorySymbol pair — an async setChartData for a
  // non-selected symbol (chartActions) used to overwrite tradeHistorySymbol
  // and pair SBILIFE trades with the NETWEB chart. The store pair is only a
  // fallback before any chart selection exists (pre-results seeding).
  const chartSymbol = createMemo(
    () => selectedChartSymbol() ?? symbols()[0] ?? null,
  );
  const tradesSymbol = createMemo(() => chartSymbol() ?? tradeHistorySymbol());
  // Reads slices only, so the array identity stays stable across unrelated
  // notifies and the filter WeakMap (keyed by array identity) keeps its hit.
  const selectedTrades = createMemo(() => {
    const sym = tradesSymbol();
    if (sym) {
      const cd = chartData().get(sym);
      if (cd) {
        const canonical = (getBacktestState().results?.[0] as unknown as { trade_list?: Trade[] } | undefined)?.trade_list;
        return chartTradesToTrades(cd.trades ?? [], canonical);
      }
      return tradeHistorySymbol() === sym ? (tradeHistory() ?? []) : [];
    }
    return tradeHistory() ?? [];
  });
  const tradesVisible = () => tradesSymbol() != null && actions.closedTradesSymbol() !== tradesSymbol();
  const hasTrades = () => Boolean(tradesSymbol());
  // Badge for the Edge panel: the Trades badge already carries the trade count,
  // so Edge summarises what the panel is for — net P&L of the filtered set.
  const edgeTrades = createMemo(() => filterTrades(selectedTrades(), tradeFilters()));
  const edgeBadge = createMemo(() => {
    if (!hasTrades()) return undefined;
    const trades = edgeTrades();
    if (trades.length === 0) return selectedTrades().length === 0 ? "no trades" : "no match";
    const net = trades.reduce((sum, t) => sum + (t.net_pnl ?? 0), 0);
    const sign = net > 0 ? "+" : net < 0 ? "−" : "";
    const amount = Math.abs(net).toLocaleString("en-IN", { maximumFractionDigits: 0 });
    return `${sign}₹${amount}`;
  });

  const strategyLabel = createMemo(() => {
    // D07: human name from the strategies list, never the raw id/slug.
    // F9: ids are guarded — a variation row without strategy_type must not
    // crash the toolbar memo.
    const nameFor = (id: string | null | undefined) => {
      if (!id) return undefined;
      return strategies().find((s: any) => s.id === id || s.id?.toLowerCase() === id.toLowerCase())?.name;
    };
    const v = resolveVariation(variations(), selectedVariation());
    if (v) {
      const typeName = v.strategy_type
        ? (nameFor(v.strategy_type) ?? humanizeStrategyId(v.strategy_type))
        : "";
      return typeName ? `${v.name} (${typeName})` : v.name;
    }
    const base = nameFor(selectedStrategy()) ?? humanizeStrategyId(selectedStrategy());
    if ((selectedStrategy() || "").toLowerCase() === "pattern_trade") {
      const parsed = paramsToPatternStrategy(params());
      const combo = parsed.name.trim() || patternComboExpression(parsed);
      return combo ? `${base} · ${combo}` : base;
    }
    return base;
  });

  // R48: provenance of the DISPLAYED results from the submitted snapshot —
  // deliberately not current config, so it stays truthful while stale.
  const provenanceLine = createMemo(() => {
    const snap = actions.submittedSnapshot();
    if (!snap) return null;
    const nameFor = (id: string | null | undefined) => {
      if (!id) return undefined;
      return strategies().find((s: any) => s.id === id || s.id?.toLowerCase() === id.toLowerCase())?.name;
    };
    const v = resolveVariation(variations(), snap.variationId);
    const strategy = v
      ? v.name
      : (nameFor(snap.strategyId) ?? humanizeStrategyId(snap.strategyId));
    const tf = snap.timeframe
      ? (/^\d+$/.test(snap.timeframe) ? `${snap.timeframe}m` : snap.timeframe)
      : null;
    // Results restored from saved history were not "Ran" now; the saved
    // timestamp arrives from BacktestHistory through BacktestLeftPanel.
    const fromHistory = actions.historyLoaded();
    const savedLabel = fromHistory ? formatHistorySavedAt(historySavedAt()) : null;
    const parts = [
      fromHistory ? "Loaded from history" : `Ran ${strategy}`,
      ...(savedLabel ? [savedLabel] : []),
      ...(fromHistory ? [strategy] : []),
      snap.symbols.join(", "),
      `${snap.days}d`,
      ...(tf ? [tf] : []),
      `Costs ${snap.includeCosts ? "on" : "off"}`,
      // The API returns an ISO stamp with microseconds; the provenance line is
      // read by people, so format it like the history provenance (IST, minutes).
      ...(snap.runTime ? [formatHistorySavedAt(snap.runTime) ?? snap.runTime] : []),
    ];
    return parts.join(" · ");
  });

  // Name what diverged from the run that produced the displayed results, so the
  // stale notice can say more than "something changed".
  const staleChanges = createMemo(() => {
    const snap = actions.submittedSnapshot();
    if (!snap || !actions.isResultsStale()) return "";
    const changed: string[] = [];
    if (snap.strategyId !== selectedStrategy() || snap.variationId !== selectedVariation()) changed.push("strategy");
    if (snap.symbols.join(",") !== selectedSymbols().join(",")) changed.push("symbols");
    if (snap.days !== days()) changed.push("window");
    if (snap.includeCosts !== includeCosts()) changed.push("costs");
    if (JSON.stringify(snap.params) !== JSON.stringify(params())) changed.push("parameters");
    return changed.join(", ");
  });

  // Chart overlays describe the displayed results, so they follow the
  // submitted run's strategy rather than the currently edited selector.
  const strategyType = createMemo(() => {
    const snap = actions.submittedSnapshot();
    const v = resolveVariation(variations(), snap ? snap.variationId : selectedVariation());
    return v?.strategy_type ?? (snap ? snap.strategyId : selectedStrategy());
  });

  const activeChartData = createMemo(() => {
    const sym = chartSymbol();
    return sym ? chartData().get(sym) : undefined;
  });

  // Per-symbol stats describe the displayed trades; fall back to this run's
  // top-level response stats (page-local, valid only for the results they
  // were produced with).
  const symbolStats = createMemo(() => {
    const symbol = tradesSymbol();
    return symbol
      ? results()?.find((r) => r.symbol === symbol)?.stats
      : undefined;
  });
  const edgeStats = createMemo(() => symbolStats() ?? actions.runStats());
  // Name the provenance so the Edge panel can label its exits source instead of
  // the generic "Exits (stats)".
  const edgeStatsScope = createMemo<"symbol" | "run" | undefined>(() =>
    symbolStats() ? "symbol" : actions.runStats() ? "run" : undefined,
  );

  // ---- Stage / console derivations ---------------------------------------
  const resultsCount = () => results()?.length ?? 0;
  const totalTradeCount = () => totals()?.trades ?? 0;

  // Reactive badge accessor: the tab nodes stay mounted (focus survives) while
  // only the badge content updates.
  const stageBadge = (id: string) => {
    if (id === "results") {
      return hasRun() ? (
        <>
          {resultsCount()}
          <Show when={actions.isResultsStale()}>
            <span data-testid="stale-results-header-dot" class="ml-1 font-semibold text-fin-warning">
              stale
            </span>
          </Show>
        </>
      ) : undefined;
    }
    if (id === "trades") {
      // While the tab is open its ledger header already reads "(n) trades", so
      // the badge only speaks for an unmounted body.
      return hasTrades() && stage() !== "trades" ? String(selectedTrades().length) : undefined;
    }
    return undefined;
  };

  const activeIndexId = () =>
    stage() === "robustness" ? layout.robustnessTab() : stage();

  const indexRowSummary = (id: string) => {
    if (id === "walkforward") return "OOS test";
    if (id === "montecarlo") {
      const count = actions.runPooledTrades().length;
      return count ? `${count} trade${count === 1 ? "" : "s"}` : "no trades";
    }
    return stageSummary()[id as StageId];
  };

  const selectIndexRow = (id: string) => {
    if (id === "walkforward" || id === "montecarlo") {
      layout.setRobustnessTab(id);
      selectStage("robustness");
      return;
    }
    selectStage(id as StageId);
  };

  /** Escape target: the selected index row when the index is open, else the tab. */
  const returnFocusFromStage = () => {
    const indexRow = document.querySelector<HTMLElement>(
      `[data-testid="run-index-row-${activeIndexId()}"]`,
    );
    if (indexRow) {
      indexRow.focus();
      return;
    }
    document.querySelector<HTMLElement>(`[data-testid="panel-toggle-${stage()}"]`)?.focus();
  };

  const [pendingReset, setPendingReset] = createSignal(false);

  const signedIndexInr = (value: number) =>
    `${value > 0 ? "+" : value < 0 ? "−" : ""}${formatCurrencyCompact(Math.abs(value))}`;

  const stageSummary = createMemo<Record<StageId, string>>(() => {
    const net = totals()?.net_pnl;
    const count = resultsCount();
    const trades = selectedTrades().length;
    return {
      chart: chartSymbol() ? `${chartSymbol()} · ${symbols().length} sym` : "no symbol",
      results: hasRun()
        ? `${count} symbol${count === 1 ? "" : "s"}${net != null ? ` · ${signedIndexInr(net)}` : ""}`
        : "no run",
      trades: hasTrades() ? `${trades} trade${trades === 1 ? "" : "s"}` : "no trades",
      edge: hasTrades() ? edgeBadge() ?? "no edge" : "no trades",
      robustness:
        ROBUSTNESS_ITEMS.find((item) => item.id === layout.robustnessTab())?.label ??
        layout.robustnessTab(),
    };
  });

  const runIndexSummary = () => {
    if (!hasRun()) return "no run";
    const count = resultsCount();
    const trades = totalTradeCount();
    return `${count} result${count === 1 ? "" : "s"} · ${trades} trade${trades === 1 ? "" : "s"}`;
  };

  const runStatus = createMemo<{ text: string; tone: RunTone }>(() => {
    if (isRunning()) {
      const p = progress();
      return { text: p.total > 1 ? `Running ${p.current}/${p.total}` : "Running", tone: "running" };
    }
    if (backtestError()) return { text: "Failed", tone: "failed" };
    if (hasRun() && actions.isResultsStale()) return { text: "Stale", tone: "stale" };
    return { text: "Ready", tone: "ready" };
  });

  return (
    <Box
      className="relative h-full min-h-0 flex flex-col overflow-hidden"
      data-testid="backtest-view"
      id="backtest-main"
    >
      <Text component="h1" className="sr-only">
        Backtest
      </Text>
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="backtest-run-announcement"
      >
        {runAnnouncement()}
      </div>
      <BacktestToolbar
        strategyLabel={strategyLabel()}
        symbolCount={selectedSymbols().length}
        days={days()}
        isRunning={isRunning()}
        canRun={selectedSymbols().length > 0}
        chartMode={layout.chartMode()}
        onChartModeChange={layout.setChartMode}
        onRun={actions.handleRunBacktest}
        onReset={() => setPendingReset(true)}
      />

      {/* Reset layout is destructive-ish: confirm inline instead of wiping
          the stage, width and index state on one stray click. */}
      <Show when={pendingReset()}>
        <Box
          className="flex h-7 shrink-0 items-center gap-2 border-b border-fin-border bg-fin-surface px-2"
          data-testid="reset-layout-confirm"
          role="status"
        >
          <Text size="xs" c="dimmed">
            Reset layout to defaults?
          </Text>
          <Button
            size="xs"
            variant="filled"
            color="warning"
            className="ml-auto h-5 min-h-5"
            data-testid="reset-layout-confirm-btn"
            onClick={() => {
              layout.reset();
              setPendingReset(false);
            }}
          >
            Reset
          </Button>
          <Button
            size="xs"
            variant="subtle"
            color="secondary"
            className="h-5 min-h-5"
            data-testid="reset-layout-cancel-btn"
            onClick={() => setPendingReset(false)}
          >
            Cancel
          </Button>
        </Box>
      </Show>

      {/* Re-run with results on screen: a 2px bar under the toolbar reports
          progress without covering the price/time axes or the chart. */}
      <Show when={isRunning() && hasRun()}>
        <Progress
          value={
            progress().total > 1
              ? Math.max(4, (progress().current / progress().total) * 100)
              : 4
          }
          size={2}
          color="primary"
          striped
          animated
          label={progressText()}
          data-testid="progress-chip"
          className="rounded-none"
        />
      </Show>

      {/* One notice slot: error wins over URL issues, so the two can never
          stack into a second chrome band. */}
      <Show when={backtestError() || queryParams.issues().length > 0}>
        <Box className="flex-shrink-0 px-2 pt-2" data-testid="backtest-notice-strip">
          <Show
            when={backtestError()}
            fallback={
              <Show when={queryParams.issues().length > 0}>
                <Box data-testid="backtest-url-notice">
                  <Alert
                    icon={<IconAlertCircle size={16} />}
                    title="URL parameters adjusted"
                    color="warning"
                    variant="light"
                    data-testid="backtest-url-banner"
                    withCloseButton
                    onClose={queryParams.dismissIssues}
                    action={
                      <Button
                        size="xs"
                        variant="subtle"
                        color="warning"
                        onClick={queryParams.clearUrlParams}
                        data-testid="backtest-url-clear"
                      >
                        Clear URL params
                      </Button>
                    }
                  >
                    <div className="flex flex-col gap-0.5" data-testid="backtest-url-issues">
                      <For each={queryParams.issues()}>
                        {(issue) => (
                          <Text size="xs" span>
                            {issue}
                          </Text>
                        )}
                      </For>
                    </div>
                  </Alert>
                </Box>
              </Show>
            }
          >
            {(info) => (
              <Alert
                icon={<IconAlertCircle size={16} />}
                title="Backtest error"
                color="error"
                variant="filled"
                data-testid="backtest-error"
                withCloseButton
                onClose={() => setError(null)}
                action={
                  info().retryable ? (
                    <Button
                      size="xs"
                      variant="white"
                      data-testid="backtest-error-retry"
                      disabled={errorRetryCountdown.blocked()}
                      onClick={() => {
                        setError(null);
                        void actions.handleRunBacktest();
                      }}
                    >
                      {errorRetryCountdown.label("Retry")}
                    </Button>
                  ) : info().fix === "settings" ? (
                    <Button
                      size="xs"
                      variant="white"
                      data-testid="backtest-error-settings"
                      onClick={focusConfig}
                    >
                      Adjust settings
                    </Button>
                  ) : undefined
                }
              >
                <span className="block">{info().text}</span>
                <Show when={info().hint}>
                  <span className="mt-1 block opacity-80">{info().hint}</span>
                </Show>
              </Alert>
            )}
          </Show>
        </Box>
      </Show>

      <Box className="relative flex-1 min-h-0 min-w-0 flex" data-testid="backtest-workspace">
        {/* STAGE - a 32px mode strip over exactly one mounted body. */}
        <Box className="relative flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <TabStrip
            label="Backtest stage"
            testId="stage-tabs"
            items={STAGE_ITEMS}
            active={stage()}
            onSelect={(id) => selectStage(id as StageId)}
            itemTestId={(id) => `panel-toggle-${id}`}
            idPrefix="stage-tab"
            panelPrefix="stage-panel"
            badge={stageBadge}
          />

          <Show when={stage() === "chart"}>
            <StageBody id="chart" label="Chart" class="overflow-hidden"
              onEscape={returnFocusFromStage}>
              <Show when={zoomedTrade()}>
                {(zoomed) => (
                  <Box
                    className="flex h-6 shrink-0 items-center gap-2 border-b border-fin-border bg-fin-surface px-2"
                    data-testid="chart-zoom-chip"
                  >
                    <Text size="xs" c="dimmed" className="min-w-0 truncate" span>
                      Trade #{zoomed().tradeNumber} · {zoomed().symbol}
                    </Text>
                    <Button
                      size="xs"
                      variant="subtle"
                      color="secondary"
                      className="ml-auto h-5 min-h-5 shrink-0 px-1"
                      data-testid="back-to-trades"
                      onClick={() => selectStage("trades")}
                    >
                      Back to trades
                    </Button>
                  </Box>
                )}
              </Show>
              <Box className="relative flex-1 min-h-0 min-w-0">
                <Show
                  when={hasTradeRows()}
                  fallback={
                    <Show
                      when={hasRun()}
                      fallback={
                        <Box
                          className="h-full w-full overflow-auto bg-fin-bg p-4"
                          data-testid="backtest-empty-state"
                          role="region"
                          aria-label="Backtest setup"
                          tabIndex={0}
                        >
                          {/* D09: suppressed while running - the centred progress
                              overlay is the single progress surface. D10: steps derive
                              from actual state (strategy/symbols already set). */}
                          <Show when={!isRunning()}>
                            <Box
                              className="flex max-w-xl flex-col gap-3"
                              data-testid="backtest-empty-card"
                            >
                              <Text component="h2" size="md" fw={700}>
                                Ready to backtest
                              </Text>
                              <Text size="xs" c="dimmed">
                                {strategyLabel() || "No strategy"} · {selectedSymbols().length} symbol
                                {selectedSymbols().length === 1 ? "" : "s"} · {days()}d · costs{" "}
                                {includeCosts() ? "on" : "off"}
                              </Text>
                              <ol
                                className="m-0 flex list-none flex-col gap-1 p-0"
                                data-testid="backtest-empty-steps"
                              >
                                <For
                                  each={[
                                    { label: "Choose a strategy", done: Boolean(selectedStrategy()) },
                                    { label: "Pick symbols", done: selectedSymbols().length > 0 },
                                  ]}
                                >
                                  {(step) => (
                                    <li>
                                      <Text size="xs" span c={step.done ? "dimmed" : undefined}>
                                        {step.label}
                                        {step.done ? " — done" : ""}
                                      </Text>
                                    </li>
                                  )}
                                </For>
                                {/* The last step is the action itself, not a checkbox
                                    that can never tick in this view. It is a link, not
                                    a primary: the toolbar and the Run card each own
                                    their band's one primary. */}
                                <li className="flex items-center gap-2">
                                  <Button
                                    size="xs"
                                    variant="transparent"
                                    color="primary"
                                    className="h-auto min-h-0 px-0 underline underline-offset-2"
                                    onClick={actions.handleRunBacktest}
                                    disabled={selectedSymbols().length === 0}
                                    data-testid="empty-run-btn"
                                  >
                                    Run the backtest
                                  </Button>
                                  <Text size="xs" c="dimmed" span>
                                    {selectedSymbols().length === 0
                                      ? "Add a symbol to run"
                                      : "Ctrl/⌘ + Enter"}
                                  </Text>
                                </li>
                              </ol>
                            </Box>
                          </Show>
                        </Box>
                      }
                    >
                      <Box
                        className="h-full w-full overflow-auto bg-fin-bg p-4"
                        data-testid="backtest-no-trades"
                        role="region"
                        aria-label="Backtest results"
                        tabIndex={0}
                      >
                        <Box className="flex max-w-xl flex-col gap-1.5">
                          <Text component="h2" size="md" fw={700}>
                            No trades matched this run
                          </Text>
                          <Text size="xs" c="dimmed">
                            {totals()?.stocks_tested ?? selectedSymbols().length} symbol
                            {(totals()?.stocks_tested ?? selectedSymbols().length) === 1 ? "" : "s"} tested · 0 trades
                          </Text>
                          <Show when={provenanceLine()}>
                            <Text size="xs" c="dimmed" data-testid="backtest-no-trades-provenance">
                              {provenanceLine()}
                            </Text>
                          </Show>
                          <Text size="xs" c="dimmed">
                            Adjust the strategy, symbols, or window and run again.
                          </Text>
                        </Box>
                      </Box>
                    </Show>
                  }
                >
                  <ChartErrorBoundary resetKey={`${layout.chartMode()}:${selectedChartSymbol()}`}>
                    <Show
                      when={layout.chartMode() === "trades"}
                      fallback={
                        <LazyBoundary label="chart tabs">
                          <BacktestChartTabs
                            symbols={symbols()}
                            strategyId={strategyType()}
                            selectedSymbol={chartSymbol()}
                            onSymbolSelect={selectSymbol}
                            zoomValue={chartOptions().date_range}
                            onZoomChange={(value) => setChartOptions({ date_range: value as any })}
                            chartDataMap={chartData()}
                            chartLoading={chartLoading()}
                            onTradeClick={actions.handleZoomToTrade}
                            holidays={holidaySnap().holidays}
                            selectedTf={actions.selectedTf()}
                            onTfChange={actions.handleTfChange}
                            patternTradeId={actions.selectedTradeId()}
                            highlightedTradeId={actions.selectedTradeId()}
                          />
                        </LazyBoundary>
                      }
                    >
                      <LazyBoundary
                        label="trade charts"
                        fallback={
                          <Center className="h-full" data-testid="trade-charts-loading">
                            <Loader />
                          </Center>
                        }
                      >
                        <BacktestTradeCharts
                          chartData={activeChartData()}
                          params={params()}
                          strategyType={strategyType()}
                          filters={tradeFilters()}
                          symbols={symbols()}
                          selectedSymbol={chartSymbol() ?? symbols()[0]}
                          onSymbolSelect={selectSymbol}
                          selectedTf={actions.selectedTf()}
                          onTfChange={actions.handleTfChange}
                        />
                      </LazyBoundary>
                    </Show>
                  </ChartErrorBoundary>
                </Show>

                <Show when={isRunning()}>
                  <Show when={!hasRun()}>
                    {/* First run: results replace this workspace, so the centred
                        overlay is the only progress surface. Re-runs report via the
                        2px bar under the toolbar instead of covering the chart. */}
                    <Box
                      data-testid="progress-overlay"
                      role="status"
                      className="pointer-events-none absolute inset-0 z-5 grid place-items-center"
                    >
                      <BacktestRunProgress progress={{ current: progress().current, total: progress().total, message: progress().message }} />
                    </Box>
                  </Show>
                </Show>
              </Box>

              <Show when={equityAvailable()}>
                <Box
                  className="shrink-0 border-t border-fin-border"
                  data-testid="backtest-equity-section"
                >
                  {/* One 24px header owns the summary and the toggle: no separate
                      Hide row, no duplicated stats row. */}
                  <Box className="flex h-6 items-center gap-2 px-2" data-testid="backtest-equity-header">
                    <Text component="h2" size="xs" fw={700} className="shrink-0">
                      Equity
                    </Text>
                    <Text size="xs" c="dimmed" className="truncate font-mono tabular-nums">
                      · Final {signedCompactInr(equitySummary().final)}
                    </Text>
                    <Text
                      size="xs"
                      c="dimmed"
                      className="truncate font-mono tabular-nums"
                      data-testid="backtest-equity-maxdd"
                      title="Max drawdown over the cumulative net curve; its % is of peak P&L, not capital"
                    >
                      · Max DD {formatCurrencyCompact(equitySummary().maxDrawdown)}
                    </Text>
                    <Button
                      size="xs"
                      variant="subtle"
                      color="secondary"
                      className="ml-auto h-6 min-h-6 shrink-0 px-1"
                      onClick={() => setEquityOpen((open) => !open)}
                      data-testid="backtest-equity-toggle"
                      aria-expanded={equityOpen()}
                      aria-controls={equityOpen() ? "backtest-equity-body" : undefined}
                    >
                      {equityOpen() ? "Hide" : "Show"}
                    </Button>
                  </Box>
                  <Show when={equityOpen()}>
                    {/* Fixed 72px body (24px header + 72 = the 96px strip): the
                        lazy fallback, the empty state and the loaded sparkline all
                        hold it, so a run completing never shifts the chart. */}
                    <Box
                      id="backtest-equity-body"
                      className="px-2"
                      style={{ height: "72px" }}
                      data-testid="backtest-equity-body"
                    >
                      <LazyBoundary
                        label="equity curve"
                        fallback={
                          <Box data-testid="backtest-equity-loading" style={{ height: "72px" }} />
                        }
                      >
                        <BacktestEquityCurve
                          compact
                          height={72}
                          trades={actions.runPooledTrades()}
                          includeCosts={includeCosts()}
                        />
                      </LazyBoundary>
                    </Box>
                  </Show>
                </Box>
              </Show>
            </StageBody>
          </Show>

          <Show when={stage() === "results"}>
            <StageBody id="results" label="Results" class="overflow-hidden"
              onEscape={returnFocusFromStage}>
              {/* Results/History tabs stay available before any run so saved history is reachable on a fresh load. */}
              <Show when={activeTab() === "results" && hasRun() && provenanceLine()}>
                <Box className="px-2 pt-2 min-w-0" data-testid="run-provenance-line">
                  <Text size="xs" c="dimmed" truncate className="truncate" title={provenanceLine() ?? undefined}>{provenanceLine()}</Text>
                </Box>
              </Show>
              <Show when={activeTab() === "results" && hasRun() && actions.isResultsStale()}>
                <Box
                  className="mx-2 mt-2 flex flex-col gap-1 rounded-fin border border-fin-border bg-fin-surface px-2 py-1"
                  data-testid="stale-results-badge"
                  role="note"
                  aria-live="polite"
                  aria-atomic="true"
                >
                  <Text size="xs" c="warning">
                    Settings changed — results from previous run are stale. Re-run to refresh.
                  </Text>
                  <Show when={staleChanges()}>
                    <Text size="xs" c="dimmed" data-testid="stale-results-changes">
                      Changed: {staleChanges()}
                    </Text>
                  </Show>
                  <Box>
                    <Button
                      size="xs"
                      variant="light"
                      color="warning"
                      onClick={actions.handleRunBacktest}
                      disabled={isRunning()}
                      data-testid="stale-results-rerun"
                    >
                      {isRunning() ? "Running…" : "Re-run"}
                    </Button>
                  </Box>
                </Box>
              </Show>
              <BacktestLeftPanel
                activeTab={activeTab()}
                setActiveTab={setActiveTab}
                isRunning={isRunning()}
                progress={progress()}
                results={results()}
                totals={totals()}
                selectedChartSymbol={selectedChartSymbol()}
                sortedResults={actions.sortedResults()}
                resultsSortColumn={actions.resultsSort.column()}
                resultsSortDirection={actions.resultsSort.direction()}
                onRowClick={actions.handleViewChartAndTrades}
                onSort={actions.resultsSort.handleSort}
                onHistoryLoad={(savedAt) => setLoadedHistorySavedAt(savedAt ?? null)}
              />
            </StageBody>
          </Show>

          <Show when={stage() === "trades"}>
            <StageBody id="trades" label="Trades" class="overflow-hidden"
              onEscape={returnFocusFromStage}>
              <Show
                when={tradesSymbol()}
                fallback={
                  <EmptyPanel
                    focusOnMount
                    testId="trades-no-symbol"
                    action={
                      <Button
                        size="xs"
                        variant="subtle"
                        color="secondary"
                        onClick={focusSymbolPicker}
                        data-testid="trades-pick-symbol"
                      >
                        Pick a symbol
                      </Button>
                    }
                  >
                    Select a symbol to see its trades.
                  </EmptyPanel>
                }
              >
                <Show
                  when={tradesVisible()}
                  fallback={
                    <Box className="flex flex-col items-start gap-2 p-4" data-testid="trades-closed-state">
                      <Text size="xs" c="dimmed">
                        Trades closed for {tradesSymbol()}.
                      </Text>
                      <Button
                        size="xs"
                        variant="subtle"
                        data-testid="reopen-trades"
                        onClick={() => actions.clearClosedTrades()}
                      >
                        Reopen trades
                      </Button>
                    </Box>
                  }
                >
                <LazyBoundary label="trade history">
                  <TradeHistoryTable
                    symbol={tradesSymbol()!}
                    trades={selectedTrades()}
                    onPickSymbol={focusSymbolPicker}
                    sortColumn={actions.tradeSort.column()}
                    sortDirection={actions.tradeSort.direction()}
                    onSort={actions.tradeSort.handleSort}
                    onRowClick={(tradeNumber) => {
                      // Stay on the ledger: the zoom state is kept for the Chart
                      // stage (which reveals the row on mount and offers Back to
                      // trades) instead of forcing a switch that unmounts this.
                      const symbol = tradesSymbol();
                      if (symbol) setZoomedTrade({ symbol, tradeNumber });
                      void actions.handleZoomToTrade(tradeNumber);
                    }}
                    onClose={() => {
                      actions.closeTrades(tradesSymbol());
                      setTradeHistory(null, null);
                    }}
                    filters={tradeFilters()}
                    onFiltersChange={setTradeFilters}
                    includeCosts={includeCosts()}
                  />
                </LazyBoundary>
                </Show>
              </Show>
            </StageBody>
          </Show>

          <Show when={stage() === "edge"}>
            <StageBody id="edge" label="Edge" class="overflow-auto"
              onEscape={returnFocusFromStage}>
              <LazyBoundary label="edge panel">
                <BacktestEdgePanel
                  symbol={tradesSymbol() ?? undefined}
                  trades={selectedTrades()}
                  filters={tradeFilters()}
                  stats={edgeStats()}
                  statsScope={edgeStatsScope()}
                  pooledTrades={actions.runPooledTrades()}
                />
              </LazyBoundary>
            </StageBody>
          </Show>

          <Show when={stage() === "robustness"}>
            <StageBody id="robustness" label="Robustness" class="overflow-hidden"
              onEscape={returnFocusFromStage}>
              <TabStrip
                label="Robustness view"
                testId="robustness-tabs"
                items={ROBUSTNESS_ITEMS}
                active={layout.robustnessTab()}
                onSelect={(id) => layout.setRobustnessTab(id as BacktestRobustnessTab)}
                itemTestId={(id) => `panel-toggle-${id}`}
                idPrefix="robustness-tab"
                panelPrefix="robustness-panel"
                size="sub"
              />
              <Box className="min-h-0 flex-1 overflow-auto">
                <Show when={layout.robustnessTab() === "walkforward"}>
                  <div data-testid="panel-body-walkforward" class="min-h-full p-2">
                    <ChartErrorBoundary resetKey={`walkforward:${stage()}:${layout.robustnessTab()}`}>
                      <LazyBoundary
                        label="walk-forward panel"
                        fallback={
                          <Center className="h-full" data-testid="walkforward-loading">
                            <Loader />
                          </Center>
                        }
                      >
                        <WalkForwardPanel
                          strategies={strategies()}
                          initialSymbols={selectedSymbols()}
                          selectedStrategy={selectedStrategy()}
                          selectedVariation={selectedVariation()}
                          params={params()}
                          days={days()}
                          includeCosts={includeCosts()}
                        />
                      </LazyBoundary>
                    </ChartErrorBoundary>
                  </div>
                </Show>
                <Show when={layout.robustnessTab() === "montecarlo"}>
                  {/* Definite height: the panel's histogram uses flex: 1,
                      which cannot resolve against min-h-full. */}
                  <div data-testid="panel-body-montecarlo" class="h-full min-h-0">
                    <LazyBoundary label="Monte Carlo section">
                      <BacktestMonteCarloSection
                        trades={actions.runPooledTrades()}
                        includeCosts={includeCosts()}
                        historyLoaded={actions.historyLoaded()}
                      />
                    </LazyBoundary>
                  </div>
                </Show>
              </Box>
            </StageBody>
          </Show>
        </Box>

        {/* CONSOLE - three bands: Run card, Config, Run index. No tables. */}
        <BacktestRightRail width={layout.railWidth()} onWidthChange={layout.setRailWidth}>
          <RunCard
            strategyLabel={strategyLabel()}
            symbols={selectedSymbols()}
            days={days()}
            includeCosts={includeCosts()}
            status={runStatus().text}
            tone={runStatus().tone}
            isRunning={isRunning()}
            canRun={selectedSymbols().length > 0}
            onRun={actions.handleRunBacktest}
            onRunAndSave={actions.handleRunAndSave}
            onClear={resetBacktestState}
          />

          <section
            aria-label="Configuration"
            data-testid="config-band"
            tabIndex={-1}
            class="flex min-h-0 flex-1 flex-col border-b border-fin-border bg-fin-surface outline-none"
          >
            <div class="flex h-6 shrink-0 items-center gap-2 border-b border-fin-border px-2">
              <Text size="xs" fw={600} c="dimmed" class="uppercase tracking-[0.08em]">
                Config
              </Text>
              <Show when={layout.railWidth() >= 440}>
                <Text size="xs" c="dimmed" class="ml-auto min-w-0 truncate">
                  Universe · Window · Parameters · Costs
                </Text>
              </Show>
            </div>
            <div class="relative min-h-0 flex-1">
              <BacktestConfig
                strategies={strategies()}
                variations={variations()}
                selectedStrategy={selectedStrategy()}
                selectedVariation={selectedVariation()}
                params={params()}
                selectedSymbols={selectedSymbols()}
                days={days()}
                includeCosts={includeCosts()}
                isRunning={isRunning()}
                onStrategyChange={setSelectedStrategy}
                onVariationChange={setSelectedVariation}
                onParamChange={setParam}
                onDaysChange={setDays}
                onIncludeCostsChange={setIncludeCosts}
                onSymbolsChange={setSelectedSymbols}
                onReset={resetBacktestState}
                onRun={actions.handleRunBacktest}
                onRunAndSave={actions.handleRunAndSave}
                onApplyPatternStrategy={applyPatternStrategy}
                saveToHistory={actions.saveToHistory()}
                onSaveToHistoryChange={actions.setSaveToHistory}
                // The Run card owns the run/save/reset actions; Days/Costs stay
                // editable in the form.
                hideRunActions
              />
            </div>
          </section>

          <RunIndex
            open={layout.indexOpen()}
            onToggle={layout.toggleIndex}
            summary={runIndexSummary()}
            items={INDEX_ITEMS}
            rowSummary={indexRowSummary}
            activeId={activeIndexId()}
            onSelect={selectIndexRow}
            showSummary={layout.railWidth() >= 440}
          />
        </BacktestRightRail>
      </Box>
    </Box>
  );
}
