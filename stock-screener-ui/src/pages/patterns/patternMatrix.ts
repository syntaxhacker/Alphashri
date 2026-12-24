
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { fetchPatternMatrix } from "@/api/chartPatterns";
import { ApiError } from "@/api/apiError";
import type { PatternHitDTO, PatternMatrixResponse } from "@/types/chartPatterns";
import { formatChartTimeLabel } from "@/utils/chart/time";
import { parseUtcTimestampMs } from "@/utils/ui-helpers";

/**
 * Per-timeframe matrix cache (mirrors the 60s registry / fullscreen-chart
 * pattern). The hooks share one module-wide instance by default
 * ({@link getSharedPatternMatrixCache}), so switching single -> All (or
 * back), a second consumer, or a remount inside the TTL reuses an
 * already-loaded timeframe instead of refetching it. Failures are never
 * cached, so a failed section stays retryable on the next mount/effect run.
 */
export const PATTERN_MATRIX_CACHE_MS = 60_000;
/**
 * Entries kept in one matrix cache. The TTL only stops an expired entry from
 * being *served*; without a cap the map kept every (universe, timeframe)
 * payload ever fetched for the life of the tab (each a full matrix page), so a
 * long session grew without bound. The All view needs about a dozen entries and
 * a scan evicts the affected universe, so this leaves ample reuse while
 * bounding a session.
 */
export const PATTERN_MATRIX_CACHE_MAX = 32;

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

/**
 * Reclaim one matrix cache before an insert: expired entries can never be
 * served again (a payload past its TTL is dead weight), and the oldest live
 * entries go once the cap is reached. Evicting a settled entry only costs a
 * refetch; evicting an in-flight one just means a later caller starts its own.
 */
function trimPatternMatrixCache(cache: PatternMatrixCache, now: number): void {
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(key);
  }
  while (cache.size >= PATTERN_MATRIX_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) return;
    cache.delete(oldest);
  }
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
      // Refresh recency so the cap below evicts the least recently used entry.
      cache.delete(key);
      cache.set(key, hit);
      return hit.promise;
    }
  }
  trimPatternMatrixCache(cache, now);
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
  /** Typed failure detail for structured 503/429 notices; null for payload errors. */
  apiError?: ApiError | null;
}

function matrixErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Failed to load pattern matrix";
}

function matrixApiError(err: unknown): ApiError | null {
  return err instanceof ApiError ? err : null;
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
        ? { timeframe: tf, data: null, error: payloadError, apiError: null }
        : { timeframe: tf, data: result.value, error: null, apiError: null };
    }
    return {
      timeframe: tf,
      data: null,
      error: matrixErrorMessage(result.reason),
      apiError: matrixApiError(result.reason),
    };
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
  const [apiError, setApiError] = createSignal<ApiError | null>(null);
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
      setApiError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setApiError(null);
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
          setApiError(matrixApiError(err));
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

  return { data, loading, error, apiError, retry };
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
        return {
          timeframe: tf,
          data: previous?.data ?? null,
          error: null,
          apiError: null,
          loading: true,
        };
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
              payloadError
                ? { data: null, error: payloadError, apiError: null }
                : { data: response, error: null, apiError: null },
            );
          })
          .catch((err: unknown) =>
            settleOne(tf, {
              data: null,
              error: matrixErrorMessage(err),
              apiError: matrixApiError(err),
            }),
          );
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
      prev.map((s) => (s.timeframe === tf ? { ...s, error: null, apiError: null, loading: true } : s)),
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
        settleRetry(
          payloadError
            ? { data: null, error: payloadError, apiError: null }
            : { data: response, error: null, apiError: null },
        );
      })
      .catch((err: unknown) =>
        settleRetry({
          data: null,
          error: matrixErrorMessage(err),
          apiError: matrixApiError(err),
        }),
      );
  };

  /** Refetch every section currently in error; healthy sections are untouched. */
  const retryFailedSections = (): void => {
    for (const section of sections()) {
      if (section.error) retrySection(section.timeframe);
    }
  };

  return { sections, loading, retrySection, retryFailedSections };
}

