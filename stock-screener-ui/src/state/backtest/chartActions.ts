import type { SymbolChartData, ChartOptions } from "../../types/backtest";
import { buildChartData, chartTradesToTrades } from "../../api/chartBuilder";

export type BacktestStateGetter = () => {
  chartData: Map<string, SymbolChartData>;
  chartOptions: ChartOptions;
  tradeHistory: any;
  tradeHistorySymbol: string | null;
};

export type BacktestStateSetter = (patch: Record<string, any>) => void;

const EMPTY_RAW_CANDLES = { index: [], open: [], high: [], low: [], close: [], volume: [] };

/**
 * M-10: history-loaded chart_data is the RAW producer shape
 * `{ trades: flatRawTrade[], visuals }` (stored verbatim by save_backtest_result),
 * not the built SymbolChartData the run path seeds. Convert raw payloads with
 * the same buildChartData the single-run path uses, with an empty candle set:
 * the stored payload carries no candles anywhere, so the chart honestly shows
 * its empty state instead of fabricating bars, while the trade markers become
 * real ChartTrades the trades panel can consume. Built payloads (candles
 * array + marker trades) pass through untouched.
 */
function toSymbolChartData(symbol: string, data: SymbolChartData): SymbolChartData {
  const trades = (data as { trades?: unknown })?.trades;
  const tradesArr = Array.isArray(trades) ? trades : [];
  const isBuilt =
    Array.isArray((data as { candles?: unknown }).candles) &&
    tradesArr.every(
      (t) =>
        t != null &&
        typeof t === "object" &&
        "trade" in (t as Record<string, unknown>) &&
        "type" in (t as Record<string, unknown>),
    );
  if (isBuilt) return data;
  const converted = buildChartData(symbol, EMPTY_RAW_CANDLES, tradesArr as never, data.orb_zones ?? undefined);
  return {
    ...converted,
    ...(Array.isArray(data.pivot_levels) && data.pivot_levels.length ? { pivot_levels: data.pivot_levels } : {}),
    ...(Array.isArray(data.week52_levels) && data.week52_levels.length ? { week52_levels: data.week52_levels } : {}),
    ...(data.visuals ? { visuals: data.visuals } : {}),
  };
}

export function createChartActions(getState: BacktestStateGetter, setState: BacktestStateSetter) {
  function setShowCharts(show: boolean) {
    setState({ showCharts: show });
  }

  function setSelectedChartSymbol(symbol: string | null) {
    setState({ selectedChartSymbol: symbol });
  }

  function setChartDataBatch(dataMap: Record<string, SymbolChartData>) {
    const s = getState();
    const newChartData = new Map(s.chartData);
    let tradeHistory = s.tradeHistory;
    let tradeHistorySymbol = s.tradeHistorySymbol;
    for (const [symbol, data] of Object.entries(dataMap)) {
      const converted = toSymbolChartData(symbol, data);
      newChartData.set(symbol, converted);
      // Mirror sequential setChartData: non-empty trades win (last symbol with
      // trades), and an empty refetch of the current symbol clears stale rows.
      if (converted.trades && converted.trades.length > 0) {
        tradeHistory = chartTradesToTrades(converted.trades);
        tradeHistorySymbol = symbol;
      } else if (symbol === tradeHistorySymbol) {
        tradeHistory = [];
      }
    }
    setState({
      chartData: newChartData,
      chartLoading: false,
      tradeHistory,
      tradeHistorySymbol,
    });
  }

  function setChartData(symbol: string, data: SymbolChartData) {
    const s = getState();
    const newChartData = new Map(s.chartData);
    newChartData.set(symbol, data);

    let tradeHistory = s.tradeHistory;
    let tradeHistorySymbol = s.tradeHistorySymbol;
    if (data.trades && data.trades.length > 0) {
      tradeHistory = chartTradesToTrades(data.trades);
      tradeHistorySymbol = symbol;
    } else if (symbol === s.tradeHistorySymbol) {
      // Refetch for the current symbol returned no trades — clear the stale list.
      tradeHistory = [];
    }

    setState({
      chartData: newChartData,
      chartLoading: false,
      tradeHistory,
      tradeHistorySymbol,
    });
  }

  function setChartLoading(loading: boolean) {
    setState({ chartLoading: loading });
  }

  function setChartOptions(options: Partial<ChartOptions>) {
    const s = getState();
    setState({ chartOptions: { ...s.chartOptions, ...options } });
  }

  return {
    setShowCharts,
    setSelectedChartSymbol,
    setChartDataBatch,
    setChartData,
    setChartLoading,
    setChartOptions,
  };
}
