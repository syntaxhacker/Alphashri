import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import {
  fetchMarketSnapshot,
  readCachedMarketSnapshot,
  writeCachedMarketSnapshot,
  type MarketSnapshotParams,
} from "../../api/marketScreener";
import type { MarketRow, MarketSnapshot, MarketUniverse } from "../../types/marketScreener";
import { isMarketOpenNow } from "../../state/holidays";
import { isUsMarketOpen } from "../../utils/marketClock";

/** A snapshot fetch that has not answered within this window is failed as timed out. */
export const MARKET_SNAPSHOT_TIMEOUT_MS = 15_000;
/** After this long still loading, the UI may hint that All NSE is warming up. */
export const MARKET_SNAPSHOT_WARMING_HINT_MS = 4_000;
/** Auto-refresh cadence while the selected universe's cash session is live. */
export const MARKET_LIVE_POLL_MS = 5_000;
/**
 * Session re-check cadence for a closed universe. A closed market cannot change,
 * so this timer never fetches: it only re-evaluates the session clock so a
 * reopening switches back to MARKET_LIVE_POLL_MS at the next boundary.
 */
export const MARKET_CLOSED_POLL_MS = 60_000;

export interface UseMarketSnapshotResult {
  snapshot: () => MarketSnapshot | null;
  rows: () => MarketRow[];
  total: () => number;
  updateMode: () => string | null;
  asOf: () => string | null;
  isLoading: () => boolean;
  error: () => Error | null;
  /** `force` bypasses the server cache — used by the manual Refresh button. */
  refresh: (force?: boolean) => void;
  lastUpdated: () => string | null;
  stale: () => boolean;
  ageSec: () => number | null;
  warming: () => boolean;
}

/** Whether `u`'s cash session is open right now (holiday-aware for India). */
export function isLiveUniverse(u: MarketUniverse): boolean {
  return u === "us" ? isUsMarketOpen() : isMarketOpenNow();
}

/** Entry-wise equality: a rebuilt record with the same entries is the same request. */
function sameSnapshotFilters(
  prev: Record<string, string> | undefined,
  next: Record<string, string> | undefined,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  const prevKeys = Object.keys(prev);
  if (prevKeys.length !== Object.keys(next).length) return false;
  return prevKeys.every((key) => prev[key] === next[key]);
}

function documentHidden(): boolean {
  return (
    typeof document !== "undefined" &&
    (document.hidden === true || document.visibilityState === "hidden")
  );
}

/**
 * Solid-native port of src/hooks/useMarketSnapshot (still on React).
 * Restores the last snapshot from sessionStorage synchronously on mount so the
 * page paints instantly; the network fetch then replaces it.
 */
