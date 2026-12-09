import type {
  PaperTradingState,
  PaperTradingView,
  PaperPosition,
  PaperTrade,
  PortfolioStatus,
  DailySummary,
  SymbolPerformance,
  PaperChartData,
  StrategyConfig,
  BotInfo,
  AnalyticsData,
  ActivityEvent,
  AggregatedDashboardData,
  PaperDashboardAnalyticsData,
} from "../types/paperTrading";

import { deleteTrade, updateTradeNotes, updatePositionNotes } from "../api/paperTrading";
import { createSubscriber } from "./createSubscriber";
import { isMarketOpenNow } from "./holidays";
import { PollTimer } from "../utils/timer";
import type { TradeSourceFilter } from "../types/paperTrading";

export const initialPaperTradingState: PaperTradingState = {
  currentView: "live",

  positions: [],
  portfolio: null,

  trades: [],
  dailySummary: null,
  symbolPerformance: [],

  filterDate: null,
  filterFromDate: null,
  filterToDate: null,
  filterSymbol: null,
  filterStrategy: null,
  filterBot: null,
  filterSource: "all",

  selectedSymbol: null,
  selectedStrategyId: null,
  selectedStrategyTab: null,
  selectedTradeId: null,
  showAllTrades: false,
  showOrbLines: false,
  showPivotLines: false,
  show52wLines: false,
  showEmaLines: false,
  chartData: null,
  chartLoading: false,
  chartTimeframe: "5min",
  chartFromDate: null,
  chartDataLive: null,
  chartTimeframeLive: "5min",
  chartFromDateLive: null,
  chartDataHistory: null,
  chartTimeframeHistory: "15min",
  chartFromDateHistory: null,

  isLoading: false,
  error: null,

  autoRefreshEnabled: true,
  botRunning: false,
  botPid: null,
  botLogFile: null,
  botSnapshot: null,

  strategyConfig: null,
  configLoading: false,
  configError: null,
  configDirty: false,

  availableBots: [],

  analyticsData: null,
  analyticsLoading: false,

  activityEvents: [],
  activityLoading: false,

  aggregatedData: null,
  aggregatedLoading: false,
  dashboardAnalyticsData: null,
  dashboardAnalyticsLoading: false,
};

let state: PaperTradingState = { ...initialPaperTradingState };

const { subscribe: _subscribe, notify } = createSubscriber();
export const subscribe = _subscribe;

let refreshTimer: PollTimer | null = null;

export function getPaperTradingState(): Readonly<PaperTradingState> {
  return state;
}

export function setPaperTradingView(view: PaperTradingView) {
  state = { ...state, currentView: view };
  notify();
}

export function setPositions(positions: PaperPosition[]) {
  state = { ...state, positions };
  notify();
}

export function setPortfolio(portfolio: PortfolioStatus | null) {
  state = { ...state, portfolio };
  notify();
}

export function setTrades(trades: PaperTrade[]) {
  state = { ...state, trades };
  notify();
}

export function setDailySummary(summary: DailySummary | null) {
  state = { ...state, dailySummary: summary };
  notify();
}

export function setSymbolPerformance(performance: SymbolPerformance[]) {
  state = { ...state, symbolPerformance: performance };
  notify();
}

export function setFilterDate(date: string | null) {
  state = { ...state, filterDate: date };
  notify();
}

export function setFilterFromDate(date: string | null) {
  state = { ...state, filterFromDate: date };
  notify();
}

export function setFilterToDate(date: string | null) {
  state = { ...state, filterToDate: date };
  notify();
}

export function setFilterSymbol(symbol: string | null) {
  state = { ...state, filterSymbol: symbol };
  notify();
}

export function setFilterStrategy(strategyId: number | null) {
  state = { ...state, filterStrategy: strategyId };
  notify();
}

export function setSelectedSymbol(symbol: string | null) {
  state = { ...state, selectedSymbol: symbol, selectedTradeId: null };
  notify();
}

