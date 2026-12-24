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
import { createFieldSubscriber } from "./createSubscriber";
import { isMarketOpenNow } from "./holidays";
import { onSessionReset } from "./session";
import { PollTimer } from "../utils/timer";
import type { TradeSourceFilter } from "../types/paperTrading";

type PaperTradingField = keyof PaperTradingState;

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

const { subscribe: _subscribe, subscribeToFields: _subscribeToFields, notify } =
  createFieldSubscriber<PaperTradingField>();
export const subscribe = _subscribe;
export const subscribeToFields = _subscribeToFields;

const ALL_FIELDS = Object.keys(initialPaperTradingState) as PaperTradingField[];
let batchDepth = 0;
const pendingFields = new Set<PaperTradingField>();

function patch(next: Partial<PaperTradingState>): void {
  // Drop fields the setter re-wrote with the value they already hold: the
  // paper-trading tree subscribes here during live ticks, and a poll's
  // repeated `setLoading(false)` / `setChartLoading(false)` must not wake
  // every subscriber (nor replace the state object consumers compare).
  const fields: PaperTradingField[] = [];
  for (const field of Object.keys(next) as PaperTradingField[]) {
    if (!Object.is(state[field], next[field])) fields.push(field);
  }
  if (fields.length === 0) return;
  state = { ...state, ...next };
  if (batchDepth > 0) {
    for (const field of fields) pendingFields.add(field);
    return;
  }
  notify(fields);
}

/** Defer notifications during a multi-setter async refresh; state stays immediate. */
export function beginPaperTradingBatch(): void {
  batchDepth++;
}

export function endPaperTradingBatch(): void {
  if (batchDepth === 0) return;
  batchDepth--;
  if (batchDepth === 0 && pendingFields.size > 0) {
    const fields = [...pendingFields];
    pendingFields.clear();
    notify(fields);
  }
}

let refreshTimer: PollTimer | null = null;

export function getPaperTradingState(): Readonly<PaperTradingState> {
  return state;
}

export function setPaperTradingView(view: PaperTradingView) {
  patch({ currentView: view });
}

export function setPositions(positions: PaperPosition[]) {
  patch({ positions });
}

export function setPortfolio(portfolio: PortfolioStatus | null) {
  patch({ portfolio });
}

export function setTrades(trades: PaperTrade[]) {
  patch({ trades });
}

export function setDailySummary(summary: DailySummary | null) {
  patch({ dailySummary: summary });
}

export function setSymbolPerformance(performance: SymbolPerformance[]) {
  patch({ symbolPerformance: performance });
}

export function setFilterDate(date: string | null) {
  patch({ filterDate: date });
}

export function setFilterFromDate(date: string | null) {
  patch({ filterFromDate: date });
}

export function setFilterToDate(date: string | null) {
  patch({ filterToDate: date });
}

export function setFilterSymbol(symbol: string | null) {
  patch({ filterSymbol: symbol });
}

export function setFilterStrategy(strategyId: number | null) {
  patch({ filterStrategy: strategyId });
}

export function setSelectedSymbol(symbol: string | null) {
  patch({ selectedSymbol: symbol, selectedTradeId: null });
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
  patch({
    selectedTradeId: tradeId,
    selectedStrategyId: strategyId ?? null,
    showAllTrades: false,
    showOrbLines: showOrb,
    showPivotLines: showPivot,
    show52wLines: show52w,
  });
}

export function setShowAllTrades(show: boolean) {
  patch({ showAllTrades: show });
}

export function setShowOrbLines(show: boolean) {
  patch({ showOrbLines: show });
}

export function setShowPivotLines(show: boolean) {
  patch({ showPivotLines: show });
}

export function setShow52wLines(show: boolean) {
  patch({ show52wLines: show });
}

export function setShowEmaLines(show: boolean) {
  patch({ showEmaLines: show });
}

export function setSelectedStrategyTab(strategy: string | null) {
  patch({ selectedStrategyTab: strategy });
}

export function setChartData(data: PaperChartData | null) {
  patch({ chartData: data, chartLoading: false });
}

export function setChartLoading(loading: boolean) {
  patch({ chartLoading: loading });
}

export function setChartTimeframe(timeframe: string) {
  patch({ chartTimeframe: timeframe });
}

export function setChartFromDate(fromDate: string | null) {
  patch({ chartFromDate: fromDate });
}

export function setChartDataLive(data: PaperChartData | null) {
  patch({ chartDataLive: data });
}

