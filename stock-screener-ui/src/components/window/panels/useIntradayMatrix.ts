import { createMemo, createSignal, type Accessor } from "solid-js";
import {
  createPatternMatrixCache,
  evictPatternMatrixCache,
  usePatternMatrixAll,
  type PatternMatrixCache,
} from "@/pages/patterns/patternMatrix";
import { getChartPatternsState, pollJob, triggerScan } from "@/state/chartPatterns";
import type { MarketRow } from "@/types/marketScreener";
import {
  buildIntradayMatrixData,
  INTRADAY_TFS,
  type IntradayMatrixData,
  type IntradayTf,
} from "./intradayMatrix";

export * from "./intradayMatrix";

/**
 * Module-scoped matrix cache shared by every intraday desk panel: Board,
 * Sector Tailwind and Patterns mounting together cost one request per TF
 * (5m + 15m), not one per panel. Failures are never cached by the factory.
 */
const sharedCache = createPatternMatrixCache();

/**
 * Module-shared refresh stamp + scanning state, subscribed to by every hook
 * instance: one panel's explicit refresh or completed scan invalidates and
 * refetches all sibling panels, and every panel's Scan button disables while
 * any panel's scan for the same universe is in flight. `scanError` stays
 * per-instance (only the panel that triggered a failed scan shows it).
 */
const [sharedRefreshCounter, setSharedRefreshCounter] = createSignal(0);
const [sharedScanningByUniverse, setSharedScanningByUniverse] = createSignal<
  ReadonlyMap<string, boolean>
>(new Map());

function setSharedScanning(universe: string, scanning: boolean): void {
  setSharedScanningByUniverse((prev) => {
    const next = new Map(prev);
    if (scanning) next.set(universe, true);
    else next.delete(universe);
    return next;
  });
}

/** Evict a universe's entries from the instance cache (and the shared one). */
function evictIntradayCache(cache: PatternMatrixCache, universe: string): void {
  if (!universe) return;
  evictPatternMatrixCache(cache, universe);
  if (cache !== sharedCache) evictPatternMatrixCache(sharedCache, universe);
}

/** Test-only teardown: no cached flight or scanning flag survives a case. */
export function __resetIntradayMatrixCacheForTests(): void {
  sharedCache.clear();
  setSharedScanningByUniverse(new Map());
}

export interface UseIntradayMatrixOptions {
  /**
   * Snapshot rows to join by symbol (usually the shared market-snapshot hub
   * rows). Absent ⇒ the join map is empty and snapshot fields fail closed.
   */
  snapshotRows?: Accessor<readonly MarketRow[] | null | undefined>;
  /** Test seam: override the shared cache. Defaults to the module cache. */
  cache?: PatternMatrixCache;
}

export interface UseIntradayMatrixResult {
  /** Full merged contract (per-TF sections, merged symbols, snapshot join). */
  data: Accessor<IntradayMatrixData>;
  byTf: Accessor<Record<IntradayTf, IntradayMatrixData["byTf"][IntradayTf]>>;
  /** True while any TF section is (re)fetching. */
  loading: Accessor<boolean>;
  /**
   * Evict the universe's cached entries, then bump the shared refresh key:
   * every mounted panel refetches both TFs over the network.
   */
  refresh: () => void;
  /**
   * Trigger a non-forced scan for both TFs at the current universe, then
   * broadcast a refresh to every panel. No-op (resolves) while disabled or
   * while a scan for the same universe is already in flight.
   */
  scanNow: () => Promise<void>;
  /** True while any panel's scan for this universe is in flight. */
  scanning: Accessor<boolean>;
  /**
   * Generic copy from the last failed `scanNow`, else null. Raw backend
   * detail is logged once at the failure site, never stored here.
   */
  scanError: Accessor<string | null>;
}

/** The one user-visible scan-failure copy (single sanitize point: here). */
export const INTRADAY_SCAN_ERROR_COPY = "Scan failed — try again.";

const TERMINAL_JOB_STATUSES = new Set(["completed", "failed", "cancelled"]);

function scanErrorMessage(reason: unknown): string {
  return reason instanceof Error && reason.message
    ? reason.message
    : reason != null && String(reason) !== ""
      ? String(reason)
      : "Scan failed";
}

/** The store's single tracked job when it belongs to this combo, else null. */
function jobForCombo(universe: string, timeframe: IntradayTf) {
  const job = getChartPatternsState()?.job ?? null;
  return job && job.universe === universe && job.timeframe === timeframe ? job : null;
}

