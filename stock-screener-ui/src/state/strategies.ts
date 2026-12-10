import { createSubscriber } from "./createSubscriber";
import type {
  StrategyConfig,
  StrategiesState,
  StrategiesView,
  StrategyCreate,
  StrategyUpdate,
  StrategyPerformance,
} from "../types/strategies";
import * as api from "../api/strategies";
import { fetchDashboardAnalytics } from "../api/paperTrading";

const initialState: StrategiesState = {
  strategies: [],
  templates: [],
  selectedStrategy: null,
  selectedVariations: [],
  performance: null,
  allPerformance: [],
  bots: [],
  isLoading: false,
  error: null,
  showCreateModal: false,
  showEditModal: false,
  editingStrategy: null,
  parentTemplate: null,
};

let state: StrategiesState = { ...initialState };
export { state };

let currentViewValue: StrategiesView = "tree";

const { subscribe, notify } = createSubscriber();
export { subscribe, notify };

export function triggerRerender() {
  notify();
}

export function getStrategiesState(): StrategiesState {
  return state;
}

export function getCurrentView(): StrategiesView {
  return currentViewValue;
}

export function setCurrentView(view: StrategiesView) {
  currentViewValue = view;
  notify();
}

export function setLoading(loading: boolean) {
  state = { ...state, isLoading: loading };
  notify();
}

export function setError(error: string | null) {
  state = { ...state, error };
  notify();
}

export async function loadStrategies(includeTemplates = false): Promise<void> {
  setLoading(true);
  setError(null);
  try {
    const result = await api.listStrategies(includeTemplates);
    state = { ...state, strategies: result.strategies, isLoading: false };
    notify();
  } catch (error) {
    state = {
      ...state,
      error: error instanceof Error ? error.message : "Failed to load strategies",
      isLoading: false,
    };
    notify();
  }
}

export async function loadTemplates(): Promise<void> {
  setLoading(true);
  setError(null);
  try {
    const result = await api.listTemplates();
    state = { ...state, templates: result.templates, isLoading: false };
    notify();
  } catch (error) {
    state = {
      ...state,
      error: error instanceof Error ? error.message : "Failed to load templates",
      isLoading: false,
    };
    notify();
  }
}

export async function loadInitialData(): Promise<void> {
  setLoading(true);
  setError(null);

  try {
    const [templatesResult, strategiesResult] = await Promise.all([
      api.listTemplates(),
      api.listStrategies(true),
    ]);

    let strategies = strategiesResult.strategies;

    state = {
      ...state,
      templates: templatesResult.templates,
      strategies: strategies,
      isLoading: false,
    };
    notify();
  } catch (error) {
    state = {
      ...state,
      error: error instanceof Error ? error.message : "Failed to load strategies",
      isLoading: false,
    };
    notify();
  }
}

export async function createStrategy(data: StrategyCreate): Promise<StrategyConfig | null> {
  setLoading(true);
  setError(null);
  try {
    const result = await api.createStrategy(data);
    await loadStrategies(true);
    state = {
      ...state,
      showCreateModal: false,
      parentTemplate: null,
    };
    notify();
    return result.strategy;
  } catch (error) {
    state = {
      ...state,
      error: error instanceof Error ? error.message : "Failed to create strategy",
      isLoading: false,
    };
    notify();
    return null;
  }
}

export async function updateStrategy(
  strategyId: number,
  data: StrategyUpdate,
): Promise<StrategyConfig | null> {
  setLoading(true);
  setError(null);
  try {
    const result = await api.updateStrategy(strategyId, data);
    await loadStrategies(true);
    state = {
      ...state,
      showEditModal: false,
      editingStrategy: null,
    };
    notify();
    return result.strategy;
  } catch (error) {
    state = {
      ...state,
      error: error instanceof Error ? error.message : "Failed to update strategy",
      isLoading: false,
    };
    notify();
    return null;
  }
}

