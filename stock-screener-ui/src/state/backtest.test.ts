import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  DEFAULT_DAYS,
  getState,
  getBacktestState,
  subscribe,
  setCurrentView,
  setStrategies,
  setVariations,
  setSelectedVariationId,
  setSelectedVariation,
  setSelectedStrategy,
  setSelectedSymbols,
  addSymbol,
  removeSymbol,
  setParam,
  setParams,
  setDays,
  setIncludeCosts,
  setResults,
  setRunning,
  setProgress,
  setError,
  setShowCharts,
  setSelectedChartSymbol,
  setChartDataBatch,
  setChartLoading,
  setChartOptions,
  setTradeHistory,
  resetBacktestState,
  triggerRerender,
  backtestConfigSignature,
  DEFAULT_BACKTEST_CONFIG_SIGNATURE,
  isBacktestUrlConfigPinned,
  pinBacktestUrlConfig,
  unpinBacktestUrlConfigIfEdited,
  resetBacktestForHomeNav,
} from "./backtest";
import type {
  BacktestResult,
  BacktestTotals,
  SymbolChartData,
  Trade,
} from "../types/backtest";

vi.mock("../api/chartBuilder", () => ({
  chartTradesToTrades: vi.fn().mockReturnValue([]),
}));

describe("backtest state", () => {
  beforeEach(() => {
    resetBacktestState();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("has correct initial state", () => {
    resetBacktestState();
    const state = getState();
    expect(state.currentView).toBe("screener");
    expect(state.strategies).toEqual([]);
    expect(state.strategiesLoading).toBe(false);
    expect(state.variations).toEqual([]);
    expect(state.selectedVariation).toBeNull();
    expect(state.selectedStrategy).toBe("orb");
    expect(state.selectedSymbols).toEqual(["NETWEB", "SBILIFE"]);
    expect(DEFAULT_DAYS).toBe(2190);
    expect(state.days).toBe(DEFAULT_DAYS);
    expect(state.includeCosts).toBe(true);
    expect(state.results).toBeNull();
    expect(state.totals).toBeNull();
    expect(state.isRunning).toBe(false);
    expect(state.progress).toEqual({ current: 0, total: 0, message: "", running: false });
    expect(state.showCharts).toBe(true);
    expect(state.selectedChartSymbol).toBeNull();
    expect(state.chartData).toEqual(new Map());
    expect(state.chartLoading).toBe(false);
    expect(state.error).toBeNull();
  });

  it("initial params contain orb defaults", () => {
    resetBacktestState();
    const state = getState();
    expect(state.params.or_minutes).toBe(45);
    expect(state.params.timeframe).toBe("5");
    // Backend orb get_params defaults (generated table).
    expect(state.params.sl_pct).toBe(1.0);
    expect(state.params.take_profit_pct).toBe(1.2);
    expect(state.params.breakout_buffer_pct).toBe(0.3);
    expect(state.params.trade_size).toBe(100);
    expect(state.params.cooldown_bars).toBe(3);
    expect(state.params.enable_shorts).toBe(false);
  });

  it("chart options have correct defaults", () => {
    resetBacktestState();
    const state = getState();
    expect(state.chartOptions.show_orb_zones).toBe(true);
    expect(state.chartOptions.show_entry_markers).toBe(true);
    expect(state.chartOptions.show_exit_markers).toBe(true);
    expect(state.chartOptions.show_sl_tp_lines).toBe(true);
    expect(state.chartOptions.date_range).toBe("all");
  });
});

describe("subscribe", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("returns unsubscribe function", () => {
    const unsub = subscribe(vi.fn());
    expect(typeof unsub).toBe("function");
    unsub();
  });

  it("triggerRerender notifies subscribers", () => {
    const cb = vi.fn();
    const unsub = subscribe(cb);
    triggerRerender();
    expect(cb).toHaveBeenCalledTimes(1);
    unsub();
  });
});

describe("setCurrentView", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("updates currentView", () => {
    setCurrentView("backtest");
    expect(getState().currentView).toBe("backtest");
  });
});

describe("setStrategies", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("updates strategies and sets loading false", () => {
    setStrategies([{ id: "orb", name: "ORB", description: "", params: [] }]);
    const state = getState();
    expect(state.strategies).toHaveLength(1);
    expect(state.strategiesLoading).toBe(false);
  });
});

