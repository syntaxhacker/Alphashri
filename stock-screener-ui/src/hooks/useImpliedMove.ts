import { createEffect, createSignal, onCleanup } from "solid-js";
import {
  fetchUnderlying,
  fetchChain,
  OptionDockError,
  type OptionDockChain,
  type UnderlyingInfo,
} from "@/api/optionsDock";
import { isMarketOpenNow } from "@/state/holidays";
import { maxPain } from "@/utils/optionsMath";

export interface OILevels {
  support: number | null;
  resistance: number | null;
  maxPain: number | null;
  flip: number | null;
}

export interface ImpliedMove {
  symbol: string;
  expiry: string;
  dte: number;
  spot: number;
  atmStrike: number;
  ceLtp: number;
  peLtp: number;
  straddle: number;
  pct: number;
  pts: number;
  upper: number;
  lower: number;
  asOf: string | null;
  stale: boolean;
  oiLevels: OILevels;
}

interface CacheEntry {
  data: ImpliedMove | null;
  fetchedAt: number;
  ttl: number;
}

const cache = new Map<string, CacheEntry>();
/** Symbols kept across the tab's lifetime; least-recently-read is evicted first. */
const CACHE_MAX = 64;

function cachePut(key: string, entry: CacheEntry): void {
  // Re-insert so Map order tracks recency instead of first sighting.
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) return;
    cache.delete(oldest);
  }
}

// Exported for tests: seed/clear and inspect eviction without waiting out a TTL.
export const __clearImpliedMoveCache = () => cache.clear();
export const __impliedMoveCacheKeys = () => [...cache.keys()];

const LIVE_TTL_MS = 15_000;
const CLOSED_TTL_MS = 60_000;

function snapToStep(spot: number, step: number | null): number {
  if (!step || step <= 0) return Math.round(spot);
  return Math.round(spot / step) * step;
}

function nearestBothSidedRow(
  rows: OptionDockChain["rows"],
  targetStrike: number,
): { strike: number; ceLtp: number; peLtp: number } | null {
  let best: { strike: number; ceLtp: number; peLtp: number } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const row of rows) {
    const ceLtp = row.ce.ltp ?? 0;
    const peLtp = row.pe.ltp ?? 0;
    if (!(ceLtp > 0 && peLtp > 0)) continue;
    const distance = Math.abs(row.strike - targetStrike);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { strike: row.strike, ceLtp, peLtp };
    }
  }
  return best;
}

function computeOILevels(
  chain: OptionDockChain,
  spot: number,
): OILevels {
  const levels = chain.levels;
  const rows = chain.rows;

  // Try to get from API levels first
  let support: number | null = levels?.putWall?.strike ?? levels?.gex?.support?.strike ?? null;
  let resistance: number | null = levels?.callWall?.strike ?? levels?.gex?.resistance?.strike ?? null;
  let maxPainLevel: number | null = levels?.maxPain?.strike ?? null;
  let flip: number | null = levels?.gex?.flip ?? null;

  // Fallback: compute from rows when API levels are null
  if (support == null || resistance == null || maxPainLevel == null) {
    // Build chain data for maxPain calculation
    const chainForMaxPain = rows.map((row) => ({
      strike: row.strike,
      ceOi: row.ce.oi,
      peOi: row.pe.oi,
    }));

    if (support == null) {
      // Support: strike with max PE OI at or below spot
      let bestStrike: number | null = null;
      let bestOi = 0;
      for (const row of rows) {
        if (row.strike <= spot && row.pe.oi > bestOi) {
          bestOi = row.pe.oi;
          bestStrike = row.strike;
        }
      }
      support = bestStrike;
    }

    if (resistance == null) {
      // Resistance: strike with max CE OI at or above spot
      let bestStrike: number | null = null;
      let bestOi = 0;
      for (const row of rows) {
        if (row.strike >= spot && row.ce.oi > bestOi) {
          bestOi = row.ce.oi;
          bestStrike = row.strike;
        }
      }
      resistance = bestStrike;
    }

    if (maxPainLevel == null) {
      maxPainLevel = maxPain(chainForMaxPain);
    }
  }

  // Clean up: don't return duplicate prices (e.g., flip == resistance)
  if (flip != null && resistance != null && flip === resistance) {
    flip = null;
  }
  if (flip != null && support != null && flip === support) {
    flip = null;
  }

  return { support, resistance, maxPain: maxPainLevel, flip };
}

function isNotFnoError(error: unknown): error is OptionDockError {
  if (typeof error !== "object" || error === null) return false;
  const { name, kind, status } = error as { name?: unknown; kind?: unknown; status?: unknown };
  return name === "OptionDockError" && kind === "not_fno" && status === 404;
}

