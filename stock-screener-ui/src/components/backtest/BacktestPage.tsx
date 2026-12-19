import { Alert, Text, Box, Button, Center, Loader } from "@/ui";
import * as palette from "@/ui/palette";
import { IconAlertCircle } from "@/components/common/Icons";
import { createMemo, createSignal, createEffect, Show, For, lazy, Suspense, onCleanup } from "solid-js";
import { useTablePrefs } from "../common/useTablePrefs";
import { useStoreSnapshot } from "../paper-trading/storeSnapshot";
import { useBacktestQueryParams } from "./useBacktestQueryParams";
import { BacktestConfig, TradeHistoryTable } from ".";
import { BacktestLeftPanel, BacktestRunProgress } from "./BacktestPanels";
import { BacktestToolbar } from "./BacktestToolbar";
import { BacktestRightRail } from "./BacktestRightRail";
import { CollapsiblePanel } from "./CollapsiblePanel";
import { ChartErrorBoundary } from "./ChartErrorBoundary";
import { BacktestEdgePanel } from "./BacktestEdgePanel";

// L2/L3 (bundle audit): non-default panels lazy-load on first use, following
// OptionsAnalyticsPage.tsx:57-84 (panel() helper) + ReportWorkspace.tsx:23-25.
// BacktestTradeCharts renders only in per-trade mode; WalkForwardPanel only
// when its default-closed panel opens; BacktestEquityCurve only after a run
// with pooled trades — none belong in the route chunk parse for the default view.
const BacktestTradeCharts = lazy(() =>
  import("./BacktestTradeCharts").then((m) => ({ default: m.BacktestTradeCharts })),
);
const WalkForwardPanel = lazy(() =>
  import("./WalkForwardPanel").then((m) => ({ default: m.WalkForwardPanel })),
);
const BacktestEquityCurve = lazy(() =>
  import("./BacktestEquityCurve").then((m) => ({ default: m.BacktestEquityCurve })),
);
import { DEFAULT_TRADE_FILTERS, type TradeFilters } from "./tradeFilters";
import { useBacktestLayout } from "./useBacktestLayout";
import { zoomToTrade } from "./BacktestChart";
import { BacktestChartTabs } from "./BacktestChartTabs";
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
} from "../../state/backtest";
import { paramsToPatternStrategy, patternComboExpression } from "../../config/patternStrategy";
import { timeframeLabel } from "../../config/backtestTimeframes";
import {
  runBacktest,
  fetchStrategies,
  fetchVariations,
  fetchChartData,
  fetchProgress,
  getLastBacktestRunCapture,
} from "../../api/backtest";
import type { BacktestStats, PooledRawTrade } from "../../types/backtest";
import { chartTradesToTrades } from "../../api/chartBuilder";
import { getHolidayState, subscribeToHolidays, loadHolidays } from "../../state/holidays";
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
 */
export function describeBacktestError(message: string): { text: string; retryable: boolean } {
  if (/failed to fetch|network\s*error|load failed|network request failed|fetch failed/i.test(message)) {
    return {
      text: "Could not reach the backtest API. Check your connection and try again.",
      retryable: true,
    };
  }
  return { text: message, retryable: false };
}