describe("setVariations", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("updates variations", () => {
    const variations = [
      {
        id: "v1",
        internal_id: 1,
        name: "Var 1",
        strategy_type: "orb",
        description: "",
        is_template: false,
        is_default: true,
      },
    ];
    setVariations(variations);
    expect(getState().variations).toEqual(variations);
  });
});

describe("setSelectedVariationId", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("sets variation id directly without param mapping", () => {
    setSelectedVariationId("v1");
    expect(getState().selectedVariation).toBe("v1");
  });

  it("normalizes a known legacy UUID to its short id", () => {
    setVariations([{
      id: "uuid-orb",
      internal_id: 11,
      name: "ORB",
      strategy_type: "ORB",
      description: "",
      is_template: false,
      is_default: true,
    }]);
    setSelectedVariationId("uuid-orb");
    expect(getState().selectedVariation).toBe("11");
    expect(getState().selectedStrategy).toBe("orb");
  });

  it("accepts null", () => {
    setSelectedVariationId(null);
    expect(getState().selectedVariation).toBeNull();
  });
});

describe("setSelectedVariation", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("maps orb variation params correctly", () => {
    const variations = [
      {
        id: "v1",
        internal_id: 1,
        name: "ORB 30min",
        strategy_type: "ORB",
        description: "",
        is_template: false,
        is_default: true,
        or_minutes: 30,
        sl_pct: 0.5,
        tp_pct: 2.0,
        max_positions: 3,
        timeframe: "5",
        trade_size: 200,
        cooldown_bars: 2,
        enable_shorts: true,
      },
    ];
    setVariations(variations);
    setSelectedVariation("v1");

    const state = getState();
    expect(state.selectedVariation).toBe("1");
    expect(state.selectedStrategy).toBe("orb");
    expect(state.params.or_minutes).toBe(30);
    // DB sl_pct/tp_pct land on the backend get_params keys (sl_pct /
    // take_profit_pct for orb); max_positions is not a backend orb param.
    expect(state.params.sl_pct).toBe(0.5);
    expect(state.params.take_profit_pct).toBe(2.0);
    expect(state.params.max_positions).toBeUndefined();
    expect(state.params.breakout_buffer_pct).toBe(0.3);
    expect(state.params.timeframe).toBe("5");
    expect(state.params.trade_size).toBe(200);
    expect(state.params.cooldown_bars).toBe(2);
    expect(state.params.enable_shorts).toBe(true);
  });

  it("maps sr_breakout variation params", () => {
    const variations = [
      {
        id: "v2",
        internal_id: 2,
        name: "SR Breakout",
        strategy_type: "sr_breakout",
        description: "",
        is_template: false,
        is_default: true,
        breakout_buffer_pct: 0.2,
        pivot_type: "fibonacci",
        sl_pct: 0.8,
        tp_pct: 2.5,
        max_positions: 2,
        trade_size: 150,
      },
    ];
    setVariations(variations);
    setSelectedVariation("v2");

    const state = getState();
    expect(state.selectedStrategy).toBe("sr_breakout");
    expect(state.params.breakout_buffer_pct).toBe(0.2);
    expect(state.params.pivot_type).toBe("fibonacci");
    expect(state.params.stop_loss_pct).toBe(0.8);
    expect(state.params.take_profit_pct).toBe(2.5);
    // max_positions is not a backend sr_breakout param (get_params), so the
    // DB variation field no longer merges into run params.
    expect(state.params.max_positions).toBeUndefined();
    expect(state.params.trade_size).toBe(150);
  });

  it("maps 52w_chaser variation params", () => {
    const variations = [
      {
        id: "v3",
        internal_id: 3,
        name: "52W Chaser",
        strategy_type: "52w_chaser",
        description: "",
        is_template: false,
        is_default: true,
        entry_threshold_pct: 2.5,
        sl_pct: 4.0,
        tp_pct: 6.0,
        enable_trailing_stop: true,
        trailing_stop_pct: 2.5,
        trailing_activation_pct: 1.5,
        max_holding_days: 20,
        cooldown_days: 15,
        trade_size: 300,
        enable_filters: true,
      },
    ];
    setVariations(variations);
    setSelectedVariation("v3");

    const state = getState();
    expect(state.selectedStrategy).toBe("52w_chaser");
    expect(state.params.entry_threshold_pct).toBe(2.5);
    expect(state.params.stop_loss_pct).toBe(4.0);
    expect(state.params.take_profit_pct).toBe(6.0);
    expect(state.params.enable_trailing_stop).toBe(true);
    expect(state.params.trailing_stop_pct).toBe(2.5);
    expect(state.params.trailing_activation_pct).toBe(1.5);
    expect(state.params.max_holding_days).toBe(20);
    expect(state.params.cooldown_days).toBe(15);
    expect(state.params.trade_size).toBe(300);
    expect(state.params.enable_filters).toBe(true);
  });

  it("maps 52w_target variation params", () => {
    const variations = [
      {
        id: "v4",
        internal_id: 4,
        name: "52W Target",
        strategy_type: "52w_target",
        description: "",
        is_template: false,
        is_default: true,
        entry_threshold_pct: 1.5,
        sl_pct: 3.0,
        trailing_stop_pct: 1.0,
        max_holding_days: 10,
        cooldown_days: 5,
        trade_size: 250,
      },
    ];
    setVariations(variations);
    setSelectedVariation("v4");

    const state = getState();
    expect(state.selectedStrategy).toBe("52w_target");
    expect(state.params.entry_threshold_pct).toBe(1.5);
    expect(state.params.stop_loss_pct).toBe(3.0);
    expect(state.params.trailing_stop_pct).toBe(1.0);
    expect(state.params.max_holding_days).toBe(10);
    expect(state.params.cooldown_days).toBe(5);
    expect(state.params.trade_size).toBe(250);
  });

  it("falls back to defaults for missing variation params", () => {
    const variations = [
      {
        id: "v5",
        internal_id: 5,
        name: "ORB Minimal",
        strategy_type: "ORB",
        description: "",
        is_template: false,
        is_default: true,
        or_minutes: 30,
      },
    ];
    setVariations(variations);
    setSelectedVariation("v5");

    const state = getState();
    expect(state.params.or_minutes).toBe(30);
    // Backend orb get_params defaults (sl_pct 1.0 / take_profit_pct 1.2).
    expect(state.params.sl_pct).toBe(1.0);
    expect(state.params.take_profit_pct).toBe(1.2);
    expect(state.params.breakout_buffer_pct).toBe(0.3);
    expect(state.params.trade_size).toBe(100);
  });

  it("selects a known variation by its short id and maps strategy/params", () => {
    setVariations([{
      id: "v1",
      internal_id: 1,
      name: "ORB 30min",
      strategy_type: "ORB",
      description: "",
      is_template: false,
      is_default: true,
      or_minutes: 30,
      sl_pct: 0.5,
    }]);
    setSelectedVariation("1");
    const state = getState();
    expect(state.selectedVariation).toBe("1");
    expect(state.selectedStrategy).toBe("orb");
    expect(state.params.or_minutes).toBe(30);
    expect(state.params.sl_pct).toBe(0.5);
  });

  it("sets only variation id when variation not found", () => {
    setVariations([]);
    setSelectedVariation("nonexistent");
    const state = getState();
    expect(state.selectedVariation).toBe("nonexistent");
  });

  it("merges seeded C04 params_json into run params without leaking locked", () => {
    const seeded = {
      risk_reward: "1:2",
      min_day_return_pct: 1.0,
      exit_on_reverse_cross: false,
      trail_arm_pct: 0.2,
      trail_giveback_pct: 0.1,
      timeframe: 5,
      trade_size: 100,
      cooldown_bars: 3,
      capital: 100000,
      locked: true,
    };
    setVariations([{
      id: "v-c04",
      internal_id: 42,
      name: "Locked EMA 9/21 (1:2)",
      strategy_type: "ema_cross",
      description: "",
      is_template: true,
      is_default: false,
      params_json: seeded,
    }]);
    setSelectedVariation("42");

    const state = getState();
    expect(state.selectedVariation).toBe("42");
    expect(state.selectedStrategy).toBe("ema_cross");
    expect(state.params.risk_reward).toBe("1:2");
    expect(state.params.min_day_return_pct).toBe(1.0);
    expect(state.params.exit_on_reverse_cross).toBe(false);
    expect(state.params.trail_arm_pct).toBe(0.2);
    expect(state.params.trail_giveback_pct).toBe(0.1);
    expect(state.params.timeframe).toBe(5);
    expect(state.params.trade_size).toBe(100);
    expect(state.params.cooldown_bars).toBe(3);
    expect(state.params.capital).toBe(100000);
    expect(state.params.ema_fast_period).toBe(9);
    expect(state.params.ema_slow_period).toBe(21);
    expect(state.params.enable_shorts).toBe(false);
    expect(state.params.locked).toBeUndefined();
  });

  it("accepts params_json as a JSON string and keeps parity for variations without params_json", () => {
    setVariations([{
      id: "v-c04-str",
      internal_id: 43,
      name: "Locked EMA 9/21 (1:2)",
      strategy_type: "ema_cross",
      description: "",
      is_template: true,
      is_default: false,
      params_json: JSON.stringify({ risk_reward: "1:2", capital: 250000, locked: true }),
    }, {
      id: "v-plain",
      internal_id: 44,
      name: "EMA 8/20",
      strategy_type: "ema_cross",
      description: "",
      is_template: false,
      is_default: false,
      ema_fast_period: 8,
      ema_slow_period: 20,
    }]);
    setSelectedVariation("43");
    expect(getState().params.risk_reward).toBe("1:2");
    expect(getState().params.capital).toBe(250000);
    expect(getState().params.locked).toBeUndefined();

    setSelectedVariation("44");
    const plain = getState().params;
    expect(plain.ema_fast_period).toBe(8);
    expect(plain.ema_slow_period).toBe(20);
    expect(plain.risk_reward).toBeUndefined();
    expect(plain.capital).toBeUndefined();
    expect(plain.locked).toBeUndefined();
    expect(plain.min_day_return_pct).toBe(1.0);
  });
});

