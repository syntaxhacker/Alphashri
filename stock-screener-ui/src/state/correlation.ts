import { createSubscriber } from "./createSubscriber";
import { fetchCorrelation } from "../api/correlation";
import type { CorrelationDataPoint, CorrelationMeta } from "../api/correlation";

const { subscribe, notify } = createSubscriber();
export { subscribe, notify };

/** Axis symbols from the last response (`response.symbols`); indexes matrix rows/cols and chart series. */
export let symbols: string[] = [];
/** Symbols sent in the last request; kept for input chips so a dropped symbol stays editable/retryable. */
export let requestedSymbols: string[] = [];
export let droppedSymbols: string[] = [];
export let pairCounts: (number | null)[][] = [];
export let warning: string | null = null;
export let method: string | null = null;
export let cached: boolean | null = null;
export let timeframe: "daily" | "intraday" = "daily";
export let period = 90;
let periodUnit: "days" | "minutes" = "days";
export let matrix: (number | null)[][] | null = null;
export let normalized: Record<string, CorrelationDataPoint[]> | null = null;
export let meta: CorrelationMeta | null = null;
export let isLoading = false;
export let error: string | null = null;

export function setSymbols(s: string[]) {
  requestedSymbols = s;
  symbols = s;
  notify();
}

export function addSymbol(symbol: string) {
  if (!requestedSymbols.includes(symbol)) {
    requestedSymbols = [...requestedSymbols, symbol];
    symbols = requestedSymbols;
    notify();
  }
}

export function removeSymbol(symbol: string) {
  requestedSymbols = requestedSymbols.filter((s) => s !== symbol);
  symbols = requestedSymbols;
  notify();
}

export function setTimeframe(tf: "daily" | "intraday") {
  timeframe = tf;
  notify();
}

export function setPeriod(p: number) {
  period = p;
  notify();
}

export function setPeriodUnit(u: "days" | "minutes") {
  periodUnit = u;
  notify();
}

export function setIsLoading(loading: boolean) {
  isLoading = loading;
  notify();
}

export function setError(err: string | null) {
  error = err;
  notify();
}

export function setCorrelationData(data: {
  matrix: (number | null)[][];
  symbols?: string[];
  dropped_symbols?: string[];
  pair_counts?: (number | null)[][];
  method?: string | null;
  cached?: boolean | null;
  warning?: string | null;
  normalized: Record<string, CorrelationDataPoint[]>;
  meta: CorrelationMeta;
}) {
  matrix = data.matrix;
  // The response axis wins over the requested list: a dropped symbol must not
  // shift matrix labels. Requested symbols stay in `requestedSymbols`.
  symbols = data.symbols ?? requestedSymbols;
  droppedSymbols = data.dropped_symbols ?? [];
  pairCounts = data.pair_counts ?? [];
  method = data.method ?? null;
  cached = data.cached ?? null;
  warning = data.warning ?? null;
  normalized = data.normalized;
  meta = data.meta;
  notify();
}

// The deep-linked tab, the Calculate button and a Compare landing can all fire
// this fetch. Only the newest request may publish: a slower, older response
// must not overwrite its data, error or loading state.
let requestGeneration = 0;

export async function fetchCorrelationData() {
  const generation = ++requestGeneration;
  const requested = requestedSymbols.length ? [...requestedSymbols] : [...symbols];
  setIsLoading(true);
  setError(null);
  try {
    const response = await fetchCorrelation({
      symbols: requested,
      timeframe,
      period,
      period_unit: periodUnit,
    });
    if (generation !== requestGeneration) return;
    setCorrelationData({
      matrix: response.matrix,
      symbols: response.symbols ?? requested,
      dropped_symbols: response.dropped_symbols ?? [],
      pair_counts: response.pair_counts ?? [],
      method: response.method ?? null,
      cached: response.cached ?? null,
      warning: response.warning ?? null,
      normalized: response.normalized,
      meta: response.meta,
    });
    setError(null);
  } catch (err) {
    if (generation !== requestGeneration) return;
    setError(err instanceof Error ? err.message : "Failed to fetch correlation data");
  } finally {
    if (generation === requestGeneration) {
      setIsLoading(false);
    }
  }
}
