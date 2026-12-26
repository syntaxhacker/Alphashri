import type {
  CandleData,
  ChartOptions,
  ChartTrade,
  SymbolChartData,
  Trade,
} from "../../types/backtest";
import { buildChartData, chartTradesToTrades } from "../../api/chartBuilder";

type RawCandles = Parameters<typeof buildChartData>[1];
type RawTrades = Parameters<typeof buildChartData>[2];

export type BacktestStateGetter = () => {
  chartData: Map<string, SymbolChartData>;
  chartOptions: ChartOptions;
  selectedChartSymbol: string | null;
  tradeHistory: Trade[] | null;
  tradeHistorySymbol: string | null;
  tradeHistoryBySymbol: Map<string, Trade[]>;
  results?: any[] | null;
};

export type BacktestStateSetter = (patch: Record<string, any>) => void;

type ChartState = ReturnType<BacktestStateGetter>;

export type TradeHistoryProjection = {
  tradeHistory: Trade[] | null;
  tradeHistorySymbol: string | null;
};

const EMPTY_RAW_CANDLES: RawCandles = { index: [], open: [], high: [], low: [], close: [], volume: [] };

/**
 * Rebuild the builder's raw candle arrays from already-formatted candles so a
 * raw trade payload converts against the real candle index. Only when the
 * payload has no candles do we synthesize the empty set.
 */
function rawCandlesFrom(candles: CandleData[] | undefined): RawCandles {
  if (!Array.isArray(candles) || candles.length === 0) return EMPTY_RAW_CANDLES;
  const raw: RawCandles = { index: [], open: [], high: [], low: [], close: [], volume: [] };
  for (const c of candles) {
    raw.index.push(c.time || (c.date && c.time_str ? `${c.date}T${c.time_str}` : ""));
    raw.open.push(c.open);
    raw.high.push(c.high);
    raw.low.push(c.low);
    raw.close.push(c.close);
    raw.volume.push(c.volume);
  }
  return raw;
}

/**
 * A built trade marker is the `{type, trade}` envelope; the raw producer trade
 * is a flat record. Marker shape alone identifies a built payload.
 */
function isChartTradeMarker(t: unknown): t is ChartTrade {
  return t != null && typeof t === "object" && "trade" in t && "type" in t;
}

/**
 * M-10: history-loaded chart_data is the RAW producer shape
 * `{ trades: flatRawTrade[], visuals }` (stored verbatim by save_backtest_result),
 * not the built SymbolChartData the run path seeds. Convert raw payloads with
 * the same buildChartData the single-run path uses, against the payload's real
 * candles when it has them (empty set only when it has none) so marker
 * candle_idx still lines up. Built payloads - marker trades, with or without
 * candles - pass through untouched.
 */
function toSymbolChartData(symbol: string, data: SymbolChartData): SymbolChartData {
  const trades = (data as { trades?: unknown }).trades;
  const tradesArr = Array.isArray(trades) ? trades : [];
  const isBuilt =
    tradesArr.length > 0
      ? tradesArr.every(isChartTradeMarker)
      : Array.isArray((data as { candles?: unknown }).candles);
  if (isBuilt) {
    // Complete built payloads pass through by identity; a marker payload
    // without the built envelope's candle/trade arrays gets the empty ones
    // every chart consumer indexes unconditionally.
    const hasCandles = Array.isArray((data as { candles?: unknown }).candles);
    const hasTrades = Array.isArray(trades);
    if (hasCandles && hasTrades) return data;
    return { ...data, candles: hasCandles ? data.candles : [], trades: hasTrades ? tradesArr : [] };
  }
  const candles = (data as { candles?: CandleData[] }).candles;
  const converted = buildChartData(
    symbol,
    rawCandlesFrom(candles),
    tradesArr as RawTrades,
    data.orb_zones ?? undefined,
  );
  const hasCandles = Array.isArray(candles) && candles.length > 0;
  return {
    // Fields buildChartData cannot derive (pattern_overlays, rsi, timeframe…)
    // survive from the stored payload; converted wins only where it has real
    // knowledge, and the extras below keep stored values it would blank.
    ...data,
    ...converted,
    ...(Array.isArray(data.pivot_levels) && data.pivot_levels.length ? { pivot_levels: data.pivot_levels } : {}),
    ...(Array.isArray(data.week52_levels) && data.week52_levels.length ? { week52_levels: data.week52_levels } : {}),
    ...(data.visuals ? { visuals: data.visuals } : {}),
    ...(data.date_range && !hasCandles ? { date_range: data.date_range } : {}),
    ...(data.total_candles && !hasCandles ? { total_candles: data.total_candles } : {}),
  };
}

