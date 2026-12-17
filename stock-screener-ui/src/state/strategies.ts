import { createFieldSubscriber } from "./createSubscriber";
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

type StrategiesField = keyof StrategiesState | "currentView";

const { subscribe, subscribeToFields, notify: notifyFields } =
  createFieldSubscriber<StrategiesField>();
const ALL_FIELDS: readonly StrategiesField[] = [
  ...(Object.keys(initialState) as (keyof StrategiesState)[]),
  "currentView",
];

/** Global notify without field info notifies every field listener. */
export function notify(fields: readonly StrategiesField[] = ALL_FIELDS) {
  notifyFields(fields);
}

export { subscribe, subscribeToFields };

export function triggerRerender() {
  notify(ALL_FIELDS);
}

export function getStrategiesState(): StrategiesState {
  return state;
}

export function getCurrentView(): StrategiesView {
  return currentViewValue;
}

function commit(partial: Partial<StrategiesState>): void {
  state = { ...state, ...partial };
  notify(Object.keys(partial) as StrategiesField[]);
}

/** Loading transition for a fresh request: one notify clears the old error too. */
function beginRequest(): void {
  commit({ isLoading: true, error: null });
}

export function setCurrentView(view: StrategiesView) {
  currentViewValue = view;
  notify(["currentView"]);
}

export function setLoading(loading: boolean) {
  commit({ isLoading: loading });
}

export function setError(error: string | null) {
  commit({ error });
}

export async function loadStrategies(includeTemplates = false): Promise<void> {
  beginRequest();
  try {
    const result = await api.listStrategies(includeTemplates);
    commit({ strategies: result.strategies, isLoading: false });
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to load strategies",
      isLoading: false,
    });
  }
}

export async function loadTemplates(): Promise<void> {
  beginRequest();
  try {
    const result = await api.listTemplates();
    commit({ templates: result.templates, isLoading: false });
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to load templates",
      isLoading: false,
    });
  }
}

export async function loadInitialData(): Promise<void> {
  beginRequest();

  try {
    const [templatesResult, strategiesResult] = await Promise.all([
      api.listTemplates(),
      api.listStrategies(true),
    ]);

    const strategies = strategiesResult.strategies;

    commit({
      templates: templatesResult.templates,
      strategies,
      isLoading: false,
    });
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to load strategies",
      isLoading: false,
    });
  }
}

export async function createStrategy(data: StrategyCreate): Promise<StrategyConfig | null> {
  beginRequest();
  try {
    const result = await api.createStrategy(data);
    await loadStrategies(true);
    commit({
      showCreateModal: false,
      parentTemplate: null,
    });
    return result.strategy;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to create strategy",
      isLoading: false,
    });
    return null;
  }
}

export async function updateStrategy(
  strategyId: number,
  data: StrategyUpdate,
): Promise<StrategyConfig | null> {
  beginRequest();
  try {
    const result = await api.updateStrategy(strategyId, data);
    await loadStrategies(true);
    commit({
      showEditModal: false,
      editingStrategy: null,
    });
    return result.strategy;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to update strategy",
      isLoading: false,
    });
    return null;
  }
}

export async function deleteStrategyAction(strategyId: number): Promise<boolean> {
  beginRequest();
  try {
    await api.deleteStrategy(strategyId);
    await loadStrategies(true);
    commit({ selectedStrategy: null });
    return true;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to delete strategy",
      isLoading: false,
    });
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
  beginRequest();
  try {
    // Backend dashboard analytics owns the per-strategy aggregation; never
    // page thousands of trades to re-aggregate them client-side.
    const data = await fetchDashboardAnalytics({ preset: "ALL" });
    if (!data) {
      // No trades-aggregation fallback: a failed analytics fetch is empty.
      commit({
        allPerformance: [],
        error: "Failed to load performance",
        isLoading: false,
      });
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

    commit({
      allPerformance,
      isLoading: false,
    });
  } catch (error) {
    commit({
      allPerformance: [],
      error: error instanceof Error ? error.message : "Failed to load performance",
      isLoading: false,
    });
  }
}

export async function loadBots(): Promise<void> {
  beginRequest();
  try {
    const result = await api.listBots();
    commit({ bots: result.bots, isLoading: false });
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to load bots",
      isLoading: false,
    });
  }
}

export function clearError(): void {
  setError(null);
}

export function selectStrategy(strategy: StrategyConfig | null): void {
  commit({ selectedStrategy: strategy, performance: null });
}

let initialized = false;
export function initStrategiesState(): void {
  if (initialized) return;
  initialized = true;
  loadInitialData();
}

export function openCreateModal(template: StrategyConfig | null = null): void {
  commit({
    showCreateModal: true,
    parentTemplate: template,
    showEditModal: false,
    editingStrategy: null,
  });
}

export function closeCreateModal(): void {
  commit({ showCreateModal: false, parentTemplate: null });
}

export function openEditModal(strategy: StrategyConfig): void {
  commit({
    showEditModal: true,
    editingStrategy: strategy,
    showCreateModal: false,
    parentTemplate: null,
  });
}

export function closeEditModal(): void {
  commit({ showEditModal: false, editingStrategy: null });
}
