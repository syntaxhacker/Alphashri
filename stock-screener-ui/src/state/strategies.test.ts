import { describe, it, expect, vi } from "vitest";
import {
  getStrategiesState,
  getCurrentView,
  setCurrentView,
  subscribe,
  triggerRerender,
  openCreateModal,
  closeCreateModal,
  openEditModal,
  closeEditModal,
  clearError,
  selectStrategy,
  loadStrategies,
  loadAllPerformance,
  createStrategy,
  updateStrategy,
  deleteStrategyAction,
} from "./strategies";
import {
  createMockStrategy,
  restoreSandbox,
  expectSubscribeReturnsUnsubscribe,
  expectTriggerRerenderNotifies,
} from "./stateTestFixtures";

vi.mock("../api/paperTrading", () => ({
  fetchDashboardAnalytics: vi.fn(),
}));

vi.mock("../api/strategies", () => ({
  listStrategies: vi.fn(),
  listTemplates: vi.fn(),
  getStrategy: vi.fn(),
  createStrategy: vi.fn(),
  updateStrategy: vi.fn(),
  deleteStrategy: vi.fn(),
  getStrategyPerformance: vi.fn(),
  listBots: vi.fn(),
}));

describe("strategies state", () => {
  restoreSandbox();

  it("has correct initial state", () => {
    const state = getStrategiesState();
    expect(state.strategies).toEqual([]);
    expect(state.templates).toEqual([]);
    expect(state.selectedStrategy).toBeNull();
    expect(state.selectedVariations).toEqual([]);
    expect(state.performance).toBeNull();
    expect(state.allPerformance).toEqual([]);
    expect(state.bots).toEqual([]);
    expect(state.isLoading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.showCreateModal).toBe(false);
    expect(state.showEditModal).toBe(false);
    expect(state.editingStrategy).toBeNull();
    expect(state.parentTemplate).toBeNull();
  });
});

describe("view management", () => {
  restoreSandbox();

  it("initial view is 'templates'", () => {
    expect(getCurrentView()).toBe("tree");
  });

  it("setCurrentView updates view", () => {
    setCurrentView("list");
    expect(getCurrentView()).toBe("list");
  });

  it("notifies subscribers on view change", () => {
    const cb = vi.fn();
    const unsub = subscribe(cb);
    setCurrentView("performance");
    expect(cb).toHaveBeenCalled();
    unsub();
  });
});

describe("subscribe", () => {
  restoreSandbox();

  it("returns unsubscribe function", () => {
    expectSubscribeReturnsUnsubscribe(subscribe);
  });

  it("triggerRerender notifies all subscribers", () => {
    expectTriggerRerenderNotifies(subscribe, triggerRerender);
  });
});

describe("modal management", () => {
  restoreSandbox();

  it("openCreateModal sets showCreateModal true", () => {
    openCreateModal();
    const state = getStrategiesState();
    expect(state.showCreateModal).toBe(true);
    expect(state.showEditModal).toBe(false);
    expect(state.editingStrategy).toBeNull();
    expect(state.parentTemplate).toBeNull();
  });

  it("openCreateModal with template sets parentTemplate", () => {
    const template = createMockStrategy({ is_template: true });
    openCreateModal(template);
    expect(getStrategiesState().parentTemplate).toEqual(template);
  });

  it("closeCreateModal clears create state", () => {
    openCreateModal();
    closeCreateModal();
    const state = getStrategiesState();
    expect(state.showCreateModal).toBe(false);
    expect(state.parentTemplate).toBeNull();
  });

  it("openEditModal sets showEditModal and editingStrategy", () => {
    const strategy = createMockStrategy();
    openEditModal(strategy);
    const state = getStrategiesState();
    expect(state.showEditModal).toBe(true);
    expect(state.editingStrategy).toEqual(strategy);
    expect(state.showCreateModal).toBe(false);
    expect(state.parentTemplate).toBeNull();
  });

  it("closeEditModal clears edit state", () => {
    openEditModal(createMockStrategy());
    closeEditModal();
    const state = getStrategiesState();
    expect(state.showEditModal).toBe(false);
    expect(state.editingStrategy).toBeNull();
  });
});

describe("clearError", () => {
  restoreSandbox();

  it("clears error state", async () => {
    const api = await import("../api/strategies");
    vi.mocked(api.listStrategies).mockRejectedValue(new Error("fail"));
    await loadStrategies();
    expect(getStrategiesState().error).toBe("fail");

    clearError();
    expect(getStrategiesState().error).toBeNull();
  });
});

