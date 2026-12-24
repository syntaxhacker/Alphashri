/**
 * patternsFullscreen.ts — the single fullscreen pattern-chart state machine.
 *
 * Shared by the Patterns page and the global symbol dock (which reaches it
 * through the thin `@/hooks/usePatternFullscreenSolid` adapter). A monotonic
 * request token ensures a stale fetch can never overwrite a newer selection.
 */

import { createSignal, createEffect, onCleanup } from "solid-js";
import type {
  ChartCandle,
  ChartIndicators,
  PatternHitDTO,
  PatternMatrixHitDTO,
  PatternOverlay,
  SRZone,
} from "@/types/chartPatterns";
import { fetchPatternHit, fetchSymbolChart } from "@/api/chartPatterns";
import { MARKET_TIME_ZONE, sessionDateKey, type ChartMarket } from "@/utils/chart/time";
import { fetchQuotes } from "@/api/marketScreener";
import {
  DEFAULT_TIMEFRAME,
  patternUniverseMarket,
  patternUniverseScope,
} from "@/state/chartPatterns";
import { isMarketOpenNow } from "@/state/holidays";
import {
  fullscreenHitKey,
  newestHit,
  sortHitsNewest,
} from "@/components/patterns/FullscreenPatternList";
import { fullscreenDedupeKey } from "@/utils/patterns/fullscreenKey";

export { fullscreenDedupeKey };

/** Payload returned by the symbol-chart endpoint (candles + detected hits). */
export type SymbolChartPayload = Awaited<ReturnType<typeof fetchSymbolChart>>;
const SYMBOL_CHART_CACHE_MS = 60_000;
/**
 * Seed-only age bound. Entries carry a wall-clock write timestamp, not a
 * backend session stamp, so session pinning is impossible from the entry
 * itself: a stale/expired frame may paint for at most this long after it was
 * fetched, and revalidation always fires for it (it is never fresh). 15 min
 * is 15× the 60s fresh window (mirroring the backend TODAY_TTL) — long
 * enough to survive a market-hours cache miss/reopen, short enough that a
 * seed is at most one intraday segment old; seeds carry no live price.
 */
const SYMBOL_CHART_SEED_MAX_AGE_MS = 15 * 60_000;

/** A value that may be supplied live via an accessor (see the page props). */
type Readable<T> = T | (() => T);

function readArg<T>(value: Readable<T>): T {
  return typeof value === "function" ? (value as () => T)() : value;
}

export function fullscreenChartCacheKey(
  symbol: string,
  tf: string,
  phase: "l" | "p",
  options: {
    lookbackBars?: number | null;
    asOf?: string | null;
    fromDate?: string | null;
    market?: ChartMarket | null;
    universe?: string | null;
  },
): string {
  const lookback = options.lookbackBars ?? "d";
  const marketSuffix = options.market ? `|${options.market}` : "";
  // Universe-scoped stored hits must never join/seed from an unscoped frame.
  const universeSuffix = options.universe ? `|u:${options.universe}` : "";
  return `${symbol}|${tf}|${phase}|${lookback}|${options.asOf ?? ""}|${options.fromDate ?? ""}${marketSuffix}${universeSuffix}`;
}

type CachedSymbolChart = { chart: SymbolChartPayload; ts: number };

/**
 * Shared across hook instances: opening a card from a fresh page/mount (or
 * re-opening the same frame) must paint the frame the previous chart already
 * fetched, not drop back to the skeleton.
 */
const symbolChartCache = new Map<string, CachedSymbolChart>();
const SYMBOL_CHART_CACHE_MAX = 200;

/**
 * A payload that appended bars or arrived stale must never be served as
 * fresh: it may seed an instant paint (see `SYMBOL_CHART_SEED_MAX_AGE_MS`),
 * but every open that paints it must still revalidate.
 */
function cacheFreshnessInvalid(chart: SymbolChartPayload): boolean {
  return (
    chart.stale === true ||
    chart.data_source === "cache+tail-failed" ||
    (typeof chart.appended === "number" &&
      Number.isFinite(chart.appended) &&
      chart.appended > 0)
  );
}

/** Only a payload with bars on screen may seed a paint. Zero-candle garbage never does. */
function isSeedUsableChart(chart: SymbolChartPayload): boolean {
  return Array.isArray(chart.candles) && chart.candles.length > 0;
}

/** Drop both cached phases (and every replay window) for one symbol+timeframe. */
function invalidateSymbolChartCache(symbol: string, tf: string): void {
  const prefix = `${symbol}|${tf}|`;
  for (const key of symbolChartCache.keys()) {
    if (key.startsWith(`${prefix}l|`) || key.startsWith(`${prefix}p|`)) {
      symbolChartCache.delete(key);
    }
  }
}

interface CachedSymbolChartEntry {
  chart: SymbolChartPayload;
  /** Fresh = inside the 60s window and not freshness-invalid. Seed-only entries are never fresh. */
  fresh: boolean;
}

function readCachedSymbolChartEntry(key: string): CachedSymbolChartEntry | null {
  const cached = symbolChartCache.get(key);
  if (!cached) return null;
  const age = Date.now() - cached.ts;
  if (age >= SYMBOL_CHART_SEED_MAX_AGE_MS) {
    symbolChartCache.delete(key);
    return null;
  }
  const fresh = age < SYMBOL_CHART_CACHE_MS && !cacheFreshnessInvalid(cached.chart);
  if (!fresh && !isSeedUsableChart(cached.chart)) {
    // Expired or freshness-invalid with no bars to paint: never seed garbage.
    symbolChartCache.delete(key);
    return null;
  }
  return { chart: cached.chart, fresh };
}

/** Fresh-or-seed-usable read: the paint source for opens and timeframe switches. */
function readCachedSymbolChart(key: string): SymbolChartPayload | null {
  return readCachedSymbolChartEntry(key)?.chart ?? null;
}

/** Fresh-only read: the only entries allowed to suppress a fetch (prefetch shortcut). */
function readFreshCachedSymbolChart(key: string): SymbolChartPayload | null {
  const entry = readCachedSymbolChartEntry(key);
  return entry?.fresh ? entry.chart : null;
}

export interface GetCachedSymbolChartOptions {
  timeframe?: string;
  lookbackBars?: number | null;
  asOf?: string | null;
  fromDate?: string | null;
  market?: ChartMarket | null;
  universe?: string | null;
}

/**
 * Synchronous seed reader for other surfaces (the chart route). Keyed exactly
 * like the dock cache (`symbol|tf|phase|lookback|asOf|fromDate[|market]`),
 * preferring phase `p` then `l` — the same preference `loadSymbolChart`
 * uses. Only seed-usable payloads (bars present, inside the seed bound)
 * paint; callers must still revalidate.
 */
export function getCachedSymbolChart(
  symbol: string,
  options: GetCachedSymbolChartOptions = {},
): SymbolChartPayload | null {
  const tf = options.timeframe ?? DEFAULT_TIMEFRAME;
  const cacheOptions = {
    lookbackBars: options.lookbackBars ?? null,
    asOf: options.asOf ?? null,
    fromDate: options.fromDate ?? null,
    market: options.market ?? undefined,
    universe: options.universe ?? undefined,
  };
  for (const phase of ["p", "l"] as const) {
    const chart = readCachedSymbolChart(fullscreenChartCacheKey(symbol, tf, phase, cacheOptions));
    if (chart && isSeedUsableChart(chart)) return chart;
  }
  return null;
}