export function setSelectedTradeId(
  tradeId: string | null,
  strategyType?: string | null,
  strategyId?: number | null,
) {
  let showOrb = false;
  let showPivot = false;
  let show52w = false;
  if (strategyType) {
    if (strategyType === "ORB") showOrb = true;
    if (strategyType === "SR_BREAKOUT") showPivot = true;
    if (strategyType.startsWith("52W")) show52w = true;
  }
  state = {
    ...state,
    selectedTradeId: tradeId,
    selectedStrategyId: strategyId ?? null,
    showAllTrades: false,
    showOrbLines: showOrb,
    showPivotLines: showPivot,
    show52wLines: show52w,
  };
  notify();
}

export function setShowAllTrades(show: boolean) {
  state = { ...state, showAllTrades: show };
  notify();
}

export function setShowOrbLines(show: boolean) {
  state = { ...state, showOrbLines: show };
  notify();
}

export function setShowPivotLines(show: boolean) {
  state = { ...state, showPivotLines: show };
  notify();
}

export function setShow52wLines(show: boolean) {
  state = { ...state, show52wLines: show };
  notify();
}

export function setShowEmaLines(show: boolean) {
  state = { ...state, showEmaLines: show };
  notify();
}

export function setSelectedStrategyTab(strategy: string | null) {
  state = { ...state, selectedStrategyTab: strategy };
  notify();
}

export function setChartData(data: PaperChartData | null) {
  state = { ...state, chartData: data, chartLoading: false };
  notify();
}

export function setChartLoading(loading: boolean) {
  state = { ...state, chartLoading: loading };
  notify();
}

export function setChartTimeframe(timeframe: string) {
  state = { ...state, chartTimeframe: timeframe };
  notify();
}

export function setChartFromDate(fromDate: string | null) {
  state = { ...state, chartFromDate: fromDate };
  notify();
}

export function setChartDataLive(data: PaperChartData | null) {
  state = { ...state, chartDataLive: data };
  notify();
}

export function setChartTimeframeLive(timeframe: string) {
  state = { ...state, chartTimeframeLive: timeframe };
  notify();
}

export function setChartFromDateLive(fromDate: string | null) {
  state = { ...state, chartFromDateLive: fromDate };
  notify();
}

export function setChartDataHistory(data: PaperChartData | null) {
  state = { ...state, chartDataHistory: data };
  notify();
}

export function setChartTimeframeHistory(timeframe: string) {
  state = { ...state, chartTimeframeHistory: timeframe };
  notify();
}

export function setChartFromDateHistory(fromDate: string | null) {
  state = { ...state, chartFromDateHistory: fromDate };
  notify();
}

export function setLoading(isLoading: boolean) {
  state = { ...state, isLoading };
  notify();
}

export function setError(error: string | null) {
  state = { ...state, error, isLoading: false };
  notify();
}

export function setAutoRefresh(enabled: boolean) {
  state = { ...state, autoRefreshEnabled: enabled };
  if (!enabled && refreshTimer) {
    refreshTimer.stop();
    refreshTimer = null;
  }
  notify();
}

export function setBotStatus(
  botRunning: boolean,
  botPid: number | null,
  botLogFile: string | null,
) {
  state = { ...state, botRunning, botPid, botLogFile };
  notify();
}

export function setBotSnapshot(snapshot: PaperTradingState["botSnapshot"]) {
  state = { ...state, botSnapshot: snapshot };
  notify();
}

export function setupAutoRefresh(fetchFn: () => void, intervalMs: number = 20000) {
  // Recreate per setup so the captured fetchFn always matches the latest
  // call (callers re-setup when the target bot changes); stop() on the old
  // instance is the clear-first step the previous setInterval code did.
  // skipIfRunning stays off: overlapping fetches were the previous behaviour.
  refreshTimer?.stop();
  refreshTimer = new PollTimer(
    () => {
      if (!isMarketOpenNow()) return;
      if (state.autoRefreshEnabled && state.currentView === "live") {
        fetchFn();
      }
    },
    { skipIfRunning: false },
  );
  refreshTimer.start(intervalMs);
}

export function stopAutoRefresh() {
  if (refreshTimer) {
    refreshTimer.stop();
    refreshTimer = null;
  }
}

