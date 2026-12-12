
import { createEffect, createSignal, onCleanup } from "solid-js";
import { fetchPatternMatrix } from "@/api/chartPatterns";
import type { PatternMatrixResponse } from "@/types/chartPatterns";

/**
 * Per-timeframe matrix cache (mirrors the 60s registry / fullscreen-chart
 * pattern). One cache instance is shared by the single-TF and all-TF hooks of
 * a page mount via {@link createPatternMatrixCache}, so switching
 * single -> All (or back) reuses an already-loaded timeframe instead of
 * refetching it. Failures are never cached, so a failed section stays
 * retryable on the next mount/effect run.
 */
export const PATTERN_MATRIX_CACHE_MS = 60_000;

export interface PatternMatrixCacheEntry {
  expiresAt: number;
  promise: Promise<PatternMatrixResponse>;
}

export type PatternMatrixCache = Map<string, PatternMatrixCacheEntry>;

export function createPatternMatrixCache(): PatternMatrixCache {
  return new Map();
}

function matrixCacheKey(universe: string, refreshKey: string | null, timeframe: string): string {
  return `${universe}|${refreshKey ?? ""}|${timeframe}`;
}

export function fetchMatrixForTimeframe(
  cache: PatternMatrixCache,
  universe: string,
  timeframe: string,
  refreshKey: string | null = null,
): Promise<PatternMatrixResponse> {
  const key = matrixCacheKey(universe, refreshKey, timeframe);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.promise;
  const promise = fetchPatternMatrix(universe, { limit: 1000, timeframes: [timeframe] });
  const entry: PatternMatrixCacheEntry = { expiresAt: Date.now() + PATTERN_MATRIX_CACHE_MS, promise };
  cache.set(key, entry);
  promise.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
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
    return result.status === "fulfilled"
      ? { timeframe: tf, data: result.value, error: null }
      : { timeframe: tf, data: null, error: matrixErrorMessage(result.reason) };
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
  const cache = cacheArg ?? createPatternMatrixCache();
  const [data, setData] = createSignal<PatternMatrixResponse | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let token = 0;

  createEffect(() => {
    const u = universe();
    const en = enabled();
    const refresh = refreshKey();
    const ids = timeframes().join(",");
    if (!en || !u) return;
    const myToken = ++token;
    setLoading(true);
    setError(null);
    const idsList = ids ? ids.split(",") : [];
    const timer = window.setTimeout(() => {
      // A single-TF request goes through the shared per-TF cache so the All
      // view can reuse it (and vice versa); multi-TF selections keep the
      // existing merged endpoint call unchanged.
      const request =
        idsList.length === 1
          ? fetchMatrixForTimeframe(cache, u, idsList[0], refresh)
          : fetchPatternMatrix(u, { limit: 1000, timeframes: idsList });
      request
        .then((response) => {
          if (token !== myToken) return;
          setData(response);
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

  return { data, loading, error };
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
  const cache = cacheArg ?? createPatternMatrixCache();
  const [sections, setSections] = createSignal<PatternMatrixSectionState[]>([]);
  const [loading, setLoading] = createSignal(false);
  let token = 0;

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
          .then((response) => settleOne(tf, { data: response, error: null }))
          .catch((err: unknown) => settleOne(tf, { data: null, error: matrixErrorMessage(err) }));
      }
    }, 120);
    onCleanup(() => window.clearTimeout(timer));
  });

  return { sections, loading };
}
