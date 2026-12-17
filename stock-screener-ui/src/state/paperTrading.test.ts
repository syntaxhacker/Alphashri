import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  initialPaperTradingState,
  getPaperTradingState,
  subscribe,
  setPositions,
  setPortfolio,
  setTrades,
  setDailySummary,
  setSymbolPerformance,
  setFilterDate,
  setFilterFromDate,
  setFilterToDate,
  setFilterSymbol,
  setFilterStrategy,
  setFilterBot,
  setSelectedSymbol,
  setSelectedStrategyTab,
  setChartData,
  setChartLoading,
  setChartTimeframe,
  setLoading,
  setError,
  setAutoRefresh,
  setBotStatus,
  setBotSnapshot,
  setStrategyConfig,
  setConfigLoading,
  setConfigError,
  setConfigDirty,
  updateConfigValue,
  setAvailableBots,
  resetPaperTradingState,
  triggerPaperTradingRerender,
  subscribeToFields,
  beginPaperTradingBatch,
  endPaperTradingBatch,
  setPaperTradingView,
  deleteTradeAction,
  updateTradeNotesAction,
  setupAutoRefresh,
  stopAutoRefresh,
} from "./paperTrading";
import { loadHolidays, resetHolidays } from "./holidays";
import { fetchHolidays } from "../api/holidays_api";
import { createMockStrategy } from "./stateTestFixtures";

// Fixed IST instants injected into the real session helper; the holiday-only
// helper stays holiday-only so the after-hours regressions fail on the old code.
const clock = vi.hoisted(() => ({ now: new Date("2026-11-16T05:30:00Z") })); // Mon 11:00 IST
import type {
  PaperPosition,
  PaperTrade,
  PortfolioStatus,
  DailySummary,
  SymbolPerformance,
  BotInfo,
  PaperBotSnapshot,
} from "../types/paperTrading";

vi.mock("../api/paperTrading", () => ({
  deleteTrade: vi.fn(),
  updateTradeNotes: vi.fn(),
}));

vi.mock("../api/holidays_api", () => ({
  fetchHolidays: vi.fn(async () => []),
  fetchHolidayCheck: vi.fn(),
}));