// ---------------------------------------------------------------------------
// Live overlay
//
// The matrix payload is the last batch scan; the live pseudo-universe keeps
// detecting setups in between. These helpers pin each fresh live detection to
// its symbol × timeframe cell for a short window so the matrix can badge it
// over the batch value (never replace it). Transport is injected: the page
// owns the live query, this hook owns freshness, dedupe and expiry.
// ---------------------------------------------------------------------------

/** Freshness window for a live detection; at 5 minutes the badge drops. */
export const LIVE_HIT_TTL_MS = 5 * 60_000;
/**
 * How long an expired cell anchor is kept. An anchor stops a re-delivered old
 * detection from looking new, but keeping every cell ever seen pinned the
 * whole session in memory (one entry per symbol × timeframe, each holding its
 * hit payload). Past this window the entry is dead weight: a re-delivery that
 * old carries its own `created_at`, so it still reads as expired on arrival.
 */
export const LIVE_HIT_ANCHOR_GRACE_MS = 2 * LIVE_HIT_TTL_MS;
/** Re-poll cadence for the live pseudo-universe feed. */
export const LIVE_HIT_POLL_MS = 30_000;
/** Expiry sweep cadence: a badge drops within this window of ageing out. */
export const LIVE_HIT_TICK_MS = 15_000;

/** One live detection pinned to a matrix cell (symbol × timeframe). */
export interface LiveHitEntry {
  /** `${symbol}|${timeframe}`: the dedupe key, one overlay per cell. */
  key: string;
  hit: PatternHitDTO;
  /**
   * Freshness anchor (epoch ms): the hit's own detection stamp when the
   * payload carries a parseable one (`created_at` is on the wire but not in
   * the DTO), else the receipt time. Never ahead of receipt.
   */
  at: number;
}

/** A still-fresh live entry with its age at read time. */
export interface LiveHitCell extends LiveHitEntry {
  ageMs: number;
}

/** Cell key for the live overlay: one key per symbol × timeframe. */
export function liveCellKey(symbol: string, timeframe: string): string {
  return `${symbol}|${timeframe}`;
}

export function liveHitKey(hit: Pick<PatternHitDTO, "symbol" | "timeframe">): string {
  return liveCellKey(hit.symbol, hit.timeframe);
}

/**
 * Identity of one detection across re-deliveries: the stored id when present,
 * else the natural key the live bell also uses. A poll returning the same
 * detection again must not reset its freshness anchor.
 */
function liveHitIdentity(hit: PatternHitDTO): string {
  if (hit.id != null && hit.id >= 0) return `id:${hit.id}`;
  return `${hit.pattern_id}|${hit.start_date ?? ""}|${hit.end_date ?? ""}|${hit.status}`;
}

/**
 * Detection stamp for the freshness window. The live DTO carries no typed
 * timestamp, but stored hits serialize `created_at`; trust it only when it
 * parses and is not ahead of the receipt clock (a skewed server clock must not
 * keep a badge alive).
 */
export function liveHitAt(hit: PatternHitDTO, receivedAt: number): number {
  const raw = (hit as PatternHitDTO & { created_at?: unknown }).created_at;
  const parsed = typeof raw === "string" ? parseUtcTimestampMs(raw) : NaN;
  return Number.isFinite(parsed) ? Math.min(parsed, receivedAt) : receivedAt;
}

/**
 * Fold a live poll into the overlay. Deduped by symbol × timeframe: the newest
 * detection per cell wins and an older re-delivery never refreshes the badge,
 * so a recurring hit ages out instead of pulsing forever.
 *
 * Entries past the freshness window are kept as anchors for a bounded grace
 * period ({@link LIVE_HIT_ANCHOR_GRACE_MS}): dropping them immediately would
 * let the next poll re-add the same old detection as if it were new, but
 * keeping them forever grows the overlay for the whole session (it was only
 * nominally bounded by symbols × timeframes). Read freshness through
 * {@link liveHitCells} / {@link expireLiveHits}.
 */