export function setChartTimeframeLive(timeframe: string) {
  patch({ chartTimeframeLive: timeframe });
}

export function setChartFromDateLive(fromDate: string | null) {
  patch({ chartFromDateLive: fromDate });
}

export function setChartDataHistory(data: PaperChartData | null) {
  patch({ chartDataHistory: data });
}

export function setChartTimeframeHistory(timeframe: string) {
  patch({ chartTimeframeHistory: timeframe });
}

export function setChartFromDateHistory(fromDate: string | null) {
  patch({ chartFromDateHistory: fromDate });
}

export function setLoading(isLoading: boolean) {
  patch({ isLoading });
}

export function setError(error: string | null) {
  patch({ error, isLoading: false });
}

export function setAutoRefresh(enabled: boolean) {
  if (!enabled && refreshTimer) {
    refreshTimer.stop();
    refreshTimer = null;
  }
  patch({ autoRefreshEnabled: enabled });
}

export function setBotStatus(
  botRunning: boolean,
  botPid: number | null,
  botLogFile: string | null,
) {
  patch({ botRunning, botPid, botLogFile });
}

export function setBotSnapshot(snapshot: PaperTradingState["botSnapshot"]) {
  patch({ botSnapshot: snapshot });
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
  patch({ analyticsData: data, analyticsLoading: false });
}

export function setAnalyticsLoading(loading: boolean) {
  patch({ analyticsLoading: loading });
}

export function setActivityEvents(events: ActivityEvent[]) {
  patch({ activityEvents: events, activityLoading: false });
}

export function setActivityLoading(loading: boolean) {
  patch({ activityLoading: loading });
}

export function setAggregatedData(data: AggregatedDashboardData | null) {
  patch({ aggregatedData: data, aggregatedLoading: false });
}

export function setAggregatedLoading(loading: boolean) {
  patch({ aggregatedLoading: loading });
}

export function setDashboardAnalyticsData(data: PaperDashboardAnalyticsData | null) {
  patch({ dashboardAnalyticsData: data, dashboardAnalyticsLoading: false });
}

export function setDashboardAnalyticsLoading(loading: boolean) {
  patch({ dashboardAnalyticsLoading: loading });
}

export function resetPaperTradingState() {
  state = { ...initialPaperTradingState };
  stopAutoRefresh();
  if (batchDepth > 0) {
    pendingFields.clear();
    for (const field of ALL_FIELDS) pendingFields.add(field);
    return;
  }
  pendingFields.clear();
  notify(ALL_FIELDS);
}

onSessionReset(resetPaperTradingState);

export function triggerPaperTradingRerender() {
  notify(ALL_FIELDS);
}

export function setStrategyConfig(config: StrategyConfig | null) {
  patch({
    strategyConfig: config,
    configLoading: false,
    configError: null,
    configDirty: false,
  });
}

export function setConfigLoading(loading: boolean) {
  patch({ configLoading: loading });
}

export function setConfigError(error: string | null) {
  patch({ configError: error, configLoading: false });
}

export function setConfigDirty(dirty: boolean) {
  patch({ configDirty: dirty });
}

export function updateConfigValue(key: keyof StrategyConfig, value: any) {
  if (state.strategyConfig) {
    patch({
      strategyConfig: { ...state.strategyConfig, [key]: value },
      configDirty: true,
    });
  }
}

export function setAvailableBots(bots: BotInfo[]) {
  patch({ availableBots: bots });
}

export function setFilterBot(botId: string | null) {
  patch({ filterBot: botId });
}

export function setFilterSource(source: TradeSourceFilter) {
  patch({ filterSource: source });
}

export async function deleteTradeAction(tradeId: string): Promise<boolean> {
  try {
    await deleteTrade(tradeId);
    patch({ trades: state.trades.filter((t) => t.trade_id !== tradeId) });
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
    patch({
      trades: state.trades.map((t) =>
        t.trade_id === tradeId
          ? { ...t, notes: updated.notes ?? notes, reason: updated.reason ?? reason }
          : t,
      ),
    });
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
    patch({
      positions: state.positions.map((p) =>
        p.order_id === positionId
          ? { ...p, notes: updated.notes ?? notes ?? p.notes, entry_reason: updated.entry_reason ?? reason ?? p.entry_reason }
          : p,
      ),
    });
    return true;
  } catch (error) {
    setError(error instanceof Error ? error.message : "Failed to update position");
    return false;
  }
}
