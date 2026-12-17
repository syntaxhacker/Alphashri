import { createFieldSubscriber } from "./createSubscriber";
import type {
  BotConfig,
  BotsState,
  BotsView,
  BotCreate,
  BotUpdate,
  BotLoadingKey,
} from "../types/bots";
import {
  listBots,
  createBot,
  updateBot,
  startBot,
  stopBot,
  stopAllBots,
  startAllBots,
  deleteBot,
  getBotStatus,
  getBotTrades,
  getBotTradeCount,
  listAvailableStrategies,
} from "../api/bots";
import { createLoadingState, setLoading as setLoadingState } from "../utils/loading";

const initialState: BotsState = {
  bots: [],
  selectedBot: null,
  botStatus: null,
  botTrades: [],
  availableStrategies: [],
  loading: createLoadingState<BotLoadingKey>([
    "list",
    "load",
    "status",
    "strategies",
    "create",
    "update",
    "delete",
    "start",
    "stop",
    "stop-all",
    "trades",
  ]),
  error: null,
  showCreateModal: false,
  showEditModal: false,
  editingBot: null,
};

let state: BotsState = { ...initialState };

let currentViewValue: BotsView = "list";

type BotsField = keyof BotsState | "currentView";

const { subscribe, subscribeToFields, notify: notifyFields } =
  createFieldSubscriber<BotsField>();
const ALL_FIELDS: readonly BotsField[] = [
  ...(Object.keys(initialState) as (keyof BotsState)[]),
  "currentView",
];
export { subscribe, subscribeToFields };

/** Global notify without field info notifies every field listener. */
export function notify(fields: readonly BotsField[] = ALL_FIELDS) {
  notifyFields(fields);
}

export function triggerRerender() {
  notify(ALL_FIELDS);
}

export function getBotsState(): BotsState {
  return state;
}

export function getCurrentView(): BotsView {
  return currentViewValue;
}

function commit(partial: Partial<BotsState>): void {
  state = { ...state, ...partial };
  notify(Object.keys(partial) as BotsField[]);
}

function setError(error: string | null) {
  commit({ error });
}

/** Loading transition for a fresh request: one notify clears the old error too. */
function beginRequest(key: BotLoadingKey): void {
  commit({
    loading: setLoadingState<BotLoadingKey>(state.loading, key, true),
    error: null,
  });
}

export function setCurrentView(view: BotsView) {
  currentViewValue = view;
  notify(["currentView"]);
}

export async function loadBots(): Promise<void> {
  beginRequest("list");
  try {
    const bots = await listBots();
    commit({
      bots,
      loading: setLoadingState<BotLoadingKey>(state.loading, "list", false),
    });
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to load bots",
      loading: setLoadingState<BotLoadingKey>(state.loading, "list", false),
    });
  }
}

export async function loadBotStatus(botId: string): Promise<void> {
  beginRequest("status");
  try {
    const status = await getBotStatus(botId);
    commit({
      botStatus: status,
      loading: setLoadingState<BotLoadingKey>(state.loading, "status", false),
    });
  } catch (error) {
    console.error("Failed to load bot status:", error);
    commit({ loading: setLoadingState<BotLoadingKey>(state.loading, "status", false) });
  }
}

export async function loadBotTrades(botId: string, strategyId?: string): Promise<void> {
  beginRequest("trades");
  try {
    const result = await getBotTrades(botId, strategyId, 50);
    commit({
      botTrades: result.trades,
      loading: setLoadingState<BotLoadingKey>(state.loading, "trades", false),
    });
  } catch (error) {
    console.error("Failed to load bot trades:", error);
    commit({
      botTrades: [],
      loading: setLoadingState<BotLoadingKey>(state.loading, "trades", false),
    });
  }
}

async function loadAvailableStrategies(): Promise<void> {
  beginRequest("strategies");
  try {
    const strategies = await listAvailableStrategies();
    commit({
      availableStrategies: strategies,
      loading: setLoadingState<BotLoadingKey>(state.loading, "strategies", false),
    });
  } catch (error) {
    console.error("Failed to load available strategies:", error);
    commit({ loading: setLoadingState<BotLoadingKey>(state.loading, "strategies", false) });
  }
}

