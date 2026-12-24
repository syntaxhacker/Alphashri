/**
 * App-wide analytics store — one payload per open dock, no polling.
 *
 * The UI lane calls `loadAnalytics()` when the analytics tab is first shown.
 * A repeated open of the same request costs zero requests (module LRU); a
 * `refreshAnalytics()` costs exactly one and reuses the last request's legs.
 * A single in-flight request per cache key is shared by concurrent callers,
 * and a generation guard makes an abort or a switch a no-op instead of a
 * late paint.
 *
 * The cache/flight key is the symbol plus a hash of the projected legs and
 * the expiry count, so the same symbol with a different basket is a
 * different request (its POPs are basket-specific). Leg-free loads keep the
 * plain symbol key — the workspace and pre-seeded caches rely on it.
 *
 * The single-flight / LRU / generation mechanism lives in
 * `createSingleFlightStore`; this module is a thin, named wrapper over it so
 * existing imports and the public store API stay unchanged.
 */

import {
  fetchAnalytics,
  projectAnalyticsLegs,
  type AnalyticsLegInput,
  type AnalyticsWireLeg,
  type OptionsAnalytics,
} from "../api/optionsAnalytics";
import { ANALYTICS_DEFAULT_EXPIRIES, ANALYTICS_MAX_EXPIRIES } from "../config/optionsAnalytics";
import { createSingleFlightStore, type SingleFlightFetcher } from "./createSingleFlightStore";
import { onSessionReset } from "./session";

export const MAX_CACHED_SYMBOLS = 5;

interface AnalyticsRequest {
  symbol: string;
  legs: AnalyticsWireLeg[] | null;
  expiries: number;
  cacheKey: string;
  fetcher: SingleFlightFetcher<OptionsAnalytics>;
}

let lastRequest: AnalyticsRequest | null = null;

function normalizeExpiries(count: number | undefined): number {
  return count != null && Number.isInteger(count) && count >= 1 && count <= ANALYTICS_MAX_EXPIRIES
    ? count
    : ANALYTICS_DEFAULT_EXPIRIES;
}

/** djb2 over the stable stringify — identity only, never sent anywhere. */
function legsHash(legs: AnalyticsWireLeg[]): string {
  const text = JSON.stringify(legs);
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16);
}

/**
 * The single-flight cache key for a request: plain symbol when leg-free or
 * the basket is invalid, otherwise `SYMBOL::<legsHash>::<expiries>`. The
 * single-flight store upper-cases every key it stores/looks up, so this
 * returns that normalized form — a raw lower-case hash would miss a primed
 * entry.
 */
export function analyticsCacheKey(
  symbol: string,
  legs?: readonly AnalyticsLegInput[] | null,
  expiriesCount?: number,
): string {
  const upper = String(symbol ?? "").trim().toUpperCase();
  if (!upper) return "";
  const wireLegs = projectAnalyticsLegs(legs);
  if (!wireLegs) return upper;
  const expiries = normalizeExpiries(expiriesCount);
  return `${upper}::${legsHash(wireLegs)}::${expiries}`.toUpperCase();
}

function buildRequest(
  symbol: string,
  legs: readonly AnalyticsLegInput[] | null | undefined,
  expiriesCount?: number,
): AnalyticsRequest | null {
  const upper = String(symbol ?? "").trim().toUpperCase();
  if (!upper) return null;
  const wireLegs = projectAnalyticsLegs(legs);
  const expiries = normalizeExpiries(expiriesCount);
  const cacheKey = analyticsCacheKey(symbol, legs, expiriesCount);
  const fetcher: SingleFlightFetcher<OptionsAnalytics> = (sym, signal) =>
    fetchAnalytics(sym, wireLegs ?? undefined, signal, expiries);
  return { symbol: upper, legs: wireLegs, expiries, cacheKey, fetcher };
}

const store = createSingleFlightStore<OptionsAnalytics>({
  cacheSize: MAX_CACHED_SYMBOLS,
  fetcher: (symbol, signal) => fetchAnalytics(symbol, signal),
});

export const optionsAnalyticsState = store.state;
export const setOptionsAnalyticsState = store.setState;

/** Test/introspection hook — no UI reads this directly. */
export const __analyticsCache = store.cache;

/**
 * Cache hit costs zero requests; concurrent opens share the one flight.
 * Pass the dock legs to make the request basket-aware; omit them for the
 * plain leg-free read. The previous frame stays painted while a new-legs
 * flight resolves (same symbol), so a leg edit never blanks to a skeleton.
 */
export function loadAnalytics(
  symbol: string,
  legs?: readonly AnalyticsLegInput[] | null,
  expiriesCount?: number,
): Promise<OptionsAnalytics | null> {
  const request = buildRequest(symbol, legs, expiriesCount);
  if (!request) return Promise.resolve(null);
  lastRequest = request;
  return store.load(request.symbol, request.fetcher, {
    cacheKey: request.cacheKey,
    keepFrame: true,
  });
}

/** One forced re-read, reusing the last request's symbol, legs and ladder. */
export function refreshAnalytics(symbol?: string): Promise<OptionsAnalytics | null> {
  const target = symbol ?? lastRequest?.symbol ?? optionsAnalyticsState.symbol ?? undefined;
  if (!target) return Promise.resolve(null);
  const reuseLegs = lastRequest && lastRequest.symbol === target.toUpperCase() ? lastRequest : null;
  const request = buildRequest(
    target,
    reuseLegs?.legs ?? undefined,
    reuseLegs?.expiries,
  );
  if (!request) return Promise.resolve(null);
  lastRequest = request;
  return store.refresh(request.symbol, { cacheKey: request.cacheKey, fetcher: request.fetcher });
}

/** Cancel an in-flight read; the cache and the last painted frame survive. */
export const abortAnalytics = store.abort;

export function clearAnalytics(): void {
  lastRequest = null;
  store.clear();
}

onSessionReset(clearAnalytics);

export function __resetAnalytics(): void {
  lastRequest = null;
  store.reset();
}