describe("setSelectedStrategy", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("resets params to strategy defaults", () => {
    setSelectedStrategy("sr_breakout");
    const state = getState();
    expect(state.selectedStrategy).toBe("sr_breakout");
    expect(state.selectedVariation).toBeNull();
    expect(state.params.pivot_type).toBe("classic");
    expect(state.params.breakout_buffer_pct).toBe(0.1);
  });

  it("resets params when switching from orb to 52w_chaser", () => {
    setSelectedStrategy("orb");
    expect(getState().params.or_minutes).toBeDefined();
    setSelectedStrategy("52w_chaser");
    const state = getState();
    expect(state.params.or_minutes).toBeUndefined();
    expect(state.params.entry_threshold_pct).toBe(3.0);
  });
});

describe("addSymbol / removeSymbol", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("addSymbol adds to selectedSymbols", () => {
    addSymbol("TCS");
    expect(getState().selectedSymbols).toContain("TCS");
  });

  it("addSymbol does not add duplicates", () => {
    addSymbol("TCS");
    addSymbol("TCS");
    expect(getState().selectedSymbols.filter((s) => s === "TCS")).toHaveLength(1);
  });

  it("removeSymbol removes from selectedSymbols", () => {
    addSymbol("TCS");
    removeSymbol("TCS");
    expect(getState().selectedSymbols).not.toContain("TCS");
  });

  it("removeSymbol does nothing for non-existent symbol", () => {
    removeSymbol("NONEXISTENT");
    expect(getState().selectedSymbols).toEqual(["NETWEB", "SBILIFE"]);
  });
});