describe("selectStrategy", () => {
  restoreSandbox();

  it("selects a strategy and clears performance", async () => {
    const api = await import("../api/strategies");
    vi.mocked(api.getStrategyPerformance).mockResolvedValue({
      strategy_id: 1,
      strategy_name: "ORB Strategy",
      total_trades: 10,
      winners: 6,
      losers: 4,
      win_rate: 60,
      total_pnl: 5000,
      net_pnl: 4500,
    });

    const strategy = createMockStrategy();
    selectStrategy(strategy);
    const state = getStrategiesState();
    expect(state.selectedStrategy).toEqual(strategy);
    expect(state.performance).toBeNull();
  });

  it("selecting null clears selection", () => {
    selectStrategy(null);
    expect(getStrategiesState().selectedStrategy).toBeNull();
  });
});

describe("loadStrategies", () => {
  restoreSandbox();

  it("loads strategies successfully", async () => {
    const api = await import("../api/strategies");
    const strategies = [createMockStrategy()];
    vi.mocked(api.listStrategies).mockResolvedValue({ strategies, count: 1 });

    await loadStrategies();
    expect(getStrategiesState().strategies).toEqual(strategies);
    expect(getStrategiesState().error).toBeNull();
    expect(getStrategiesState().isLoading).toBe(false);
  });

  it("handles error", async () => {
    const api = await import("../api/strategies");
    vi.mocked(api.listStrategies).mockRejectedValue(new Error("Network error"));

    await loadStrategies();
    expect(getStrategiesState().error).toBe("Network error");
    expect(getStrategiesState().isLoading).toBe(false);
  });

  it("handles non-Error rejection", async () => {
    const api = await import("../api/strategies");
    vi.mocked(api.listStrategies).mockRejectedValue("string error");

    await loadStrategies();
    expect(getStrategiesState().error).toBe("Failed to load strategies");
  });
});

