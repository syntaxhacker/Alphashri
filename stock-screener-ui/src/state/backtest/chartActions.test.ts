import { describe, it, expect, vi, beforeEach } from "vitest";
import { createChartActions } from "./chartActions";

vi.mock("../../api/chartBuilder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/chartBuilder")>();
  return {
    ...actual,
    chartTradesToTrades: vi.fn((trades: any[]) => trades.map((t) => ({ id: t.trade_id, ...t.trade }))),
  };
});

import { chartTradesToTrades } from "../../api/chartBuilder";

const mockedChartTradesToTrades = vi.mocked(chartTradesToTrades);

function makeState(overrides: any = {}) {
  return {
    chartData: new Map([["A", { symbol: "A", trades: [] } as any]]),
    chartOptions: { show_orb_zones: true, show_entry_markers: true, show_exit_markers: true, show_sl_tp_lines: false, date_range: "all" } as any,
    tradeHistory: null,
    tradeHistorySymbol: null,
    ...overrides,
  };
}

describe("chartActions", () => {
  let state: ReturnType<typeof makeState>;
  let patches: Record<string, any>[];
  let getState: any;
  let setState: any;
  let actions: ReturnType<typeof createChartActions>;

  beforeEach(() => {
    vi.clearAllMocks();
    state = makeState();
    patches = [];
    getState = vi.fn(() => state);
    setState = vi.fn((patch: Record<string, any>) => {
      patches.push(patch);
      state = { ...state, ...patch };
    });
    actions = createChartActions(getState, setState);
  });

  it("setShowCharts patches showCharts", () => {
    actions.setShowCharts(true);
    expect(setState).toHaveBeenCalledWith({ showCharts: true });
  });

  it("setSelectedChartSymbol patches symbol", () => {
    actions.setSelectedChartSymbol("INFY");
    expect(setState).toHaveBeenCalledWith({ selectedChartSymbol: "INFY" });
    actions.setSelectedChartSymbol(null);
    expect(setState).toHaveBeenLastCalledWith({ selectedChartSymbol: null });
  });

  it("setChartDataBatch merges into new Map immutably", () => {
    const origMap = state.chartData;
    actions.setChartDataBatch({ B: { symbol: "B" } as any, C: { symbol: "C" } as any });
    expect(setState).toHaveBeenCalledWith(expect.objectContaining({ chartLoading: false }));
    const newMap = patches[0].chartData as Map<string, any>;
    expect(newMap).not.toBe(origMap);
    expect(newMap.get("A")).toBeTruthy();
    expect(newMap.get("B").symbol).toBe("B");
    expect(origMap.has("B")).toBe(false);
  });

  it("setChartDataBatch converts raw producer chart_data to SymbolChartData (M-10)", () => {
    // History-stored shape: { trades: flat raw trades, visuals } — no candles,
    // no ChartTrade markers (backtest/api.py stores result.chart_data verbatim).
    const raw = {
      trades: [
        {
          entry_price: 100, exit_price: 110, entry_time: "2025-06-15T09:30:00",
          exit_time: "2025-06-15T10:00:00", quantity: 10, gross_pnl: 100,
          gross_pnl_pct: 1, trading_costs: 5, net_pnl: 95, net_pnl_pct: 0.95,
          exit_reason: "TP", hold_duration_minutes: 30, date: "2025-06-15",
          side: "LONG", or_high: 105, or_low: 95,
        },
      ],
      visuals: { overlays: [] },
    } as any;
    actions.setChartDataBatch({ NETWEB: raw });
    const stored = patches[0].chartData.get("NETWEB");
    expect(Array.isArray(stored.candles)).toBe(true);
    expect(stored.candles).toEqual([]);
    expect(Array.isArray(stored.orb_zones)).toBe(true);
    expect(Array.isArray(stored.pivot_levels)).toBe(true);
    expect(Array.isArray(stored.week52_levels)).toBe(true);
    expect(stored.symbol).toBe("NETWEB");
    expect(stored.total_trades).toBe(1);
    expect(stored.trades).toHaveLength(2);
    expect(stored.trades[0]).toMatchObject({ type: "entry", trade_id: 1, trade: { net_pnl: 95 } });
    expect(stored.trades[1]).toMatchObject({ type: "exit", trade_id: 1 });
    expect(stored.visuals).toEqual({ overlays: [] });
  });

  it("setChartDataBatch updates tradeHistory like sequential setChartData", () => {
    state.tradeHistory = [{ id: 0 }];
    state.tradeHistorySymbol = "OLD";
    const withTrades = {
      symbol: "INFY",
      candles: [],
      trades: [{ trade_id: 1, type: "entry", trade: { net_pnl: 100 } }],
    } as any;
    const noTrades = { symbol: "TCS", candles: [], trades: [] } as any;
    actions.setChartDataBatch({ INFY: withTrades, TCS: noTrades });
    expect(patches).toHaveLength(1);
    expect(patches[0].tradeHistory).toEqual([{ id: 1, net_pnl: 100 }]);
    expect(patches[0].tradeHistorySymbol).toBe("INFY");
    expect(patches[0].chartData.get("INFY")).toBe(withTrades);
    expect(patches[0].chartData.get("TCS")).toBe(noTrades);
  });

  it("setChartDataBatch clears stale tradeHistory when current symbol is refetched empty", () => {
    state.tradeHistory = [{ id: 7 }];
    state.tradeHistorySymbol = "INFY";
    actions.setChartDataBatch({ INFY: { symbol: "INFY", candles: [], trades: [] } as any });
    expect(patches[0].tradeHistory).toEqual([]);
    expect(patches[0].tradeHistorySymbol).toBe("INFY");
  });

  it("setChartData sets tradeHistory via chartTradesToTrades when trades exist", () => {
    const data = { symbol: "INFY", trades: [{ trade_id: 1, trade: { net_pnl: 100 } }] } as any;
    actions.setChartData("INFY", data);
    expect(mockedChartTradesToTrades).toHaveBeenCalledWith(data.trades);
    expect(patches[0].tradeHistory).toEqual([{ id: 1, net_pnl: 100 }]);
    expect(patches[0].tradeHistorySymbol).toBe("INFY");
    expect(patches[0].chartData).toBeInstanceOf(Map);
    expect(state.chartData.has("INFY")).toBe(true);
  });

  it("setChartData keeps previous tradeHistory when trades empty", () => {
    state.tradeHistory = [{ id: 1 }];
    state.tradeHistorySymbol = "OLD";
    const data = { symbol: "INFY", trades: [] } as any;
    actions.setChartData("INFY", data);
    expect(patches[0].tradeHistory).toEqual([{ id: 1 }]);
    expect(patches[0].tradeHistorySymbol).toBe("OLD");
    expect(mockedChartTradesToTrades).not.toHaveBeenCalled();
  });

  it("setChartLoading patches loading flag", () => {
    actions.setChartLoading(true);
    expect(setState).toHaveBeenCalledWith({ chartLoading: true });
    actions.setChartLoading(false);
    expect(setState).toHaveBeenLastCalledWith({ chartLoading: false });
  });

  it("setChartOptions merges partially and immutably", () => {
    const origOptions = state.chartOptions;
    actions.setChartOptions({ show_orb_zones: false });
    expect(patches[0].chartOptions).toEqual(expect.objectContaining({ show_orb_zones: false, show_entry_markers: true }));
    expect(patches[0].chartOptions).not.toBe(origOptions);
    expect(origOptions.show_orb_zones).toBe(true);
  });

  it("does not mutate original chartData Map", () => {
    const before = new Map(state.chartData);
    actions.setChartDataBatch({ X: { symbol: "X" } as any });
    expect(before.has("X")).toBe(false);
    expect(state.chartData.has("X")).toBe(true);
  });
});