function writeCachedSymbolChart(key: string, chart: SymbolChartPayload): void {
  if (cacheFreshnessInvalid(chart) && !isSeedUsableChart(chart)) {
    // Tail-failed/stale with nothing to paint: evict rather than cache garbage.
    const [symbol, tf] = key.split("|");
    if (symbol && tf) invalidateSymbolChartCache(symbol, tf);
    else symbolChartCache.delete(key);
    return;
  }
  // Stale/appended payloads with bars are written as seed-only entries:
  // `readCachedSymbolChartEntry` derives freshness from the payload itself,
  // so they paint instantly but never suppress revalidation.
  const now = Date.now();
  symbolChartCache.set(key, { chart, ts: now });
  if (symbolChartCache.size <= SYMBOL_CHART_CACHE_MAX) return;
  // Module-level and long-lived, unlike a per-hook map: drop entries past the
  // seed bound, then the oldest insertions if the bound has not caught up.
  for (const [cachedKey, entry] of symbolChartCache) {
    if (now - entry.ts >= SYMBOL_CHART_SEED_MAX_AGE_MS) symbolChartCache.delete(cachedKey);
  }
  while (symbolChartCache.size > SYMBOL_CHART_CACHE_MAX) {
    const oldest = symbolChartCache.keys().next().value;
    if (oldest === undefined) break;
    symbolChartCache.delete(oldest);
  }
}

/**
 * Fetches currently on the wire, keyed exactly like `symbolChartCache`. A
 * hover preview and the click that pins it are two opens of the same frame;
 * the second must attach to the first request instead of issuing a duplicate.
 */
interface InFlightSymbolChart {
  promise: Promise<SymbolChartPayload>;
  controller: AbortController;
}

const inFlightSymbolCharts = new Map<string, InFlightSymbolChart>();

/**
 * Join a concurrent request for the same cache key. The shared promise owns the
 * cache write, so a token bump (preview → pinned click, or a newer selection)
 * cannot orphan the response and force a third fetch later. One controller is
 * shared by every joiner: aborting it (supersede/close) suppresses the cache
 * write even when the transport ignores the signal and resolves anyway.
 */
function fetchSymbolChartJoined(
  key: string,
  fetcher: (signal: AbortSignal) => Promise<SymbolChartPayload>,
): Promise<SymbolChartPayload> {
  const existing = inFlightSymbolCharts.get(key);
  if (existing && !existing.controller.signal.aborted) return existing.promise;
  const controller = new AbortController();
  const promise = fetcher(controller.signal)
    .then((chart) => {
      if (!controller.signal.aborted) writeCachedSymbolChart(key, chart);
      return chart;
    })
    .finally(() => {
      if (inFlightSymbolCharts.get(key)?.promise === promise) inFlightSymbolCharts.delete(key);
    });
  inFlightSymbolCharts.set(key, { promise, controller });
  return promise;
}

/** Abort one joined request and drop it so a same-key reopen never joins the aborted promise. */
function abortInFlightSymbolChart(key: string): void {
  const entry = inFlightSymbolCharts.get(key);
  if (!entry) return;
  entry.controller.abort();
  if (inFlightSymbolCharts.get(key) === entry) inFlightSymbolCharts.delete(key);
}

/**
 * Keys warmed by a hover/focus prefetch. A click inside the cache TTL may paint
 * the prefetched frame without the usual background revalidation; the marker is
 * consumed once so later opens keep the SWR behaviour.
 */
const prefetchedChartKeys = new Map<string, number>();

function markChartPrefetched(key: string): void {
  prefetchedChartKeys.set(key, Date.now());
}

function consumeChartPrefetch(key: string): boolean {
  const ts = prefetchedChartKeys.get(key);
  if (ts === undefined) return false;
  prefetchedChartKeys.delete(key);
  return Date.now() - ts < SYMBOL_CHART_CACHE_MS;
}

export interface PrefetchSymbolChartOptions {
  timeframe?: string;
  lookbackBars?: number | null;
  /** Market feed to warm (`usa`); absent warms the India default frame. */
  market?: ChartMarket;
  /** True when the host's next open would run live detection (the page). */
  detectPatterns?: boolean;
  /** Stored-hit universe scope; absent warms the unscoped (newest-row) frame. */
  universe?: string;
}

/**
 * Cache-only warm-up for a chart-icon hover/focus. Joins any in-flight request
 * for the same key, writes the shared module cache, and never touches the
 * fullscreen signal or its request token. Best-effort: failures are swallowed.
 */
export function prefetchSymbolChart(
  symbol: string,
  options: PrefetchSymbolChartOptions = {},
): Promise<void> {
  const tf = options.timeframe ?? DEFAULT_TIMEFRAME;
  const lookbackBars = options.lookbackBars ?? null;
  const cacheOptions = {
    ...(lookbackBars != null ? { lookbackBars } : {}),
    ...(options.market ? { market: options.market } : {}),
    ...(options.universe ? { universe: options.universe } : {}),
  };
  const fetchOptions = {
    ...(lookbackBars != null ? { lookbackBars } : {}),
    ...(options.market ? { market: options.market } : {}),
    ...(options.universe ? { universe: options.universe } : {}),
  };
  const tasks: Promise<unknown>[] = [];

  const warm = (phase: "l" | "p", detectPatterns: boolean) => {
    const key = fullscreenChartCacheKey(symbol, tf, phase, cacheOptions);
    // Only a fresh entry may skip the fetch; a seed-only entry still revalidates.
    if (readFreshCachedSymbolChart(key)) {
      markChartPrefetched(key);
      return;
    }
    tasks.push(
      fetchSymbolChartJoined(key, (signal) =>
        fetchSymbolChart(symbol, tf, { detectPatterns, ...fetchOptions, signal }),
      ).then(
        () => markChartPrefetched(key),
        () => undefined,
      ),
    );
  };

  warm("l", false);
  if (options.detectPatterns !== false) warm("p", true);
  return Promise.all(tasks).then(() => undefined);
}

/** Test-only: module-wide cache must not leak between cases. */
export function __resetFullscreenChartCacheForTests(): void {
  symbolChartCache.clear();
  inFlightSymbolCharts.clear();
  prefetchedChartKeys.clear();
}

/**
 * Session date (`YYYY-MM-DD`) of an ISO timestamp in the chart's market zone,
 * or null. Kept under its historical IST name for the global dock, which is
 * India-only: the default market stays India and existing callers are
 * unchanged. A US frame passes `market` so a late-session ET bar keys to its
 * ET date instead of rolling to the next IST day. Daily bars arrive as
 * `18:30Z` (= 00:00 IST of the session), so the raw string's first 10 chars
 * are the *previous* day for India — always convert to the market zone.
 * Date-only inputs are already session dates and pass through.
 */
export function istSessionDate(
  value: string | null | undefined,
  market: ChartMarket = "india",
): string | null {
  return sessionDateKey(value, MARKET_TIME_ZONE[market]);
}

/**
 * Stale markers from a chart payload. A stale-first response can still append
 * today's tape bar to the *displayed* candles while `as_of` stays pinned to the
 * detection frame — so a displayed series newer than `as_of` is current and
 * must not carry a "Cached <old date>" badge over a newer candle.
 *
 * `detectionAsOf` is the base frame whose hits (and their `bars_ago`) were
 * detected. It is a *separate* axis from display freshness: the displayed series
 * may legitimately be newer than the detected one, and the consumer must say so
 * instead of implying the pattern read is current.
 *
 * `market` picks the session zone. Hits carry no market field yet, so callers
 * derive it from the active universe (`us_sp500`/`us_nasdaq`/`us_dow` = usa)
 * or from the frame they are reloading; the India default keeps every
 * non-US caller byte-identical.
 */