export function useMarketSnapshotSolid(
  universe: () => MarketUniverse,
  options: {
    force?: boolean;
    enabled?: () => boolean;
    /** Backend snapshot filters as a reactive getter, tracked like `universe`. */
    filters?: () => Record<string, string>;
    deferCacheUntilEnabled?: boolean;
    /** Columnar wire format. Omitted requests the plain JSON rows envelope. */
    wireFormat?: "columns";
  } = {},
): UseMarketSnapshotResult {
  const forceEveryFetch = options.force === true;
  // Static opt-in: the wire format is a build-time choice, not reactive state.
  // The decoded snapshot is identical, so both formats share one cache entry.
  const wireFormat = options.wireFormat;
  // Reactive getter, not a snapshot: a view switch must re-run the effect below.
  const enabled = options.enabled ?? (() => true);
  // Empty means the shared hub's unfiltered frame: normalize it (and any
  // entry-identical rebuild) to a stable value so the fetch effect below
  // neither refetches nor busts the identical-URL payload cache key.
  const activeFilters = createMemo<Record<string, string> | undefined>(
    () => {
      const f = options.filters?.();
      return f && Object.keys(f).length > 0 ? f : undefined;
    },
    undefined,
    { equals: sameSnapshotFilters },
  );
  const [nonce, setNonce] = createSignal(0);
  const startEnabled = enabled();
  // `deferCacheUntilEnabled` is for callers whose saved config can change the
  // universe: painting the old/default cache first makes the table visibly
  // flip. Other callers keep the instant cached paint.
  const cacheAtStart = options.deferCacheUntilEnabled ? startEnabled : true;
  const [snapshot, setSnapshot] = createSignal<MarketSnapshot | null>(
    cacheAtStart ? readCachedMarketSnapshot(universe()) : null,
  );
  const [isLoading, setIsLoading] = createSignal(startEnabled);
  const [error, setError] = createSignal<Error | null>(null);
  const [stale, setStale] = createSignal<boolean>(
    cacheAtStart && readCachedMarketSnapshot(universe()) !== null,
  );
  const [warming, setWarming] = createSignal(false);
  let requestedUniverse = universe();
  let abortController: AbortController | null = null;
  // Not reactive on purpose: a manual force applies to the next fetch only, and
  // writing a signal here would re-run the effect that consumes it.
  let forceNext = false;

  const refresh = (force = false) => {
    if (force) forceNext = true;
    setNonce((n) => n + 1);
  };

  // Re-arm after every tick so a session flip is picked up at the next boundary.
  // `universe()` is tracked so a switch re-arms against the new market at once.
  // Tracking `nonce` re-arms on every refresh (SSE notify, manual, visibility
  // catch-up) so the next tick lands a full cadence after the fetch just made
  // instead of duplicating it moments later.
  createEffect(() => {
    void nonce();
    if (!enabled()) return;
    const u = universe();
    let disposed = false;
    let timer: number | undefined;
    const arm = () => {
      if (disposed) return;
      // The cadence is decided at arm time. A closed window stays a session
      // re-check even if the market reopens inside it — no fetch at the
      // boundary, only a re-arm that adopts the 5s live cadence from there.
      const live = isLiveUniverse(u);
      timer = window.setTimeout(() => {
        if (disposed || !enabled()) return;
        // A hidden tab needs no fresh scan; re-arm so returning to the tab can
        // catch up via the visibility handler below instead of a stale tick.
        if (documentHidden()) {
          arm();
          return;
        }
        // A closed market cannot change, so there is nothing to fetch. This
        // timer exists only to catch a reopening: re-arming re-reads the clock.
        if (!live) {
          arm();
          return;
        }
        // The session may have closed inside a live window; do not send a
        // request for a market that is no longer trading.
        if (!isLiveUniverse(u)) {
          arm();
          return;
        }
        // A still-running request is skipped; the next tick re-checks, so a
        // hung fetch cannot pile up parallel scans.
        if (isLoading()) {
          arm();
          return;
        }
        refresh();
        arm();
      }, live ? MARKET_LIVE_POLL_MS : MARKET_CLOSED_POLL_MS);
    };
    arm();
    // Pause-on-hidden with a catch-up fetch on visible (the usePolling /
    // OptionChain pattern): a hidden tab clears the timer, and becoming
    // visible fetches at once for a live session, then re-arms. A closed
    // market still never fetches — visibility only re-arms its re-check.
    const onVisibilityChange = () => {
      if (disposed || !enabled()) return;
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      if (documentHidden()) return;
      if (isLiveUniverse(u) && !isLoading()) refresh();
      arm();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    onCleanup(() => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    });
  });

  createEffect(() => {
    // Tracking `enabled()` here means a view switch re-runs this effect. While
    // disabled, drop any in-flight request and surface neither loading nor an
    // error — the cached snapshot stays put for an instant paint on re-enable.
    if (!enabled()) {
      abortController?.abort();
      abortController = null;
      setIsLoading(false);
      setError(null);
      setWarming(false);
      return;
    }
    const u = universe();
    const snapshotFilters = activeFilters();
    const n = nonce();
    void n;
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    let cancelled = false;
    let timedOut = false;
    // Hydrate from the cache synchronously on a universe switch — the page
    // paints the last snapshot instantly instead of dropping to the skeleton.
    if (requestedUniverse !== u) {
      requestedUniverse = u;
      const cached = readCachedMarketSnapshot(u);
      setSnapshot(cached);
      setStale(cached !== null);
    } else if (untrack(snapshot) === null) {
      // First enable after the config gate (same universe): paint the cache
      // now, but do not make `snapshot` a dependency of this fetch effect.
      const cached = readCachedMarketSnapshot(u);
      if (cached) {
        setSnapshot(cached);
        setStale(true);
      }
    }
    setIsLoading(true);
    setError(null);
    setWarming(false);

    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
      window.clearTimeout(warmingId);
      setError(new Error("Market snapshot timed out"));
      setIsLoading(false);
      setWarming(false);
    }, MARKET_SNAPSHOT_TIMEOUT_MS);
    const warmingId = window.setTimeout(() => setWarming(true), MARKET_SNAPSHOT_WARMING_HINT_MS);

    const params: MarketSnapshotParams = {
      universe: u,
      force: forceEveryFetch || forceNext,
      ...(wireFormat ? { format: wireFormat } : {}),
      ...(snapshotFilters ? { filters: snapshotFilters } : {}),
    };
    // Consume the one-shot manual force; the next fetch (auto tick or manual
    // unforced refresh) must not inherit it.
    forceNext = false;
    fetchMarketSnapshot(params, { signal: controller.signal })
      .then((res) => {
        if (cancelled || controller.signal.aborted) return;
        window.clearTimeout(timeoutId);
        window.clearTimeout(warmingId);
        setSnapshot(res);
        setStale(Boolean(res.stale));
        setIsLoading(false);
        setWarming(false);
        // The paint cache is keyed by universe alone, so only the canonical
        // unfiltered frame may be written — a filtered frame would be painted
        // by unfiltered hub consumers on their next mount.
        if (!snapshotFilters) writeCachedMarketSnapshot(u, res);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        window.clearTimeout(timeoutId);
        window.clearTimeout(warmingId);
        if (timedOut) {
          setError(new Error("Market snapshot timed out"));
        } else if (controller.signal.aborted) {
          // Aborted by a universe change or unmount — stay silent.
          return;
        } else {
          setError(e instanceof Error ? e : new Error(String(e)));
        }
        setIsLoading(false);
        setWarming(false);
      });

    onCleanup(() => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      window.clearTimeout(warmingId);
      controller.abort();
    });
  });

  return {
    snapshot,
    rows: createMemo(() => snapshot()?.rows ?? []),
    total: createMemo(() => snapshot()?.total ?? 0),
    updateMode: createMemo(() => snapshot()?.updateMode ?? null),
    asOf: createMemo(() => snapshot()?.asOf ?? null),
    isLoading,
    error,
    refresh,
    lastUpdated: createMemo(() => snapshot()?.asOf ?? null),
    stale,
    ageSec: () => snapshot()?.ageSec ?? null,
    warming,
  };
}
