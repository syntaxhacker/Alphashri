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
    selectedChartSymbol: null,
    tradeHistory: null,
    tradeHistorySymbol: null,
    tradeHistoryBySymbol: new Map(),
    results: null,
    ...overrides,
  };
}

const rawTrade = {
  entry_price: 100, exit_price: 110, entry_time: "2025-06-15T09:30:00",
  exit_time: "2025-06-15T10:00:00", quantity: 10, gross_pnl: 100,
  gross_pnl_pct: 1, trading_costs: 5, net_pnl: 95, net_pnl_pct: 0.95,
  exit_reason: "TP", hold_duration_minutes: 30, date: "2025-06-15",
  side: "LONG", or_high: 105, or_low: 95,
};

const markerTrade = (id: number, netPnl: number) =>
  ({ trade_id: id, type: "entry", trade: { net_pnl: netPnl } }) as any;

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
    expect(setState).toHaveBeenCalledWith(expect.objectContaining({ selectedChartSymbol: "INFY" }));
    actions.setSelectedChartSymbol(null);
    expect(setState).toHaveBeenLastCalledWith(expect.objectContaining({ selectedChartSymbol: null }));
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
      trades: [rawTrade],
      visuals: { overlays: [] },
      pattern_overlays: [{ trade_id: 1, patterns: [] }],
      rsi: { period: 14, data: [1, 2, 3] },
      timeframe: 1440,
      total_candles: 42,
      date_range: { start: "2025-06-01", end: "2025-06-30" },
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
    // Every stored field survives: only buildChartData's own outputs change.
    expect(stored.visuals).toEqual({ overlays: [] });
    expect(stored.pattern_overlays).toEqual([{ trade_id: 1, patterns: [] }]);
    expect(stored.rsi).toEqual({ period: 14, data: [1, 2, 3] });
    expect(stored.timeframe).toBe(1440);
    expect(stored.total_candles).toBe(42);
    expect(stored.date_range).toEqual({ start: "2025-06-01", end: "2025-06-30" });
  });

  it("setChartDataBatch converts raw trades against real candles when present", () => {
    const candles = [
      {
        time: "2025-06-15T09:30", date: "2025-06-15", time_str: "09:30",
        open: 100, high: 106, low: 99, close: 105, volume: 1000,
      },
      {
        time: "2025-06-15T10:00", date: "2025-06-15", time_str: "10:00",
        open: 105, high: 111, low: 104, close: 110, volume: 1200,
      },
    ];
    actions.setChartDataBatch({ NETWEB: { symbol: "NETWEB", candles, trades: [rawTrade] } as any });
    const stored = patches[0].chartData.get("NETWEB");
    expect(stored.candles).toHaveLength(2);
    expect(stored.total_candles).toBe(2);
    expect(stored.date_range).toEqual({ start: "2025-06-15", end: "2025-06-15" });
    // Marker indices resolve against the real candle times, not the empty set.
    expect(stored.trades[0].candle_idx).toBe(0);
    expect(stored.trades[1].candle_idx).toBe(1);
  });

  it("setChartDataBatch detects marker trades independently of candles", () => {
    const data = { symbol: "INFY", trades: [markerTrade(1, 10), markerTrade(2, 20)] } as any;
    actions.setChartDataBatch({ INFY: data });
    const stored = patches[0].chartData.get("INFY");
    // Not fed to buildChartData as raw trades; markers stay markers.
    expect(stored.trades).toBe(data.trades);
    expect(stored.candles).toEqual([]);
    expect(mockedChartTradesToTrades).toHaveBeenCalledWith(data.trades);
  });

  it("setChartDataBatch keeps complete built payloads untouched", () => {
    const data = { symbol: "INFY", candles: [], trades: [markerTrade(1, 10)] } as any;
    actions.setChartDataBatch({ INFY: data });
    expect(patches[0].chartData.get("INFY")).toBe(data);
  });

  it("setChartDataBatch keeps trade history per symbol instead of last-symbol-wins", () => {
    actions.setChartDataBatch({
      INFY: { symbol: "INFY", candles: [], trades: [markerTrade(1, 10)] } as any,
      TCS: { symbol: "TCS", candles: [], trades: [markerTrade(2, 20)] } as any,
    });
    const bySymbol = patches[0].tradeHistoryBySymbol as Map<string, any[]>;
    expect(bySymbol.get("INFY")).toEqual([{ id: 1, net_pnl: 10 }]);
    expect(bySymbol.get("TCS")).toEqual([{ id: 2, net_pnl: 20 }]);
  });

  it("setChartDataBatch clears a symbol's stale rows on empty refetch", () => {
    actions.setChartDataBatch({ INFY: { symbol: "INFY", candles: [], trades: [markerTrade(1, 10)] } as any });
    actions.setChartDataBatch({ INFY: { symbol: "INFY", candles: [], trades: [] } as any });
    const bySymbol = patches[1].tradeHistoryBySymbol as Map<string, any[]>;
    expect(bySymbol.get("INFY")).toEqual([]);
  });

  it("a late chart-data write for another symbol cannot steal the pair", () => {
    actions.setChartDataBatch({ INFY: { symbol: "INFY", candles: [], trades: [markerTrade(1, 10)] } as any });
    actions.setSelectedChartSymbol("INFY");
    actions.setChartData("TCS", { symbol: "TCS", trades: [markerTrade(2, 20)] } as any);
    const last = patches[patches.length - 1];
    expect(last.tradeHistorySymbol).toBe("INFY");
    expect(last.tradeHistory).toEqual([{ id: 1, net_pnl: 10 }]);
    expect((last.tradeHistoryBySymbol as Map<string, any[]>).get("TCS")).toEqual([{ id: 2, net_pnl: 20 }]);
  });

  it("setTradeHistory stores per symbol and projects onto the chart symbol", () => {
    actions.setSelectedChartSymbol("INFY");
    actions.setTradeHistory([{ id: 9 } as any], "TCS");
    const last = patches[patches.length - 1];
    expect((last.tradeHistoryBySymbol as Map<string, any[]>).get("TCS")).toEqual([{ id: 9 }]);
    expect(last.tradeHistorySymbol).toBe("INFY");
    expect(last.tradeHistory).toBeNull();
  });

  it("setTradeHistory(null, null) clears the per-symbol store", () => {
    actions.setChartDataBatch({ INFY: { symbol: "INFY", candles: [], trades: [markerTrade(1, 10)] } as any });
    actions.setTradeHistory(null, null);
    expect(patches[patches.length - 1]).toMatchObject({
      tradeHistoryBySymbol: new Map(),
      tradeHistory: null,
      tradeHistorySymbol: null,
    });
  });

  it("setChartData sets tradeHistory via chartTradesToTrades when trades exist", () => {
    const data = { symbol: "INFY", trades: [markerTrade(1, 100)] } as any;
    actions.setChartData("INFY", data);
    expect(mockedChartTradesToTrades).toHaveBeenCalledWith(data.trades);
    expect(patches[0].tradeHistory).toEqual([{ id: 1, net_pnl: 100 }]);
    expect(patches[0].tradeHistorySymbol).toBe("INFY");
    expect(patches[0].chartData).toBeInstanceOf(Map);
    expect(state.chartData.has("INFY")).toBe(true);
  });

  it("passes canonical results[0].trade_list as fallback for blank nested-trade markers", async () => {
    const actual = await vi.importActual<typeof import("../../api/chartBuilder")>("../../api/chartBuilder");
    mockedChartTradesToTrades.mockImplementation(actual.chartTradesToTrades);
    const canonical = [{ ...rawTrade, trade_id: 1, side: "LONG" }] as any[];
    const blankMarkers = [
      { trade_id: 1, type: "entry", time: "2025-06-15T09:30", date: "2025-06-15", price: 100, trade: {} },
      { trade_id: 1, type: "exit", time: "2025-06-15T10:00", date: "2025-06-15", price: 110, trade: {} },
    ] as any[];
    state.results = [{ symbol: "INFY", trade_list: canonical }] as any;

    actions.setChartData("INFY", { symbol: "INFY", trades: blankMarkers } as any);

    expect(mockedChartTradesToTrades).toHaveBeenCalledWith(blankMarkers, canonical);
    expect(patches[0].tradeHistory).toEqual([
      expect.objectContaining({ entry_price: 100, exit_price: 110, net_pnl: 95, side: "LONG" }),
    ]);
  });

  it("setChartData keeps previous tradeHistory when a non-current symbol has no trades", () => {
    state.tradeHistory = [{ id: 1 }];
    state.tradeHistorySymbol = "OLD";
    state.tradeHistoryBySymbol = new Map([["OLD", [{ id: 1 }]]]);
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
