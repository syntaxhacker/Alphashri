import type {
  AppView,
  Strategy,
  StrategyVariation,
  BacktestResult,
  BacktestTotals,
  SymbolChartData,
  BacktestProgress,
  ChartOptions,
  Trade,
} from "../types/backtest";
import { createSubscriber } from "./createSubscriber";
import { getStrategyDefaults, strategyParamKeys } from "../config/backtestDefaults";
import { patternStrategyToParams } from "../config/patternStrategy";
import type { SavedPatternStrategy } from "../types/patternStrategy";
import { createChartActions } from "./backtest/chartActions";
import { resolveVariation, shortVariationId } from "../utils/backtestVariationId";

export { getStrategyDefaults, strategyParamKeys };

// Standing default: maximum available Upstox history up to 6 years (2190 days).
// The single source for state, URL stripping, history fallback and the config
// empty-input fallback.
export const DEFAULT_DAYS = 2190;
export const MAX_BACKTEST_DAYS = 2190;

export interface BacktestState {
  currentView: AppView;

  strategies: Strategy[];
  strategiesLoading: boolean;

  variations: StrategyVariation[];
  selectedVariation: string | null;

  selectedStrategy: string;
  selectedSymbols: string[];
  params: Record<string, number | string | boolean>;
  days: number;
  includeCosts: boolean;

  results: BacktestResult[] | null;
  totals: BacktestTotals | null;
  isRunning: boolean;
  progress: BacktestProgress;

  showCharts: boolean;
  selectedChartSymbol: string | null;
  chartData: Map<string, SymbolChartData>;
  chartLoading: boolean;
  chartOptions: ChartOptions;

  /**
   * Per-symbol trade rows, the source of truth for the trades panel. The flat
   * tradeHistory/tradeHistorySymbol pair below is its projection onto the
   * chart symbol, kept for existing consumers.
   */
  tradeHistoryBySymbol: Map<string, Trade[]>;
  tradeHistory: Trade[] | null;
  tradeHistorySymbol: string | null;

  error: string | null;
  /** Retry-After of a 429 that produced `error`; null for every other failure. */
  errorRetryAfterMs: number | null;
}

const initialBacktestState: BacktestState = {
  currentView: "screener",

  strategies: [],
  strategiesLoading: false,

  variations: [],
  selectedVariation: null,

  selectedStrategy: "orb",
  selectedSymbols: ["NETWEB", "SBILIFE"],
  // Backend orb get_params defaults (generated, see config/backtestDefaults).
  params: { ...getStrategyDefaults("orb") },
  days: DEFAULT_DAYS,
  includeCosts: true,

  results: null,
  totals: null,
  isRunning: false,
  progress: {
    current: 0,
    total: 0,
    message: "",
    running: false,
  },

  showCharts: true,
  selectedChartSymbol: null,
  chartData: new Map(),
  chartLoading: false,
  chartOptions: {
    show_orb_zones: true,
    show_entry_markers: true,
    show_exit_markers: true,
    show_sl_tp_lines: true,
    date_range: "all",
  },

  tradeHistoryBySymbol: new Map(),
  tradeHistory: null,
  tradeHistorySymbol: null,

  error: null,
  errorRetryAfterMs: null,
};

let state: BacktestState = { ...initialBacktestState };

const { subscribe: _subscribe, notify } = createSubscriber();
export const subscribe = _subscribe;

export function getState(): BacktestState {
  return state;
}

function patchState(partial: Record<string, any>) {
  state = { ...state, ...partial };
  notify();
}

const chart = createChartActions(() => state, patchState);

export const {
  setShowCharts,
  setSelectedChartSymbol,
  setChartDataBatch,
  setChartData,
  setChartLoading,
  setChartOptions,
  setTradeHistory,
} = chart;

export function setCurrentView(view: AppView) {
  state = { ...state, currentView: view };
  notify();
}

export function setStrategies(strategies: Strategy[]) {
  state = { ...state, strategies, strategiesLoading: false };
  notify();
}

export function setStrategiesLoading(loading: boolean) {
  state = { ...state, strategiesLoading: loading };
  notify();
}

