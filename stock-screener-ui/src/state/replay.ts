import { createFieldSubscriber } from "./createSubscriber";
import { onSessionReset } from "./session";
import { deepEqual } from "../utils/equality";
import type {
  ReplayConfig,
  ReplayProgress,
  ReplayTrade,
  ReplayOpenPosition,
  ReplayORLevels,
  ReplayPivotLevels,
  Replay52WLevel,
  ReplayEMAData,
  ReplaySummary,
  ReplayCandle,
  ReplayChartOptions,
  ReplayState,
} from "../types/replay";

type ReplayField = keyof ReplayState;

const { subscribe, subscribeToFields, notify } = createFieldSubscriber<ReplayField>();

const defaultChartOptions: ReplayChartOptions = {
  show_orb_zones: false,
  show_pivot_levels: false,
  show_52w_high: false,
  show_ema: false,
  show_markers: false,
  show_all_trades: false,
};

const initialState = {
  config: {
    date: "",
    end_date: "",
    strategy: "ALL",
    symbols: [],
    refresh_cache: false,
    bot_uuid: "",
  } as ReplayConfig,
  isRunning: false,
  progress: null as ReplayProgress | null,
  trades: [] as ReplayTrade[],
  openPositions: [] as ReplayOpenPosition[],
  orLevels: [] as ReplayORLevels[],
  pivotLevels: [] as ReplayPivotLevels[],
  high52wLevels: [] as Replay52WLevel[],
  emaData: {} as Record<string, ReplayEMAData>,
  summary: null as ReplaySummary | null,
  candlesBySymbol: {} as Record<string, ReplayCandle[]>,
  selectedSymbol: "",
  strategyFilter: "ALL",
  error: null as string | null,
  retryAfterMs: null as number | null,
  totalCandles: 0,
  totalSymbols: 0,
  chartOptions: defaultChartOptions,
  highlightedTradeId: null as number | null,
};

const ALL_FIELDS = Object.keys(initialState) as ReplayField[];

let state: ReplayState = { ...initialState };

export function getReplayState() {
  return state;
}

/** Global subscription — fires on every notify (kept for existing callers). */
export function subscribeToReplay(callback: () => void) {
  return subscribe(callback);
}

/** Field-scoped subscription — only fires when one of `fields` changes. */
export function subscribeToReplayFields(fields: readonly ReplayField[], callback: () => void) {
  return subscribeToFields(fields, callback);
}

let batchDepth = 0;
const pendingFields = new Set<ReplayField>();

/** Coalesce several store writes into one notification (still applies state synchronously). */
export function batchReplayUpdates(fn: () => void) {
  batchDepth++;
  try {
    fn();
  } finally {
    batchDepth--;
    if (batchDepth === 0 && pendingFields.size > 0) {
      const fields = [...pendingFields];
      pendingFields.clear();
      notify(fields);
    }
  }
}

function update(partial: Partial<ReplayState>) {
  // Progress frames arrive per candle during a run; an equal frame (or a
  // repeated scalar write) must not wake every replay subscriber.
  const changed: Partial<ReplayState> = {};
  const fields: ReplayField[] = [];
  for (const field of Object.keys(partial) as ReplayField[]) {
    if (Object.is(state[field], partial[field])) continue;
    if (field === "progress" && deepEqual(state.progress, partial.progress)) continue;
    (changed as Record<string, unknown>)[field] = partial[field];
    fields.push(field);
  }
  if (fields.length === 0) return;
  state = { ...state, ...changed };
  if (batchDepth > 0) {
    for (const field of fields) pendingFields.add(field);
    return;
  }
  notify(fields);
}

export function setConfig(config: Partial<ReplayConfig>) {
  update({ config: { ...state.config, ...config } });
}

export function startRunning() {
  update({
    isRunning: true,
    trades: [],
    openPositions: [],
    orLevels: [],
    pivotLevels: [],
    high52wLevels: [],
    emaData: {},
    summary: null,
    progress: null,
    error: null,
    retryAfterMs: null,
    candlesBySymbol: {},
    selectedSymbol: "",
  });
}

export function stopRunning() {
  update({ isRunning: false });
}

export function addTrade(trade: Omit<ReplayTrade, "id">) {
  const id = state.trades.length + 1;
  update({ trades: [...state.trades, { ...trade, id }] });
}

export function addOpenPosition(position: Omit<ReplayOpenPosition, "id">) {
  const id = state.openPositions.length + 1;
  update({ openPositions: [...state.openPositions, { ...position, id }] });
}

export function closeOpenPosition(symbol: string, strategy: string) {
  update({
    openPositions: state.openPositions.filter(
      (p) => !(p.symbol === symbol && p.strategy === strategy),
    ),
  });
}

export function setProgress(progress: ReplayProgress | null) {
  update({ progress });
}

export function setSummary(summary: ReplaySummary) {
  update({ summary });
}

export function addCandles(symbol: string, candles: ReplayCandle[]) {
  const existing = state.candlesBySymbol[symbol] || [];
  update({
    candlesBySymbol: {
      ...state.candlesBySymbol,
      [symbol]: [...existing, ...candles],
    },
  });
}

export function addORLevels(levels: ReplayORLevels) {
  update({ orLevels: [...state.orLevels, levels] });
}

export function addPivotLevels(levels: ReplayPivotLevels) {
  update({ pivotLevels: [...state.pivotLevels, levels] });
}

export function add52WLevel(level: Replay52WLevel) {
  update({ high52wLevels: [...state.high52wLevels, level] });
}

export function setEMAData(data: ReplayEMAData) {
  update({ emaData: { ...state.emaData, [data.symbol]: data } });
}

export function setSelectedSymbol(symbol: string) {
  update({ selectedSymbol: symbol });
}

export function setStrategyFilter(filter: string) {
  update({ strategyFilter: filter });
}

export function setChartOptions(options: Partial<ReplayChartOptions>) {
  update({ chartOptions: { ...state.chartOptions, ...options } });
}

export function setHighlightedTrade(tradeId: number | null) {
  if (tradeId !== null) {
    const trade = state.trades.find((t) => t.id === tradeId);
    if (trade) {
      // One notification for both slices while still routing through
      // autoToggleOverlays (preserves its contract and callers' spies).
      batchReplayUpdates(() => {
        update({ highlightedTradeId: tradeId });
        autoToggleOverlays(trade.strategy);
      });
      return;
    }
  }
  update({ highlightedTradeId: tradeId });
}

export function autoToggleOverlays(_strategy: string) {
  update({
    chartOptions: {
      ...state.chartOptions,
      show_all_trades: false,
    },
  });
}

export function setError(error: string | null, retryAfterMs: number | null = null) {
  update({ error, retryAfterMs, isRunning: false });
}

export function setTotals(symbols: number, candles: number) {
  update({ totalSymbols: symbols, totalCandles: candles });
}

export function reset() {
  state = { ...initialState };
  if (batchDepth > 0) {
    for (const field of ALL_FIELDS) pendingFields.add(field);
    return;
  }
  pendingFields.clear();
  notify(ALL_FIELDS);
}

onSessionReset(reset);
