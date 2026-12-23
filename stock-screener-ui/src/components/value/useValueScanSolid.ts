import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import {
  valueScan,
  type ValueFilters,
  type ValueRow,
  type ValueScanResponse,
  type ValueSector,
} from "../../api/valueScan";

export interface ValueScanMeta {
  market: string;
  currency: string;
  as_of: string;
  scanned: number;
  matched: number;
  fields_complete: boolean;
  filters_applied: Record<string, unknown>;
}

export interface UseValueScanResult {
  data: () => ValueScanResponse | null;
  rows: () => ValueRow[];
  sectors: () => ValueSector[];
  meta: () => ValueScanMeta | null;
  warnings: () => string[];
  isLoading: () => boolean;
  error: () => Error | null;
  /** True when the displayed payload was not produced by the current filter key. */
  stale: () => boolean;
  refresh: () => void;
  lastUpdated: () => string | null;
}

const DEBOUNCE_MS = 300;

/**
 * A cached payload younger than this is served without a network revalidate.
 * It is a navigation cache, not a data cache: past the window the hook
 * revalidates in the background exactly as before, so freshness semantics are
 * unchanged for anything the user pauses on.
 */
export const VALUE_SCAN_CACHE_FRESH_MS = 30_000;

interface CacheEntry {
  response: ValueScanResponse;
  at: number;
}

/**
 * Solid-native port of src/hooks/useValueScan (which is still on React).
 * Same wire contract: debounced fetch, per-filter response cache, abort on
 * re-request. `filters` must be an accessor — the fetch re-arms when the
 * serialized filters change.
 */
export function useValueScanSolid(filters: () => ValueFilters): UseValueScanResult {
  const cacheRef = new Map<string, CacheEntry>();
  let abortController: AbortController | null = null;
  let immediateRef = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const [nonce, setNonce] = createSignal(0);
  const [data, setData] = createSignal<ValueScanResponse | null>(null);
  const [isLoading, setIsLoading] = createSignal(true);
  const [error, setError] = createSignal<Error | null>(null);

  const refresh = () => {
    immediateRef = true;
    setNonce((n) => n + 1);
  };

  const key = createMemo(() => JSON.stringify(filters()));
  const requestedMarket = createMemo(() => filters().market ?? "india");
  const [loadedKey, setLoadedKey] = createSignal<string | null>(null);

  createEffect(() => {
    const k = key();
    const n = nonce();
    void n;
    const market = requestedMarket();

    // Rows from another market describe a universe the user is no longer
    // looking at; keeping them under the new tab is a lie with a matching CSV.
    const current = untrack(data);
    if (current && current.market !== market) {
      setData(null);
      setLoadedKey(null);
    }

    const cached = cacheRef.get(k);
    const fresh = cached !== undefined && Date.now() - cached.at < VALUE_SCAN_CACHE_FRESH_MS;
    if (cached) {
      setData(cached.response);
      setLoadedKey(k);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }
    setError(null);

    // A fresh hit already answers this key: no debounce, no request, and no
    // abort controller to leak. Anything older still revalidates silently.
    // An explicit refresh is a user command, not navigation: it must always
    // revalidate, so the fresh window never swallows it.
    if (fresh && !immediateRef) return;

    let cancelled = false;

    const run = async (signal: AbortSignal): Promise<void> => {
      try {
        const res = await valueScan(filters(), { signal });
        if (cancelled || signal.aborted) return;
        cacheRef.set(k, { response: res, at: Date.now() });
        setData(res);
        setLoadedKey(k);
        setError(null);
        setIsLoading(false);
      } catch (e) {
        if (cancelled || signal.aborted) return;
        setError(e instanceof Error ? e : new Error(String(e)));
        setIsLoading(false);
      }
    };

    const startFetch = () => {
      abortController?.abort();
      const controller = new AbortController();
      abortController = controller;
      void run(controller.signal);
    };

    if (immediateRef) {
      immediateRef = false;
      startFetch();
      onCleanup(() => {
        cancelled = true;
        abortController?.abort();
      });
      return;
    }

    timer = setTimeout(startFetch, DEBOUNCE_MS);
    onCleanup(() => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      abortController?.abort();
    });
  });

  const rows = createMemo(() => data()?.rows ?? []);
  const sectors = createMemo(() => data()?.sectors ?? []);
  const warnings = createMemo(() => data()?.warnings ?? []);
  const meta = createMemo<ValueScanMeta | null>(() => {
    const d = data();
    return d
      ? {
          market: d.market,
          currency: d.currency,
          as_of: d.as_of,
          scanned: d.scanned,
          matched: d.matched,
          fields_complete: d.fields_complete,
          filters_applied: d.filters_applied,
        }
      : null;
  });

  const stale = createMemo(() => {
    const d = data();
    return d !== null && (loadedKey() !== key() || d.market !== requestedMarket());
  });

  return {
    data,
    rows,
    sectors,
    meta,
    warnings,
    isLoading,
    error,
    stale,
    refresh,
    lastUpdated: () => data()?.as_of ?? null,
  };
}