export function setVariations(variations: StrategyVariation[]) {
  state = { ...state, variations };
  notify();
}

export function setSelectedVariationId(variationId: string | null) {
  const variation = resolveVariation(state.variations, variationId);
  state = {
    ...state,
    selectedVariation: variation ? shortVariationId(variation) : variationId,
  };
  notify();
}

/** Variation `params_json` arrives as a dict from the API or a JSON string from legacy rows. */
export function parseVariationParamsJson(raw: unknown): Record<string, any> {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

/** `locked` is a UI contract on the variation, not a backtest run param. */
export function isLockedVariation(
  variation: Pick<StrategyVariation, "params_json"> | undefined | null,
  params?: Record<string, any>,
): boolean {
  if (parseVariationParamsJson(variation?.params_json).locked === true) return true;
  return (
    params?.risk_reward === "1:2" &&
    params?.min_day_return_pct != null &&
    params?.locked === true
  );
}

export function setSelectedVariation(variationId: string | null) {
  const variation = resolveVariation(state.variations, variationId);
  if (variation) {
    const strategyType = variation.strategy_type.toLowerCase();
    // Backend get_params keys for this strategy (generated table). DB
    // variation rows carry the bot-config names sl_pct/tp_pct, which map
    // onto whichever SL/TP key the backend strategy declares (sl_pct or
    // stop_loss_pct; tp_pct or take_profit_pct).
    const keysToKeep = strategyParamKeys[strategyType] || [];
    const aliasFor: Record<string, string> = {
      sl_pct: "stop_loss_pct",
      stop_loss_pct: "sl_pct",
      tp_pct: "take_profit_pct",
      take_profit_pct: "tp_pct",
    };

    const cleanParams: Record<string, any> = {};
    for (const key of keysToKeep) {
      const value = variation[key] !== undefined ? variation[key] : variation[aliasFor[key] ?? ""];
      if (value !== undefined) cleanParams[key] = value;
    }

    // Seeded variation params (e.g. C04) win over default/DB column values;
    // `locked` is dropped before the dict is sent to the backtest API.
    const seededRunParams: Record<string, any> = {};
    for (const [key, value] of Object.entries(parseVariationParamsJson(variation.params_json))) {
      if (key !== "locked" && value !== undefined) seededRunParams[key] = value;
    }

    const strategyDefaults = getStrategyDefaults(strategyType);

    state = {
      ...state,
      selectedVariation: shortVariationId(variation),
      selectedStrategy: strategyType,
      params: { ...strategyDefaults, ...cleanParams, ...seededRunParams },
    };
  } else {
    state = { ...state, selectedVariation: variationId };
  }
  notify();
}

export function setSelectedStrategy(strategyId: string) {
  const strategyDefaults = getStrategyDefaults(strategyId);
  state = {
    ...state,
    selectedStrategy: strategyId,
    selectedVariation: null,
    params: strategyDefaults,
  };
  notify();
}

/**
 * Load a saved/edited pattern combo into the running backtest in one notify.
 * `setSelectedStrategy` resets params to defaults, so applying the combo uses
 * this single patch instead of chaining reset + param writes across renders.
 */
export function applyPatternStrategy(strategy: SavedPatternStrategy) {
  state = {
    ...state,
    selectedStrategy: "pattern_trade",
    selectedVariation: null,
    params: patternStrategyToParams(strategy),
  };
  notify();
}

export function setSelectedSymbols(symbols: string[]) {
  state = { ...state, selectedSymbols: symbols };
  notify();
}

export function addSymbol(symbol: string) {
  if (!state.selectedSymbols.includes(symbol)) {
    state = { ...state, selectedSymbols: [...state.selectedSymbols, symbol] };
    notify();
  }
}

export function removeSymbol(symbol: string) {
  state = {
    ...state,
    selectedSymbols: state.selectedSymbols.filter((s) => s !== symbol),
  };
  notify();
}

export function setParam(key: string, value: number | string | boolean) {
  state = {
    ...state,
    params: { ...state.params, [key]: value },
    selectedVariation: null,
  };
  notify();
}

export function setParams(params: Record<string, number | string | boolean>) {
  state = {
    ...state,
    params: { ...params },
    selectedVariation: null,
  };
  notify();
}

export function setParamsKeepVariation(params: Record<string, number | string | boolean>) {
  state = {
    ...state,
    params: { ...state.params, ...params },
  };
  notify();
}

export function setDays(days: number) {
  state = { ...state, days };
  notify();
}

export function setIncludeCosts(include: boolean) {
  state = { ...state, includeCosts: include };
  notify();
}

export function setResults(results: BacktestResult[], totals: BacktestTotals) {
  state = {
    ...state,
    results,
    totals,
    isRunning: false,
    progress: { current: 0, total: 0, message: "", running: false },
    chartData: new Map(),
    selectedChartSymbol: null,
    tradeHistoryBySymbol: new Map(),
    tradeHistory: null,
    tradeHistorySymbol: null,
  };
  notify();
}

export function setRunning(isRunning: boolean) {
  state = {
    ...state,
    isRunning,
    progress: { ...state.progress, running: isRunning },
  };
  notify();
}

export function setProgress(progress: Partial<BacktestProgress>) {
  const current = state.progress;
  const next = { ...current, ...progress };
  // The progress poll runs every second while the backend only advances per
  // symbol, so most frames repeat the previous one. A no-op write still fans
  // out to every subscriber and re-runs the page's whole reactive graph
  // (progress panel, run card, live region); content equality at the store
  // boundary keeps duplicate frames silent.
  if (
    next.current === current.current &&
    next.total === current.total &&
    next.message === current.message &&
    next.running === current.running
  ) {
    return;
  }
  state = { ...state, progress: next };
  notify();
}

export function setError(error: string | null, errorRetryAfterMs: number | null = null) {
  state = { ...state, error, errorRetryAfterMs, isRunning: false };
  notify();
}

export function resetBacktestState() {
  unpinBacktestUrlConfig();
  state = { ...initialBacktestState, currentView: state.currentView };
  notify();
}

type BacktestConfigFields = Pick<
  BacktestState,
  "selectedStrategy" | "selectedVariation" | "selectedSymbols" | "days" | "includeCosts" | "params"
>;

export function backtestConfigSignature(s: BacktestConfigFields = state): string {
  const params = Object.fromEntries(Object.entries(s.params).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify([
    s.selectedStrategy,
    s.selectedVariation,
    s.selectedSymbols,
    s.days,
    s.includeCosts,
    params,
  ]);
}

export const DEFAULT_BACKTEST_CONFIG_SIGNATURE = backtestConfigSignature(initialBacktestState);

// A config hydrated from an explicit URL is pinned across in-tab navigation
// back to /backtest; any edit afterwards unpins it so the sidebar home resets
// session-shaped state instead of resurrecting it into ?p=.
let pinnedUrlConfig = false;
let pinnedConfigSignature: string | null = null;

export function pinBacktestUrlConfig(signature: string) {
  pinnedUrlConfig = true;
  pinnedConfigSignature = signature;
}

export function unpinBacktestUrlConfig() {
  pinnedUrlConfig = false;
  pinnedConfigSignature = null;
}

export function unpinBacktestUrlConfigIfEdited(signature: string) {
  if (pinnedUrlConfig && signature !== pinnedConfigSignature) unpinBacktestUrlConfig();
}

export function isBacktestUrlConfigPinned() {
  return pinnedUrlConfig;
}

export function resetBacktestForHomeNav() {
  if (pinnedUrlConfig) return;
  unpinBacktestUrlConfig();
  state = {
    ...state,
    selectedStrategy: initialBacktestState.selectedStrategy,
    selectedVariation: initialBacktestState.selectedVariation,
    selectedSymbols: [...initialBacktestState.selectedSymbols],
    params: { ...initialBacktestState.params },
    days: initialBacktestState.days,
    includeCosts: initialBacktestState.includeCosts,
  };
  notify();
}

export function getBacktestState(): Readonly<BacktestState> {
  return state;
}

export function triggerRerender() {
  notify();
}
