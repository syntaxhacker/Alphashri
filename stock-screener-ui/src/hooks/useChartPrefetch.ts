/**
 * Intent prefetch for the `/chart/:symbol` route.
 *
 * A table row is hovered (or focused / pressed) before it is clicked, so the
 * frame the chart route will request can already be on the wire - and in the
 * shared dock cache ChartView seeds from - by the time the click lands. The
 * prefetch deliberately asks for the stored-first payload only
 * (`detect_patterns=0`): live detection is the chart's post-paint phase, not
 * something a hover should pay for.
 *
 * Rules:
 * - one request per cache key (a second hover joins the first),
 * - at most `CHART_PREFETCH_MAX_CONCURRENT` requests on the wire,
 * - never in replay mode (`?asof=`/`?from=`), while offline or while hidden,
 * - leaving the row cancels a queued request; a request already on the wire
 *   cannot be aborted through the shared cache API, so it finishes into the
 *   cache (harmless: it is the frame the next open wants anyway).
 */

import { createSignal, onCleanup, type Accessor } from "solid-js";
import {
  DEFAULT_TIMEFRAME,
  getChartPatternsState,
  patternUniverseScope,
} from "@/state/chartPatterns";
import { prefetchSymbolChart } from "@/pages/patterns/patternsFullscreen";
import type { ChartMarket } from "@/utils/chart/time";

/** Hover dwell before the request starts; sweeps across rows stay free. */
export const CHART_PREFETCH_HOVER_DELAY_MS = 120;

/** Simultaneous prefetches (beyond this they queue, newest last). */
export const CHART_PREFETCH_MAX_CONCURRENT = 3;

/** A warmed key is not requested again inside this window. */
const CHART_PREFETCH_RECENT_MS = 15_000;

export interface UseChartPrefetchOptions {
  /** Row symbol (display form - the chart route's own symbol). */
  symbol: Accessor<string>;
  /** Chart market; only `usa` changes the request (and omits the universe). */
  market?: Accessor<ChartMarket | undefined>;
  /** Frame to warm; defaults to the chart route's default (`1D`). */
  timeframe?: Accessor<string | undefined>;
  /** Stored-hit universe scope; defaults to the route/store scope. */
  universe?: Accessor<string | null | undefined>;
  /** Extra gate (e.g. a host that owns its own prefetch). */
  enabled?: Accessor<boolean>;
  /** Hover dwell override; `0` starts immediately. */
  hoverDelayMs?: number;
  /** Warm the lazy chart route module too (default true). */
  warmModule?: boolean;
}

export interface UseChartPrefetchResult {
  /** Row intent. `immediate` skips the dwell (pointerdown). */
  prefetch: (immediate?: boolean) => void;
  /** Pointer/focus left or the row changed: drop a queued request. */
  cancel: () => void;
  /** True while this intent has a queued or running request. */
  active: Accessor<boolean>;
}

interface ChartPrefetchHandle {
  key: string;
  promise: Promise<void>;
  cancel: () => void;
}

interface PrefetchTask {
  key: string;
  run: () => Promise<void>;
  cancelled: boolean;
  settle: () => void;
  handle: ChartPrefetchHandle;
}

const prefetchQueue: PrefetchTask[] = [];
const runningPrefetches = new Set<PrefetchTask>();
const pendingByKey = new Map<string, PrefetchTask>();
const recentlyPrefetched = new Map<string, number>();

function pruneRecent(now: number): void {
  for (const [key, ts] of recentlyPrefetched) {
    if (now - ts < CHART_PREFETCH_RECENT_MS) continue;
    recentlyPrefetched.delete(key);
  }
}

function wasRecentlyPrefetched(key: string): boolean {
  const now = Date.now();
  pruneRecent(now);
  return recentlyPrefetched.has(key);
}

function pumpPrefetchQueue(): void {
  while (
    runningPrefetches.size < CHART_PREFETCH_MAX_CONCURRENT &&
    prefetchQueue.length > 0
  ) {
    const task = prefetchQueue.shift();
    if (!task || task.cancelled) continue;
    runningPrefetches.add(task);
    void task
      .run()
      .catch(() => undefined)
      .finally(() => {
        runningPrefetches.delete(task);
        if (pendingByKey.get(task.key) === task) pendingByKey.delete(task.key);
        recentlyPrefetched.set(task.key, Date.now());
        task.settle();
        pumpPrefetchQueue();
      });
  }
}

function cancelTask(task: PrefetchTask): void {
  task.cancelled = true;
  const queued = prefetchQueue.indexOf(task);
  if (queued < 0) return; // On the wire: it finishes into the cache.
  prefetchQueue.splice(queued, 1);
  if (pendingByKey.get(task.key) === task) pendingByKey.delete(task.key);
  task.settle();
}