vi.mock("./holidays", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./holidays")>();
  const istDate = (now: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
  return {
    ...actual,
    isMarketClosedToday: (now?: Date) => actual.isTradingHoliday(istDate(now ?? clock.now)),
    isMarketOpenNow: (now?: Date) => actual.isMarketOpenNow(now ?? clock.now),
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllTimers();
  resetPaperTradingState();
  clock.now = new Date("2026-11-16T05:30:00Z"); // Monday 11:00 IST — open
  delete (window as any).__E2E_MOCK_MARKET_OPEN__;
  vi.mocked(fetchHolidays).mockResolvedValue([]);
  resetHolidays();
});

async function setHoliday(date: string, description: string) {
  vi.mocked(fetchHolidays).mockResolvedValueOnce([{ date, description, type: "trading" }]);
  resetHolidays();
  await loadHolidays();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createMockPosition(overrides: Partial<PaperPosition> = {}): PaperPosition {
  return {
    symbol: "RELIANCE",
    side: "BUY",
    quantity: 10,
    entry_price: 2500,
    current_price: 2600,
    entry_time: "2025-01-01T09:15:00",
    stop_loss: 2450,
    take_profit: 2650,
    pnl: 1000,
    pnl_pct: 4,
    margin_used: 25000,
    order_id: "ord-1",
    strategy_id: 1,
    strategy_name: "ORB",
    ...overrides,
  };
}

function createMockTrade(overrides: Partial<PaperTrade> = {}): PaperTrade {
  return {
    trade_id: "t-1",
    symbol: "RELIANCE",
    side: "BUY",
    quantity: 10,
    entry_price: 2500,
    exit_price: 2600,
    entry_time: "2025-01-01T09:15:00",
    exit_time: "2025-01-01T10:30:00",
    pnl: 1000,
    pnl_pct: 4,
    exit_reason: "TP",
    costs: 20,
    net_pnl: 980,
    stop_loss: 2450,
    take_profit: 2650,
    peak_price: 2650,
    low_price: 2490,
    hold_duration_minutes: 75,
    notes: "",
    reason: "",
    strategy_id: 1,
    strategy_name: "ORB",
    bot_id: null,
    bot_name: null,
    ...overrides,
  };
}

describe("paperTrading state", () => {
  it("has correct initial state", () => {
    resetPaperTradingState();
    const state = getPaperTradingState();
    expect(state.currentView).toBe("live");
    expect(state.positions).toEqual([]);
    expect(state.portfolio).toBeNull();
    expect(state.trades).toEqual([]);
    expect(state.dailySummary).toBeNull();
    expect(state.symbolPerformance).toEqual([]);
    expect(state.filterDate).toBeNull();
    expect(state.filterFromDate).toBeNull();
    expect(state.filterToDate).toBeNull();
    expect(state.filterSymbol).toBeNull();
    expect(state.filterStrategy).toBeNull();
    expect(state.filterBot).toBeNull();
    expect(state.selectedSymbol).toBeNull();
    expect(state.selectedStrategyTab).toBeNull();
    expect(state.chartData).toBeNull();
    expect(state.chartLoading).toBe(false);
    expect(state.chartTimeframe).toBe("5min");
    expect(state.isLoading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.autoRefreshEnabled).toBe(true);
    expect(state.botRunning).toBe(false);
    expect(state.botPid).toBeNull();
    expect(state.botLogFile).toBeNull();
    expect(state.botSnapshot).toBeNull();
    expect(state.strategyConfig).toBeNull();
    expect(state.configLoading).toBe(false);
    expect(state.configError).toBeNull();
    expect(state.configDirty).toBe(false);
    expect(state.availableBots).toEqual([]);
  });

  it("initialPaperTradingState is a frozen snapshot", () => {
    expect(initialPaperTradingState.currentView).toBe("live");
    expect(initialPaperTradingState.positions).toEqual([]);
  });
});

describe("subscribe", () => {
  it("returns unsubscribe function", () => {
    const cb = vi.fn();
    const unsub = subscribe(cb);
    expect(typeof unsub).toBe("function");
    unsub();
  });

  it("unsubscribes callback from future notifications", () => {
    const cb = vi.fn();
    const unsub = subscribe(cb);
    unsub();
    setPositions([]);
    expect(cb).not.toHaveBeenCalled();
  });
});

describe("field subscriptions and batching", () => {
  it("only wakes listeners whose fields changed", () => {
    const onPositions = vi.fn();
    const onLoading = vi.fn();
    const offPositions = subscribeToFields(["positions"], onPositions);
    const offLoading = subscribeToFields(["isLoading"], onLoading);
    setPositions([createMockPosition()]);
    expect(onPositions).toHaveBeenCalledTimes(1);
    setLoading(true);
    expect(onPositions).toHaveBeenCalledTimes(1);
    offPositions();
    offLoading();
  });

  it("coalesces multi-setter updates into one notify while state stays immediate", () => {
    const global = vi.fn();
    const onFields = vi.fn();
    const offGlobal = subscribe(global);
    const offFields = subscribeToFields(["positions", "portfolio", "isLoading"], onFields);

    beginPaperTradingBatch();
    setPositions([createMockPosition()]);
    setPortfolio(null);
    setLoading(true);
    expect(getPaperTradingState().isLoading).toBe(true);
    expect(global).not.toHaveBeenCalled();
    expect(onFields).not.toHaveBeenCalled();

    endPaperTradingBatch();
    expect(global).toHaveBeenCalledTimes(1);
    expect(onFields).toHaveBeenCalledTimes(1);

    offGlobal();
    offFields();
  });
});

describe("setter functions", () => {
  it("setPaperTradingView updates currentView", () => {
    setPaperTradingView("history");
    expect(getPaperTradingState().currentView).toBe("history");
  });

  it("setPositions updates positions", () => {
    const positions = [createMockPosition()];
    setPositions(positions);
    expect(getPaperTradingState().positions).toEqual(positions);
  });

  it("setPositions accepts empty array", () => {
    setPositions([]);
    expect(getPaperTradingState().positions).toEqual([]);
  });

  it("setPortfolio updates portfolio", () => {
    const portfolio: PortfolioStatus = {
      initial_capital: 100000,
      cash: 50000,
      margin_used: 25000,
      position_value: 75000,
      unrealized_pnl: 2000,
      // Net split sums to daily_pnl (200 + 300 = 500); daily_pnl_pct is vs day_start (500 / 100000 = 0.5%).
      unrealized_pnl_net: 300,
      realized_pnl: 5000,
      realized_pnl_today_net: 200,
      total_value: 125000,
      total_pnl: 7000,
      total_pnl_pct: 7,
      positions: 1,
      trades: 5,
      daily_pnl: 500,
      daily_pnl_pct: 0.5,
      day_start_total_value: 100000,
      daily_trades: 2,
      open_positions: 1,
    };
    setPortfolio(portfolio);
    expect(getPaperTradingState().portfolio).toEqual(portfolio);
  });

  it("setPortfolio accepts null", () => {
    setPortfolio(null);
    expect(getPaperTradingState().portfolio).toBeNull();
  });

  it("setTrades updates trades", () => {
    const trades = [createMockTrade()];
    setTrades(trades);
    expect(getPaperTradingState().trades).toEqual(trades);
  });

  it("setDailySummary updates dailySummary", () => {
    const summary: DailySummary = {
      date: "2025-01-01",
      trades: 5,
      winners: 3,
      losers: 2,
      total_pnl: 5000,
      net_pnl: 4500,
      total_costs: 500,
      symbols: ["RELIANCE", "TCS"],
    };
    setDailySummary(summary);
    expect(getPaperTradingState().dailySummary).toEqual(summary);
  });

  it("setDailySummary accepts null", () => {
    setDailySummary(null);
    expect(getPaperTradingState().dailySummary).toBeNull();
  });

  it("setSymbolPerformance updates symbolPerformance", () => {
    const perf: SymbolPerformance[] = [
      {
        symbol: "RELIANCE",
        trades: 10,
        winners: 6,
        losers: 4,
        win_rate: 60,
        net_pnl: 5000,
        total_costs: 500,
      },
    ];
    setSymbolPerformance(perf);
    expect(getPaperTradingState().symbolPerformance).toEqual(perf);
  });
});

describe("filter setters", () => {
  it("setFilterDate updates filterDate", () => {
    setFilterDate("2025-01-01");
    expect(getPaperTradingState().filterDate).toBe("2025-01-01");
    setFilterDate(null);
    expect(getPaperTradingState().filterDate).toBeNull();
  });

  it("setFilterFromDate updates filterFromDate", () => {
    setFilterFromDate("2025-01-01");
    expect(getPaperTradingState().filterFromDate).toBe("2025-01-01");
  });

  it("setFilterToDate updates filterToDate", () => {
    setFilterToDate("2025-12-31");
    expect(getPaperTradingState().filterToDate).toBe("2025-12-31");
  });

  it("setFilterSymbol updates filterSymbol", () => {
    setFilterSymbol("RELIANCE");
    expect(getPaperTradingState().filterSymbol).toBe("RELIANCE");
    setFilterSymbol(null);
    expect(getPaperTradingState().filterSymbol).toBeNull();
  });

  it("setFilterStrategy updates filterStrategy", () => {
    setFilterStrategy(5);
    expect(getPaperTradingState().filterStrategy).toBe(5);
  });

  it("setFilterBot updates filterBot", () => {
    setFilterBot("bot-uuid-1");
    expect(getPaperTradingState().filterBot).toBe("bot-uuid-1");
    setFilterBot(null);
    expect(getPaperTradingState().filterBot).toBeNull();
  });
});

describe("chart management", () => {
  it("setSelectedSymbol updates selectedSymbol", () => {
    setSelectedSymbol("RELIANCE");
    expect(getPaperTradingState().selectedSymbol).toBe("RELIANCE");
    setSelectedSymbol(null);
    expect(getPaperTradingState().selectedSymbol).toBeNull();
  });

  it("setSelectedStrategyTab updates selectedStrategyTab", () => {
    setSelectedStrategyTab("ORB");
    expect(getPaperTradingState().selectedStrategyTab).toBe("ORB");
  });

  it("setChartData updates chartData and sets chartLoading to false", () => {
    const chartData = {
      symbol: "RELIANCE",
      date: "2025-01-01",
      candles: [],
      trades: [],
      orb_levels: null,
      week52_levels: null,
      pivot_levels: null,
      current_position: null,
    };
    setChartData(chartData);
    expect(getPaperTradingState().chartData).toEqual(chartData);
    expect(getPaperTradingState().chartLoading).toBe(false);
  });

  it("setChartData accepts null", () => {
    setChartData(null);
    expect(getPaperTradingState().chartData).toBeNull();
    expect(getPaperTradingState().chartLoading).toBe(false);
  });

  it("setChartLoading updates chartLoading", () => {
    setChartLoading(true);
    expect(getPaperTradingState().chartLoading).toBe(true);
  });

  it("setChartTimeframe updates chartTimeframe", () => {
    setChartTimeframe("15min");
    expect(getPaperTradingState().chartTimeframe).toBe("15min");
  });
});

describe("loading and error", () => {
  it("setLoading updates isLoading", () => {
    setLoading(true);
    expect(getPaperTradingState().isLoading).toBe(true);
    setLoading(false);
    expect(getPaperTradingState().isLoading).toBe(false);
  });

  it("setError updates error and sets isLoading to false", () => {
    setLoading(true);
    setError("something failed");
    expect(getPaperTradingState().error).toBe("something failed");
    expect(getPaperTradingState().isLoading).toBe(false);
  });

  it("setError accepts null", () => {
    setError("err");
    setError(null);
    expect(getPaperTradingState().error).toBeNull();
  });
});

describe("auto-refresh", () => {
  it("setAutoRefresh disables and clears timer", () => {
    setAutoRefresh(false);
    expect(getPaperTradingState().autoRefreshEnabled).toBe(false);
  });

  it("setAutoRefresh enables refresh", () => {
    setAutoRefresh(false);
    setAutoRefresh(true);
    expect(getPaperTradingState().autoRefreshEnabled).toBe(true);
  });

  it("setupAutoRefresh calls fetchFn at interval when enabled and market open", () => {
    const fetchFn = vi.fn();
    setAutoRefresh(true);
    setPaperTradingView("live");
    setupAutoRefresh(fetchFn, 100);
    vi.advanceTimersByTime(250);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    stopAutoRefresh();
  });

  it("setupAutoRefresh skips fetchFn when market closed", () => {
    const fetchFn = vi.fn();
    clock.now = new Date("2026-11-16T11:41:00Z"); // Monday 17:11 IST
    setAutoRefresh(true);
    setPaperTradingView("live");
    setupAutoRefresh(fetchFn, 100);
    vi.advanceTimersByTime(250);
    expect(fetchFn).not.toHaveBeenCalled();
    stopAutoRefresh();
  });

  it("setupAutoRefresh skips fetchFn when autoRefresh disabled", () => {
    const fetchFn = vi.fn();
    setAutoRefresh(false);
    setPaperTradingView("live");
    setupAutoRefresh(fetchFn, 100);
    vi.advanceTimersByTime(250);
    expect(fetchFn).not.toHaveBeenCalled();
    stopAutoRefresh();
  });

  it("setupAutoRefresh skips fetchFn when view is not live", () => {
    const fetchFn = vi.fn();
    setAutoRefresh(true);
    setPaperTradingView("history");
    setupAutoRefresh(fetchFn, 100);
    vi.advanceTimersByTime(250);
    expect(fetchFn).not.toHaveBeenCalled();
    stopAutoRefresh();
  });

  it("setupAutoRefresh clears previous timer before creating new one", () => {
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const fetchFn = vi.fn();
    setAutoRefresh(true);
    setPaperTradingView("live");
    setupAutoRefresh(fetchFn, 50);
    expect(clearIntervalSpy).not.toHaveBeenCalled();
    setupAutoRefresh(fetchFn, 100);
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    stopAutoRefresh();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2);
    clearIntervalSpy.mockRestore();
  });

  it("stopAutoRefresh clears the timer", () => {
    const fetchFn = vi.fn();
    setAutoRefresh(true);
    setPaperTradingView("live");
    setupAutoRefresh(fetchFn, 100);
    stopAutoRefresh();
    vi.advanceTimersByTime(250);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("stopAutoRefresh is safe to call multiple times", () => {
    expect(() => {
      stopAutoRefresh();
      stopAutoRefresh();
      stopAutoRefresh();
    }).not.toThrow();
  });

  it("stopAutoRefresh is safe when no timer active", () => {
    stopAutoRefresh();
    expect(() => {
      stopAutoRefresh();
    }).not.toThrow();
  });

  // Fixed-instant regressions: the holiday-only helper returned "open" at 17:11.
  it("setupAutoRefresh checks the session on every tick, so a tab past 15:30 stops fetching", () => {
    const fetchFn = vi.fn();
    setAutoRefresh(true);
    setPaperTradingView("live");
    clock.now = new Date("2026-11-16T05:30:00Z"); // Monday 11:00 IST — open
    setupAutoRefresh(fetchFn, 100);
    vi.advanceTimersByTime(100);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    clock.now = new Date("2026-11-16T11:41:00Z"); // Monday 17:11 IST — closed
    vi.advanceTimersByTime(200);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    stopAutoRefresh();
  });

  it("setupAutoRefresh refreshes at 11:00 IST on a weekday", () => {
    const fetchFn = vi.fn();
    setAutoRefresh(true);
    setPaperTradingView("live");
    setupAutoRefresh(fetchFn, 100);
    vi.advanceTimersByTime(250);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    stopAutoRefresh();
  });

  it("setupAutoRefresh skips a holiday at 11:00 IST", async () => {
    const fetchFn = vi.fn();
    clock.now = new Date("2026-01-26T05:30:00Z"); // Republic Day, Monday 11:00 IST
    await setHoliday("2026-01-26", "Republic Day");
    setAutoRefresh(true);
    setPaperTradingView("live");
    setupAutoRefresh(fetchFn, 100);
    vi.advanceTimersByTime(250);
    expect(fetchFn).not.toHaveBeenCalled();
    stopAutoRefresh();
  });

  it("__E2E_MOCK_MARKET_OPEN__ refreshes at 17:11 IST", () => {
    const fetchFn = vi.fn();
    clock.now = new Date("2026-11-16T11:41:00Z");
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;
    setAutoRefresh(true);
    setPaperTradingView("live");
    setupAutoRefresh(fetchFn, 100);
    vi.advanceTimersByTime(250);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    stopAutoRefresh();
    delete (window as any).__E2E_MOCK_MARKET_OPEN__;
  });
});

describe("bot status", () => {
  it("setBotStatus updates bot fields", () => {
    setBotStatus(true, 12345, "/logs/bot.log");
    const state = getPaperTradingState();
    expect(state.botRunning).toBe(true);
    expect(state.botPid).toBe(12345);
    expect(state.botLogFile).toBe("/logs/bot.log");
  });

  it("setBotStatus accepts null values", () => {
    setBotStatus(false, null, null);
    const state = getPaperTradingState();
    expect(state.botRunning).toBe(false);
    expect(state.botPid).toBeNull();
    expect(state.botLogFile).toBeNull();
  });

  it("setBotSnapshot updates botSnapshot", () => {
    const snapshot: PaperBotSnapshot = {
      timestamp: "2025-01-01T10:00:00",
      watchlist: ["RELIANCE"],
      strategy_watchlists: {},
      open_positions: ["TCS"],
      scan_items: [],
      signals: [],
    };
    setBotSnapshot(snapshot);
    expect(getPaperTradingState().botSnapshot).toEqual(snapshot);
  });
});

describe("strategy config", () => {
  it("setStrategyConfig updates config and resets error/dirty", () => {
    const config = createMockStrategy();
    setConfigError("old error");
    setConfigDirty(true);
    setStrategyConfig(config);
    const state = getPaperTradingState();
    expect(state.strategyConfig).toEqual(config);
    expect(state.configLoading).toBe(false);
    expect(state.configError).toBeNull();
    expect(state.configDirty).toBe(false);
  });

  it("setStrategyConfig accepts null", () => {
    setStrategyConfig(null);
    expect(getPaperTradingState().strategyConfig).toBeNull();
  });

  it("setConfigLoading updates configLoading", () => {
    setConfigLoading(true);
    expect(getPaperTradingState().configLoading).toBe(true);
  });

  it("setConfigError updates configError and sets configLoading to false", () => {
    setConfigLoading(true);
    setConfigError("config error");
    const state = getPaperTradingState();
    expect(state.configError).toBe("config error");
    expect(state.configLoading).toBe(false);
  });

  it("setConfigDirty updates configDirty", () => {
    setConfigDirty(true);
    expect(getPaperTradingState().configDirty).toBe(true);
  });

  it("updateConfigValue updates a specific config key and sets dirty", () => {
    const config = createMockStrategy();
    setStrategyConfig(config);
    setConfigDirty(false);
    updateConfigValue("or_minutes", 60);
    const state = getPaperTradingState();
    expect(state.strategyConfig!.or_minutes).toBe(60);
    expect(state.configDirty).toBe(true);
  });

  it("updateConfigValue does nothing when no config is set", () => {
    setStrategyConfig(null);
    updateConfigValue("or_minutes", 60);
    expect(getPaperTradingState().strategyConfig).toBeNull();
  });
});

describe("available bots", () => {
  it("setAvailableBots updates availableBots", () => {
    const bots: BotInfo[] = [
      { id: "bot-1", name: "Bot 1", strategies: [], is_active: true, live_trading: false },
    ];
    setAvailableBots(bots);
    expect(getPaperTradingState().availableBots).toEqual(bots);
  });

  it("setAvailableBots accepts empty array", () => {
    setAvailableBots([]);
    expect(getPaperTradingState().availableBots).toEqual([]);
  });
});

describe("resetPaperTradingState", () => {
  it("resets all state to initial values", () => {
    setPositions([createMockPosition()]);
    setTrades([createMockTrade()]);
    setFilterSymbol("RELIANCE");
    setLoading(true);
    setError("err");
    setConfigDirty(true);

    resetPaperTradingState();
    const state = getPaperTradingState();
    expect(state.positions).toEqual([]);
    expect(state.trades).toEqual([]);
    expect(state.filterSymbol).toBeNull();
    expect(state.isLoading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.configDirty).toBe(false);
  });
});

describe("triggerPaperTradingRerender", () => {
  it("notifies subscribers without changing state", () => {
    const cb = vi.fn();
    const unsub = subscribe(cb);
    triggerPaperTradingRerender();
    expect(cb).toHaveBeenCalledTimes(1);
    unsub();
  });
});

describe("deleteTradeAction", () => {
  it("removes trade from state on success", async () => {
    const { deleteTrade } = await import("../api/paperTrading");
    vi.mocked(deleteTrade).mockResolvedValue(undefined as any);

    const trade1 = createMockTrade({ trade_id: "t-1" });
    const trade2 = createMockTrade({ trade_id: "t-2" });
    setTrades([trade1, trade2]);

    const result = await deleteTradeAction("t-1");
    expect(result).toBe(true);
    expect(getPaperTradingState().trades).toEqual([trade2]);
  });

  it("sets error on failure", async () => {
    const { deleteTrade } = await import("../api/paperTrading");
    vi.mocked(deleteTrade).mockRejectedValue(new Error("API error"));

    setTrades([createMockTrade()]);
    const result = await deleteTradeAction("t-1");
    expect(result).toBe(false);
    expect(getPaperTradingState().error).toBe("API error");
    expect(getPaperTradingState().isLoading).toBe(false);
  });

  it("handles non-Error rejection", async () => {
    const { deleteTrade } = await import("../api/paperTrading");
    vi.mocked(deleteTrade).mockRejectedValue("unknown error");

    setTrades([createMockTrade()]);
    const result = await deleteTradeAction("t-1");
    expect(result).toBe(false);
    expect(getPaperTradingState().error).toBe("Failed to delete trade");
  });
});

describe("updateTradeNotesAction", () => {
  it("updates trade in state with new notes and reason", async () => {
    const { updateTradeNotes } = await import("../api/paperTrading");
    vi.mocked(updateTradeNotes).mockResolvedValue({
      ...createMockTrade({ trade_id: "t-1", notes: "new notes", reason: "new reason" }),
    });

    setTrades([createMockTrade({ trade_id: "t-1", notes: "", reason: "" })]);
    const result = await updateTradeNotesAction("t-1", "new notes", "new reason");
    expect(result).toBe(true);
    const trade = getPaperTradingState().trades.find((t) => t.trade_id === "t-1");
    expect(trade?.notes).toBe("new notes");
    expect(trade?.reason).toBe("new reason");
  });

  it("handles error gracefully", async () => {
    const { updateTradeNotes } = await import("../api/paperTrading");
    vi.mocked(updateTradeNotes).mockRejectedValue(new Error("Update failed"));

    setTrades([createMockTrade({ trade_id: "t-1", notes: "old", reason: "old" })]);
    const result = await updateTradeNotesAction("t-1", "new", "new");
    expect(result).toBe(false);
    expect(getPaperTradingState().error).toBe("Update failed");
    expect(getPaperTradingState().isLoading).toBe(false);
    expect(getPaperTradingState().trades[0].notes).toBe("old");
  });

  it("handles trade not found in local state", async () => {
    const { updateTradeNotes } = await import("../api/paperTrading");
    vi.mocked(updateTradeNotes).mockResolvedValue({
      ...createMockTrade({ trade_id: "t-missing" }),
    });

    setTrades([createMockTrade({ trade_id: "t-1" })]);
    const result = await updateTradeNotesAction("t-missing", "notes", "reason");
    expect(result).toBe(true);
    expect(getPaperTradingState().trades).toHaveLength(1);
    expect(getPaperTradingState().trades[0].trade_id).toBe("t-1");
  });

  it("merges backend response fields", async () => {
    const { updateTradeNotes } = await import("../api/paperTrading");
    vi.mocked(updateTradeNotes).mockResolvedValue({
      ...createMockTrade({ trade_id: "t-1", notes: "from server", reason: "server reason" }),
    });

    setTrades([
      createMockTrade({ trade_id: "t-1", notes: "client notes", reason: "client reason" }),
    ]);
    await updateTradeNotesAction("t-1", "client notes", "client reason");
    const trade = getPaperTradingState().trades.find((t) => t.trade_id === "t-1");
    expect(trade?.notes).toBe("from server");
    expect(trade?.reason).toBe("server reason");
  });
});
