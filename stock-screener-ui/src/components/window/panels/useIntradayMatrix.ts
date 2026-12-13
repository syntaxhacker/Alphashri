import { createMemo, createSignal, type Accessor } from "solid-js";
import {
  createPatternMatrixCache,
  usePatternMatrixAll,
  type PatternMatrixCache,
} from "@/pages/patterns/patternMatrix";
import { triggerScan } from "@/state/chartPatterns";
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

/** Test-only teardown: no cached flight survives into the next case. */
export function __resetIntradayMatrixCacheForTests(): void {
  sharedCache.clear();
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
  /** Bump the refresh key: both TFs refetch through the shared cache. */
  refresh: () => void;
  /**
   * Trigger a non-forced scan for both TFs at the current universe, then
   * refresh the stored matrix. No-op (resolves) while disabled.
   */
  scanNow: () => Promise<void>;
  /** True while `scanNow`'s scan triggers are in flight. */
  scanning: Accessor<boolean>;
  /** First scan-trigger failure message from the last `scanNow`, else null. */
  scanError: Accessor<string | null>;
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
  const [refreshCounter, setRefreshCounter] = createSignal(0);
  const refreshKey: Accessor<string | null> = () =>
    refreshCounter() === 0 ? null : `intraday-${refreshCounter()}`;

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

  const [scanning, setScanning] = createSignal(false);
  const [scanError, setScanError] = createSignal<string | null>(null);

  const refresh = (): void => {
    setRefreshCounter((n) => n + 1);
  };

  const scanNow = async (): Promise<void> => {
    if (!enabled()) return;
    setScanning(true);
    setScanError(null);
    const currentUniverse = universe();
    const results = await Promise.allSettled(
      INTRADAY_TFS.map((tf) => triggerScan(false, { universe: currentUniverse, timeframe: tf })),
    );
    const firstRejected = results.find((result) => result.status === "rejected");
    if (firstRejected?.status === "rejected") {
      const reason: unknown = firstRejected.reason;
      setScanError(
        reason instanceof Error && reason.message
          ? reason.message
          : reason != null && String(reason) !== ""
            ? String(reason)
            : "Scan failed",
      );
    }
    // Refresh even when a trigger rejected: a surviving TF may have stored hits.
    refresh();
    setScanning(false);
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
