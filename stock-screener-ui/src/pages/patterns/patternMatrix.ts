
import { createEffect, createSignal, onCleanup } from "solid-js";
import { fetchPatternMatrix } from "@/api/chartPatterns";
import type { PatternMatrixResponse } from "@/types/chartPatterns";

/**
 * Per-timeframe matrix cache (mirrors the 60s registry / fullscreen-chart
 * pattern). The hooks share one module-wide instance by default
 * ({@link getSharedPatternMatrixCache}), so switching single -> All (or
 * back), a second consumer, or a remount inside the TTL reuses an
 * already-loaded timeframe instead of refetching it. Failures are never
 * cached, so a failed section stays retryable on the next mount/effect run.
 */
export const PATTERN_MATRIX_CACHE_MS = 60_000;

export interface PatternMatrixCacheEntry {
  expiresAt: number;
  /** Fetch start (kept for diagnostics; staleness is the stamp + TTL). */
  createdAt: number;
  /** Refresh stamp the fetch started under (null = pre-summary fetch). */
  stampAtCreation: string | null;
  promise: Promise<PatternMatrixResponse>;
}

export type PatternMatrixCache = Map<string, PatternMatrixCacheEntry>;

export function createPatternMatrixCache(): PatternMatrixCache {
  return new Map();
}

/**
 * Module-wide shared instance (mirrors `patternsFullscreen`'s symbol-chart
 * cache): a page remount inside the 60s TTL reuses settled per-TF payloads
 * instead of refetching every timeframe, and concurrent hook consumers join
 * the same in-flight promises. Explicit `cacheArg` instances (tests) bypass
 * it. {@link __resetPatternMatrixCacheForTests} is the test seam.
 */
const sharedPatternMatrixCache = createPatternMatrixCache();

export function getSharedPatternMatrixCache(): PatternMatrixCache {
  return sharedPatternMatrixCache;
}

/** Test-only: the shared cache must not leak between cases. */
export function __resetPatternMatrixCacheForTests(): void {
  sharedPatternMatrixCache.clear();
}

/** One entry per (universe, timeframe); the stamp lives on the entry. */
function matrixCacheKey(universe: string, timeframe: string): string {
  return `${universe}|${timeframe}`;
}

/**
 * Drop cached entries so the next fetch for the timeframe re-requests instead
 * of replaying the 60s cache. With `timeframe` omitted every entry for the
 * universe goes. Failures are never cached, but a stale success from before a
 * truncated/partial load must not shadow the retry either.
 */
export function evictPatternMatrixCache(
  cache: PatternMatrixCache,
  universe: string,
  timeframe?: string,
): void {
  for (const key of cache.keys()) {
    if (!key.startsWith(`${universe}|`)) continue;
    if (timeframe && !key.endsWith(`|${timeframe}`)) continue;
    cache.delete(key);
  }
}

/**
 * Backend per-timeframe failure carried on a 200 payload (`errors[tf]`):
 * the store read for that timeframe degraded to no rows. Mapped to the
 * same section-error shape as a rejected fetch so the existing error
 * strip / Retry owns it instead of an empty, toggle-hidden column.
 */
export function matrixPayloadError(response: PatternMatrixResponse, timeframe: string): string | null {
  const detail = response.errors?.[timeframe];
  return typeof detail === "string" && detail ? `${timeframe}: ${detail}` : null;
}