export async function createBotAction(data: BotCreate): Promise<BotConfig | null> {
  beginRequest("create");
  try {
    const bot = await createBot(data);
    await loadBots();
    commit({
      showCreateModal: false,
      loading: setLoadingState<BotLoadingKey>(state.loading, "create", false),
    });
    return bot;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to create bot",
      loading: setLoadingState<BotLoadingKey>(state.loading, "create", false),
    });
    return null;
  }
}

export async function updateBotAction(botId: string, data: BotUpdate): Promise<BotConfig | null> {
  beginRequest("update");
  try {
    const bot = await updateBot(botId, data);
    await loadBots();
    commit({
      showEditModal: false,
      editingBot: null,
      loading: setLoadingState<BotLoadingKey>(state.loading, "update", false),
    });
    return bot;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to update bot",
      loading: setLoadingState<BotLoadingKey>(state.loading, "update", false),
    });
    return null;
  }
}

export async function deleteBotAction(botId: string): Promise<boolean> {
  beginRequest("delete");
  try {
    const tradeCount = await getBotTradeCount(botId);
    if (tradeCount.count > 0) {
      commit({
        error: `Cannot delete bot: ${tradeCount.count} trade(s) exist for this bot. Delete trades first.`,
        loading: setLoadingState<BotLoadingKey>(state.loading, "delete", false),
      });
      return false;
    }

    await deleteBot(botId);
    await loadBots();
    commit({
      selectedBot: null,
      loading: setLoadingState<BotLoadingKey>(state.loading, "delete", false),
    });
    return true;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to delete bot",
      loading: setLoadingState<BotLoadingKey>(state.loading, "delete", false),
    });
    return false;
  }
}

export async function startBotAction(botId: string, testMode: boolean = false): Promise<boolean> {
  beginRequest("start");
  try {
    await startBot(botId, testMode);
    await loadBots();
    commit({ loading: setLoadingState<BotLoadingKey>(state.loading, "start", false) });
    return true;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to start bot",
      loading: setLoadingState<BotLoadingKey>(state.loading, "start", false),
    });
    return false;
  }
}

export async function stopBotAction(botId: string): Promise<boolean> {
  beginRequest("stop");
  try {
    await stopBot(botId);
    await loadBots();
    commit({ loading: setLoadingState<BotLoadingKey>(state.loading, "stop", false) });
    return true;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to stop bot",
      loading: setLoadingState<BotLoadingKey>(state.loading, "stop", false),
    });
    return false;
  }
}

export async function startAllBotsAction(): Promise<boolean> {
  beginRequest("start-all");
  try {
    await startAllBots();
    await loadBots();
    commit({
      loading: setLoadingState<BotLoadingKey>(state.loading, "start-all", false),
    });
    return true;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to start bots",
      loading: setLoadingState<BotLoadingKey>(state.loading, "start-all", false),
    });
    return false;
  }
}

export async function stopAllBotsAction(): Promise<boolean> {
  beginRequest("stop-all");
  try {
    await stopAllBots();
    await loadBots();
    commit({
      loading: setLoadingState<BotLoadingKey>(state.loading, "stop-all", false),
    });
    return true;
  } catch (error) {
    commit({
      error: error instanceof Error ? error.message : "Failed to stop bots",
      loading: setLoadingState<BotLoadingKey>(state.loading, "stop-all", false),
    });
    return false;
  }
}

export function openCreateModal(): void {
  loadAvailableStrategies();
  commit({ showCreateModal: true, showEditModal: false, editingBot: null });
}

export function closeCreateModal(): void {
  commit({ showCreateModal: false });
}

export function openEditModal(bot: BotConfig): void {
  loadAvailableStrategies();
  commit({ showEditModal: true, editingBot: bot, showCreateModal: false });
}

export function closeEditModal(): void {
  commit({ showEditModal: false, editingBot: null });
}

export function clearError(): void {
  setError(null);
}

export function selectBot(bot: BotConfig | null): void {
  commit({ selectedBot: bot, botStatus: null, botTrades: [] });
  if (bot && bot.running) {
    loadBotStatus(bot.id);
  }
}

let initialized = false;
export function initBotsState(): void {
  if (initialized) return;
  initialized = true;
  loadBots();
}