/**
 * Failure recorded for the TF that just settled: the store's singleton
 * `error` (the same field the Patterns page surfaces via
 * `getChartPatternsState()`), read before the next TF's trigger clears it,
 * with a terminally failed job's own error as fallback.
 */
function scanFailureFor(universe: string, timeframe: IntradayTf): string | null {
  const state = getChartPatternsState();
  if (state?.error) return state.error;
  const job = jobForCombo(universe, timeframe);
  return job?.status === "failed" && job.error ? job.error : null;
}

/**
 * Intraday matrix data for `5m` + `15m` at the given pattern universe.
 * Wraps `usePatternMatrixAll` (per-TF settle independence, token-guarded
 * against stale responses) over the module cache; never fetches directly.
 */
export function useIntradayMatrix(
  universe: Accessor<string>,
  enabled: Accessor<boolean> = () => true,
  options: UseIntradayMatrixOptions = {},
): UseIntradayMatrixResult {
  const cache = options.cache ?? sharedCache;
  const refreshKey: Accessor<string | null> = () => {
    const n = sharedRefreshCounter();
    return n === 0 ? null : `intraday-${n}`;
  };

  const { sections } = usePatternMatrixAll(
    universe,
    enabled,
    refreshKey,
    () => [...INTRADAY_TFS],
    cache,
  );

  const data = createMemo<IntradayMatrixData>(() => {
    const en = enabled();
    const snapshotRows = options.snapshotRows?.() ?? undefined;
    if (!en) {
      return buildIntradayMatrixData({
        universe: universe(),
        sections: [],
        enabled: false,
        snapshotRows,
      });
    }
    return buildIntradayMatrixData({
      universe: universe(),
      sections: sections(),
      enabled: true,
      snapshotRows,
    });
  });

  const byTf = createMemo(() => data().byTf);
  const loading = createMemo(() => data().loading);

  const scanning: Accessor<boolean> = createMemo(
    () => sharedScanningByUniverse().get(universe()) ?? false,
  );
  const [scanError, setScanError] = createSignal<string | null>(null);

  const refresh = (): void => {
    // Evict before bumping: an explicit refresh must hit the network, not
    // join the settled entry under the cache's stamp-null grace. The shared
    // counter broadcast makes every sibling panel refetch too.
    evictIntradayCache(cache, universe());
    setSharedRefreshCounter((n) => n + 1);
  };

  const scanNow = async (): Promise<void> => {
    if (!enabled()) return;
    const currentUniverse = universe();
    if (sharedScanningByUniverse().get(currentUniverse)) return;
    setSharedScanning(currentUniverse, true);
    setScanError(null);
    let firstError: string | null = null;
    try {
      // Sequential per TF: the store tracks one job at a time (a new pollJob
      // stopPolling-supersedes the previous), and triggerScan resolves as
      // soon as the POST queues — failures land in state.error, never a
      // rejection. Awaiting each TF's job before triggering the next keeps
      // its terminal failure (or stored hits) attributable to that TF.
      for (const tf of INTRADAY_TFS) {
        try {
          await triggerScan(false, { universe: currentUniverse, timeframe: tf });
          const job = jobForCombo(currentUniverse, tf);
          if (job && !TERMINAL_JOB_STATUSES.has(job.status)) {
            await pollJob(job.job_id);
          }
          firstError ??= scanFailureFor(currentUniverse, tf);
        } catch (reason) {
          // The real store never rejects; keep the path for mocked/future
          // contracts so a rejection still surfaces instead of vanishing.
          firstError ??= scanErrorMessage(reason);
        }
      }
    } finally {
      if (firstError) {
        // Raw backend text stays in the console only (PatternsErrorCopy
        // policy); the panels render the generic copy stored here.
        console.error("[intraday] scan failed:", firstError);
        setScanError(INTRADAY_SCAN_ERROR_COPY);
      }
      // Broadcast-refresh even when a trigger failed: a surviving TF may
      // have stored hits. Evict the scanned universe first — the stamp-null
      // join would otherwise reuse the pre-scan payload — then bump the
      // shared counter so sibling panels refetch instead of staying empty.
      evictIntradayCache(cache, currentUniverse);
      refresh();
      setSharedScanning(currentUniverse, false);
    }
  };

  return {
    data,
    byTf,
    loading,
    refresh,
    scanNow,
    scanning,
    scanError,
  };
}
