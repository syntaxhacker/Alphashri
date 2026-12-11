import { createEffect, createMemo, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import {
  fetchMarketSnapshot,
  mergeSnapshotDelta,
  readCachedMarketSnapshot,
  snapshotFromFullFrame,
  writeCachedMarketSnapshot,
  type MarketSnapshotParams,
  type MarketSnapshotWithVersion,
  type SnapshotDeltaFrame,
  type SnapshotFullFrame,
} from "../../api/marketScreener";
import type { MarketRow, MarketSnapshot, MarketUniverse } from "../../types/marketScreener";
import { isMarketOpenNow } from "../../state/holidays";
import { isUsMarketOpen } from "../../utils/marketClock";

/** A snapshot fetch that has not answered within this window is failed as timed out. */
export const MARKET_SNAPSHOT_TIMEOUT_MS = 15_000;
/** After this long still loading, the UI may hint that All NSE is warming up. */
export const MARKET_SNAPSHOT_WARMING_HINT_MS = 4_000;
/**
 * Auto-refresh cadence while the selected universe's cash session is live.
 * SSE notify is primary; this 2s poll is the fallback/body cadence — with the
 * backend's 5s cache TTL + scan, it bounds poll-phase display lag to ≤2s.
 */
export const MARKET_LIVE_POLL_MS = 2_000;
/**
 * Session re-check cadence for a closed universe. A closed market cannot change,
 * so this timer never fetches: it only re-evaluates the session clock so a
 * reopening switches back to the live cadence at the next boundary.
 */
export const MARKET_CLOSED_POLL_MS = 60_000;
/** Live safety-poll cadence while the snapshot stream is healthy. */
export const MARKET_SAFETY_POLL_WHEN_HEALTHY_MS = 60_000;
/** Minimum gap between sessionStorage persists triggered by delta frames. */
export const MARKET_DELTA_PERSIST_MIN_MS = 5_000;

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
  /** Stream/frame version of the current snapshot (`null` until a frame carries one). */
  snapshotVersion: () => string | null;
  /**
   * Applies a pushed full/delta frame without a network fetch.
   * Returns `true` when the frame was applied, `false` when it was stale,
   * out-of-sequence, or based on a different version.
   */
  applyExternalFrame: (frame: SnapshotFullFrame | SnapshotDeltaFrame) => boolean;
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
    /**
     * Live safety-poll cadence while `streamHealthy()` is true. Defaults to
     * `MARKET_SAFETY_POLL_WHEN_HEALTHY_MS` (60s); while unhealthy (or when no
     * `streamHealthy` is supplied) the live cadence stays `MARKET_LIVE_POLL_MS`.
     */
    safetyPollWhenHealthyMs?: number;
    /** Stream-health accessor (hub). Read reactively by the poll effect. */
    streamHealthy?: Accessor<boolean>;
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
  const initialSnapshot = untrack(snapshot);
  const [snapshotVersion, setSnapshotVersion] = createSignal<string | null>(
    (initialSnapshot as MarketSnapshotWithVersion | null)?.version ?? initialSnapshot?.asOf ?? null,
  );
  let requestedUniverse = universe();
  let abortController: AbortController | null = null;
  // Sequence of the last applied pushed frame; `null` until one lands. A REST
  // fetch carries no sequence, so it never reseeds this.
  let lastAppliedSequence: number | null = null;
  let lastDeltaPersistAt = 0;
  // Timeout/warming timers of the in-flight fetch, cleared when a pushed frame
  // supersedes it so a late timeout cannot error over applied data.
  let inFlightFetchTimers: number[] = [];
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
    // Tracked so a stream health flip re-arms at the new cadence at once:
    // healthy relaxes the live poll to the safety cadence, unhealthy (or no
    // stream accessor supplied) keeps the plain `MARKET_LIVE_POLL_MS` poll.
    const streamHealthyNow = options.streamHealthy ? options.streamHealthy() : false;
    void streamHealthyNow;
    let disposed = false;
    let timer: number | undefined;
    const arm = () => {
      if (disposed) return;
      // The cadence is decided at arm time. A closed window stays a session
      // re-check even if the market reopens inside it — no fetch at the
      // boundary, only a re-arm that adopts the live cadence from there.
      const live = isLiveUniverse(u);
      const healthy = options.streamHealthy ? options.streamHealthy() : false;
      const livePollMs = healthy
        ? (options.safetyPollWhenHealthyMs ?? MARKET_SAFETY_POLL_WHEN_HEALTHY_MS)
        : MARKET_LIVE_POLL_MS;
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
      }, live ? livePollMs : MARKET_CLOSED_POLL_MS);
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
      lastAppliedSequence = null;
      setSnapshotVersion(
        (cached as MarketSnapshotWithVersion | null)?.version ?? cached?.asOf ?? null,
      );
    } else if (untrack(snapshot) === null) {
      // First enable after the config gate (same universe): paint the cache
      // now, but do not make `snapshot` a dependency of this fetch effect.
      const cached = readCachedMarketSnapshot(u);
      if (cached) {
        setSnapshot(cached);
        setStale(true);
        setSnapshotVersion(
          (cached as MarketSnapshotWithVersion | null)?.version ?? cached.asOf ?? null,
        );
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
    inFlightFetchTimers = [timeoutId, warmingId];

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
        const fetchedVersion =
          (res as MarketSnapshotWithVersion).version ?? res.asOf ?? null;
        const pushedVersion = untrack(snapshotVersion);
        // A REST response older than a frame already applied from the stream
        // must not overwrite the newer pushed snapshot.
        if (fetchedVersion && pushedVersion && fetchedVersion < pushedVersion) {
          setIsLoading(false);
          setWarming(false);
          return;
        }
        if (fetchedVersion) setSnapshotVersion(fetchedVersion);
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

  const applyExternalFrame = (frame: SnapshotFullFrame | SnapshotDeltaFrame): boolean => {
    const frameUniverse =
      typeof (frame as { universe?: unknown }).universe === "string"
        ? (frame as { universe: string }).universe
        : null;
    const u = untrack(universe);
    if (frameUniverse && frameUniverse !== u) return false;
    const frameVersion =
      typeof frame.version === "string" && frame.version !== "" ? frame.version : null;
    if (!frameVersion) return false;
    const currentVersion = untrack(snapshotVersion);
    const current = untrack(snapshot);
    // Stale/duplicate guard: versions compare lexically (backend versions are
    // `as_of`-ordered), and sequence must move strictly forward.
    if (currentVersion && frameVersion <= currentVersion) return false;
    const sequence =
      typeof frame.sequence === "number" && Number.isFinite(frame.sequence)
        ? frame.sequence
        : null;
    if (sequence !== null && lastAppliedSequence !== null && sequence <= lastAppliedSequence) {
      return false;
    }
    const isFull = Array.isArray((frame as SnapshotFullFrame).rows);
    let next: MarketSnapshotWithVersion;
    if (isFull) {
      next = snapshotFromFullFrame(frame as SnapshotFullFrame, u, current);
    } else {
      const delta = frame as SnapshotDeltaFrame;
      if (!current) return false;
      if (delta.base_version && currentVersion && delta.base_version !== currentVersion) {
        return false;
      }
      // A gap means a frame was missed; applying on a wrong base corrupts rows.
      // The hub turns the same condition into its resync path.
      if (
        sequence !== null &&
        lastAppliedSequence !== null &&
        sequence !== lastAppliedSequence + 1
      ) {
        return false;
      }
      next = mergeSnapshotDelta(current, delta);
    }
    // A pushed frame supersedes any in-flight REST fetch: clear its timers so
    // the fetch-timeout cannot error over the applied frame, and let the
    // version guard in the fetch handler drop its (older) response.
    for (const id of inFlightFetchTimers) window.clearTimeout(id);
    inFlightFetchTimers = [];
    setSnapshot(next);
    setSnapshotVersion(frameVersion);
    if (sequence !== null) lastAppliedSequence = sequence;
    setStale(Boolean(next.stale));
    setError(null);
    setIsLoading(false);
    setWarming(false);
    // Same paint-cache rule as the fetch path: only unfiltered frames may be
    // persisted. Full frames always persist; deltas throttle to 1×/5s.
    if (!untrack(activeFilters)) {
      const now = Date.now();
      if (isFull || now - lastDeltaPersistAt >= MARKET_DELTA_PERSIST_MIN_MS) {
        lastDeltaPersistAt = now;
        writeCachedMarketSnapshot(u, next);
      }
    }
    return true;
  };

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
    snapshotVersion,
    applyExternalFrame,
  };
}