const staleFields = (
  chart: SymbolChartPayload,
  market: ChartMarket = "india",
): Pick<FullscreenChartState, "stale" | "dataAsOf" | "detectionAsOf"> => {
  const candles = chart.candles ?? [];
  const candleDate = istSessionDate(candles.length ? candles[candles.length - 1].t : null, market);
  const asOfDate = istSessionDate(chart.as_of, market);
  const detectionAsOf = istSessionDate(chart.detection_as_of, market);
  if (candleDate && asOfDate && candleDate > asOfDate) {
    return { stale: false, dataAsOf: null, detectionAsOf };
  }
  return chart.stale === true || chart.data_source === "cache+tail-failed"
    ? { stale: true, dataAsOf: chart.as_of ?? null, detectionAsOf }
    : { stale: false, dataAsOf: null, detectionAsOf };
};

/**
 * The endpoint answers 200 with `error`/`note` when it has no candles. This
 * module is the single Patterns/dock state machine; every writer of `candles`
 * must also write these, or the page shows a blank chart with no reason.
 */
const chartProblem = (
  chart: SymbolChartPayload,
): Pick<FullscreenChartState, "chartError" | "chartNote"> => ({
  chartError: chart.error ?? null,
  chartNote: chart.note ?? null,
});

/**
 * Indicator fields must be written by *every* payload patch, including the
 * candles-only phase: leaving them out of a patch would keep the previous
 * symbol's studies over the new chart.
 */
const chartIndicators = (
  chart: SymbolChartPayload,
): Pick<FullscreenChartState, "indicators" | "srZones"> => ({
  indicators: chart.indicators ?? null,
  srZones: chart.sr_zones ?? [],
});

/** A hit without a timeframe predates the field; it cannot be proven foreign. */
const hitTimeframeMatches = (hit: PatternHitDTO, tf: string): boolean =>
  !hit.timeframe || hit.timeframe === tf;

const retainHitsForTimeframe = (
  hits: PatternHitDTO[],
  tf: string,
): PatternHitDTO[] => hits.filter((hit) => hitTimeframeMatches(hit, tf));

/**
 * `alignIndicatorSeries` drops every series whose `values.length` differs from
 * the displayed candle count. Phase 2 runs on its own candle frame, so a bar
 * closing between the two requests would otherwise erase the whole bundle.
 */
const indicatorsFitCandles = (
  bundle: ChartIndicators | null,
  candleCount: number,
): boolean => {
  if (!bundle || bundle.aligned !== "candles") return true;
  const series = Array.isArray(bundle.series) ? bundle.series : [];
  return series.every(
    (row) => Array.isArray(row.values) && row.values.length === candleCount,
  );
};

export interface FullscreenChartState {
  symbol: string;
  hit: PatternHitDTO | null;
  hits: PatternHitDTO[];
  timeframe: string;
  candles: ChartCandle[];
  overlays: PatternOverlay[];
  /** Indicator series carried by the chart payload (null = absent). */
  indicators: ChartIndicators | null;
  /** Historical reaction zones carried by the chart payload. */
  srZones: SRZone[];
  /** True while a fullscreen fetch/reload is in flight (phase 1: candles). */
  loading: boolean;
  patternsLoading?: boolean;
  detectPatterns?: boolean;
  /** Market feed the frame was fetched for (`usa` = US provider; absent = India default). */
  market?: ChartMarket;
  asOf: string | null;
  fromDate: string | null;
  /**
   * As-of date of the frame actually painted. The request can move ahead of
   * this while a replay fetch is in flight; the banner reads this, not `asOf`.
   */
  appliedAsOf?: string | null;
  /** True while the rendered candles come from the stale disk cache. */
  stale?: boolean;
  /** The stale frame's last session date (`YYYY-MM-DD`); null when fresh. */
  dataAsOf?: string | null;
  /**
   * Completed-session frame (`YYYY-MM-DD`) the open hits were detected on. The
   * displayed series can be newer (today's tape bar is display-only), so a
   * docked panel must label a detection date that trails the last candle.
   */
  detectionAsOf?: string | null;
  /** Chart endpoint failure code (`no_data`, `fetch_timeout`, …). */
  chartError?: string | null;
  chartNote?: string | null;
  livePrice?: number | null;
  liveChange?: number | null;
  pinned: boolean;
}

export interface UsePatternFullscreenArgs {
  /**
   * Chart frame for symbol opens and previews. Pass an accessor so a later
   * toolbar change reaches fetches started after mount; a plain string is
   * still accepted for the report/dock callers.
   */
  timeframe: Readable<string>;
  lookbackBars?: Readable<number | null>;
  /**
   * Scope identity (typically `universe|timeframe`). When it changes after
   * mount the open chart is closed: it belongs to the previous scope.
   * Pass a function to keep it reactive — it is read inside a createEffect.
   */
  scopeKey?: string | null | (() => string | null);
  /**
   * Resolution identity (typically the last completed scan timestamp). When it
   * changes after mount and a *stored* hit is open, the hit is re-fetched so a
   * rescan that replaced/deleted the row cannot leave a stale panel.
   * Pass a function to keep it reactive — it is read inside a createEffect.
   */
  resolutionKey?: string | null | (() => string | null);
  /**
   * Default detection flag for `openFromSymbol`/`previewFromSymbol` when the
   * caller omits it. The page wants live detection (true); the dock is
   * stored-first and asks for candles only (false), falling back to one live
   * detection when the stored payload carries no hits.
   */
  detectPatternsByDefault?: boolean;
  /**
   * Stored-first phase gating: when a candles payload already carries stored
   * hits, skip the extra live-detection request (a replay as-of frame is
   * always live-only). The page keeps false so every open runs phase 2.
   */
  storedFirst?: boolean;
  /**
   * Stored-hit universe scope (the page's current universe). When set, chart
   * fetches ask the backend for that universe's stored rows so a symbol-chart
   * open resolves to the same DB row the universe-scoped list showed, not the
   * newest row across universes. Absent keeps the unscoped newest-row
   * behaviour — the truly context-less global open (the global dock and the
   * chart page read the patterns store/route instead; see their call sites).
   * `custom` and USA-alias values resolve to unscoped via
   * `patternUniverseScope`, matching the list. Read live on every load.
   */
  universe?: Readable<string | null>;
}

/**
 * Full hit identity — distinguishes two instances on the same symbol/timeframe.
 * Canonical implementation lives with the fullscreen list component; this
 * re-export keeps the page/hook surface (`usePatternFullscreenSolid`) stable.
 */
export const fullscreenHitIdentity = fullscreenHitKey;

/**
 * Merge a re-fetched stored hit over the clicked list hit. Fetched nulls are
 * absence, not a newer reading (an unenriched `/hit` carries no frame close,
 * so its derived fields are null) — they must not erase the enriched values
 * the list row showed, or the dock pill/change flips away from the list.
 * Empty fetched arrays likewise never erase a non-empty clicked array.
 * Every defined fetched value (including 0/false) wins.
 */
export function mergeFetchedHit(
  clicked: PatternHitDTO,
  fetched: PatternHitDTO | null | undefined,
): PatternHitDTO {
  if (!fetched) return clicked;
  const merged: PatternHitDTO = { ...clicked };
  const target = merged as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(fetched)) {
    if (value === null || value === undefined) continue;
    if (
      Array.isArray(value) &&
      value.length === 0 &&
      Array.isArray(target[key]) &&
      (target[key] as unknown[]).length > 0
    ) {
      continue;
    }
    target[key] = value;
  }
  return merged;
}