function scheduleChartPrefetch(
  key: string,
  run: () => Promise<void>,
): ChartPrefetchHandle {
  const existing = pendingByKey.get(key);
  if (existing) return existing.handle;
  let settle: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const task = {
    key,
    run,
    cancelled: false,
    settle,
  } as PrefetchTask;
  task.handle = {
    key,
    promise,
    cancel: () => cancelTask(task),
  };
  pendingByKey.set(key, task);
  prefetchQueue.push(task);
  pumpPrefetchQueue();
  return task.handle;
}

/** True when `?asof=`/`?from=` puts the session in replay mode. */
export function isChartReplayLocation(search?: string): boolean {
  if (search === undefined && typeof window === "undefined") return false;
  const params = new URLSearchParams(search ?? window.location.search);
  return params.has("asof") || params.has("from");
}

/** Stored-hit universe scope the chart route would use for this URL. */
export function chartPrefetchUniverse(search?: string): string | null {
  const routeUniverse =
    search !== undefined || typeof window !== "undefined"
      ? new URLSearchParams(search ?? window.location.search).get("universe")
      : null;
  return patternUniverseScope(routeUniverse || getChartPatternsState().universe);
}

function documentVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden" && !document.hidden;
}

function online(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

/** Shared gate for every intent source (also exported for hosts/tests). */
export function canChartPrefetch(enabled?: () => boolean): boolean {
  if (enabled && !enabled()) return false;
  if (!online() || !documentVisible()) return false;
  return !isChartReplayLocation();
}

let chartRoutePreload: Promise<unknown> | null = null;
const loadChartRoute = () => import("@/pages/chart/ChartView");
let chartRouteLoader: () => Promise<unknown> = loadChartRoute;

/**
 * Warm the lazy `/chart` route module once per session. A failed load resets
 * the singleton (never wedges later intent) and stays silent: prefetch callers
 * are fire-and-forget and the route's own `lazy()` retries on demand.
 */
export function preloadChartRoute(): Promise<unknown> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (!chartRoutePreload) {
    chartRoutePreload = chartRouteLoader().catch(() => {
      chartRoutePreload = null;
    });
  }
  return chartRoutePreload;
}

/** Test seam: swap the route loader and reset the singleton. */
export function __setChartRouteLoaderForTests(
  loader: (() => Promise<unknown>) | null,
): void {
  chartRouteLoader = loader ?? loadChartRoute;
  chartRoutePreload = null;
}

/** Test-only: module-wide scheduler state must not leak between cases. */
export function __resetChartPrefetchForTests(): void {
  prefetchQueue.length = 0;
  runningPrefetches.clear();
  pendingByKey.clear();
  recentlyPrefetched.clear();
}

/**
 * Own one row's chart-prefetch intent. Call `prefetch` on hover/focus/
 * pointerdown and `cancel` when the pointer or focus leaves.
 */
export function useChartPrefetch(
  options: UseChartPrefetchOptions,
): UseChartPrefetchResult {
  const [active, setActive] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let handle: ChartPrefetchHandle | undefined;

  const clearTimer = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };

  const requestFor = () => {
    const symbol = options.symbol().trim();
    if (!symbol) return null;
    const timeframe = options.timeframe?.() || DEFAULT_TIMEFRAME;
    const market: ChartMarket = options.market?.() === "usa" ? "usa" : "india";
    const universe =
      market === "usa" ? null : options.universe ? options.universe() : chartPrefetchUniverse();
    return {
      symbol,
      timeframe,
      market,
      universe,
      key: `${symbol}|${timeframe}|${market}|${universe ?? ""}`,
    };
  };

  const start = () => {
    timer = undefined;
    if (!canChartPrefetch(options.enabled)) return;
    const request = requestFor();
    if (!request || wasRecentlyPrefetched(request.key)) return;
    handle = scheduleChartPrefetch(request.key, async () => {
      if (options.warmModule !== false) void preloadChartRoute();
      await prefetchSymbolChart(request.symbol, {
        timeframe: request.timeframe,
        detectPatterns: false,
        ...(request.market === "usa" ? { market: request.market } : {}),
        ...(request.universe ? { universe: request.universe } : {}),
      });
    });
    setActive(true);
    const current = handle;
    void current.promise.then(() => {
      if (handle === current) setActive(false);
    });
  };

  const prefetch = (immediate = false) => {
    if (!canChartPrefetch(options.enabled)) return;
    clearTimer();
    const delay = immediate ? 0 : options.hoverDelayMs ?? CHART_PREFETCH_HOVER_DELAY_MS;
    if (delay <= 0) start();
    else timer = setTimeout(start, delay);
  };

  const cancel = () => {
    clearTimer();
    handle?.cancel();
    handle = undefined;
    setActive(false);
  };

  onCleanup(cancel);

  return { prefetch, cancel, active };
}