describe("loadAllPerformance", () => {
  restoreSandbox();

  it("uses backend dashboard analytics rankings (no trades fetch/aggregation)", async () => {
    const { fetchDashboardAnalytics } = await import("../api/paperTrading");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    vi.mocked(fetchDashboardAnalytics).mockResolvedValue({
      period: { preset: "ALL", from_date: null, to_date: "2026-12-09", bot_id: "all", trade_count: 15 },
      summary: {
        total_trades: 15, winners: 7, losers: 8, win_rate: 46.67,
        total_gross_pnl: 5000, total_net_pnl: 3750, total_costs: 100,
        avg_win: 1000, avg_loss: -500, profit_factor: 1.2, avg_hold_minutes: 60,
        max_drawdown: 0, max_drawdown_pct: 0, best_day: null, worst_day: null,
      },
      bot_rankings: [],
      strategy_rankings: [
        {
          bot_id: "b1", bot_name: "Bot", strategy_id: 1, strategy_name: "ORB",
          total_net_pnl: 4800, total_trades: 10, winners: 6, losers: 4, win_rate: 60,
          profit_factor: 1.5, avg_hold_minutes: 45,
        },
        {
          bot_id: "b1", bot_name: "Bot", strategy_id: 2, strategy_name: "EMA",
          total_net_pnl: -1050, total_trades: 5, winners: 1, losers: 4, win_rate: 20,
          profit_factor: 0.4, avg_hold_minutes: 30,
        },
      ],
      daily_pnl: [], equity_curve: [], drawdown: [],
      biggest_winners: [], biggest_losers: [], symbol_performance: [], exit_reasons: [],
    } as Awaited<ReturnType<typeof fetchDashboardAnalytics>>);

    await loadAllPerformance();

    expect(fetchDashboardAnalytics).toHaveBeenCalledWith({ preset: "ALL" });
    // The old path paged /api/paper/trades?limit=5000; analytics replaces it.
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    expect(getStrategiesState().allPerformance).toEqual([
      {
        strategy_id: 1, strategy_name: "ORB", total_trades: 10,
        winners: 6, losers: 4, win_rate: 60, total_pnl: 4800, net_pnl: 4800,
      },
      {
        strategy_id: 2, strategy_name: "EMA", total_trades: 5,
        winners: 1, losers: 4, win_rate: 20, total_pnl: -1050, net_pnl: -1050,
      },
    ]);
    expect(getStrategiesState().error).toBeNull();
    expect(getStrategiesState().isLoading).toBe(false);
  });

  it("uses backend winner/loser counts verbatim even when win_rate reconstruction would drift by one", async () => {
    const { fetchDashboardAnalytics } = await import("../api/paperTrading");
    // Rounded win_rate 65% over 10 trades reconstructs to round(6.5) = 7
    // winners; the backend count (6) must win verbatim.
    vi.mocked(fetchDashboardAnalytics).mockResolvedValue({
      period: { preset: "ALL", from_date: null, to_date: "2026-12-09", bot_id: "all", trade_count: 10 },
      summary: {
        total_trades: 10, winners: 6, losers: 4, win_rate: 65,
        total_gross_pnl: 5000, total_net_pnl: 3750, total_costs: 100,
        avg_win: 1000, avg_loss: -500, profit_factor: 1.2, avg_hold_minutes: 60,
        max_drawdown: 0, max_drawdown_pct: 0, best_day: null, worst_day: null,
      },
      bot_rankings: [],
      strategy_rankings: [
        {
          bot_id: "b1", bot_name: "Bot", strategy_id: 1, strategy_name: "ORB",
          total_net_pnl: 4800, total_trades: 10, winners: 6, losers: 4, win_rate: 65,
          profit_factor: 1.5, avg_hold_minutes: 45,
        },
      ],
      daily_pnl: [], equity_curve: [], drawdown: [],
      biggest_winners: [], biggest_losers: [], symbol_performance: [], exit_reasons: [],
    } as Awaited<ReturnType<typeof fetchDashboardAnalytics>>);

    await loadAllPerformance();

    expect(getStrategiesState().allPerformance).toEqual([
      {
        strategy_id: 1, strategy_name: "ORB", total_trades: 10,
        winners: 6, losers: 4, win_rate: 65, total_pnl: 4800, net_pnl: 4800,
      },
    ]);
  });

  it("legacy rankings without counts: winners reconstructed from win_rate, losers left undefined (unknown)", async () => {
    // A legacy payload carries no losers/breakeven split, so losers stays
    // undefined (unknown) rather than a fabricated total-winners value;
    // see the breakeven fixture test next.
    const { fetchDashboardAnalytics } = await import("../api/paperTrading");
    vi.mocked(fetchDashboardAnalytics).mockResolvedValue({
      period: { preset: "ALL", from_date: null, to_date: "2026-12-09", bot_id: "all", trade_count: 10 },
      summary: {
        total_trades: 10, winners: 6, losers: 4, win_rate: 60,
        total_gross_pnl: 5000, total_net_pnl: 3750, total_costs: 100,
        avg_win: 1000, avg_loss: -500, profit_factor: 1.2, avg_hold_minutes: 60,
        max_drawdown: 0, max_drawdown_pct: 0, best_day: null, worst_day: null,
      },
      bot_rankings: [],
      strategy_rankings: [
        {
          bot_id: "b1", bot_name: "Bot", strategy_id: 1, strategy_name: "ORB",
          total_net_pnl: 4800, total_trades: 10, win_rate: 60,
          profit_factor: 1.5, avg_hold_minutes: 45,
        },
      ],
      daily_pnl: [], equity_curve: [], drawdown: [],
      biggest_winners: [], biggest_losers: [], symbol_performance: [], exit_reasons: [],
    } as Awaited<ReturnType<typeof fetchDashboardAnalytics>>);

    await loadAllPerformance();

    expect(getStrategiesState().allPerformance).toEqual([
      {
        strategy_id: 1, strategy_name: "ORB", total_trades: 10,
        winners: 6, losers: undefined, win_rate: 60, total_pnl: 4800, net_pnl: 4800,
      },
    ]);
    expect(getStrategiesState().allPerformance[0].losers).toBeUndefined();
  });

  it("legacy rankings with breakeven trades: losers unknown (undefined), never an upper bound presented as exact", async () => {
    const { fetchDashboardAnalytics } = await import("../api/paperTrading");
    // win_rate=40 over 5 trades => winners=2 recovered exactly. The book may
    // hold 2 breakeven trades (canonical losers=1), but a legacy payload
    // carries no breakeven count and total-winners=3 would be losers +
    // breakeven, so losers is left undefined (unknown) for consumers.
    // Row 2 covers winners-present-but-losers-absent; row 1 both absent.
    vi.mocked(fetchDashboardAnalytics).mockResolvedValue({
      period: { preset: "ALL", from_date: null, to_date: "2026-12-09", bot_id: "all", trade_count: 10 },
      summary: {
        total_trades: 10, winners: 4, losers: 2, win_rate: 40,
        total_gross_pnl: 5000, total_net_pnl: 3750, total_costs: 100,
        avg_win: 1000, avg_loss: -500, profit_factor: 1.2, avg_hold_minutes: 60,
        max_drawdown: 0, max_drawdown_pct: 0, best_day: null, worst_day: null,
      },
      bot_rankings: [],
      strategy_rankings: [
        {
          bot_id: "b1", bot_name: "Bot", strategy_id: 1, strategy_name: "ORB",
          total_net_pnl: 4800, total_trades: 5, win_rate: 40,
          profit_factor: 1.5, avg_hold_minutes: 45,
        },
        {
          bot_id: "b1", bot_name: "Bot", strategy_id: 2, strategy_name: "EMA",
          total_net_pnl: -1050, total_trades: 5, winners: 2, win_rate: 40,
          profit_factor: 0.4, avg_hold_minutes: 30,
        },
      ],
      daily_pnl: [], equity_curve: [], drawdown: [],
      biggest_winners: [], biggest_losers: [], symbol_performance: [], exit_reasons: [],
    } as Awaited<ReturnType<typeof fetchDashboardAnalytics>>);

    await loadAllPerformance();

    expect(getStrategiesState().allPerformance).toEqual([
      {
        strategy_id: 1, strategy_name: "ORB", total_trades: 5,
        winners: 2, losers: undefined, win_rate: 40, total_pnl: 4800, net_pnl: 4800,
      },
      {
        strategy_id: 2, strategy_name: "EMA", total_trades: 5,
        winners: 2, losers: undefined, win_rate: 40, total_pnl: -1050, net_pnl: -1050,
      },
    ]);
    expect(getStrategiesState().allPerformance[0].losers).toBeUndefined();
    expect(getStrategiesState().allPerformance[1].losers).toBeUndefined();
  });

  it("falls back to empty performance (no trades aggregation) when analytics fails", async () => {
    const { fetchDashboardAnalytics } = await import("../api/paperTrading");
    vi.mocked(fetchDashboardAnalytics).mockResolvedValue(null);

    await loadAllPerformance();

    expect(getStrategiesState().allPerformance).toEqual([]);
    expect(getStrategiesState().error).toBe("Failed to load performance");
    expect(getStrategiesState().isLoading).toBe(false);
  });
});