describe("setSelectedSymbols", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("replaces selected symbols", () => {
    setSelectedSymbols(["RELIANCE", "TCS"]);
    expect(getState().selectedSymbols).toEqual(["RELIANCE", "TCS"]);
  });
});

describe("setParam / setParams", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("setParam updates a single param", () => {
    setParam("or_minutes", 60);
    expect(getState().params.or_minutes).toBe(60);
  });

  it("setParams replaces all params", () => {
    setParams({ or_minutes: 30, stop_loss_pct: 1.0 });
    const state = getState();
    expect(state.params.or_minutes).toBe(30);
    expect(state.params.stop_loss_pct).toBe(1.0);
  });
});

describe("setDays / setIncludeCosts", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("setDays updates days", () => {
    setDays(90);
    expect(getState().days).toBe(90);
  });

  it("setIncludeCosts updates includeCosts", () => {
    setIncludeCosts(false);
    expect(getState().includeCosts).toBe(false);
  });
});

describe("results management", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("setResults updates results and resets chart/trade state", () => {
    const results: BacktestResult[] = [
      {
        symbol: "RELIANCE",
        trades: 10,
        wins: 6,
        losses: 4,
        win_rate: 60,
        gross_pnl: 5000,
        total_costs: 500,
        net_pnl: 4500,
        pf: 1.8,
        tp_exits: 5,
        sl_exits: 3,
        eod_exits: 2,
      },
    ];
    const totals: BacktestTotals = {
      gross_pnl: 5000,
      total_costs: 500,
      net_pnl: 4500,
      trades: 10,
      win_rate: 60,
    };

    setResults(results, totals);
    const state = getState();
    expect(state.results).toEqual(results);
    expect(state.totals).toEqual(totals);
    expect(state.isRunning).toBe(false);
    expect(state.chartData).toEqual(new Map());
    expect(state.selectedChartSymbol).toBeNull();
    expect(state.tradeHistory).toBeNull();
  });
});