/**
 * The flat tradeHistory/tradeHistorySymbol pair stays public (BacktestPage
 * reads it), but it is a projection of the per-symbol store onto the chart
 * symbol - a late chart-data write for another symbol can no longer steal it.
 * With no chart symbol selected it falls back to the last written symbol.
 */
export function projectTradeHistory(s: ChartState): TradeHistoryProjection {
  const symbol = s.selectedChartSymbol ?? s.tradeHistorySymbol ?? null;
  if (!symbol) return { tradeHistory: null, tradeHistorySymbol: null };
  return {
    tradeHistory: s.tradeHistoryBySymbol.get(symbol) ?? null,
    tradeHistorySymbol: symbol,
  };
}

function tradesFor(data: SymbolChartData, fallbackTrades?: Trade[]): Trade[] {
  const markers = Array.isArray(data.trades) ? data.trades : [];
  if (markers.length === 0) return [];
  return fallbackTrades
    ? chartTradesToTrades(markers, fallbackTrades)
    : chartTradesToTrades(markers);
}

function canonicalTrades(s: ChartState): Trade[] | undefined {
  const list = (s.results?.[0] as { trade_list?: unknown } | undefined)?.trade_list;
  return Array.isArray(list) ? (list as Trade[]) : undefined;
}

/**
 * New per-symbol store + the re-projected public pair. `fallbackSymbol` keeps
 * the legacy pair behavior before any chart selection exists (last symbol with
 * trades); it is ignored once a chart symbol is selected.
 */
function tradeHistoryPatch(
  s: ChartState,
  tradeHistoryBySymbol: Map<string, Trade[]>,
  fallbackSymbol?: string,
): Record<string, any> {
  const base: ChartState =
    fallbackSymbol && !s.selectedChartSymbol
      ? { ...s, tradeHistorySymbol: fallbackSymbol }
      : s;
  return {
    tradeHistoryBySymbol,
    ...projectTradeHistory({ ...base, tradeHistoryBySymbol }),
  };
}

export function createChartActions(getState: BacktestStateGetter, setState: BacktestStateSetter) {
  function setShowCharts(show: boolean) {
    setState({ showCharts: show });
  }

  function setSelectedChartSymbol(symbol: string | null) {
    const s = getState();
    setState({
      selectedChartSymbol: symbol,
      ...projectTradeHistory({ ...s, selectedChartSymbol: symbol }),
    });
  }

  function setChartDataBatch(dataMap: Record<string, SymbolChartData>) {
    const s = getState();
    const newChartData = new Map(s.chartData);
    const tradeHistoryBySymbol = new Map(s.tradeHistoryBySymbol);
    let lastWithTrades: string | undefined;
    for (const [symbol, data] of Object.entries(dataMap)) {
      const converted = toSymbolChartData(symbol, data);
      newChartData.set(symbol, converted);
      // Every symbol keeps its own trades: no last-symbol-wins overwrite.
      const trades = tradesFor(converted, canonicalTrades(s));
      tradeHistoryBySymbol.set(symbol, trades);
      if (trades.length > 0) lastWithTrades = symbol;
    }
    setState({
      chartData: newChartData,
      chartLoading: false,
      ...tradeHistoryPatch(s, tradeHistoryBySymbol, lastWithTrades),
    });
  }

  function setChartData(symbol: string, data: SymbolChartData) {
    const s = getState();
    const converted = toSymbolChartData(symbol, data);
    const newChartData = new Map(s.chartData);
    newChartData.set(symbol, converted);
    const tradeHistoryBySymbol = new Map(s.tradeHistoryBySymbol);
    const trades = tradesFor(converted, canonicalTrades(s));
    tradeHistoryBySymbol.set(symbol, trades);
    setState({
      chartData: newChartData,
      chartLoading: false,
      ...tradeHistoryPatch(s, tradeHistoryBySymbol, trades.length > 0 ? symbol : undefined),
    });
  }

  /**
   * Explicit trade-history write (BacktestPage seeds it from chart data).
   * `null` symbol clears the per-symbol store; otherwise only that symbol's
   * entry changes and the public pair re-projects onto the chart symbol.
   */
  function setTradeHistory(trades: Trade[] | null, symbol: string | null) {
    const s = getState();
    if (!symbol) {
      setState({ tradeHistoryBySymbol: new Map(), tradeHistory: null, tradeHistorySymbol: null });
      return;
    }
    const tradeHistoryBySymbol = new Map(s.tradeHistoryBySymbol);
    tradeHistoryBySymbol.set(symbol, trades ?? []);
    setState(tradeHistoryPatch(s, tradeHistoryBySymbol, symbol));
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
    setTradeHistory,
  };
}