export async function deleteStrategyAction(strategyId: number): Promise<boolean> {
  setLoading(true);
  setError(null);
  try {
    await api.deleteStrategy(strategyId);
    await loadStrategies(true);
    state = { ...state, selectedStrategy: null };
    notify();
    return true;
  } catch (error) {
    state = {
      ...state,
      error: error instanceof Error ? error.message : "Failed to delete strategy",
      isLoading: false,
    };
    notify();
    return false;
  }
}

export async function syncVariations(templateId: number): Promise<void> {
  try {
    await api.syncVariations(templateId);
    await loadStrategies();
    await loadTemplates();
  } catch (error) {
    console.error("Failed to sync variations:", error);
  }
}

export async function loadAllPerformance(): Promise<void> {
  setLoading(true);
  setError(null);
  try {
    // Backend dashboard analytics owns the per-strategy aggregation; never
    // page thousands of trades to re-aggregate them client-side.
    const data = await fetchDashboardAnalytics({ preset: "ALL" });
    if (!data) {
      // No trades-aggregation fallback: a failed analytics fetch is empty.
      state = {
        ...state,
        allPerformance: [],
        error: "Failed to load performance",
        isLoading: false,
      };
      notify();
      return;
    }

    const allPerformance: StrategyPerformance[] = (data.strategy_rankings ?? []).map((r) => {
      const totalTrades = r.total_trades ?? 0;
      const netPnl = r.total_net_pnl ?? 0;
      // Rankings carry exact backend winner/loser counts; use them verbatim.
      // Legacy fallback (counts absent): winners is recoverable because the
      // backend win_rate is winners/total_trades, so round(win_rate% × total)
      // restores it (up to the percent's own rounding). Losers is not
      // recoverable from a legacy payload: total − winners = losers +
      // breakeven, and the breakeven count is unknowable, so losers stays
      // undefined (unknown) for consumers to render as such.
      const winners =
        r.winners ?? Math.round(((r.win_rate ?? 0) / 100) * totalTrades);
      return {
        strategy_id: r.strategy_id ?? 0,
        strategy_name: r.strategy_name ?? "Unknown",
        total_trades: totalTrades,
        winners,
        losers: r.losers,
        win_rate: r.win_rate ?? 0,
        total_pnl: netPnl,
        net_pnl: netPnl,
      };
    });

    state = {
      ...state,
      allPerformance,
      isLoading: false,
    };
    notify();
  } catch (error) {
    state = {
      ...state,
      allPerformance: [],
      error: error instanceof Error ? error.message : "Failed to load performance",
      isLoading: false,
    };
    notify();
  }
}

export async function loadBots(): Promise<void> {
  setLoading(true);
  setError(null);
  try {
    const result = await api.listBots();
    state = { ...state, bots: result.bots, isLoading: false };
    notify();
  } catch (error) {
    state = {
      ...state,
      error: error instanceof Error ? error.message : "Failed to load bots",
      isLoading: false,
    };
    notify();
  }
}

export function clearError(): void {
  setError(null);
}

export function selectStrategy(strategy: StrategyConfig | null): void {
  state = { ...state, selectedStrategy: strategy, performance: null };
  notify();
}

let initialized = false;
export function initStrategiesState(): void {
  if (initialized) return;
  initialized = true;
  loadInitialData();
}

export function openCreateModal(template: StrategyConfig | null = null): void {
  state = {
    ...state,
    showCreateModal: true,
    parentTemplate: template,
    showEditModal: false,
    editingStrategy: null,
  };
  notify();
}

export function closeCreateModal(): void {
  state = { ...state, showCreateModal: false, parentTemplate: null };
  notify();
}

export function openEditModal(strategy: StrategyConfig): void {
  state = {
    ...state,
    showEditModal: true,
    editingStrategy: strategy,
    showCreateModal: false,
    parentTemplate: null,
  };
  notify();
}

export function closeEditModal(): void {
  state = { ...state, showEditModal: false, editingStrategy: null };
  notify();
}