describe("setRunning / setProgress / setError", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("setRunning updates isRunning and progress.running", () => {
    setRunning(true);
    const state = getState();
    expect(state.isRunning).toBe(true);
    expect(state.progress.running).toBe(true);
  });

  it("setProgress merges progress", () => {
    setProgress({ current: 5, total: 10, message: "running..." });
    const state = getState();
    expect(state.progress.current).toBe(5);
    expect(state.progress.total).toBe(10);
    expect(state.progress.message).toBe("running...");
    expect(state.progress.running).toBe(false);
  });

  it("silences a duplicate progress frame instead of notifying every subscriber", () => {
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);
    try {
      setProgress({ current: 3, total: 8, message: "Loading NETWEB" });
      expect(listener).toHaveBeenCalledTimes(1);
      const frame = getState().progress;

      // The poll re-delivers the same frame between two symbol completions:
      // same values must keep the slice identity and skip the fan-out.
      setProgress({ current: 3, total: 8, message: "Loading NETWEB" });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(getState().progress).toBe(frame);

      setProgress({ current: 4, total: 8, message: "Loading NETWEB" });
      expect(listener).toHaveBeenCalledTimes(2);
      expect(getState().progress).not.toBe(frame);
    } finally {
      unsubscribe();
    }
  });

  it("setError sets error and stops running", () => {
    setRunning(true);
    setError("test error");
    const state = getState();
    expect(state.error).toBe("test error");
    expect(state.isRunning).toBe(false);
  });
});

describe("chart management", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("setShowCharts updates showCharts", () => {
    setShowCharts(false);
    expect(getState().showCharts).toBe(false);
  });

  it("setSelectedChartSymbol updates selectedChartSymbol", () => {
    setSelectedChartSymbol("RELIANCE");
    expect(getState().selectedChartSymbol).toBe("RELIANCE");
  });

  it("setChartDataBatch adds chart data", () => {
    const data: SymbolChartData = {
      symbol: "RELIANCE",
      candles: [],
      orb_zones: [],
      pivot_levels: [],
      week52_levels: [],
      trades: [],
      date_range: { start: "2025-01-01", end: "2025-06-01" },
      total_candles: 100,
      total_trades: 5,
    };
    setChartDataBatch({ RELIANCE: data });
    expect(getState().chartData.get("RELIANCE")).toEqual(data);
    expect(getState().chartLoading).toBe(false);
  });

  it("setChartLoading updates chartLoading", () => {
    setChartLoading(true);
    expect(getState().chartLoading).toBe(true);
  });

  it("setChartOptions merges options", () => {
    setChartOptions({ show_orb_zones: false });
    const state = getState();
    expect(state.chartOptions.show_orb_zones).toBe(false);
    expect(state.chartOptions.show_entry_markers).toBe(true);
  });
});