async function computeImpliedMove(
  symbol: string,
  signal: AbortSignal,
  refresh = false,
): Promise<ImpliedMove | null> {
  const upperSymbol = symbol.toUpperCase();
  const cached = cache.get(upperSymbol);
  const now = Date.now();
  const ttl = isMarketOpenNow() ? LIVE_TTL_MS : CLOSED_TTL_MS;

  if (cached && !refresh && now - cached.fetchedAt < cached.ttl) {
    // Touch on hit so a hot symbol is not evicted ahead of a cold one.
    cachePut(upperSymbol, cached);
    return cached.data;
  }
  // An expired entry is dead weight: drop it now instead of overwriting it
  // only if the same symbol is ever read again.
  if (cached) cache.delete(upperSymbol);

  let underlying: UnderlyingInfo | null;
  try {
    underlying = await fetchUnderlying(upperSymbol, signal);
  } catch (error) {
    // Unknown/non-F&O symbols are a stable empty, not a transient failure:
    // cache the miss so every chart mount does not re-fire the 404.
    // Shape check, not instanceof: the error crosses the (mocked) module
    // boundary in tests, where automocked instances fail instanceof.
    if (isNotFnoError(error)) {
      cachePut(upperSymbol, { data: null, fetchedAt: now, ttl });
      return null;
    }
    throw error;
  }
  if (!underlying || !underlying.fno) {
    cachePut(upperSymbol, { data: null, fetchedAt: now, ttl });
    return null;
  }

  const expiry = underlying.defaultExpiry ?? underlying.expiries[0]?.date;
  if (!expiry) {
    cachePut(upperSymbol, { data: null, fetchedAt: now, ttl });
    return null;
  }

  const expiryInfo = underlying.expiries.find((e) => e.date === expiry);
  const dte = expiryInfo?.dteDays ?? 0;

  const chain = await fetchChain(upperSymbol, expiry, signal, { refresh });
  if (!chain || chain.rows.length === 0) {
    cachePut(upperSymbol, { data: null, fetchedAt: now, ttl });
    return null;
  }

  const step = chain.levels?.step ?? null;
  const snappedStrike = snapToStep(chain.spot, step);
  const atmRow = nearestBothSidedRow(chain.rows, snappedStrike);

  if (!atmRow) {
    cachePut(upperSymbol, { data: null, fetchedAt: now, ttl });
    return null;
  }

  const straddle = atmRow.ceLtp + atmRow.peLtp;
  const spot = chain.spot;
  const pct = (straddle / spot) * 100;
  const pts = straddle;
  const upper = spot + straddle;
  const lower = spot - straddle;

  const oiLevels = computeOILevels(chain, spot);

  const result: ImpliedMove = {
    symbol: upperSymbol,
    expiry,
    dte,
    spot,
    atmStrike: atmRow.strike,
    ceLtp: atmRow.ceLtp,
    peLtp: atmRow.peLtp,
    straddle,
    pct,
    pts,
    upper,
    lower,
    asOf: chain.asOf,
    stale: underlying.marketState !== "open",
    oiLevels,
  };

  cachePut(upperSymbol, { data: result, fetchedAt: now, ttl });
  return result;
}

export function useImpliedMove(
  symbol: () => string,
  opts: { enabled: () => boolean; refreshKey: () => number },
) {
  const [data, setData] = createSignal<ImpliedMove | null>(null);
  const [loading, setLoading] = createSignal(false);

  let abortController: AbortController | null = null;
  let currentSymbol = "";

  const load = async (forceRefresh = false) => {
    const sym = symbol();
    const enabled = opts.enabled();
    const _refreshKey = opts.refreshKey();

    if (!enabled || !sym) {
      // Disabling is a teardown, not a pause: abort the in-flight read and
      // forget the current symbol so re-enabling the same one loads again
      // instead of early-returning on the stale currentSymbol guard.
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
      currentSymbol = "";
      setLoading(false);
      setData(null);
      return;
    }

    const upperSym = sym.toUpperCase();
    if (upperSym === currentSymbol && !forceRefresh) {
      return;
    }

    if (abortController) {
      abortController.abort();
    }
    // Capture this request's controller locally: a later load replaces the
    // shared abortController, and the continuation below must still read the
    // signal of the request it actually started.
    const controller = new AbortController();
    abortController = controller;
    currentSymbol = upperSym;

    setLoading(true);
    try {
      const result = await computeImpliedMove(upperSym, controller.signal, forceRefresh);
      if (!controller.signal.aborted) {
        setData(result);
      }
    } catch {
      if (!controller.signal.aborted) {
        setData(null);
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  };

  createEffect(() => {
    opts.refreshKey();
    opts.enabled();
    symbol();
    load(false);
  });

  createEffect(() => {
    const refreshKey = opts.refreshKey();
    if (refreshKey > 0 && isMarketOpenNow()) {
      load(true);
    }
  });

  onCleanup(() => {
    if (abortController) {
      abortController.abort();
    }
  });

  return { data, loading };
}