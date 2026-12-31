/**
 * Chart order-book depth store (`GET /api/chart/depth/{symbol}`).
 *
 * Each load owns one generation and one AbortController: switching symbols,
 * stopping or hiding the tab aborts the superseded flight and makes its late
 * response/error a no-op, so a stale book can never paint over the current
 * symbol. A failed refresh retains the last frame and marks it `stale` instead
 * of fabricating an empty book.
 */

import { isAbortError } from "../api/apiError";
import { fetchChartDepth, type ChartDepthResponse } from "../api/chartDepth";
import { createSubscriber } from "./createSubscriber";
import { isMarketOpenNow } from "./holidays";

export interface ChartDepthState {
  data: ChartDepthResponse | null;
  symbol: string | null;
  loading: boolean;
  error: string | null;
  stale: boolean;
}

export interface ChartDepthStore extends ChartDepthState {
  subscribe: (callback: () => void) => () => void;
  getState: () => ChartDepthState;
  load: (symbol: string) => Promise<void>;
  refresh: () => Promise<void>;
  stop: () => void;
  clear: () => void;
  startPolling: (intervalMs?: number) => void;
  stopPolling: () => void;
}

const DEFAULT_POLL_INTERVAL_MS = 5000;
const FALLBACK_ERROR = "Failed to load chart depth";

const { subscribe, notify } = createSubscriber();
export { subscribe };
export const subscribeToChartDepth = subscribe;

let generation = 0;
let controller: AbortController | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
let visibilityListening = false;

function initialState(): ChartDepthState {
  return { data: null, symbol: null, loading: false, error: null, stale: false };
}

export const chartDepthStore: ChartDepthStore = {
  ...initialState(),
  subscribe,
  getState: () => getChartDepthState(),
  load,
  refresh,
  stop,
  clear,
  startPolling,
  stopPolling,
};

export function getChartDepthState(): ChartDepthState {
  const { data, symbol, loading, error, stale } = chartDepthStore;
  return { data, symbol, loading, error, stale };
}

function patch(next: Partial<ChartDepthState>): void {
  let changed = false;
  if ("data" in next && !Object.is(chartDepthStore.data, next.data)) {
    chartDepthStore.data = next.data ?? null;
    changed = true;
  }
  if ("symbol" in next && !Object.is(chartDepthStore.symbol, next.symbol)) {
    chartDepthStore.symbol = next.symbol ?? null;
    changed = true;
  }
  if ("loading" in next && !Object.is(chartDepthStore.loading, next.loading)) {
    chartDepthStore.loading = Boolean(next.loading);
    changed = true;
  }
  if ("error" in next && !Object.is(chartDepthStore.error, next.error)) {
    chartDepthStore.error = next.error ?? null;
    changed = true;
  }
  if ("stale" in next && !Object.is(chartDepthStore.stale, next.stale)) {
    chartDepthStore.stale = Boolean(next.stale);
    changed = true;
  }
  if (changed) notify();
}

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : FALLBACK_ERROR;
}

function abortInFlight(): void {
  generation += 1;
  controller?.abort();
  controller = null;
}

function clearPollTimer(): void {
  if (pollTimer != null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function detachVisibility(): void {
  if (visibilityListening && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    visibilityListening = false;
  }
}

function canPoll(): boolean {
  if (!isMarketOpenNow()) return false;
  // In a browser, a hidden tab must not keep spending the depth slice.
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
  return true;
}

function onVisibilityChange(): void {
  if (!canPoll()) {
    stopPolling();
    abortInFlight();
    if (chartDepthStore.loading) patch({ loading: false });
    return;
  }
  startPolling(pollIntervalMs);
}

/** Arm a 5 s (or custom) poll while the market is open and the tab is visible. */
export function startPolling(intervalMs = DEFAULT_POLL_INTERVAL_MS): void {
  stopPolling();
  pollIntervalMs = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : DEFAULT_POLL_INTERVAL_MS;
  if (!canPoll()) return;
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
    visibilityListening = true;
  }
  pollTimer = setInterval(() => {
    if (!canPoll() || !chartDepthStore.symbol) {
      stopPolling();
      return;
    }
    void refresh();
  }, pollIntervalMs);
}

/** Clear the poll interval and its visibility listener without aborting a load. */
export function stopPolling(): void {
  clearPollTimer();
  detachVisibility();
}

/** Abort any in-flight request and ignore its outcome. */
export async function load(symbol: string): Promise<void> {
  const upper = (symbol ?? "").trim().toUpperCase();
  if (!upper) return;
  abortInFlight();
  const token = generation;
  const active = new AbortController();
  controller = active;
  patch({
    symbol: upper,
    loading: true,
    error: null,
    // Retained data from another symbol (or a prior failure) is not current.
    stale: chartDepthStore.stale || (chartDepthStore.data != null && chartDepthStore.data.symbol !== upper),
  });
  try {
    const result = await fetchChartDepth(upper, active.signal);
    if (token !== generation || active.signal.aborted) return;
    patch({ data: result, symbol: upper, loading: false, error: null, stale: false });
  } catch (err) {
    if (token !== generation || active.signal.aborted || isAbortError(err)) return;
    patch({ loading: false, error: errorMessage(err), stale: true });
  } finally {
    if (token === generation && controller === active) controller = null;
  }
}

export function refresh(): Promise<void> {
  const symbol = chartDepthStore.symbol;
  return symbol ? load(symbol) : Promise.resolve();
}

/** Component unmount cleanup: abort the flight and clear the poll timer. */
export function stop(): void {
  stopPolling();
  abortInFlight();
  if (chartDepthStore.loading) patch({ loading: false });
}

export function clear(): void {
  stopPolling();
  abortInFlight();
  patch(initialState());
}

export const __resetChartDepth = clear;