/** Every per-timeframe failure on a (merged) payload, TF-qualified; null when healthy. */
export function matrixPayloadErrors(response: PatternMatrixResponse): string | null {
  const parts = Object.entries(response.errors ?? {})
    .filter(([, detail]) => typeof detail === "string" && detail)
    .map(([tf, detail]) => `${tf}: ${detail}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function fetchMatrixForTimeframe(
  cache: PatternMatrixCache,
  universe: string,
  timeframe: string,
  refreshKey: string | null = null,
): Promise<PatternMatrixResponse> {
  const key = matrixCacheKey(universe, timeframe);
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) {
    // Stamp-aware join: an unexpired entry answers when the caller has no
    // stamp yet (the pre-summary initial-load race) or when both stamps
    // agree. A null-stamped entry was cached BEFORE any summary/stamp was
    // known, so it is pre-scan data: it must not answer a later stamped
    // request (a scan completed elsewhere and rewrote the stored hits).
    // Two distinct non-null stamps mean a scan landed in between, so the
    // entry is stale and replaced below. The shared cache is additionally
    // evicted on fresh scan completion (see the store's finishTerminalJob).
    if (refreshKey == null || hit.stampAtCreation === refreshKey) {
      return hit.promise;
    }
  }
  const promise = fetchPatternMatrix(universe, { limit: 1000, timeframes: [timeframe] });
  const entry: PatternMatrixCacheEntry = {
    expiresAt: now + PATTERN_MATRIX_CACHE_MS,
    createdAt: now,
    stampAtCreation: refreshKey,
    promise,
  };
  cache.set(key, entry);
  // Failures are never cached: a rejection, or a 200 whose payload carries
  // this timeframe in `errors`, evicts so the next mount/retry re-requests.
  promise.then(
    (response) => {
      if (matrixPayloadError(response, timeframe) && cache.get(key) === entry) cache.delete(key);
    },
    () => {
      if (cache.get(key) === entry) cache.delete(key);
    },
  );
  return promise;
}

export interface PatternMatrixAllSection {
  timeframe: string;
  data: PatternMatrixResponse | null;
  error: string | null;
}

function matrixErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Failed to load pattern matrix";
}

/** Fetch every timeframe in parallel; one failure never blanks the others. */
export async function fetchMatrixAll(
  cache: PatternMatrixCache,
  universe: string,
  timeframes: string[],
  refreshKey: string | null = null,
): Promise<PatternMatrixAllSection[]> {
  const settled = await Promise.allSettled(
    timeframes.map((tf) => fetchMatrixForTimeframe(cache, universe, tf, refreshKey)),
  );
  return timeframes.map((tf, index) => {
    const result = settled[index];
    if (result.status === "fulfilled") {
      const payloadError = matrixPayloadError(result.value, tf);
      return payloadError
        ? { timeframe: tf, data: null, error: payloadError }
        : { timeframe: tf, data: result.value, error: null };
    }
    return { timeframe: tf, data: null, error: matrixErrorMessage(result.reason) };
  });
}

export interface PatternMatrixSectionState extends PatternMatrixAllSection {
  loading: boolean;
}

export function usePatternMatrix(
  universe: () => string,
  enabled: () => boolean,
  refreshKey: () => string | null,
  timeframes: () => string[],
  cacheArg?: PatternMatrixCache,
) {
  const cache = cacheArg ?? sharedPatternMatrixCache;
  const [data, setData] = createSignal<PatternMatrixResponse | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [retryCount, setRetryCount] = createSignal(0);
  let token = 0;
  // Latest scope, for retry eviction outside the effect.
  let scope = { universe: "", idsList: [] as string[] };

  createEffect(() => {
    const u = universe();
    const en = enabled();
    const refresh = refreshKey();
    const ids = timeframes().join(",");
    if (!en || !u) return;
    // Read after the enabled guard: a disabled hook must not wake on retry.
    retryCount();
    const myToken = ++token;
    const idsList = ids ? ids.split(",").filter(Boolean) : [];
    scope = { universe: u, idsList };
    // No timeframe to fetch: settle empty instead of calling the matrix
    // endpoint with `timeframes: []` (which serializes to no param at all
    // and widens the query to the backend default scope).
    if (idsList.length === 0) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      // A single-TF request goes through the shared per-TF cache so the All
      // view can reuse it (and vice versa); multi-TF selections keep the
      // existing merged endpoint call unchanged. RC2b deferred: splitting a
      // merged response into per-TF cache entries is not yet proven
      // equivalent to the backend's per-TF payloads (ltp/best/hit_count),
      // so multi-TF returns still refetch the merged call.
      const request =
        idsList.length === 1
          ? fetchMatrixForTimeframe(cache, u, idsList[0], refresh)
          : fetchPatternMatrix(u, { limit: 1000, timeframes: idsList });
      request
        .then((response) => {
          if (token !== myToken) return;
          setData(response);
          // A 200 can still carry per-TF backend failures: keep the healthy
          // rows painted and surface the failures on the error signal.
          const payloadError = matrixPayloadErrors(response);
          if (payloadError) setError(payloadError);
        })
        .catch((err: unknown) => {
          if (token !== myToken) return;
          setError(matrixErrorMessage(err));
        })
        .finally(() => {
          if (token !== myToken) return;
          setLoading(false);
        });
    }, 120);
    onCleanup(() => window.clearTimeout(timer));
  });

  /**
   * Re-request the current scope: evict its cache entries first so a cached
   * success cannot shadow the retry, then re-run the effect. Without this a
   * Retry click only re-renders the same error (the effect deps — universe,
   * refresh key, timeframes — are unchanged by a failed load).
   */
  const retry = (): void => {
    if (scope.universe) {
      for (const tf of scope.idsList) evictPatternMatrixCache(cache, scope.universe, tf);
    }
    setRetryCount((c) => c + 1);
  };

  return { data, loading, error, retry };
}

/**
 * Matrix data for every timeframe, one section per timeframe. Sections
 * settle independently: a rejected timeframe keeps its own error state while
 * the others render, and `loading` flips off only once every section settles.
 */
export function usePatternMatrixAll(
  universe: () => string,
  enabled: () => boolean,
  refreshKey: () => string | null,
  timeframes: () => string[],
  cacheArg?: PatternMatrixCache,
) {
  const cache = cacheArg ?? sharedPatternMatrixCache;
  const [sections, setSections] = createSignal<PatternMatrixSectionState[]>([]);
  const [loading, setLoading] = createSignal(false);
  let token = 0;
  // Bumped by every effect run; a targeted section retry captures it so a
  // scope change mid-retry cannot land its payload in the new scope.
  let fetchSeq = 0;

  createEffect(() => {
    // Bail before reading refreshKey/timeframes while disabled: keeps the
    // disabled hook off the page's derivation read budgets (and avoids
    // subscribing to scope changes that cannot affect a hidden view).
    if (!enabled()) return;
    const u = universe();
    if (!u) return;
    const refresh = refreshKey();
    const tfs = [...new Set(timeframes())].filter(Boolean);
    const myToken = ++token;
    fetchSeq += 1;
    if (tfs.length === 0) {
      setSections([]);
      setLoading(false);
      return;
    }
    setSections((prev) =>
      tfs.map((tf) => {
        const previous = prev.find((s) => s.timeframe === tf);
        return { timeframe: tf, data: previous?.data ?? null, error: null, loading: true };
      }),
    );
    setLoading(true);
    const timer = window.setTimeout(() => {
      let pending = tfs.length;
      const settleOne = (tf: string, patch: Partial<PatternMatrixSectionState>) => {
        if (token !== myToken) return;
        setSections((prev) =>
          prev.map((s) => (s.timeframe === tf ? { ...s, ...patch, loading: false } : s)),
        );
        pending -= 1;
        if (pending <= 0) setLoading(false);
      };
      for (const tf of tfs) {
        fetchMatrixForTimeframe(cache, u, tf, refresh)
          .then((response) => {
            const payloadError = matrixPayloadError(response, tf);
            settleOne(
              tf,
              payloadError ? { data: null, error: payloadError } : { data: response, error: null },
            );
          })
          .catch((err: unknown) => settleOne(tf, { data: null, error: matrixErrorMessage(err) }));
      }
    }, 120);
    onCleanup(() => window.clearTimeout(timer));
  });

  /**
   * Refetch one timeframe without touching the others: evict its cache entry,
   * mark only its section loading (its previous data stays put), and settle it
   * independently. Re-running the whole effect instead would flip healthy
   * sections back to their loading placeholders.
   */
  const retrySection = (tf: string): void => {
    const u = universe();
    if (!u || !sections().some((s) => s.timeframe === tf)) return;
    evictPatternMatrixCache(cache, u, tf);
    const mySeq = fetchSeq;
    const refresh = refreshKey();
    setSections((prev) =>
      prev.map((s) => (s.timeframe === tf ? { ...s, error: null, loading: true } : s)),
    );
    setLoading(true);
    const settleRetry = (patch: Partial<PatternMatrixSectionState>) => {
      if (fetchSeq !== mySeq || universe() !== u) return;
      setSections((prev) =>
        prev.map((s) => (s.timeframe === tf ? { ...s, ...patch, loading: false } : s)),
      );
      if (!sections().some((s) => s.loading)) setLoading(false);
    };
    fetchMatrixForTimeframe(cache, u, tf, refresh)
      .then((response) => {
        const payloadError = matrixPayloadError(response, tf);
        settleRetry(payloadError ? { data: null, error: payloadError } : { data: response, error: null });
      })
      .catch((err: unknown) => settleRetry({ data: null, error: matrixErrorMessage(err) }));
  };

  /** Refetch every section currently in error; healthy sections are untouched. */
  const retryFailedSections = (): void => {
    for (const section of sections()) {
      if (section.error) retrySection(section.timeframe);
    }
  };

  return { sections, loading, retrySection, retryFailedSections };
}