describe("createStrategy", () => {
  restoreSandbox();

  it("creates strategy and closes modal", async () => {
    const api = await import("../api/strategies");
    const newStrategy = createMockStrategy({ name: "New Strategy" });
    vi.mocked(api.createStrategy).mockResolvedValue({
      status: "ok",
      message: "created",
      strategy: newStrategy,
    });
    vi.mocked(api.listStrategies).mockResolvedValue({ strategies: [newStrategy], count: 1 });

    const result = await createStrategy({ name: "New Strategy", strategy_type: "orb" });
    expect(result).toEqual(newStrategy);
    expect(getStrategiesState().showCreateModal).toBe(false);
  });

  it("returns null on error", async () => {
    const api = await import("../api/strategies");
    vi.mocked(api.createStrategy).mockRejectedValue(new Error("create fail"));

    const result = await createStrategy({ name: "New Strategy", strategy_type: "orb" });
    expect(result).toBeNull();
    expect(getStrategiesState().error).toBe("create fail");
  });
});

describe("updateStrategy", () => {
  restoreSandbox();

  it("updates strategy and closes edit modal", async () => {
    const api = await import("../api/strategies");
    const updated = createMockStrategy({ name: "Updated" });
    vi.mocked(api.updateStrategy).mockResolvedValue({
      status: "ok",
      message: "updated",
      strategy: updated,
    });
    vi.mocked(api.listStrategies).mockResolvedValue({ strategies: [updated], count: 1 });

    const result = await updateStrategy(1, { name: "Updated" });
    expect(result).toEqual(updated);
    expect(getStrategiesState().showEditModal).toBe(false);
    expect(getStrategiesState().editingStrategy).toBeNull();
  });

  it("returns null on error", async () => {
    const api = await import("../api/strategies");
    vi.mocked(api.updateStrategy).mockRejectedValue(new Error("update fail"));

    const result = await updateStrategy(1, { name: "Updated" });
    expect(result).toBeNull();
    expect(getStrategiesState().error).toBe("update fail");
  });
});

describe("deleteStrategyAction", () => {
  restoreSandbox();

  it("deletes strategy and clears selection", async () => {
    const api = await import("../api/strategies");
    vi.mocked(api.deleteStrategy).mockResolvedValue({ status: "ok", message: "deleted" });
    vi.mocked(api.listStrategies).mockResolvedValue({ strategies: [], count: 0 });

    const result = await deleteStrategyAction(1);
    expect(result).toBe(true);
    expect(getStrategiesState().selectedStrategy).toBeNull();
  });

  it("returns false on error", async () => {
    const api = await import("../api/strategies");
    vi.mocked(api.deleteStrategy).mockRejectedValue(new Error("delete fail"));

    const result = await deleteStrategyAction(1);
    expect(result).toBe(false);
    expect(getStrategiesState().error).toBe("delete fail");
  });
});
