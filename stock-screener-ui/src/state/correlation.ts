import { createFieldSubscriber } from "./createSubscriber";
import { fetchCorrelation } from "../api/correlation";
import type { CorrelationDataPoint, CorrelationMeta } from "../api/correlation";

type CorrelationField =
  | "symbols"
  | "requestedSymbols"
  | "droppedSymbols"
  | "pairCounts"
  | "warning"
  | "method"
  | "cached"
  | "timeframe"
  | "period"
  | "periodUnit"
  | "matrix"
  | "normalized"
  | "meta"
  | "isLoading"
  | "error";

const { subscribe, subscribeToFields, notify } = createFieldSubscriber<CorrelationField>();
export { subscribe, subscribeToFields, notify };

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
  notify(["symbols", "requestedSymbols"]);
}

export function addSymbol(symbol: string) {
  if (!requestedSymbols.includes(symbol)) {
    requestedSymbols = [...requestedSymbols, symbol];
    symbols = requestedSymbols;
    notify(["symbols", "requestedSymbols"]);
  }
}

export function removeSymbol(symbol: string) {
  requestedSymbols = requestedSymbols.filter((s) => s !== symbol);
  symbols = requestedSymbols;
  notify(["symbols", "requestedSymbols"]);
}

export function setTimeframe(tf: "daily" | "intraday") {
  timeframe = tf;
  notify(["timeframe"]);
}

export function setPeriod(p: number) {
  period = p;
  notify(["period"]);
}

export function setPeriodUnit(u: "days" | "minutes") {
  periodUnit = u;
  notify(["periodUnit"]);
}

export function setIsLoading(loading: boolean) {
  isLoading = loading;
  notify(["isLoading"]);
}

export function setError(err: string | null) {
  error = err;
  notify(["error"]);
}

interface CorrelationPayload {
  matrix: (number | null)[][];
  symbols?: string[];
  dropped_symbols?: string[];
  pair_counts?: (number | null)[][];
  method?: string | null;
  cached?: boolean | null;
  warning?: string | null;
  normalized: Record<string, CorrelationDataPoint[]>;
  meta: CorrelationMeta;
}

const CORRELATION_DATA_FIELDS: readonly CorrelationField[] = [
  "matrix",
  "symbols",
  "droppedSymbols",
  "pairCounts",
  "method",
  "cached",
  "warning",
  "normalized",
  "meta",
];

function writeCorrelationData(data: CorrelationPayload): void {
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
}

export function setCorrelationData(data: CorrelationPayload) {
  writeCorrelationData(data);
  notify(CORRELATION_DATA_FIELDS);
}

// The deep-linked tab, the Calculate button and a Compare landing can all fire
// this fetch. Only the newest request may publish: a slower, older response
// must not overwrite its data, error or loading state.
let requestGeneration = 0;

export async function fetchCorrelationData() {
  const generation = ++requestGeneration;
  const requested = requestedSymbols.length ? [...requestedSymbols] : [...symbols];
  // Start and settle each publish one field-scoped notification.
  isLoading = true;
  error = null;
  notify(["isLoading", "error"]);
  try {
    const response = await fetchCorrelation({
      symbols: requested,
      timeframe,
      period,
      period_unit: periodUnit,
    });
    if (generation !== requestGeneration) return;
    writeCorrelationData({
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
    error = null;
    isLoading = false;
    notify([...CORRELATION_DATA_FIELDS, "error", "isLoading"]);
  } catch (err) {
    if (generation !== requestGeneration) return;
    error = err instanceof Error ? err.message : "Failed to fetch correlation data";
    isLoading = false;
    notify(["error", "isLoading"]);
  }
}