describe("setTradeHistory", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("setTradeHistory updates trade history", () => {
    setTradeHistory([], "RELIANCE");
    const state = getState();
    expect(state.tradeHistory).toEqual([]);
    expect(state.tradeHistorySymbol).toBe("RELIANCE");
    expect(state.tradeHistoryBySymbol.get("RELIANCE")).toEqual([]);
  });

  it("keeps each symbol's trades and projects the selected chart symbol", () => {
    const a = [{ net_pnl: 1 } as Trade];
    const b = [{ net_pnl: 2 } as Trade];
    setTradeHistory(a, "AAA");
    setTradeHistory(b, "BBB");
    // No chart selection yet: the pair follows the last write (legacy view).
    expect(getState().tradeHistorySymbol).toBe("BBB");
    expect(getState().tradeHistory).toEqual(b);

    setSelectedChartSymbol("AAA");
    expect(getState().tradeHistorySymbol).toBe("AAA");
    expect(getState().tradeHistory).toEqual(a);

    setSelectedChartSymbol("BBB");
    expect(getState().tradeHistorySymbol).toBe("BBB");
    expect(getState().tradeHistory).toEqual(b);
  });

  it("a batch chart write for another symbol cannot overwrite the pair", () => {
    setTradeHistory([{ net_pnl: 1 } as Trade], "AAA");
    setSelectedChartSymbol("AAA");
    setChartDataBatch({
      BBB: {
        symbol: "BBB",
        candles: [],
        trades: [{ trade_id: 1, type: "entry", trade: { net_pnl: 2 } }],
      } as unknown as SymbolChartData,
    });
    const state = getState();
    expect(state.tradeHistorySymbol).toBe("AAA");
    expect(state.tradeHistory).toEqual([{ net_pnl: 1 }]);
    expect(state.tradeHistoryBySymbol.has("BBB")).toBe(true);
  });

  it("setResults clears the per-symbol store", () => {
    setTradeHistory([{ net_pnl: 1 } as Trade], "AAA");
    setResults([], { gross_pnl: 0, total_costs: 0, net_pnl: 0, trades: 0, win_rate: 0 });
    const state = getState();
    expect(state.tradeHistoryBySymbol.size).toBe(0);
    expect(state.tradeHistory).toBeNull();
    expect(state.tradeHistorySymbol).toBeNull();
  });
});

describe("resetBacktestState", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("resets all state except currentView", () => {
    setCurrentView("backtest");
    addSymbol("TCS");
    setRunning(true);
    setError("err");

    resetBacktestState();
    const state = getState();
    expect(state.currentView).toBe("backtest");
    expect(state.selectedSymbols).toEqual(["NETWEB", "SBILIFE"]);
    expect(state.isRunning).toBe(false);
    expect(state.error).toBeNull();
  });
});

describe("getBacktestState", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("returns same state as getState", () => {
    expect(getBacktestState()).toBe(getState());
  });
});

describe("backtest URL config pin", () => {
  beforeEach(() => {
    resetBacktestState();
  });

  it("resets unpinned session state on home nav and keeps pinned state", () => {
    setSelectedStrategy("ema_cross");
    setSelectedSymbols(["CUPID"]);
    resetBacktestForHomeNav();
    expect(getState().selectedStrategy).toBe("orb");
    expect(getState().selectedSymbols).toEqual(["NETWEB", "SBILIFE"]);

    setSelectedStrategy("ema_cross");
    setSelectedSymbols(["CUPID"]);
    pinBacktestUrlConfig(backtestConfigSignature(getState()));
    expect(isBacktestUrlConfigPinned()).toBe(true);
    resetBacktestForHomeNav();
    expect(getState().selectedStrategy).toBe("ema_cross");

    unpinBacktestUrlConfigIfEdited(backtestConfigSignature(getState()));
    expect(isBacktestUrlConfigPinned()).toBe(true);
    setSelectedSymbols(["TCS"]);
    unpinBacktestUrlConfigIfEdited(backtestConfigSignature(getState()));
    expect(isBacktestUrlConfigPinned()).toBe(false);
    resetBacktestForHomeNav();
    expect(getState().selectedStrategy).toBe("orb");
    expect(backtestConfigSignature(getState())).toBe(DEFAULT_BACKTEST_CONFIG_SIGNATURE);
  });

  it("unpins on resetBacktestState", () => {
    pinBacktestUrlConfig(backtestConfigSignature(getState()));
    resetBacktestState();
    expect(isBacktestUrlConfigPinned()).toBe(false);
  });
});
