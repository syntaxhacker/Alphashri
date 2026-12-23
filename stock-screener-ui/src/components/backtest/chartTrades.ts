import type { SymbolChartData, ChartTrade } from "../../types/backtest";
import type { ReplayTrade } from "../../types/replay";
import { normalizeTime } from "../../utils/ui-helpers";
import type { TradingViewChartHandle } from "../chart/TradingViewChart";
import { canonicalSide } from "./tradeFilters";

/**
 * Trade/chart helpers shared by the Backtest page, its chart tabs and the
 * per-trade views. They live here (not inside BacktestChart) so the page and
 * the lazy trade views can use them without statically pulling the chart
 * component into the route chunk.
 */

/** Chart handles registered by mounted BacktestChart instances, keyed by symbol. */
export const chartHandles = new Map<string, TradingViewChartHandle>();

export interface CandleIndexMaps {
  candleTimeMap: Map<string, number>;
  candleDateMap: Map<string, number>;
  /** First→last candle index for each day, so a day-scoped level can be drawn
   *  only across that day's bars instead of the whole chart. */
  candleDayRangeMap: Map<string, { start: number; end: number }>;
}

// Candle time/date lookup maps are O(n) to build; cache them per chartData.
const candleIndexCache = new WeakMap<SymbolChartData, CandleIndexMaps>();
export function getCandleIndexMaps(chartData: SymbolChartData): CandleIndexMaps {
  let cached = candleIndexCache.get(chartData);
  if (!cached) {
    const candleTimeMap = new Map(chartData.candles.map((c, i) => [normalizeTime(c.time), i]));
    const candleDateMap = new Map<string, number>();
    const candleDayRangeMap = new Map<string, { start: number; end: number }>();
    const record = (key: string | undefined, i: number) => {
      if (!key) return;
      candleDateMap.set(key, i);
      const range = candleDayRangeMap.get(key);
      if (range) range.end = i;
      else candleDayRangeMap.set(key, { start: i, end: i });
    };
    chartData.candles.forEach((c, i) => {
      record(c.date, i);
      record(c.date_raw, i);
    });
    cached = { candleTimeMap, candleDateMap, candleDayRangeMap };
    candleIndexCache.set(chartData, cached);
  }
  return cached;
}

export function findCandleIdx(
  marker: ChartTrade,
  candleTimeMap: Map<string, number>,
  candleDateMap: Map<string, number>,
): number | undefined {
  if (marker.candle_idx !== undefined) return marker.candle_idx;
  const entryTime = normalizeTime(marker.time);
  let idx = candleTimeMap.get(entryTime);
  if (idx === undefined && marker.date) {
    idx = candleDateMap.get(marker.date);
  }
  return idx;
}

function computeZoomRange(
  chartData: SymbolChartData,
  entryMarker: ChartTrade,
  exitMarker: ChartTrade | undefined,
  entryIdx: number,
  exitIdx: number | undefined,
) {
  const totalCandles = chartData.candles.length;
  const entryDate = entryMarker.date || normalizeTime(entryMarker.time).split("T")[0];
  const exitDate =
    exitMarker?.date || (exitMarker ? normalizeTime(exitMarker.time).split("T")[0] : entryDate);
  const isSameDay = entryDate === exitDate;
  const resolvedExitIdx = exitIdx ?? entryIdx;

  let startIdx: number;
  let endIdx: number;

  if (isSameDay) {
    const dayIndices = chartData.candles
      .map((c, idx) => ({ date: c.date, idx }))
      .filter((item) => item.date === entryDate)
      .map((item) => item.idx);

    if (dayIndices.length > 0) {
      startIdx = dayIndices[0];
      endIdx = dayIndices[dayIndices.length - 1];
    } else {
      const padding = 5;
      startIdx = Math.max(0, entryIdx - padding);
      endIdx = Math.min(totalCandles - 1, resolvedExitIdx + padding);
    }
  } else {
    const padding = 3;
    startIdx = Math.max(0, entryIdx - padding);
    endIdx = Math.min(totalCandles - 1, resolvedExitIdx + padding);
  }

  return { startIdx, endIdx, totalCandles };
}

export function zoomToTrade(
  symbol: string,
  tradeNumber: number,
  chartData: SymbolChartData | undefined,
) {
  if (!chartData) return;

  const handle = chartHandles.get(symbol);
  if (!handle) return;

  const entryMarker = chartData.trades.find((t) => t.type === "entry" && t.trade_id === tradeNumber);
  const exitMarker = chartData.trades.find((t) => t.type === "exit" && t.trade_id === tradeNumber);
  if (!entryMarker) return;

  const candleTimeMap = getCandleIndexMaps(chartData).candleTimeMap;
  const candleDateMap = getCandleIndexMaps(chartData).candleDateMap;

  const entryIdx = findCandleIdx(entryMarker, candleTimeMap, candleDateMap);
  const exitIdx = exitMarker ? findCandleIdx(exitMarker, candleTimeMap, candleDateMap) : undefined;
  if (entryIdx === undefined) return;

  const { startIdx, endIdx, totalCandles } = computeZoomRange(
    chartData,
    entryMarker,
    exitMarker,
    entryIdx,
    exitIdx,
  );

  setTimeout(() => {
    handle.zoomToIndexRange(startIdx, endIdx, totalCandles);
  }, 120);
}

export function mapTrades(chartData: SymbolChartData): ReplayTrade[] {
  const entries = new Map<number, ChartTrade>();
  const exits = new Map<number, ChartTrade>();
  for (const t of chartData.trades) {
    if (t.type === "entry") entries.set(t.trade_id, t);
    else if (t.type === "exit") exits.set(t.trade_id, t);
  }
  const out: (ReplayTrade & { sl_price?: number | null; tp_price?: number | null })[] = [];
  for (const [id, entry] of entries) {
    const exit = exits.get(id);
    const ext = entry.trade as typeof entry.trade & { sl_price?: number | null; tp_price?: number | null };
    out.push({
      id,
      strategy: "",
      symbol: chartData.symbol,
      side: canonicalSide(entry.trade.side),
      entry_price: entry.trade.entry_price,
      exit_price: exit?.trade.exit_price ?? entry.trade.exit_price,
      entry_time: entry.trade.entry_time || entry.time,
      exit_time: exit?.trade.exit_time || exit?.time || "",
      pnl: entry.trade.net_pnl,
      net_pnl: entry.trade.net_pnl,
      costs: entry.trade.trading_costs,
      exit_reason: exit?.trade.exit_reason ?? entry.trade.exit_reason,
      quantity: entry.trade.quantity,
      sl_price: ext.sl_price,
      tp_price: ext.tp_price,
    });
  }
  return out.sort((a, b) => (a.entry_time || "").localeCompare(b.entry_time || ""));
}