export function setAnalyticsData(data: AnalyticsData | null) {
  state = { ...state, analyticsData: data, analyticsLoading: false };
  notify();
}

export function setAnalyticsLoading(loading: boolean) {
  state = { ...state, analyticsLoading: loading };
  notify();
}

export function setActivityEvents(events: ActivityEvent[]) {
  state = { ...state, activityEvents: events, activityLoading: false };
  notify();
}

export function setActivityLoading(loading: boolean) {
  state = { ...state, activityLoading: loading };
  notify();
}

export function setAggregatedData(data: AggregatedDashboardData | null) {
  state = { ...state, aggregatedData: data, aggregatedLoading: false };
  notify();
}

export function setAggregatedLoading(loading: boolean) {
  state = { ...state, aggregatedLoading: loading };
  notify();
}

export function setDashboardAnalyticsData(data: PaperDashboardAnalyticsData | null) {
  state = { ...state, dashboardAnalyticsData: data, dashboardAnalyticsLoading: false };
  notify();
}

export function setDashboardAnalyticsLoading(loading: boolean) {
  state = { ...state, dashboardAnalyticsLoading: loading };
  notify();
}

export function resetPaperTradingState() {
  state = { ...initialPaperTradingState };
  stopAutoRefresh();
  notify();
}

export function triggerPaperTradingRerender() {
  notify();
}

export function setStrategyConfig(config: StrategyConfig | null) {
  state = {
    ...state,
    strategyConfig: config,
    configLoading: false,
    configError: null,
    configDirty: false,
  };
  notify();
}

export function setConfigLoading(loading: boolean) {
  state = { ...state, configLoading: loading };
  notify();
}

export function setConfigError(error: string | null) {
  state = { ...state, configError: error, configLoading: false };
  notify();
}

export function setConfigDirty(dirty: boolean) {
  state = { ...state, configDirty: dirty };
  notify();
}

export function updateConfigValue(key: keyof StrategyConfig, value: any) {
  if (state.strategyConfig) {
    state = {
      ...state,
      strategyConfig: { ...state.strategyConfig, [key]: value },
      configDirty: true,
    };
    notify();
  }
}

export function setAvailableBots(bots: BotInfo[]) {
  state = { ...state, availableBots: bots };
  notify();
}

export function setFilterBot(botId: string | null) {
  state = { ...state, filterBot: botId };
  notify();
}

export function setFilterSource(source: TradeSourceFilter) {
  state = { ...state, filterSource: source };
  notify();
}

export async function deleteTradeAction(tradeId: string): Promise<boolean> {
  try {
    await deleteTrade(tradeId);
    state = {
      ...state,
      trades: state.trades.filter((t) => t.trade_id !== tradeId),
    };
    notify();
    return true;
  } catch (error) {
    setError(error instanceof Error ? error.message : "Failed to delete trade");
    return false;
  }
}

export async function updateTradeNotesAction(
  tradeId: string,
  notes: string,
  reason: string,
): Promise<boolean> {
  try {
    const updated = await updateTradeNotes(tradeId, notes, reason);
    state = {
      ...state,
      trades: state.trades.map((t) =>
        t.trade_id === tradeId
          ? { ...t, notes: updated.notes ?? notes, reason: updated.reason ?? reason }
          : t,
      ),
    };
    notify();
    return true;
  } catch (error) {
    setError(error instanceof Error ? error.message : "Failed to update trade");
    return false;
  }
}

export async function updatePositionNotesAction(
  positionId: string,
  notes: string | null,
  reason: string | null,
): Promise<boolean> {
  try {
    const updated = await updatePositionNotes(positionId, notes, reason);
    state = {
      ...state,
      positions: state.positions.map((p) =>
        p.order_id === positionId
          ? { ...p, notes: updated.notes ?? notes ?? p.notes, entry_reason: updated.entry_reason ?? reason ?? p.entry_reason }
          : p,
      ),
    };
    notify();
    return true;
  } catch (error) {
    setError(error instanceof Error ? error.message : "Failed to update position");
    return false;
  }
}