function sortResults(results: any[] | null, column: string, direction: "asc" | "desc") {
  if (!results) return [];
  return [...results].sort((a, b) => {
    let aVal: number | string;
    let bVal: number | string;
    switch (column) {
      case "symbol": aVal = a.symbol; bVal = b.symbol; break;
      case "net_pnl": aVal = a.net_pnl; bVal = b.net_pnl; break;
      case "trades": aVal = a.trades; bVal = b.trades; break;
      case "win_rate": aVal = a.win_rate; bVal = b.win_rate; break;
      case "pf": aVal = a.pf; bVal = b.pf; break;
      default: return 0;
    }
    if (typeof aVal === "string" && typeof bVal === "string") {
      return direction === "asc" ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
    }
    return direction === "asc"
      ? (aVal as number) - (bVal as number)
      : (bVal as number) - (aVal as number);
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
  state: () => ReturnType<typeof getBacktestState>,
  onResultsSelection?: () => void,
) {
  createEffect(() => {
    fetchStrategies();
    fetchVariations();
    loadHolidays(2026);
  });

  createEffect(() => {
    const s = state();
    if (s.results && s.results.length > 0 && !s.selectedChartSymbol) {
      const firstSymbol = s.results[0].symbol;
      // F2: freshly arrived results reopen the trades view for the new symbol.
      onResultsSelection?.();
      setSelectedChartSymbol(firstSymbol);
      const chartData = s.chartData.get(firstSymbol);
      setTradeHistory(chartData?.trades?.length ? chartTradesToTrades(chartData.trades) : [], firstSymbol);
    }
  });
}

function useBacktestActions(state: () => ReturnType<typeof getBacktestState>, chartMode: () => "all" | "trades") {
  const [saveToHistory, setSaveToHistory] = createSignal(true);
  const [selectedTf, setSelectedTf] = createSignal<string>("");
  const [selectedTradeId, setSelectedTradeId] = createSignal<number | null>(null);
  let tfRequestSeq = 0;
  const resultsSort = useSortHandlers();
  const tradeSort = useTradeSortHandlers();

  const sortedResults = createMemo(() =>
    sortResults(state().results, resultsSort.column(), resultsSort.direction()),
  );

  // setResults (F12-owned state) stores only results/totals, so the top-level
  // response `stats` would be dropped; keep this run's copy page-local.
  const [runStats, setRunStats] = createSignal<BacktestStats | null>(null);
  // Pooled raw trades preserved by the normaliser (entry-marker deduped);
  // page-local like runStats so the equity curve never reads the chart store.
  // Cleared at run start, kept across config edits so it follows the U08
  // stale-results rule (previous run stays visible, badged stale).
  const [runPooledTrades, setRunPooledTrades] = createSignal<PooledRawTrade[]>([]);
  const runConfigKey = (s: ReturnType<typeof getBacktestState>) =>
    JSON.stringify([s.selectedStrategy, s.selectedVariation, s.selectedSymbols, s.params, s.days, s.includeCosts]);
  let activeRunKey = runConfigKey(state());
  createEffect(() => {
    const key = runConfigKey(state());
    if (key !== activeRunKey) {
      activeRunKey = key;
      setRunStats(null);
    }
  });

  // U08: signature of the config the displayed results were produced with.
  // When the current config diverges, the page marks them stale instead of
  // presenting them as current. F3: the signature advances ONLY on a
  // non-null response — a failed re-run leaves previous results displayed,
  // so the previous key must stay (badge remains) until a run succeeds.
  const [submittedConfigKey, setSubmittedConfigKey] = createSignal<string | null>(null);
  const [runAttempted, setRunAttempted] = createSignal(false);

  // R48: display parts of the submitted config, captured at run start and
  // advanced with the signature (never derived from current config).
  const [submittedSnapshot, setSubmittedSnapshot] = createSignal<{
    strategyId: string;
    variationId: string | null;
    symbols: string[];
    days: number;
    includeCosts: boolean;
    timeframe: string | null;
    runTime: string | null;
  } | null>(null);
  const snapshotOf = (
    s: ReturnType<typeof getBacktestState>,
    runTime: string | null,
  ) => ({
    strategyId: s.selectedStrategy,
    variationId: s.selectedVariation,
    symbols: [...s.selectedSymbols],
    days: s.days,
    includeCosts: s.includeCosts,
    timeframe: s.params.timeframe != null ? String(s.params.timeframe) : null,
    runTime,
  });
  const isResultsStale = createMemo(
    () => submittedConfigKey() != null && submittedConfigKey() !== runConfigKey(state()),
  );

  // F4a: results loaded without an in-page run (history load applies the
  // saved config to the store, then setResults) seed the signature from the
  // just-applied config, so later edits flag stale. Gated on !runAttempted
  // so an in-page run's own results are never seeded here (mid-flight edits
  // would otherwise seed the edited config). Exact capture-based seeding is
  // deferred: lastRunCapture.config lacks the variation and history details
  // lack include_costs, so neither reproduces this key shape faithfully.
  createEffect(() => {
    const s = state();
    if (s.results === null) {
      if (runAttempted()) setRunAttempted(false);
      if (submittedConfigKey() != null) setSubmittedConfigKey(null);
      if (submittedSnapshot() != null) setSubmittedSnapshot(null);
      return;
    }
    if (!s.results.length) return;
    if (!runAttempted() && submittedConfigKey() == null) {
      setSubmittedConfigKey(runConfigKey(s));
      setSubmittedSnapshot(snapshotOf(s, null));
    }
  });

  const runWithStats = async (save: boolean) => {
    const keyAtRun = runConfigKey(getBacktestState());
    const snapshotAtRun = snapshotOf(getBacktestState(), null);
    setRunAttempted(true);
    setRunStats(null);
    setRunPooledTrades([]);
    // A new run responds with native candles; drop any display-TF override so
    // the chart never shows an old intraday selector label over daily data.
    tfRequestSeq += 1;
    setSelectedTf("");
    setSelectedTradeId(null);
    const response = await runBacktest(save);
    if (response) {
      // Results for keyAtRun are now displayed (api setResults already ran):
      // advance the signature even if the user edited mid-flight — current
      // config then correctly reads stale against them.
      setSubmittedConfigKey(keyAtRun);
      setSubmittedSnapshot({ ...snapshotAtRun, runTime: getLastBacktestRunCapture()?.run_time ?? null });
      // Ignore stats/pooled trades that land after a mid-flight config edit.
      if (runConfigKey(getBacktestState()) === keyAtRun) {
        setRunStats(response.stats ?? null);
        setRunPooledTrades(response.pooled_trades ?? []);
      }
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

  const handleRunBacktest = () => runWithStats(false);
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

  const handleZoomToTrade = (tradeNumber: number) => {
    setSelectedTradeId(tradeNumber);
    if (chartMode() === "trades") {
      // Per-trade view: scroll the matching trade row into view (instant + exact,
      // so distant rows don't appear to "not scroll").
      const scroller = document.querySelector('[data-testid="trade-charts"]') as HTMLElement | null;
      const el = scroller?.querySelector(`[data-trade-number="${tradeNumber}"]`) as HTMLElement | null;
      if (scroller && el) {
        const delta = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        scroller.scrollTop += delta - 8;
      }
      highlightTradeRow(tradeNumber, scroller, false);
      return;
    }
    const symbol = currentChartSymbol();
    const chartData = symbol ? state().chartData.get(symbol) : undefined;
    zoomToTrade(symbol ?? "", tradeNumber, chartData);
    highlightTradeRow(tradeNumber, document.querySelector('[data-testid="trade-history-table"]'), false);
  };

  const handleTfChange = async (tf: string | null) => {
    const val = tf ?? "";
    const symbol = currentChartSymbol();
    if (!symbol) {
      setSelectedTf(val);
      return;
    }
    const prev = selectedTf();
    if (val === prev) return;
    const seq = ++tfRequestSeq;
    setSelectedTf(val);
    const tfNum = val ? parseInt(val, 10) : undefined;
    const result = await fetchChartData(
      symbol,
      tfNum != null && !Number.isNaN(tfNum) ? tfNum : undefined,
    );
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
    runPooledTrades, isResultsStale, submittedSnapshot, closedTradesSymbol, clearClosedTrades, closeTrades,
    handleRunBacktest, handleRunAndSave, handleViewChartAndTrades, handleZoomToTrade,
    selectedTf, handleTfChange, selectedTradeId,
  };
}

function EmptyPanel(props: { children?: string; testId?: string }) {
  return (
    <Box className="p-4" data-testid={props.testId}>
      <Text size="xs" c="dimmed">{props.children}</Text>
    </Box>
  );
}

export function BacktestPage() {
  const state = useStoreSnapshot(subscribe, getBacktestState);
  const holidaySnap = useStoreSnapshot(subscribeToHolidays, getHolidayState);
  const queryParams = useBacktestQueryParams();
  const [activeTab, setActiveTab] = createSignal<string>("results");
  const [tradeFilters, setTradeFilters] = createSignal<TradeFilters>(DEFAULT_TRADE_FILTERS);
  const [equityOpen, setEquityOpen] = createSignal(true);
  const layout = useBacktestLayout();
  // Per-trade mode needs the full chart viewport; the pooled equity chart is
  // only a summary, so tuck it away when entering that mode and restore it in
  // the all-trades view.
  createEffect(() => {
    setEquityOpen(layout.chartMode() !== "trades");
  });
  const actions = useBacktestActions(state, () => layout.chartMode());
  useBacktestEffects(state, actions.clearClosedTrades);
  const { panels, togglePanel, openPanel } = layout;
  const symbols = createMemo(() => state().results?.map((r: any) => r.symbol) ?? []);
  const hasResults = () => Boolean(state().results && state().results!.length > 0);
  const hasRun = () => state().results !== null;
  // Rows can exist with every symbol at zero trades (the API now returns them
  // so the table shows what was tested). That is still a no-trades run: keep
  // the rows in Results, but do not claim there is a chart to show.
  const hasTradeRows = () => (state().results ?? []).some((r: any) => (r.trades ?? 0) > 0);
  const backtestError = createMemo(() => {
    const message = state().error;
    return message ? describeBacktestError(message) : null;
  });

  // The run is one long request, so the page polls the backend's progress
  // state while it runs; without this the overlay stays at "0/N Starting…".
  createEffect(() => {
    if (!state().isRunning) return;
    let active = true;
    const poll = async () => {
      const progress = await fetchProgress();
      // Ignore the previous run's final state until this run flips `running`.
      if (!active || !progress || !progress.running || !getBacktestState().isRunning) return;
      setProgress({ current: progress.current, total: progress.total, message: progress.message });
    };
    void poll();
    const timer = setInterval(poll, 1000);
    onCleanup(() => {
      active = false;
      clearInterval(timer);
    });
  });

  // Single-symbol invariant (D12): the chart symbol is the one source. The
  // trades panel derives its symbol and rows from it instead of trusting the
  // store's separate tradeHistorySymbol pair — an async setChartData for a
  // non-selected symbol (chartActions) used to overwrite tradeHistorySymbol
  // and pair SBILIFE trades with the NETWEB chart. The store pair is only a
  // fallback before any chart selection exists (pre-results seeding).
  const chartSymbol = createMemo(
    () => state().selectedChartSymbol ?? symbols()[0] ?? null,
  );
  const tradesSymbol = createMemo(() => chartSymbol() ?? state().tradeHistorySymbol);
  const selectedTrades = createMemo(() => {
    const sym = tradesSymbol();
    if (sym) {
      const cd = state().chartData.get(sym);
      if (cd) return chartTradesToTrades(cd.trades ?? []);
      return state().tradeHistorySymbol === sym ? (state().tradeHistory ?? []) : [];
    }
    return state().tradeHistory ?? [];
  });
  const tradesVisible = () => tradesSymbol() != null && actions.closedTradesSymbol() !== tradesSymbol();
  const hasTrades = () => Boolean(tradesSymbol());

  // D11: opening results must not also open Trades. Trades stays collapsed with
  // its badge count; the user opens it explicitly. The rail scrolls when Config
  // and Results both exceed the viewport, so bring Results into view on completion.
  createEffect(() => {
    if (!hasResults()) return;
    openPanel("results");
    if (typeof requestAnimationFrame !== "function") return;
    requestAnimationFrame(() => {
      const rail = document.querySelector('[data-testid="backtest-rail-scroll"]') as HTMLElement | null;
      const panel = document.querySelector('[data-testid="panel-results"]') as HTMLElement | null;
      if (!rail || !panel || typeof rail.scrollTo !== "function") return;
      const railRect = rail.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const overflowBottom = panelRect.bottom - railRect.bottom;
      if (overflowBottom > 0) {
        const target = overflowBottom > 80
          ? rail.scrollTop + (panelRect.top - railRect.top) - 4
          : rail.scrollTop + overflowBottom + 4;
        rail.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
      }
    });
  });

  const strategyLabel = createMemo(() => {
    // D07: human name from the strategies list, never the raw id/slug.
    // F9: ids are guarded — a variation row without strategy_type must not
    // crash the toolbar memo.
    const nameFor = (id: string | null | undefined) => {
      if (!id) return undefined;
      return state().strategies.find((s: any) => s.id === id || s.id?.toLowerCase() === id.toLowerCase())?.name;
    };
    const v = state().variations.find((x: any) => x.id === state().selectedVariation);
    if (v) {
      const typeName = v.strategy_type
        ? (nameFor(v.strategy_type) ?? humanizeStrategyId(v.strategy_type))
        : "";
      return typeName ? `${v.name} (${typeName})` : v.name;
    }
    const base = nameFor(state().selectedStrategy) ?? humanizeStrategyId(state().selectedStrategy);
    if ((state().selectedStrategy || "").toLowerCase() === "pattern_trade") {
      const parsed = paramsToPatternStrategy(state().params);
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
      return state().strategies.find((s: any) => s.id === id || s.id?.toLowerCase() === id.toLowerCase())?.name;
    };
    const v = snap.variationId
      ? state().variations.find((x: any) => x.id === snap.variationId)
      : undefined;
    const strategy = v
      ? v.name
      : (nameFor(snap.strategyId) ?? humanizeStrategyId(snap.strategyId));
    const tf = snap.timeframe
      ? (/^\d+$/.test(snap.timeframe) ? `${snap.timeframe}m` : snap.timeframe)
      : null;
    const parts = [
      `Ran ${strategy}`,
      snap.symbols.join(", "),
      `${snap.days}d`,
      ...(tf ? [tf] : []),
      `Costs ${snap.includeCosts ? "on" : "off"}`,
      ...(snap.runTime ? [snap.runTime] : []),
    ];
    return parts.join(" · ");
  });

  const strategyType = createMemo(() => {
    const v = state().variations.find((x: any) => x.id === state().selectedVariation);
    return v?.strategy_type ?? state().selectedStrategy;
  });

  const activeChartData = createMemo(() => {
    const sym = chartSymbol();
    return sym ? state().chartData.get(sym) : undefined;
  });

  // Per-symbol stats describe the displayed trades; fall back to this run's
  // top-level response stats (page-local, cleared on run-config change).
  const edgeStats = createMemo(() => {
    const symbol = tradesSymbol();
    const perSymbol = symbol
      ? state().results?.find((r) => r.symbol === symbol)?.stats
      : undefined;
    return perSymbol ?? actions.runStats();
  });

  return (
    <Box
      className="relative h-full min-h-0 flex flex-col overflow-hidden"
      style={{ position: "relative", height: "100%", "min-height": 0, display: "flex", "flex-direction": "column", overflow: "hidden", margin: 0, padding: 0 }}
      data-testid="backtest-view"
      id="backtest-main"
    >
      <Show when={queryParams.issues().length > 0}>
        <Box className="flex-shrink-0 px-2 pt-2" data-testid="backtest-url-notice">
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

      <BacktestToolbar
        strategyLabel={strategyLabel()}
        symbolCount={state().selectedSymbols.length}
        days={state().days}
        isRunning={state().isRunning}
        canRun={state().selectedSymbols.length > 0}
        chartMode={layout.chartMode()}
        onChartModeChange={layout.setChartMode}
        onRun={actions.handleRunBacktest}
        onReset={layout.reset}
      />

      <Box className="relative flex-1 min-h-0 min-w-0 flex" style={{ position: "relative", flex: 1, "min-height": 0, "min-width": 0, display: "flex" }}>
        {/* Full-bleed chart — column so the post-run equity section sits below it */}
        <Box className="relative flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden" style={{ position: "relative", flex: 1, "min-width": 0, "min-height": 0, display: "flex", "flex-direction": "column", overflow: "hidden" }}>
          <Box className="relative flex-1 min-h-0 min-w-0">
          <Show
            when={hasTradeRows()}
            fallback={
              <Show
                when={hasRun()}
                fallback={
              <Box
                className="flex min-h-full w-full items-center justify-center overflow-auto p-5"
                style={{
                  "background-color": palette.BG,
                  background: `radial-gradient(circle at 50% 20%, ${palette.SURFACE_ALT} 0%, ${palette.BG} 62%)`,
                }}
                data-testid="backtest-empty-state"
              >
                {/* D09: suppressed while running — the centred progress
                    overlay is the single progress surface. D10: steps derive
                    from actual state (strategy/symbols already set). */}
                <Show when={!state().isRunning}>
                <Box
                  className="grid w-full max-w-3xl grid-cols-1 overflow-hidden rounded-fin border border-fin-border bg-fin-surface lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]"
                  data-testid="backtest-empty-card"
                >
                  <Box className="flex min-w-0 flex-col gap-4 p-5">
                    <Box className="flex min-w-0 flex-col gap-1">
                      <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "1px", "text-transform": "uppercase" }}>
                        Backtest workspace
                      </Text>
                      <Text size="md" fw={700}>
                        Ready to backtest
                      </Text>
                      <Text size="xs" c="dimmed">
                        Set your strategy, universe and window in Config, then run once to explore the chart, trade ledger and edge profile.
                      </Text>
                    </Box>
                    <ol
                      className="m-0 flex list-none flex-col gap-2 p-0"
                      data-testid="backtest-empty-steps"
                    >
                      <For
                        each={[
                          { label: "Choose a strategy", hint: "Pick a template or strategy defaults", done: Boolean(state().selectedStrategy) },
                          { label: "Pick symbols", hint: "Search NSE symbols and add a small basket", done: state().selectedSymbols.length > 0 },
                          { label: "Run the backtest", hint: "Results, chart and trade ledger open here", done: false },
                        ]}
                      >
                        {(step, index) => (
                          <li
                            className="flex items-start gap-2 rounded-fin px-2 py-2"
                            data-done={step.done ? "true" : "false"}
                            style={{ "background-color": step.done ? palette.SURFACE_ALT : palette.BG }}
                          >
                            <span
                              className="mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-fin text-ui-micro font-bold"
                              style={{
                                "background-color": step.done ? palette.POSITIVE : palette.SURFACE_ALT,
                                color: step.done ? palette.BG : palette.TEXT_MUTED,
                              }}
                            >
                              {step.done ? "✓" : index() + 1}
                            </span>
                            <Box className="flex min-w-0 flex-col gap-0.5">
                              <Text size="xs" span c={step.done ? "dimmed" : undefined} fw={600}>
                                {step.label}
                                {step.done ? " — done" : ""}
                              </Text>
                              <Text size="xs" span c="dimmed">
                                {step.hint}
                              </Text>
                            </Box>
                          </li>
                        )}
                      </For>
                    </ol>
                    <Box className="mt-auto flex items-center gap-2">
                      <button
                        type="button"
                        onClick={actions.handleRunBacktest}
                        disabled={state().selectedSymbols.length === 0}
                        data-testid="empty-run-btn"
                        className="inline-flex h-8 items-center justify-center gap-2 rounded-fin px-3 text-ui-xs font-bold transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
                        style={{ "background-color": palette.PRIMARY, color: palette.BG }}
                      >
                        Run backtest
                      </button>
                      <Text size="xs" c="dimmed" span>
                        or press Ctrl/⌘ + Enter
                      </Text>
                    </Box>
                  </Box>
                  <Box
                    className="flex min-w-0 flex-col gap-3 border-t border-fin-border p-5 lg:border-l lg:border-t-0"
                    style={{ "background-color": palette.NT_BG }}
                  >
                    <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "0.8px", "text-transform": "uppercase" }}>
                      Current setup
                    </Text>
                    <Box className="flex min-w-0 flex-col gap-2" data-testid="backtest-empty-setup">
                      <Box className="flex items-baseline justify-between gap-3">
                        <Text size="xs" c="dimmed">Strategy</Text>
                        <Text size="xs" fw={600} className="truncate text-right" title={strategyLabel()}>{strategyLabel() || "Not selected"}</Text>
                      </Box>
                      <Box className="flex items-baseline justify-between gap-3">
                        <Text size="xs" c="dimmed">Symbols</Text>
                        <Text size="xs" fw={600} className="truncate text-right" title={state().selectedSymbols.join(", ")}>
                          {state().selectedSymbols.length > 0
                            ? `${state().selectedSymbols.length} selected`
                            : "None"}
                        </Text>
                      </Box>
                      <Show when={state().selectedSymbols.length > 0}>
                        <div className="flex flex-wrap justify-end gap-1">
                          <For each={state().selectedSymbols.slice(0, 6)}>
                            {(sym) => (
                              <span
                                className="rounded-fin px-1.5 py-0.5 text-ui-micro font-mono"
                                style={{ "background-color": palette.SURFACE_ALT, color: palette.TEXT }}
                              >
                                {sym}
                              </span>
                            )}
                          </For>
                          <Show when={state().selectedSymbols.length > 6}>
                            <span className="text-ui-micro" style={{ color: palette.TEXT_MUTED }}>
                              +{state().selectedSymbols.length - 6} more
                            </span>
                          </Show>
                        </div>
                      </Show>
                      <Box className="flex items-baseline justify-between gap-3">
                        <Text size="xs" c="dimmed">Lookback</Text>
                        <Text size="xs" fw={600}>{state().days} days</Text>
                      </Box>
                      <Box className="flex items-baseline justify-between gap-3">
                        <Text size="xs" c="dimmed">Trading costs</Text>
                        <Text size="xs" fw={600}>{state().includeCosts ? "Included" : "Excluded"}</Text>
                      </Box>
                    </Box>
                    <div className="mt-auto border-t border-fin-border pt-3">
                      <Text size="xs" c="dimmed">
                        Tip: keep a run open in Results while tuning parameters — changes are marked stale until you re-run.
                      </Text>
                    </div>
                  </Box>
                </Box>
                </Show>
              </Box>
                }
              >
                <Box
                  className="flex min-h-full w-full items-center justify-center overflow-auto p-5"
                  style={{
                    "background-color": palette.BG,
                    background: `radial-gradient(circle at 50% 20%, ${palette.SURFACE_ALT} 0%, ${palette.BG} 62%)`,
                  }}
                  data-testid="backtest-no-trades"
                >
                  <Box className="flex w-full max-w-xl flex-col gap-3 rounded-fin border border-fin-border bg-fin-surface p-5">
                    <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "1px", "text-transform": "uppercase" }}>
                      Backtest complete
                    </Text>
                    <Text size="md" fw={700}>
                      No trades matched this run
                    </Text>
                    <Text size="xs" c="dimmed">
                      {state().totals?.stocks_tested ?? state().selectedSymbols.length} symbol
                      {(state().totals?.stocks_tested ?? state().selectedSymbols.length) === 1 ? "" : "s"} tested · 0 trades
                    </Text>
                    <Show when={provenanceLine()}>
                      <Text size="xs" c="dimmed" data-testid="backtest-no-trades-provenance">
                        {provenanceLine()}
                      </Text>
                    </Show>
                    <Text size="xs" c="dimmed">
                      Adjust the strategy, symbols, or lookback window and run again.
                    </Text>
                  </Box>
                </Box>
              </Show>
            }
          >
            <ChartErrorBoundary resetKey={`${layout.chartMode()}:${state().selectedChartSymbol}`}>
              <Show
                when={layout.chartMode() === "trades"}
                fallback={
                  <BacktestChartTabs
                    symbols={symbols()}
                    strategyId={strategyType()}
                    selectedSymbol={chartSymbol()}
                    onSymbolSelect={actions.handleViewChartAndTrades}
                    zoomValue={state().chartOptions.date_range}
                    onZoomChange={(value) => setChartOptions({ date_range: value as any })}
                    chartDataMap={state().chartData}
                    chartLoading={state().chartLoading}
                    onTradeClick={actions.handleZoomToTrade}
                    holidays={holidaySnap().holidays}
                    selectedTf={actions.selectedTf()}
                    onTfChange={actions.handleTfChange}
                    patternTradeId={actions.selectedTradeId()}
                  />
                }
              >
                <Suspense
                  fallback={
                    <Center className="h-full" data-testid="trade-charts-loading">
                      <Loader />
                    </Center>
                  }
                >
                  <BacktestTradeCharts
                    chartData={activeChartData()}
                    params={state().params}
                    strategyType={strategyType()}
                    filters={tradeFilters()}
                    symbols={symbols()}
                    selectedSymbol={chartSymbol() ?? symbols()[0]}
                    onSymbolSelect={actions.handleViewChartAndTrades}
                    selectedTf={actions.selectedTf()}
                    onTfChange={actions.handleTfChange}
                  />
                </Suspense>
              </Show>
            </ChartErrorBoundary>
          </Show>
          </Box>

          <Show when={hasResults() && actions.runPooledTrades().length > 0}>
            <Box
              className="relative shrink-0 border-t border-fin-border p-2 overflow-hidden"
              data-testid="backtest-equity-section"
            >
              <Show
                when={equityOpen()}
                fallback={
                  <Box className="flex items-center justify-between gap-2 px-1 py-1">
                    <Text size="xs" c="dimmed">Equity curve hidden for per-trade focus.</Text>
                    <Button
                      size="xs"
                      variant="subtle"
                      color="secondary"
                      onClick={() => setEquityOpen(true)}
                      data-testid="backtest-equity-toggle"
                    >
                      Show equity curve
                    </Button>
                  </Box>
                }
              >
                <Box className="absolute right-2 top-1 z-2">
                  <Button
                    size="xs"
                    variant="subtle"
                    color="secondary"
                    onClick={() => setEquityOpen(false)}
                    data-testid="backtest-equity-toggle"
                    aria-label="Hide equity curve"
                  >
                    Hide
                  </Button>
                </Box>
                <Suspense
                  fallback={
                    <Box data-testid="backtest-equity-loading" className="flex items-center justify-center" style={{ height: "308px" }}>
                      <Loader />
                    </Box>
                  }
                >
                  <BacktestEquityCurve trades={actions.runPooledTrades()} includeCosts={state().includeCosts} />
                </Suspense>
              </Show>
            </Box>
          </Show>

          <Show when={state().isRunning}>
            <Box
              data-testid="progress-overlay"
              style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%, -50%)", "z-index": 5 }}
            >
              <BacktestRunProgress progress={{ current: state().progress.current, total: state().progress.total, message: state().progress.message }} />
            </Box>
          </Show>

          <Show when={backtestError()}>
            {(info) => (
              <Box style={{ position: "absolute", top: "8px", left: "50%", transform: "translateX(-50%)", "z-index": 6, "max-width": "560px" }}>
                <Alert
                  icon={<IconAlertCircle size={16} />}
                  title="Error"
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
                        onClick={() => {
                          setError(null);
                          void actions.handleRunBacktest();
                        }}
                      >
                        Retry
                      </Button>
                    ) : undefined
                  }
                >
                  {info().text}
                </Alert>
              </Box>
            )}
          </Show>
        </Box>

        {/* Right rail — collapsible panels */}
        <BacktestRightRail width={layout.railWidth()} onWidthChange={layout.setRailWidth}>
          <CollapsiblePanel
            id="config"
            title="Config"
            subtitle="Strategy, symbols & risk"
            open={panels().config}
            bodyHeight="clamp(320px, 36vh, 460px)"
            onToggle={() => togglePanel("config")}
          >
            <BacktestConfig
              strategies={state().strategies}
              variations={state().variations}
              selectedStrategy={state().selectedStrategy}
              selectedVariation={state().selectedVariation}
              params={state().params}
              selectedSymbols={state().selectedSymbols}
              days={state().days}
              includeCosts={state().includeCosts}
              isRunning={state().isRunning}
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
            />
          </CollapsiblePanel>

          <CollapsiblePanel
            id="results"
            title="Results"
            subtitle="Run summary & saved runs"
            open={panels().results}
            bodyHeight="clamp(340px, 36vh, 480px)"
            onToggle={() => togglePanel("results")}
            badge={
              hasRun() ? (
                <span data-testid="results-badge">
                  {state().results!.length}
                  <Show when={actions.isResultsStale()}>
                    <span
                      data-testid="stale-results-header-dot"
                      role="img"
                      aria-label="Results stale"
                      title="Settings changed — results are stale"
                      style={{ color: palette.WARNING, "margin-left": "4px" }}
                    >
                      ●
                    </span>
                  </Show>
                </span>
              ) : undefined
            }
          >
            {/* Results/History tabs stay available before any run so saved history is reachable on a fresh load. */}
            <Show when={activeTab() === "results" && hasRun() && provenanceLine()}>
              <Box className="px-2 pt-2 min-w-0" data-testid="run-provenance-line">
                <Text size="xs" c="dimmed" truncate className="truncate" title={provenanceLine() ?? undefined}>{provenanceLine()}</Text>
              </Box>
            </Show>
            <Show when={activeTab() === "results" && hasRun() && actions.isResultsStale()}>
              <Box
                className="mx-2 mt-2 rounded-fin border border-fin-border bg-fin-surface px-2 py-1"
                data-testid="stale-results-badge"
                role="note"
              >
                <Text size="xs" c="warning">
                  Settings changed — results from previous run are stale. Re-run to refresh.
                </Text>
              </Box>
            </Show>
            <BacktestLeftPanel
              activeTab={activeTab()}
              setActiveTab={setActiveTab}
              isRunning={state().isRunning}
              progress={state().progress}
              results={state().results}
              totals={state().totals}
              selectedChartSymbol={state().selectedChartSymbol}
              sortedResults={actions.sortedResults()}
              resultsSortColumn={actions.resultsSort.column()}
              resultsSortDirection={actions.resultsSort.direction()}
              onRowClick={actions.handleViewChartAndTrades}
              onSort={actions.resultsSort.handleSort}
            />
          </CollapsiblePanel>

          <CollapsiblePanel
            id="trades"
            title={tradesSymbol() ? `Trades — ${tradesSymbol()}` : "Trades"}
            subtitle="Fill-by-fill trade ledger"
            open={panels().trades}
            bodyHeight="clamp(320px, 36vh, 480px)"
            onToggle={() => togglePanel("trades")}
            badge={hasTrades() ? selectedTrades().length : undefined}
          >
            <Show
              when={tradesVisible() && selectedTrades().length > 0}
              fallback={
                <EmptyPanel>
                  {actions.closedTradesSymbol() === tradesSymbol() && selectedTrades().length > 0
                    ? "Trades closed — pick the symbol tab to reopen."
                    : tradesSymbol()
                      ? `No trades for ${tradesSymbol()}.`
                      : "Select a symbol to see its trades."}
                </EmptyPanel>
              }
            >
              <TradeHistoryTable
                symbol={tradesSymbol()!}
                trades={selectedTrades()}
                sortColumn={actions.tradeSort.column()}
                sortDirection={actions.tradeSort.direction()}
                onSort={actions.tradeSort.handleSort}
                onRowClick={actions.handleZoomToTrade}
                onClose={() => {
                  actions.closeTrades(tradesSymbol());
                  setTradeHistory(null, null);
                }}
                filters={tradeFilters()}
                onFiltersChange={setTradeFilters}
              />
            </Show>
          </CollapsiblePanel>

          <CollapsiblePanel
            id="edge"
            title={tradesSymbol() ? `Edge AI — ${tradesSymbol()}` : "Edge AI"}
            subtitle="What worked & what didn't"
            open={panels().edge}
            bodyMaxHeight="clamp(300px, 52vh, 580px)"
            onToggle={() => togglePanel("edge")}
            badge={hasTrades() ? selectedTrades().length : undefined}
          >
            <BacktestEdgePanel
              symbol={tradesSymbol() ?? undefined}
              trades={selectedTrades()}
              filters={tradeFilters()}
              stats={edgeStats()}
              pooledTrades={actions.runPooledTrades()}
            />
          </CollapsiblePanel>

          <CollapsiblePanel
            id="walkforward"
            title="Walk-forward"
            subtitle="Rolling out-of-sample test"
            open={panels().walkforward}
            bodyMaxHeight="clamp(320px, 58vh, 640px)"
            onToggle={() => togglePanel("walkforward")}
          >
            <ChartErrorBoundary resetKey={`walkforward:${panels().walkforward}`}>
              <Suspense
                fallback={
                  <Center className="h-full" data-testid="walkforward-loading">
                    <Loader />
                  </Center>
                }
              >
                <WalkForwardPanel strategies={state().strategies} initialSymbols={state().selectedSymbols} />
              </Suspense>
            </ChartErrorBoundary>
          </CollapsiblePanel>
        </BacktestRightRail>
      </Box>
    </Box>
  );
}