export function mergeLiveHits(
  previous: readonly LiveHitEntry[],
  incoming: readonly PatternHitDTO[],
  receivedAt: number,
  anchorGraceMs: number = LIVE_HIT_ANCHOR_GRACE_MS,
): LiveHitEntry[] {
  const byKey = new Map<string, LiveHitEntry>(previous.map((entry) => [entry.key, entry]));
  for (const [key, entry] of byKey) {
    if (receivedAt - entry.at > anchorGraceMs) byKey.delete(key);
  }
  for (const hit of incoming) {
    const key = liveHitKey(hit);
    const existing = byKey.get(key);
    if (existing) {
      // Same detection re-delivered: refresh its content but keep the anchor,
      // so a hit the feed keeps returning still ages out instead of pulsing
      // forever. A genuinely newer detection resets the window.
      const sameDetection = liveHitIdentity(existing.hit) === liveHitIdentity(hit);
      const at = sameDetection ? existing.at : liveHitAt(hit, receivedAt);
      if (!sameDetection && existing.at > at) continue;
      byKey.set(key, { key, hit, at });
      continue;
    }
    byKey.set(key, { key, hit, at: liveHitAt(hit, receivedAt) });
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

/** Drop entries past the freshness window. */
export function expireLiveHits(
  entries: readonly LiveHitEntry[],
  now: number,
  ttlMs: number = LIVE_HIT_TTL_MS,
): LiveHitEntry[] {
  return entries.filter((entry) => now - entry.at < ttlMs);
}

/** Fresh live entries keyed by cell, carrying their age for display. */
export function liveHitCells(
  entries: readonly LiveHitEntry[],
  now: number,
  ttlMs: number = LIVE_HIT_TTL_MS,
): Map<string, LiveHitCell> {
  const cells = new Map<string, LiveHitCell>();
  for (const entry of entries) {
    const ageMs = Math.max(0, now - entry.at);
    if (ageMs >= ttlMs) continue;
    cells.set(entry.key, { ...entry, ageMs });
  }
  return cells;
}

/** IST HH:MM for the live badge; "" when the anchor is unusable. */
export function formatLiveHitTime(at: number): string {
  return formatChartTimeLabel(at, "HM");
}

export interface LiveMatrixHitsOptions {
  /** Poll only while true; flipping false clears the overlay. */
  enabled: () => boolean;
  /**
   * Transport for the live pseudo-universe page. Injected so this hook never
   * imports the API module: the page passes
   * `() => fetchResults({ universe: LIVE_UNIVERSE, limit }).then((r) => r.items)`.
   */
  load: () => Promise<PatternHitDTO[]>;
  now?: () => number;
  ttlMs?: number;
  pollMs?: number;
}

/**
 * Polls the live pseudo-universe feed and keeps one fresh overlay entry per
 * symbol × timeframe. A failed poll keeps the previous overlay (it ages out
 * naturally); a disabled scope clears it.
 */
export function useLiveMatrixHits(options: LiveMatrixHitsOptions): {
  entries: () => LiveHitEntry[];
  cells: () => Map<string, LiveHitCell>;
} {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? LIVE_HIT_TTL_MS;
  const pollMs = options.pollMs ?? LIVE_HIT_POLL_MS;
  const [entries, setEntries] = createSignal<LiveHitEntry[]>([]);
  const [clock, setClock] = createSignal(now());

  createEffect(() => {
    if (!options.enabled()) {
      setEntries([]);
      return;
    }
    let disposed = false;
    let generation = 0;
    const sweep = () => {
      // Only the clock moves: expired entries stay as anchors so a re-delivered
      // old detection cannot look new (see mergeLiveHits).
      setClock(now());
    };
    const load = () => {
      const mine = ++generation;
      options.load().then(
        (hits) => {
          if (disposed || mine !== generation) return;
          const at = now();
          setClock(at);
          setEntries((prev) => mergeLiveHits(prev, hits, at));
        },
        () => {
          // Keep the last overlay: a failed poll must not blank a live badge.
        },
      );
    };
    // The effect keys off `enabled` only; loader/clock reads must not re-run it.
    untrack(load);
    const poll = window.setInterval(load, pollMs);
    const prune = window.setInterval(sweep, Math.min(LIVE_HIT_TICK_MS, pollMs));
    onCleanup(() => {
      disposed = true;
      window.clearInterval(poll);
      window.clearInterval(prune);
    });
  });

  return {
    entries: createMemo(() => expireLiveHits(entries(), clock(), ttlMs)),
    cells: createMemo(() => liveHitCells(entries(), clock(), ttlMs)),
  };
}