/**
 * Fullscreen pattern-chart state machine, shared by the Patterns page and the
 * global symbol dock so a symbol click opens the identical fullscreen chart.
 * Never throws; fetch failures keep the current chart and clear the spinner.
 */
export function usePatternFullscreen(args: UsePatternFullscreenArgs) {
  const [fullscreen, setFullscreen] = createSignal<FullscreenChartState | null>(null);
  // Read through on every fetch, never once at instantiation: the page's
  // timeframe/lookback are live toolbar state.
  const readTimeframe = () => readArg(args.timeframe);
  const readLookbackBars = () => (args.lookbackBars === undefined ? null : readArg(args.lookbackBars));
  const readUniverse = (): string | null => {
    if (args.universe === undefined) return null;
    return patternUniverseScope(readArg(args.universe));
  };
  /**
   * Market of the active pattern universe: the US index universes chart on
   * the US feed. Hits carry no market field, so this is the only source for
   * both the chart fetch and the session dating of its hits.
   */
  const readUniverseMarket = (): ChartMarket | undefined => {
    if (args.universe === undefined) return undefined;
    return patternUniverseMarket(readArg(args.universe)) ?? undefined;
  };
  const readDetectByDefault = () => args.detectPatternsByDefault ?? true;
  const storedFirst = args.storedFirst === true;
  // Monotonic request token: rapid successive opens must not let a stale
  // fetch overwrite the newer selection.
  let chartRequest = 0;
  // Previous scope/resolution keys: the first render only seeds these.
  const readScopeKey = () => (typeof args.scopeKey === "function" ? args.scopeKey() : args.scopeKey ?? null);
  const readResolutionKey = () =>
    typeof args.resolutionKey === "function" ? args.resolutionKey() : args.resolutionKey ?? null;
  let prevScopeKey: string | null = readScopeKey();
  let prevResolutionKey: string | null = readResolutionKey();
  // The hit the user explicitly picked from the list. Reloads (refresh,
  // timeframe, as-of) keep this pick while its identity survives the new
  // payload; a card open or a fresh symbol open clears it so newest wins.
  let selectedHit: PatternHitDTO | null = null;

  // Abort tracking for chart fetches. `loadSignature` identifies the frame a
  // token lifecycle belongs to; a superseding load with the same signature
  // (preview → pin of the same symbol+timeframe) must NOT abort the joined
  // fetch it is about to join, while any signature change (symbol/tf/asOf/
  // fromDate/market/lookback), explicit refresh, close, or unmount aborts
  // every joined/direct request this lifecycle owned.
  let loadSignature: string | null = null;
  const ownedJoinKeys = new Set<string>();
  let directController: AbortController | null = null;

  const signatureFor = (
    symbol: string,
    tf: string,
    opts: {
      asOf?: string | null;
      fromDate?: string | null;
      market?: ChartMarket;
      lookbackBars?: number | null;
      universe?: string | null;
    } = {},
  ): string =>
    `${symbol}|${tf}|${opts.asOf ?? ""}|${opts.fromDate ?? ""}|${opts.market ?? ""}|${opts.lookbackBars ?? "d"}|${opts.universe ?? ""}`;

  const supersedeLoad = (nextSignature: string | null, forceAbort = false): void => {
    const sameFrame =
      !forceAbort && nextSignature != null && loadSignature === nextSignature;
    if (!sameFrame) {
      for (const key of ownedJoinKeys) abortInFlightSymbolChart(key);
      ownedJoinKeys.clear();
      directController?.abort();
      directController = null;
    }
    loadSignature = nextSignature;
  };

  /** Join (or start) a chart fetch and record ownership for abort-on-supersede. */
  const joinedChartFetch = (
    key: string,
    fetcher: (signal: AbortSignal) => Promise<SymbolChartPayload>,
  ): Promise<SymbolChartPayload> => {
    ownedJoinKeys.add(key);
    return fetchSymbolChartJoined(key, fetcher);
  };

  /** Signal for non-joined fetches (refresh / as-of direct reads) of the current lifecycle. */
  const directChartSignal = (): AbortSignal => {
    if (!directController || directController.signal.aborted) {
      directController = new AbortController();
    }
    return directController.signal;
  };

  /** Pick the hit to show from a newest-first list (sorted once by the caller). */
  const resolveHit = (hits: PatternHitDTO[]): PatternHitDTO | null => {
    const picked = selectedHit;
    if (picked) {
      // Fresh payload values win, but its nulls (chart hits carry no dated
      // close pair) must not erase the pick's enrichment — mergeFetchedHit.
      // A newer payload close_bar_date is non-null, so it still wins.
      const match = hits.find((h) => fullscreenHitIdentity(h) === fullscreenHitIdentity(picked));
      if (match) return mergeFetchedHit(picked, match);
    }
    return hits[0] ?? null;
  };

  // Symbol-chart responses live in the module-level cache above (`symbol|tf|l`
  // = candles, `symbol|tf|p` = patterns) so every hook instance shares one
  // warm frame.

  // Poll the live quote every 15s while the fullscreen panel is open. One
  // interval at most per hook instance, superseded on load/timeframe/as-of
  // changes, close, and cleanup via an AbortController + monotonic token.
  // Paused while the tab is hidden; resumes with an immediate catch-up fetch
  // when it becomes visible again.
  const POLL_INTERVAL_MS = 15_000;
  let liveTimer: ReturnType<typeof setInterval> | null = null;
  let liveController: AbortController | null = null;
  let liveVisibilityHandler: (() => void) | null = null;

  const stopLivePoll = () => {
    if (liveTimer !== null) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
    if (liveVisibilityHandler) {
      document.removeEventListener("visibilitychange", liveVisibilityHandler);
      liveVisibilityHandler = null;
    }
    liveController?.abort();
    liveController = null;
  };

  const startLivePoll = (symbol: string, token: number) => {
    stopLivePoll();
    // These charts are NSE cash symbols, so the holiday-aware IST clock is the
    // gate — there is no US session branch here. A closed market cannot change
    // its quote, so neither the immediate fetch nor the interval has work to do.
    if (!isMarketOpenNow()) return;
    liveController = new AbortController();
    const signal = liveController.signal;
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      fetchLiveQuote(symbol, token, signal);
    };
    liveTimer = setInterval(tick, POLL_INTERVAL_MS);
    liveVisibilityHandler = () => {
      if (document.visibilityState === "visible") {
        fetchLiveQuote(symbol, token, signal);
      }
    };
    document.addEventListener("visibilitychange", liveVisibilityHandler);
    // Immediate catch-up only when visible; a hidden tab resumes on visibility.
    if (document.visibilityState !== "hidden") {
      fetchLiveQuote(symbol, token, signal);
    }
  };

  const mergeHits = (
    clicked: PatternHitDTO,
    fetched: PatternHitDTO[],
  ): PatternHitDTO[] => {
    const byKey = new Map<string, PatternHitDTO>();
    byKey.set(fullscreenDedupeKey(clicked), clicked);
    for (const hit of fetched) byKey.set(fullscreenDedupeKey(hit), hit);
    return [...byKey.values()];
  };

  const openFromCard = (incomingHit: PatternHitDTO | PatternMatrixHitDTO) => {
    // A slim matrix hit only seeds identity/loading state: stored hits are
    // replaced by the full hit fetched by id below (fetchPatternHit), and
    // the full-only fields a slim hit lacks are read optionally downstream
    // (notes/pivots/key_points/trendlines). Enriched matrix hits also carry
    // candles at runtime, so the first-tick candle seed below still applies.
    const hit = incomingHit as PatternHitDTO;
    const identity = fullscreenHitIdentity(hit);
    const current = fullscreen();
    // A click on the hit that is already open (typically an unpinned hover
    // preview) is a pin, not a refetch: the chart is already resolved.
    if (current?.hit && fullscreenHitIdentity(current.hit) === identity) {
      if (!current.pinned) {
        setFullscreen((prev) => (prev ? { ...prev, pinned: true } : prev));
      }
      return;
    }
    selectedHit = null;
    const token = chartRequest + 1;
    chartRequest = token;
    const stored = hit.id != null;
    const lookbackBars = readLookbackBars();
    // Hits carry no market field: derive it from the active universe (US
    // index universes chart on the US feed), and keep the open frame's market
    // only when the card reopens that same symbol.
    const market =
      readUniverseMarket() ?? (current?.symbol === hit.symbol ? current.market : undefined);
    const universe = market === "usa" ? null : readUniverse();
    const cacheOptions = {
      ...(lookbackBars != null ? { lookbackBars } : {}),
      ...(market ? { market } : {}),
      ...(universe ? { universe } : {}),
    };
    // Same symbol+timeframe card opens pin the preview's joined fetch; any
    // frame change aborts the previous lifecycle's requests.
    supersedeLoad(signatureFor(hit.symbol, hit.timeframe, { market, lookbackBars, universe }));
    const cachePhase = stored ? "l" : "p";
    const cacheKey = fullscreenChartCacheKey(hit.symbol, hit.timeframe, cachePhase, cacheOptions);
    const alternateKey = fullscreenChartCacheKey(
      hit.symbol,
      hit.timeframe,
      stored ? "p" : "l",
      cacheOptions,
    );
    const cached =
      readCachedSymbolChart(cacheKey) ?? readCachedSymbolChart(alternateKey);
    const seedFrame = cached?.candles?.length ? cached : null;
    const hitCandles = hit.candles?.length ? hit.candles : null;
    const sameFrame =
      !!current && current.symbol === hit.symbol && current.timeframe === hit.timeframe;
    const seedCandles = seedFrame
      ? seedFrame.candles
      : hitCandles ?? (sameFrame ? current!.candles : []);
    setFullscreen({
      symbol: hit.symbol,
      hit,
      hits: [hit],
      timeframe: hit.timeframe,
      candles: seedCandles,
      overlays: [],
      ...(seedFrame
        ? chartIndicators(seedFrame)
        : !hitCandles && sameFrame
          ? { indicators: current!.indicators, srZones: current!.srZones }
          : { indicators: null, srZones: [] }),
      loading: true,
      ...(market ? { market } : {}),
      asOf: null,
      fromDate: null,
      appliedAsOf: null,
      pinned: true,
      ...(seedFrame ? staleFields(seedFrame, market) : { stale: false, dataAsOf: null, detectionAsOf: null }),
      livePrice: null,
      liveChange: null,
    });

    const fullHitStored = hit.id != null ? hit.id : null;
    const fullHit = stored && fullHitStored != null
      ? Promise.resolve(fetchPatternHit(fullHitStored)).catch(() => hit)
      : Promise.resolve(hit);
    const chartPromise = joinedChartFetch(cacheKey, (signal) =>
      fetchSymbolChart(hit.symbol, hit.timeframe, {
        detectPatterns: !stored,
        ...cacheOptions,
        signal,
      }),
    );

    void Promise.all([fullHit, chartPromise])
      .then(([full, chart]) => {
        if (chartRequest !== token) return;
        const fetched = chart.hits ?? [];
        const resolved = stored
          ? mergeFetchedHit(hit, full)
          : (newestHit(mergeHits(hit, fetched)) ?? hit);
        setFullscreen((prev) =>
          prev && prev.hit && fullscreenHitIdentity(prev.hit) === identity
            ? {
                ...prev,
                ...staleFields(chart, market),
                ...chartProblem(chart),
                hit: resolved,
                hits: [resolved],
                candles: chart.candles?.length ? chart.candles : prev.candles,
                overlays: [],
                ...chartIndicators(chart),
                loading: false,
              }
            : prev,
        );
      })
      .catch(() => {
        if (chartRequest !== token) return;
        setFullscreen((prev) =>
          prev && prev.hit && fullscreenHitIdentity(prev.hit) === identity
            ? {
                ...prev,
                loading: false,
                chartError: "request_failed",
                chartNote: `Could not load chart for ${hit.symbol} ${hit.timeframe}.`,
              }
            : prev,
        );
    });
    if (market !== "usa") startLivePoll(hit.symbol, token);
  };

  // Shared landing pads for "symbol chart resolved" payloads.
  const applySymbolChart = (
    chart: SymbolChartPayload,
    symbol: string,
    tf: string,
    token: number,
    extra?: Partial<FullscreenChartState>,
  ) => {
    if (chartRequest !== token) return;
    const hits = sortHitsNewest(retainHitsForTimeframe(chart.hits ?? [], tf));
    setFullscreen((prev) =>
      prev && prev.symbol === symbol && prev.timeframe === tf
        ? {
            ...prev,
            ...extra,
            ...staleFields(chart, extra?.market ?? prev.market),
            ...chartProblem(chart),
            hit: resolveHit(hits),
            hits,
            candles: chart.candles ?? [],
            overlays: [],
            ...chartIndicators(chart),
            appliedAsOf:
              extra && "asOf" in extra ? (extra.asOf ?? null) : (prev.appliedAsOf ?? prev.asOf),
            loading: false,
          }
        : prev,
    );
  };

  const applySymbolChartError = (
    symbol: string,
    tf: string,
    token: number,
    extra?: Partial<FullscreenChartState>,
  ) => {
    if (chartRequest !== token) return;
    setFullscreen((prev) =>
      prev && prev.symbol === symbol && prev.timeframe === tf
        ? { ...prev, ...extra, loading: false }
        : prev,
    );
  };

  // Two-phase symbol chart load: phase 1 fetches candles only and renders
  // them immediately; phase 2 runs detection asynchronously so the chart is
  // never blocked by pattern computation. Each phase is gated by the shared
  // request token so a symbol/timeframe switch cancels stale responses.
  const runTwoPhase = (
    symbol: string,
    tf: string,
    token: number,
    detectPatterns: boolean,
    startedAt: number,
    extra: {
      lookbackBars?: number | null;
      asOf?: string;
      fromDate?: string;
      refresh?: boolean;
      market?: ChartMarket;
      universe?: string | null;
    },
    preserveCurrentHit = false,
    clearCandlesOnError = false,
  ) => {
    const baseOpts: Record<string, unknown> = {
      ...(extra.lookbackBars != null ? { lookbackBars: extra.lookbackBars } : {}),
      ...(extra.asOf ? { asOf: extra.asOf } : {}),
      ...(extra.fromDate ? { fromDate: extra.fromDate } : {}),
      ...(extra.refresh ? { refresh: true } : {}),
      ...(extra.market ? { market: extra.market } : {}),
      ...(extra.universe && extra.market !== "usa" ? { universe: extra.universe } : {}),
    };

    const applyCandles = (chart: SymbolChartPayload) => {
      if (chartRequest !== token) return;
      setFullscreen((prev) =>
        prev && prev.symbol === symbol && prev.timeframe === tf
          ? {
              ...prev,
              ...staleFields(chart, extra.market),
              ...chartProblem(chart),
              hit: prev.hit && hitTimeframeMatches(prev.hit, tf) ? prev.hit : null,
              hits: retainHitsForTimeframe(prev.hits, tf),
              candles: chart.candles ?? [],
              overlays: [],
              ...chartIndicators(chart),
              appliedAsOf: prev.asOf,
              loading: false,
            }
          : prev,
      );
    };

    const applyCandlesError = (_err: unknown) => {
      if (chartRequest !== token) return;
      console.warn("[chart-dock] failed", { symbol, timeframe: tf, ms: Math.round(performance.now() - startedAt) });
      setFullscreen((prev) =>
        prev && prev.symbol === symbol && prev.timeframe === tf
          ? {
              ...prev,
              loading: false,
              chartError: "request_failed",
              chartNote: `Could not load candles for ${symbol} ${tf}.`,
              ...(clearCandlesOnError
                ? { candles: [], overlays: [], indicators: null, srZones: [] }
                : {}),
            }
          : prev,
      );
    };

    const applyPatterns = (chart: SymbolChartPayload) => {
      if (chartRequest !== token) return;
      const hits = sortHitsNewest(retainHitsForTimeframe(chart.hits ?? [], tf));
      setFullscreen((prev) => {
        if (!prev || prev.symbol !== symbol || prev.timeframe !== tf) return prev;
        const current = prev.hit;
        // Phase 2 carries its own candle frame. Apply it together with the
        // indicators when a bar closed between the two requests.
        const payloadCandles = chart.candles ?? [];
        const candles = payloadCandles.length > 0 && payloadCandles.length !== prev.candles.length
          ? payloadCandles
          : prev.candles;
        const indicators = indicatorsFitCandles(chart.indicators ?? null, candles.length)
          ? chart.indicators ?? null
          : null;
        // Preserve the selection identity from the new payload, merged over
        // the current hit: payload nulls (chart hits carry no dated close
        // pair) must not erase the current enrichment, while a refreshed
        // non-null close_bar_date still wins.
        const match = current
          ? hits.find((h) => fullscreenHitIdentity(h) === fullscreenHitIdentity(current))
          : undefined;
        const matches = current && match ? mergeFetchedHit(current, match) : match;
        return {
          ...prev,
          ...staleFields(chart, extra.market),
          ...chartProblem(chart),
          hit: preserveCurrentHit
            ? matches ?? hits[0] ?? null
            : resolveHit(hits),
          hits,
          candles,
          indicators,
          srZones: chart.sr_zones ?? [],
          appliedAsOf: prev.asOf,
          patternsLoading: false,
        };
      });
    };

    const applyPatternsError = (_err: unknown) => {
      if (chartRequest !== token) return;
      setFullscreen((prev) =>
        prev && prev.symbol === symbol && prev.timeframe === tf
          ? { ...prev, patternsLoading: false }
          : prev,
      );
    };

    const phase2 = async () => {
      if (chartRequest !== token) return;
      setFullscreen((prev) =>
        prev && prev.symbol === symbol && prev.timeframe === tf
          ? { ...prev, patternsLoading: true }
          : prev,
      );
      const key = fullscreenChartCacheKey(symbol, tf, "p", extra);
      const cachedEntry = readCachedSymbolChartEntry(key);
      const cached = cachedEntry?.chart ?? null;
      // Paint the warm frame immediately, then revalidate in the background.
      // A seed-only (stale/expired) entry paints but never takes the
      // prefetch shortcut — revalidation always fires for it.
      if (cached) applyPatterns(cached);
      if (cachedEntry?.fresh && cached && !extra.refresh && consumeChartPrefetch(key)) return;
      try {
        const fetchChart = (signal?: AbortSignal) =>
          fetchSymbolChart(symbol, tf, { detectPatterns: true, ...baseOpts, signal });
        const chart = extra.refresh
          ? await fetchChart(directChartSignal())
          : await joinedChartFetch(key, fetchChart);
        if (chartRequest !== token) return;
        if (extra.refresh) writeCachedSymbolChart(key, chart);
        applyPatterns(chart);
      } catch (err) {
        applyPatternsError(err);
      }
    };

    const phase1 = async () => {
      const key = fullscreenChartCacheKey(symbol, tf, "l", extra);
      const cachedEntry = readCachedSymbolChartEntry(key);
      const cached = cachedEntry?.chart ?? null;
      // Paint the warm frame immediately, then revalidate in the background.
      // Seed-only entries paint here but never suppress the revalidation.
      if (cached) applyCandles(cached);
      if (cachedEntry?.fresh && cached && !extra.refresh && consumeChartPrefetch(key)) {
        if (detectPatterns || (storedFirst && ((cached.hits ?? []).length === 0 || extra.asOf != null))) {
          await phase2();
        } else if (storedFirst) {
          applyPatterns(cached);
        }
        return;
      }
      try {
        const fetchChart = (signal?: AbortSignal) =>
          fetchSymbolChart(symbol, tf, { detectPatterns: false, ...baseOpts, signal });
        const chart = extra.refresh
          ? await fetchChart(directChartSignal())
          : await joinedChartFetch(key, fetchChart);
        if (chartRequest !== token) return;
        if (extra.refresh) writeCachedSymbolChart(key, chart);
        applyCandles(chart);
        // Page (storedFirst=false): phase 2 whenever detection was requested.
        // Dock (storedFirst=true): stored hits already answer the panel; only an
        // empty stored payload or a replay frame needs the live request.
        if (detectPatterns || (storedFirst && ((chart.hits ?? []).length === 0 || extra.asOf != null))) {
          await phase2();
        } else if (storedFirst) {
          applyPatterns(chart);
        }
      } catch (err) {
        // A failed revalidation must not replace a frame that is already painted.
        if (!cached) applyCandlesError(err);
        else if (detectPatterns) await phase2();
        else if (storedFirst) {
          if ((cached.hits ?? []).length === 0 && extra.asOf == null) await phase2();
          else applyPatterns(cached);
        }
      }
    };

    void phase1();
  };

  /** Best-effort live quote; a failure leaves the LTP fields null, never blocks the chart. */
  const fetchLiveQuote = (symbol: string, token: number, signal?: AbortSignal) => {
    void Promise.resolve()
      .then(() => fetchQuotes([symbol], { signal }))
      .then((quotes) => {
        if (chartRequest !== token) return;
        const upper = symbol.toUpperCase();
        const quote = quotes.find((q) => q.symbol.toUpperCase() === upper);
        setFullscreen((prev) =>
          prev && prev.symbol === symbol
            ? {
                ...prev,
                livePrice: quote?.close ?? null,
                liveChange: quote?.change ?? null,
              }
            : prev,
        );
      })
      .catch((_err) => {
        if (signal?.aborted) return; // superseded by a newer tick/load — stay silent
        if (chartRequest !== token) return;
        setFullscreen((prev) =>
          prev && prev.symbol === symbol
            ? { ...prev, livePrice: null, liveChange: null }
            : prev,
        );
      });
  };

  const loadSymbolChart = (
    symbol: string,
    timeframe: string | undefined,
    pinned: boolean,
    detectPatterns = readDetectByDefault(),
    replay?: { asOf?: string | null; fromDate?: string | null },
    keepHit: PatternHitDTO | null = null,
    refresh = false,
    market?: ChartMarket,
  ) => {
    const tf = timeframe ?? readTimeframe();
    // Hits carry no market field: when the caller did not name one, derive it
    // from the active universe (US index universes = US feed) so the fetch,
    // cache key and session dating all agree.
    market = market ?? readUniverseMarket();
    const token = chartRequest + 1;
    chartRequest = token;
    const startedAt = performance.now();
    // A new load always supersedes the previous poll: one interval at most.
    stopLivePoll();
    const current = fullscreen();
    // Keep a painted frame for the same symbol+timeframe, and prefer a warm
    // cached frame for the requested one, so a reload never shows the skeleton
    // over data that is already available.
    const sameFrame =
      !!current && current.symbol === symbol && current.timeframe === tf && current.market === market;
    const lookbackBars = readLookbackBars();
    const universe = market === "usa" ? null : readUniverse();
    const cacheOptions = {
      lookbackBars,
      asOf: replay?.asOf ?? undefined,
      fromDate: replay?.fromDate ?? undefined,
      market,
      universe: universe ?? undefined,
    };
    // Pinning the previewed frame (same signature) keeps its joined fetch;
    // a refresh or any frame change aborts the previous lifecycle.
    supersedeLoad(
      signatureFor(symbol, tf, {
        asOf: replay?.asOf ?? null,
        fromDate: replay?.fromDate ?? null,
        market,
        lookbackBars,
        universe,
      }),
      refresh,
    );
    const cached = refresh
      ? null
      : readCachedSymbolChart(fullscreenChartCacheKey(symbol, tf, "p", cacheOptions)) ??
        readCachedSymbolChart(fullscreenChartCacheKey(symbol, tf, "l", cacheOptions));
    const cachedFrame = cached?.candles?.length ? cached : null;
    const cachedHits = cachedFrame
      ? sortHitsNewest(retainHitsForTimeframe(cachedFrame.hits ?? [], tf))
      : [];
    const seedCandles = cachedFrame?.candles
      ? cachedFrame.candles
      : sameFrame
        ? current!.candles
        : [];
    setFullscreen({
      symbol,
      // Seed hit/hits from the cached payload when present: a warm reopen
      // must show its panel identity immediately, not an identity skeleton.
      hit:
        keepHit ??
        (sameFrame ? current!.hit : null) ??
        cachedHits[0] ?? null,
      hits: cachedHits.length ? cachedHits : sameFrame ? current!.hits : [],
      timeframe: tf,
      candles: seedCandles,
      overlays: [],
      indicators: cachedFrame
        ? cachedFrame.indicators ?? null
        : sameFrame
          ? current!.indicators
          : null,
      srZones: cachedFrame
        ? cachedFrame.sr_zones ?? []
        : sameFrame
          ? current!.srZones
          : [],
      loading: true,
      detectPatterns,
      ...(market ? { market } : {}),
      asOf: replay?.asOf ?? null,
      fromDate: replay?.fromDate ?? null,
      appliedAsOf: sameFrame ? (current!.appliedAsOf ?? current!.asOf) : null,
      pinned,
      patternsLoading: undefined,
      ...(cachedFrame
        ? { ...staleFields(cachedFrame, market), ...chartProblem(cachedFrame) }
        : sameFrame
          ? {
              stale: current!.stale ?? false,
              dataAsOf: current!.dataAsOf ?? null,
              detectionAsOf: current!.detectionAsOf ?? null,
            }
          : { stale: false, dataAsOf: null, detectionAsOf: null }),
      chartError: cachedFrame ? (cachedFrame.error ?? null) : null,
      chartNote: cachedFrame ? (cachedFrame.note ?? null) : null,
      livePrice: null,
      liveChange: null,
    });

    void runTwoPhase(symbol, tf, token, detectPatterns, startedAt, {
      lookbackBars,
      asOf: replay?.asOf ?? undefined,
      fromDate: replay?.fromDate ?? undefined,
      refresh,
      market,
      universe,
    }, true);
    // Historical (as-of) frames never poll; live frames poll at 15s only while
    // the NSE cash session is open. US frames have no India quote to poll.
    if (replay?.asOf == null && market !== "usa") {
      startLivePoll(symbol, token);
    }
  };

  /** Clear this symbol's cached frames and refetch the open chart in place. */
  const refreshSymbolChart = () => {
    const current = fullscreen();
    if (!current) return;
    invalidateSymbolChartCache(current.symbol, current.timeframe);
    loadSymbolChart(
      current.symbol,
      current.timeframe,
      current.pinned,
      current.detectPatterns !== false,
      { asOf: current.asOf, fromDate: current.fromDate },
      current.hit,
      true,
      current.market,
    );
  };

  const openFromSymbol = (
    symbol: string,
    timeframe?: string,
    detectPatterns = readDetectByDefault(),
    market?: ChartMarket,
    replay?: { asOf?: string | null; fromDate?: string | null },
  ) => {
    selectedHit = null;
    return loadSymbolChart(symbol, timeframe, true, detectPatterns, replay, null, false, market);
  };

  const previewFromSymbol = (
    symbol: string,
    timeframe?: string,
    detectPatterns = readDetectByDefault(),
    market?: ChartMarket,
  ) => {
    selectedHit = null;
    return loadSymbolChart(symbol, timeframe, false, detectPatterns, undefined, null, false, market);
  };

  // Fullscreen timeframe switch: candles first (phase 1), then patterns only
  // when the current chart has detection enabled (phase 2). Preserves as-of.
  const changeFullscreenTimeframe = (tf: string) => {
    const current = fullscreen();
    if (!current || tf === current.timeframe) return;
    const token = chartRequest + 1;
    chartRequest = token;
    const { symbol, asOf, fromDate, market } = current;
    const startedAt = performance.now();
    // A hit from the old frame cannot be mapped onto the new one: drop it (and
    // the explicit pick) before the header starts naming the new frame.
    if (selectedHit && !hitTimeframeMatches(selectedHit, tf)) selectedHit = null;
    const keptHits = retainHitsForTimeframe(current.hits, tf);
    const keptHit = current.hit
      ? keptHits.find((h) => fullscreenHitIdentity(h) === fullscreenHitIdentity(current.hit!)) ?? null
      : null;
    const detectPatterns = current.detectPatterns !== false;
    const lookbackBars = readLookbackBars();
    const universe = market === "usa" ? null : readUniverse();
    const cacheOptions = {
      lookbackBars,
      asOf: asOf ?? undefined,
      fromDate: fromDate ?? undefined,
      market,
      universe: universe ?? undefined,
    };
    supersedeLoad(signatureFor(symbol, tf, { asOf, fromDate, market, lookbackBars, universe }));
    const pEntry = readCachedSymbolChartEntry(
      fullscreenChartCacheKey(symbol, tf, "p", cacheOptions),
    );
    const lEntry = readCachedSymbolChartEntry(
      fullscreenChartCacheKey(symbol, tf, "l", cacheOptions),
    );
    const cached = pEntry?.chart ?? lEntry?.chart;
    // A different tab visited in this session is served straight from the
    // fresh cache: no network refetch and no loading flicker. Freshness is
    // invalidated for stale/appended payloads, so those still revalidate. A
    // present-but-stale pattern phase must not be bypassed by a fresh candle
    // phase (an appended detection frame invalidates the whole revisit).
    const freshCached = pEntry
      ? pEntry.fresh
        ? pEntry.chart
        : null
      : lEntry?.fresh
        ? lEntry.chart
        : null;
    const cachedHits = cached
      ? sortHitsNewest(retainHitsForTimeframe(cached.hits ?? [], tf))
      : [];
    const cachedFrame = cached?.candles?.length ? cached : null;
    stopLivePoll();
    if (freshCached) {
      const freshFrame = freshCached.candles?.length ? freshCached : null;
      setFullscreen((prev) =>
        prev
          ? {
              ...prev,
              timeframe: tf,
              hit: keptHit ?? cachedHits[0] ?? null,
              hits: cachedHits.length ? cachedHits : keptHits,
              candles: freshCached.candles ?? [],
              overlays: [],
              indicators: freshFrame ? freshFrame.indicators ?? null : null,
              srZones: freshFrame ? freshFrame.sr_zones ?? [] : [],
              loading: false,
              patternsLoading: false,
              ...staleFields(freshCached, market),
              ...chartProblem(freshCached),
              livePrice: null,
              liveChange: null,
            }
          : prev,
      );
      if (asOf == null && market !== "usa") startLivePoll(symbol, token);
      return;
    }
    setFullscreen((prev) =>
      prev
        ? {
            ...prev,
            timeframe: tf,
            hit: keptHit ?? cachedHits[0] ?? null,
            hits: cachedHits.length ? cachedHits : keptHits,
            // Only a frame cached for THIS symbol+timeframe may paint under the
            // new label; never carry the previous timeframe's candles over. The
            // chart then shows its honest loading skeleton until data lands.
            candles: cached ? cached.candles ?? [] : [],
            overlays: [],
            // Never carry the previous timeframe's studies onto the new frame:
            // without a cached bundle the rows must report No data until the
            // first payload for this timeframe lands.
            indicators: cachedFrame ? cachedFrame.indicators ?? null : null,
            srZones: cachedFrame ? cachedFrame.sr_zones ?? [] : [],
            loading: true,
            patternsLoading: undefined,
            chartError: null,
            chartNote: null,
            ...(cachedFrame
              ? staleFields(cachedFrame, market)
              : { stale: false, dataAsOf: null, detectionAsOf: null }),
            livePrice: null,
            liveChange: null,
          }
        : prev,
    );
    void runTwoPhase(symbol, tf, token, detectPatterns, startedAt, {
      lookbackBars,
      asOf: asOf ?? undefined,
      fromDate: fromDate ?? undefined,
      market,
      universe,
    }, false, true);
    if (asOf == null && market !== "usa") startLivePoll(symbol, token);
  };

  const changeFullscreenAsOf = (asOf: string | null, fromDate: string | null) => {
    const current = fullscreen();
    if (!current) return;
    const token = chartRequest + 1;
    chartRequest = token;
    const { symbol, timeframe: tf } = current;
    const previousAsOf = current.asOf;
    const previousFromDate = current.fromDate;
    const lookbackBars = readLookbackBars();
    const universe = current.market === "usa" ? null : readUniverse();
    let pollStarted = false;
    supersedeLoad(
      signatureFor(symbol, tf, { asOf, fromDate, market: current.market, lookbackBars, universe }),
    );
    stopLivePoll();
    setFullscreen((prev) =>
      prev
        ? {
            ...prev,
            asOf,
            fromDate,
            loading: true,
            // A live quote must not sit on a historical frame.
            livePrice: null,
            liveChange: null,
          }
        : prev,
    );
    void fetchSymbolChart(symbol, tf, {
      detectPatterns: true,
      ...(lookbackBars != null ? { lookbackBars } : {}),
      ...(current.market ? { market: current.market } : {}),
      ...(universe ? { universe } : {}),
      asOf: asOf ?? undefined,
      fromDate: fromDate ?? undefined,
      signal: directChartSignal(),
    })
      .then((chart) => {
        if (chartRequest === token) {
          writeCachedSymbolChart(
            fullscreenChartCacheKey(symbol, tf, "p", {
              lookbackBars,
              asOf,
              fromDate,
              market: current.market,
              universe: universe ?? undefined,
            }),
            chart,
          );
        }
        applySymbolChart(chart, symbol, tf, token, { asOf, fromDate });
      })
      .catch(() => {
        // Revert the replay label *and* surface the failure: the previous frame
        // is still valid, but a header claiming the failed as-of would lie.
        applySymbolChartError(symbol, tf, token, {
          asOf: previousAsOf,
          fromDate: previousFromDate,
          chartError: "request_failed",
          chartNote: `Could not load candles for ${symbol} ${tf}.`,
        });
        // Keep the quote poll aligned with the frame we actually restored.
        if (chartRequest !== token) return;
        if (previousAsOf == null && !pollStarted && current.market !== "usa") startLivePoll(symbol, token);
        else if (previousAsOf != null) stopLivePoll();
      });
    // Returning to live restarts the quote fetch/poll when the session is open;
    // historical frames never poll.
    if (asOf == null && current.market !== "usa") {
      startLivePoll(symbol, token);
      pollStarted = true;
    }
  };

  const selectFullscreenHit = (hit: PatternHitDTO) => {
    selectedHit = hit;
    setFullscreen((prev) => (prev ? { ...prev, hit } : prev));
  };

  const closeFullscreen = () => {
    selectedHit = null;
    stopLivePoll();
    chartRequest += 1;
    supersedeLoad(null);
    setFullscreen(null);
  };

  // Scope / resolution watchers. One effect so a scope change (which closes
  // the chart) supersedes a same-commit resolution change.
  createEffect(() => {
    const nextScope = readScopeKey();
    const nextResolution = readResolutionKey();
    const scopeChanged = prevScopeKey !== nextScope;
    const resolutionChanged = prevResolutionKey !== nextResolution;
    prevScopeKey = nextScope;
    prevResolutionKey = nextResolution;

    if (scopeChanged) {
      closeFullscreen();
      return;
    }
    if (!resolutionChanged) return;

    const current = fullscreen();
    const openHit = current?.hit;
    // Only stored hits can be re-resolved; a live-detected hit has no id.
    if (!current || !openHit || openHit.id == null) return;

    const hitId = openHit.id;
    const token = chartRequest + 1;
    chartRequest = token;
    void fetchPatternHit(hitId)
      .then((fresh) => {
        if (chartRequest !== token) return;
        if (!fresh) {
          closeFullscreen();
          return;
        }
        setFullscreen((prev) => {
          if (!prev || !prev.hit || prev.hit.id !== hitId) return prev;
          const updated: PatternHitDTO = {
            ...prev.hit,
            status: fresh.status,
            quality: fresh.quality,
            confidence: fresh.confidence,
            end_date: fresh.end_date,
            trendlines: fresh.trendlines,
          };
          return {
            ...prev,
            hit: updated,
            hits: prev.hits.map((h) => (h.id === hitId ? updated : h)),
          };
        });
      })
      .catch(() => {
        if (chartRequest !== token) return;
        // 404 / failure: the stored hit no longer exists — close the chart.
        closeFullscreen();
      });
  });

  const pinFullscreen = () => {
    setFullscreen((prev) => (prev && !prev.pinned ? { ...prev, pinned: true } : prev));
  };

  onCleanup(() => {
    stopLivePoll();
    chartRequest += 1;
    supersedeLoad(null);
  });

  const prefetchForHost = (symbol: string, market?: ChartMarket, timeframeOverride?: string) => {
    // Hits carry no market field: a prefetch from a US universe must warm the
    // US frame, or the click that follows misses the warmed cache entry.
    const resolvedMarket = market ?? readUniverseMarket();
    const universe = resolvedMarket === "usa" ? null : readUniverse();
    return prefetchSymbolChart(symbol, {
      // A host section scoped to one timeframe (Matrix-All) warms that frame,
      // not the page primary: the click that follows joins this exact fetch.
      timeframe: timeframeOverride ?? readTimeframe(),
      lookbackBars: readLookbackBars(),
      detectPatterns: readDetectByDefault(),
      ...(resolvedMarket ? { market: resolvedMarket } : {}),
      ...(universe ? { universe } : {}),
    });
  };

  return {
    fullscreen,
    openFromCard,
    openFromSymbol,
    previewFromSymbol,
    prefetchSymbolChart: prefetchForHost,
    pinFullscreen,
    changeFullscreenTimeframe,
    changeFullscreenAsOf,
    refreshSymbolChart,
    selectFullscreenHit,
    closeFullscreen,
  };
}
