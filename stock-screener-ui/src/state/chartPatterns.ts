/**
 * Chart Patterns state (net-new).
 *
 * Follows the app's `createSubscriber` pub/sub pattern (no Redux, no `useState`
 * for store data). All async loaders live here; the hook just subscribes.
 */

import { createFieldSubscriber } from "./createSubscriber";
import { onSessionReset } from "./session";
import { API_BASE } from "../api/config";
import { fetchWithAuth } from "./auth";
import { ApiError, asApiError, isAbortError } from "../api/apiError";
import type {
  TFSpec,
  Universe,
  PatternDef,
  PatternFamily,
  JobDTO,
  JobStatus,
  PatternHitDTO,
  PatternSummary,
  ScanProvenance,
  SymbolDetail,
  ChartPayload,
  PatternFilters,
  PatternsQuery,
} from "../types/chartPatterns";
import {
  QueueFullError,
  fetchTimeframes,
  fetchUniverses,
  fetchPatternCatalog,
  startScan,
  fetchJob,
  fetchActiveJobs,
  fetchResults,
  fetchSummary,
  fetchSymbolDetail,
  fetchSymbolChart,
  streamResults,
  streamJobStatus,
} from "../api/chartPatterns";
import type { JobStatusFrame } from "../api/chartPatterns";
import { normalizeFilterArray, normalizeSymbolList } from "../api/queryParams";
import { normalizeHomeMarket } from "../config/homeMarket";
import { clampLookbackBars } from "../config/patterns";
import { deepEqual } from "../utils/equality";
import { parseUtcTimestampMs } from "../utils/ui-helpers";
import {
  evictPatternMatrixCache,
  getSharedPatternMatrixCache,
} from "../pages/patterns/patternMatrix";

/** Poll cadence while a scan job is queued/running. */
export const POLL_INTERVAL_MS = 2000;
/**
 * Delays between poll ticks for a queued/running scan. The first few ticks
 * stay at 2s so a short job feels immediate, then 5s, then a 10s cap: a long
 * scan can run for minutes and the status endpoint does not need 2s hits for
 * its whole lifetime. The step index resets on job change and terminal status
 * (`stopPolling`).
 */
const POLL_BACKOFF_MS = [POLL_INTERVAL_MS, POLL_INTERVAL_MS, POLL_INTERVAL_MS, 5000, 5000, 10_000];
/** Coalesce streamed `onItem` appends into one store patch per flush window. */
const STREAM_FLUSH_MS = 50;
/**
 * Flush window for the live pseudo-universe. Live hits trickle in for minutes
 * (the backend live loop polls on a multi-second cadence) and every patch
 * re-derives the whole feed downstream (newest-first merge, matrix rows, grid
 * row map, …), so the cost is per notification, not per hit. One patch every
 * 250ms keeps the pane visibly live at a fraction of that cost; a user waiting
 * on an interactive query keeps the snappier 50ms window. The stream's end
 * still flushes immediately (`onDone`/`onError`), so nothing is left pending.
 */
const LIVE_STREAM_FLUSH_MS = 250;
/**
 * Silence bound for `/results/stream`: the timer starts at subscribe and is
 * reset by every `meta`/`item` frame, so a slow-but-progressing stream (a
 * frame at least every 15s) never trips it — total duration is unbounded,
 * inter-frame silence is not. Mirrors the 15s fetch bound in
 * `src/api/chartPatterns.ts` (`RESULTS_FETCH_TIMEOUT_MS`, #720 precedent).
 * On expiry the stream is aborted and the load falls through to the plain
 * `GET /results` fetch (once, like every other stream failure): a stream
 * that stalls pre-first-item under load (cold sole-1D probe: headers/meta,
 * then >15s of enrichment silence) must not hard-fail the page when the
 * non-streaming twin can still answer. If that fallback also fails, its
 * error (e.g. its own 15s timeout) surfaces instead.
 */
export const RESULTS_STREAM_IDLE_TIMEOUT_MS = 15_000;
export const DEFAULT_TIMEFRAME = "1D";
/** Reserved universe id for a hand-picked symbol scan (no preset universe). */
export const CUSTOM_UNIVERSE = "custom";
/**
 * Client-side pseudo-universe for live-loop hits (backend job universe `live`).
 * Deliberately absent from the backend registry: read-only/filterable via the
 * free-form `universe` query param, never scannable (`POST /scan` rejects it).
 */
export const LIVE_UNIVERSE = "live";
/**
 * True for every form the live pseudo-universe takes at runtime: the raw id
 * (`live`, pill/URL state), the registry label (`Live Intraday`), and the
 * upper-case/display forms page models substitute for the id — trimmed and
 * case-insensitive so hand-crafted values (`?universe=LIVE`) gate the same way.
 */
export function isLiveUniverse(value: string | null | undefined): boolean {
  const v = value?.trim().toLowerCase();
  return v === LIVE_UNIVERSE || v === "live intraday";
}

/**
 * Admissible universe for URL adoption and `/scan` auto-submission. Before the
 * registry loads (`universes.length === 0`) gating is deferred; once loaded,
 * unknown ids must fall back to the backend default instead of being hydrated
 * and POSTed (422). `custom`, `live` and the `all` legacy alias are client-side
 * / backend-normalised scopes with no registry pill of their own.
 */
export function isKnownPatternUniverse(
  universe: string | null | undefined,
  universes: readonly { id: string }[],
  defaultUniverse?: string | null,
): boolean {
  const value = universe?.trim();
  if (!value) return false;
  if (
    value === CUSTOM_UNIVERSE ||
    value === "all" ||
    isLiveUniverse(value) ||
    isUsPatternUniverse(value) ||
    isUsaPatternUniverse(value)
  ) {
    return true;
  }
  const registered = universes.filter((u) => u.id !== LIVE_UNIVERSE);
  if (registered.length === 0) return true;
  return (
    registered.some((u) => u.id === value) ||
    (!!defaultUniverse && defaultUniverse === value)
  );
}

/** Live-loop health snapshot (`GET /api/chart-patterns/live/status`); fields null/0 until the first poll. */
export interface LiveLoopStatus {
  enabled?: boolean | null;
  last_poll_at?: string | null;
  last_poll_duration_s?: number | null;
  seeded_symbols?: number | null;
  total_symbols?: number | null;
  appended_last?: number | null;
  detections_last?: number | null;
  detections_per_min?: number | null;
  gaps_total?: number | null;
  stale_total?: number | null;
  executor_fallback_total?: number | null;
  pool_workers?: number | null;
  /** Why seeding is paused/throttled (`api_budget_reserve`, `live_seed_reserve`, `api_budget_exhausted`); null = running. */
  seed_pause_reason?: string | null;
  /** Symbols still missing a seed ring. */
  seed_queue_depth?: number | null;
  /** ISO stamp of the last seed pass that reported to the status registry. */
  seed_last_pass_at?: string | null;
  /** ISO stamp of the last poll cycle that completed cleanly (null until one does). */
  last_success_at?: string | null;
  /** Cumulative watchdog stall/recovery counter (0 = none). */
  stall_count?: number | null;
  /** ISO stamp of the last live WS frame (null until one arrives). */
  ws_last_tick_at?: string | null;
  updated_at?: string | null;
}

/**
 * Fetch the live-loop health snapshot. Fail-soft by contract: non-ok responses
 * resolve null (the endpoint may not exist yet); network failures reject so
 * the caller can hide its badge. Never touches store state.
 */
export async function fetchLiveStatus(): Promise<LiveLoopStatus | null> {
  const response = await fetchWithAuth(`${API_BASE}/api/chart-patterns/live/status`);
  if (!response.ok) return null;
  return (await response.json()) as LiveLoopStatus;
}

/** Rows in the read-only stored-hits fallback under the Live placeholder. */
export const LIVE_FALLBACK_LIMIT = 5;
/** Refetch the fallback while live stays paused at most this often. */
const LIVE_FALLBACK_TTL_MS = 60_000;

let liveFallbackKey: string | null = null;
let liveFallbackAt = 0;

/**
 * Load the most recent stored pattern hits for the Live pane's read-only
 * fallback. Reuses the existing `/results` stored-hit API (no new endpoint)
 * with the live pseudo-universe omitted, so a paused live loop still shows
 * real recent patterns instead of a dead pane. Deduped per timeframe for
 * {@link LIVE_FALLBACK_TTL_MS}; failures are advisory and retried on the next
 * call. Never touches the main results query/state.
 */
export function loadLiveFallbackHits(): Promise<void> {
  const timeframe = state.timeframe || DEFAULT_TIMEFRAME;
  const key = `${timeframe}|${LIVE_FALLBACK_LIMIT}`;
  const now = Date.now();
  if (liveFallbackKey === key && now - liveFallbackAt < LIVE_FALLBACK_TTL_MS) {
    return Promise.resolve();
  }
  liveFallbackKey = key;
  liveFallbackAt = now;
  return fetchResults({ timeframe, limit: LIVE_FALLBACK_LIMIT, sort: "newest" })
    .then((data) => {
      if (liveFallbackKey !== key) return; // timeframe changed while in flight
      patch({ liveFallbackHits: data.items.slice(0, LIVE_FALLBACK_LIMIT) });
    })
    .catch(() => {
      if (liveFallbackKey === key) liveFallbackKey = null; // retry next call
    });
}

/** Persisted live-bell preference: browser-notify on newly confirmed live hits. */
const LIVE_BELL_STORAGE_KEY = "pattern-live-bell";

function readLiveBellEnabled(): boolean {
  try {
    return localStorage.getItem(LIVE_BELL_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

let liveBellEnabled = readLiveBellEnabled();
let liveBellSeedPending = false;
const liveBellSeen = new Set<string>();
/** Dedupe window, not a ledger: oldest identities are forgotten past this. */
const LIVE_BELL_SEEN_MAX = 2000;

function rememberLiveBellSeen(identity: string): void {
  // Re-insert so Set order tracks recency, then evict the oldest.
  liveBellSeen.delete(identity);
  liveBellSeen.add(identity);
  while (liveBellSeen.size > LIVE_BELL_SEEN_MAX) {
    const oldest = liveBellSeen.values().next().value;
    if (oldest === undefined) return;
    liveBellSeen.delete(oldest);
  }
}

// Test-only: bounded-set bookkeeping without driving a live stream.
export const __rememberLiveBellSeen = rememberLiveBellSeen;
export const __liveBellSeenKeys = () => [...liveBellSeen];

export function isLiveBellEnabled(): boolean {
  return liveBellEnabled;
}

function liveBellIdentity(hit: PatternHitDTO): string {
  return `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date}`;
}

export function setLiveBellEnabled(enabled: boolean): void {
  liveBellEnabled = enabled;
  try {
    localStorage.setItem(LIVE_BELL_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Storage unavailable (private mode): the in-memory flag still applies.
  }
  if (!enabled) {
    liveBellSeedPending = false;
    liveBellSeen.clear();
    return;
  }
  // Seed silently: hits already on screen plus the first incoming batch
  // (seed-pending until its flush) must not flood notifications.
  for (const hit of state.results) rememberLiveBellSeen(liveBellIdentity(hit));
  liveBellSeedPending = true;
  try {
    if (typeof Notification !== "undefined") {
      void Notification.requestPermission().catch(() => undefined);
    }
  } catch {
    return;
  }
}

function maybeNotifyLiveBell(hit: PatternHitDTO): void {
  if (!liveBellEnabled) return;
  const identity = liveBellIdentity(hit);
  if (liveBellSeedPending) {
    if (hit.status === "confirmed") rememberLiveBellSeen(identity);
    return;
  }
  // Forming hits are not recorded: the same identity confirming later must notify.
  if (hit.status !== "confirmed" || liveBellSeen.has(identity)) return;
  rememberLiveBellSeen(identity);
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    new Notification(`${hit.symbol} ${hit.pattern_name ?? hit.pattern_id} confirmed`, {
      body: `${hit.timeframe} · ${hit.direction}`,
    });
  } catch {
    return;
  }
}
const DEFAULT_RESULTS_LIMIT = 200;
/**
 * Page size when a page-local setup-state filter is active (any timeframe).
 * That filter runs after the page is fetched, so a 200-row page can hide
 * matches; 1000 is the backend's `PATTERN_RESULTS_MAX_LIMIT` default.
 */
const SETUP_FILTER_RESULTS_LIMIT = 1000;

/**
 * Page size `/results` uses for these filters: the setup-state filter widens
 * the page because it is applied client-side after the fetch. Exported so
 * paging UI derives its page count from the same rule as the loader.
 */
export function resultsPageLimit(filters: PatternFilters = state.filters): number {
  return (filters.display_statuses ?? []).length > 0
    ? SETUP_FILTER_RESULTS_LIMIT
    : DEFAULT_RESULTS_LIMIT;
}

/**
 * A combo whose last completed scan is older than this (or that has never been
 * scanned) is considered stale and gets an automatic background refresh, even
 * when it currently has hits. Keeps stored payloads (pivots) fresh.
 */
export const STALE_SCAN_MINUTES = 30;

export const DEFAULT_PATTERN_FILTERS: PatternFilters = {
  family: [],
  pattern_id: [],
  direction: [],
  status: [],
  display_statuses: [],
  quality: null,
  formed_within_bars: null,
  volume_confirmed: null,
  min_rr: null,
  symbol: null,
  symbols: [],
  q: "",
  history: 1,
  sequence: false,
  sequence_gap_days: 20,
  sequence_max_bars: null,
  sequence_step_status: [],
  min_base_days: null,
  max_range_pct: null,
  max_52w_gap: null,
  min_range_pos: null,
  min_confidence: null,
  min_breakout_score: null,
  min_rel_volume: null,
  min_volume_m: null,
  min_avg_volume_10d: 150,
  from_date: null,
  to_date: null,
  sort: "confidence",
};

export interface ChartPatternsState {
  timeframes: TFSpec[];
  universes: Universe[];
  defaultUniverse: string;
  patterns: PatternDef[];
  families: PatternFamily[];
  timeframe: string;
  selectedTimeframes: string[];
  universe: string;
  /** Lookback window in bars (null = Auto / server default). */
  lookbackBars: number | null;
  filters: PatternFilters;
  job: JobDTO | null;
  scanning: boolean;
  queuePosition: number | null;
  summary: PatternSummary | null;
  results: PatternHitDTO[];
  /**
   * Read-only recent stored hits shown under the Live placeholder while the
   * live loop is paused/disabled (loaded via {@link loadLiveFallbackHits}).
   * Deliberately separate from `results`: it never drives scans, filters,
   * paging or chart opens.
   */
  liveFallbackHits: PatternHitDTO[];
  total: number;
  /**
   * Server offset of the loaded results window: rows before this offset are
   * already in `results` (the next page starts here). Streamed appends never
   * reset it; a fresh (replacing) load starts it at that page's offset.
   * Optional so external state literals stay valid; absent reads as 0.
   */
  resultsOffset?: number;
  /** True when the server reported rows past the loaded window (more pages). */
  resultsHasMore?: boolean;
  dataThrough: string | null;
  /** True while a `/results/stream` connection is still appending items. */
  streaming: boolean;
  /** Echo of the last replay scan request (null = live scan). Surfaces the job's as-of label. */
  lastScanAsOf: string | null;
  /** Echo of the last replay scan window start (null = any). */
  lastScanFrom: string | null;
  selectedSymbol: string | null;
  detail: SymbolDetail | null;
  detailChart: ChartPayload | null;
  loading: boolean;
  error: string | null;
  /** Typed failure detail for status-aware Retry. Additive; `error` stays a string.
   * Optional so existing panel test fixtures that build a full state literal still compile. */
  apiError?: ApiError | null;
}

function createInitialState(): ChartPatternsState {
  return {
    timeframes: [],
    universes: [],
    defaultUniverse: "",
    patterns: [],
    families: [],
    timeframe: DEFAULT_TIMEFRAME,
    selectedTimeframes: [DEFAULT_TIMEFRAME],
    universe: "",
    lookbackBars: null,
    filters: { ...DEFAULT_PATTERN_FILTERS },
    job: null,
    scanning: false,
    queuePosition: null,
    summary: null,
    results: [],
    liveFallbackHits: [],
    total: 0,
    resultsOffset: 0,
    resultsHasMore: false,
    dataThrough: null,
    streaming: false,
    lastScanAsOf: null,
    lastScanFrom: null,
    selectedSymbol: null,
    detail: null,
    detailChart: null,
    loading: false,
    error: null,
    apiError: null,
  };
}

let state: ChartPatternsState = createInitialState();
let pollTimer: ReturnType<typeof setTimeout> | null = null;
/** Index into POLL_BACKOFF_MS; reset by stopPolling() (job change/terminal). */
let pollTick = 0;
let pollToken = 0;
let jobStreamController: AbortController | null = null;
let inflight = 0;

/**
 * Monotonic generations for the two background loaders. A response (or failure)
 * whose generation is no longer the latest is stale and must not touch state —
 * otherwise a slow earlier request overwrites fresher data (or a slow failure
 * surfaces an error for a view that already recovered).
 */
let resultsGeneration = 0;
let summaryGeneration = 0;
/**
 * Symbol drill-down generation. The current selection alone cannot order two
 * requests for the same symbol (X -> Y -> X), so a generation is what lets a
 * late older response (or failure) be dropped instead of landing over newer data.
 */
let symbolDetailGeneration = 0;
/**
 * Scan-submit generation. Two scans for different scopes can be in flight at
 * once (universe switched between clicks); the older POST response - success
 * or failure - must not overwrite the newer scan's job/scanning state.
 */
let scanGeneration = 0;
/** Latest-wins for the active-jobs adoption (two catalog bootstraps). */
let activeJobsGeneration = 0;
/** Latest-wins for catalog registry loads (direct + bootstrap callers). */
let catalogGeneration = 0;
/** AbortController for the in-flight `/results/stream` connection (if any). */
let resultsStreamController: AbortController | null = null;
/**
 * Signature of the query whose `/results/stream` request is currently in
 * flight. A duplicate `loadResults()` for the same query returns early instead
 * of opening a second stream and re-blanking the visible results.
 */
let inFlightQuerySig: string | null = null;
type HitComparator = (a: PatternHitDTO, b: PatternHitDTO) => number;

/**
 * In-flight single-flight joins (no TTL): an identical concurrent
 * `loadResults`/`loadSummary`/`triggerScan` call shares the pending promise
 * instead of issuing a second request, and `pollJob` for a job already being
 * tracked joins instead of reopening its stream. Entries clear on settle, so
 * a later sequential call always refetches. Distinct keys never join.
 */
const inFlightResults = new Map<string, Promise<void>>();
const inFlightSummaries = new Map<string, Promise<void>>();
const inFlightScans = new Map<string, Promise<void>>();
const inFlightActiveJobs = new Map<string, Promise<void>>();
const inFlightCatalogs = new Map<string, Promise<void>>();
let inFlightPoll: { jobId: string; promise: Promise<void> } | null = null;

/**
 * Last successful settle per loader, consulted ONLY by `loadCatalog`'s
 * trailing pair: if the hydration pair for the identical query settled
 * while the catalog fetch was in flight, the trailing load would refetch
 * the same URL moments later (the summary endpoint settles faster than
 * the registries; the stream usually still joins in-flight). This is
 * bootstrap sequencing, not a loader cache — direct `loadResults` /
 * `loadSummary` calls still always refetch after settle.
 */
let settleSeq = 0;
let lastSettledResults: { key: string; seq: number } | null = null;
let lastSettledSummary: { key: string; seq: number } | null = null;

function recordResultsSettled(key: string): void {
  settleSeq += 1;
  lastSettledResults = { key, seq: settleSeq };
}

function recordSummarySettled(key: string): void {
  settleSeq += 1;
  lastSettledSummary = { key, seq: settleSeq };
}

/**
 * Selection-batch state (see `batchSelectionLoads`): while a batch is open,
 * reload-triggering setters record intent instead of fetching, and the
 * outermost batch end fires one reload for the final query.
 */
let selectionBatchDepth = 0;
let batchReloadPending = false;
let batchLookbackScanPending = false;

function joinInFlight(
  map: Map<string, Promise<void>>,
  key: string,
  start: () => Promise<void>,
): Promise<void> {
  const existing = map.get(key);
  if (existing) return existing;
  const promise = start();
  map.set(key, promise);
  const clear = (): void => {
    if (map.get(key) === promise) map.delete(key);
  };
  void promise.then(clear, clear);
  return promise;
}

// Distance to trigger is backend-computed (`pct_to_trigger`); hits without
// the field have no meaningful distance and sort last.
function distanceOf(hit: PatternHitDTO): number | null {
  const v = hit.pct_to_trigger;
  return v != null && Number.isFinite(v) ? v : null;
}

// Single source for the keys / nulls-last / id DESC tie-breaks used by both the
// one-shot sort and the incremental merge so they cannot drift apart.
function comparatorForSort(sort: string | undefined): HitComparator {
  const byId = (a: PatternHitDTO, b: PatternHitDTO) => (b.id ?? 0) - (a.id ?? 0);
  if (sort === "newest") {
    return (a, b) =>
      (a.bars_ago ?? Number.POSITIVE_INFINITY) - (b.bars_ago ?? Number.POSITIVE_INFINITY) ||
      (b.confidence ?? 0) - (a.confidence ?? 0) ||
      byId(a, b);
  }
  if (sort === "range_pos") {
    return (a, b) =>
      (b.range_pos ?? -Infinity) - (a.range_pos ?? -Infinity) ||
      (b.confidence ?? 0) - (a.confidence ?? 0) ||
      byId(a, b);
  }
  if (sort === "breakout") {
    return (a, b) =>
      (b.breakout_score ?? -Infinity) - (a.breakout_score ?? -Infinity) ||
      (b.confidence ?? 0) - (a.confidence ?? 0) ||
      byId(a, b);
  }
  if (sort === "distance") {
    return (a, b) => {
      const da = distanceOf(a);
      const db = distanceOf(b);
      if (da == null && db == null) {
        return (b.confidence ?? 0) - (a.confidence ?? 0) || byId(a, b);
      }
      if (da == null) return 1;
      if (db == null) return -1;
      return (
        Math.abs(da) - Math.abs(db) ||
        (b.confidence ?? 0) - (a.confidence ?? 0) ||
        byId(a, b)
      );
    };
  }
  return (a, b) => (b.confidence ?? 0) - (a.confidence ?? 0) || byId(a, b);
}

/**
 * Keep streamed hits in the active result order: `newest` = freshest bars
 * first (`bars_ago` asc), `range_pos` = consolidation position desc,
 * `breakout` = breakout-conviction score desc, `distance` = closest to the
 * trigger (absolute distance asc, nulls last) and anything else =
 * `confidence` desc (server default).
 *
 * Keys + nulls-last + `id DESC` tie-break mirror the server's order_by
 * (store.py) so the final order matches `GET /results` deterministically.
 */
export function sortStreamedHits(hits: PatternHitDTO[], sort: string | undefined): PatternHitDTO[] {
  // The stream arrives in worker-completion order, so the client must sort.
  return [...hits].sort(comparatorForSort(sort));
}

/**
 * Fold an unsorted batch into a list already sorted by `sort` without
 * re-sorting the accumulated list. Stable on ties (`> 0`, never `<= 0`) so the
 * result matches one stable sort of the concatenation.
 */
export function mergeStreamedHits(
  existingSorted: PatternHitDTO[],
  batch: PatternHitDTO[],
  sort: string | undefined,
): PatternHitDTO[] {
  const cmp = comparatorForSort(sort);
  const sortedBatch = [...batch].sort(cmp);
  if (existingSorted.length === 0) return sortedBatch;
  if (sortedBatch.length === 0) return existingSorted;
  // Append fast path: a batch that sorts entirely after the feed needs no
  // comparison walk, just the concatenation (the merge below would copy the
  // same references). `<= 0` keeps the merge's stability rule: on a full tie
  // the existing element goes first.
  if (cmp(existingSorted[existingSorted.length - 1], sortedBatch[0]) <= 0) {
    return existingSorted.concat(sortedBatch);
  }
  const merged: PatternHitDTO[] = [];
  let i = 0;
  let j = 0;
  while (i < existingSorted.length && j < sortedBatch.length) {
    if (cmp(existingSorted[i], sortedBatch[j]) > 0) merged.push(sortedBatch[j++]);
    else merged.push(existingSorted[i++]);
  }
  while (i < existingSorted.length) merged.push(existingSorted[i++]);
  while (j < sortedBatch.length) merged.push(sortedBatch[j++]);
  return merged;
}

/**
 * Identity used to keep appended pages from duplicating a hit: the stored id
 * when present, else the same natural key the live bell uses. Server pages are
 * disjoint for a stable query, but data can move between two page requests.
 */
function hitIdentity(hit: PatternHitDTO): string {
  if (hit.id != null) return `id:${hit.id}`;
  return liveBellIdentity(hit);
}

/**
 * Merge a newly fetched page into the loaded window, dropping hits already
 * present (a retried/overlapping page or a partial stream followed by its GET
 * fallback). Keeps the window's sort order via the incremental merge.
 */
function mergeAppendedHits(
  existingSorted: PatternHitDTO[],
  batch: PatternHitDTO[],
  sort: string | undefined,
): PatternHitDTO[] {
  const seen = new Set(existingSorted.map(hitIdentity));
  const fresh = batch.filter((hit) => {
    const key = hitIdentity(hit);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return mergeStreamedHits(existingSorted, fresh, sort);
}

/**
 * Structural equality of two streamed values. A re-sent payload is a freshly
 * parsed object graph, so its nested arrays/objects never share references
 * with the painted row: a reference-only field check would classify every
 * re-emit as changed and defeat the no-op skip. Keeping the previous object
 * only when the content is structurally equal is what makes downstream
 * reference-keyed memos (`PatternGrid`'s `sameHit`) see no change at all.
 */
function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!sameContent(a[i], b[i])) return false;
    return true;
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(aRecord), ...Object.keys(bRecord)]);
  for (const key of keys) {
    if (!sameContent(aRecord[key], bRecord[key])) return false;
  }
  return true;
}

function sameHitContent(a: PatternHitDTO, b: PatternHitDTO): boolean {
  return sameContent(a, b);
}

/**
 * Merge a live batch into the sorted feed treating a re-emitted identity as an
 * update of its row, not a second row (the live loop re-reports a setup as it
 * evolves, and a reconnect replays the page):
 *
 * - unchanged payload: keep the object already in the feed (stable reference);
 * - changed payload: drop the superseded row, merge the new object in order;
 * - new identity: merge it in.
 *
 * `byIdentity` survives across flushes of one load so this costs nothing per
 * hit beyond the batch walk. `replacing` is the same-query reload's first
 * flush: the list is rebuilt from the batch, so unchanged hits are re-added
 * (with their previous objects) instead of being dropped, and the map is
 * re-seeded from the rebuilt list afterwards by the caller.
 *
 * Returns `existingSorted` itself when the batch changed nothing, so the
 * caller can skip the store patch entirely.
 */
function mergeLiveHits(
  existingSorted: PatternHitDTO[],
  batch: PatternHitDTO[],
  sort: string | undefined,
  byIdentity: Map<string, PatternHitDTO>,
  replacing: boolean,
): PatternHitDTO[] {
  const fresh: PatternHitDTO[] = [];
  // One slot per identity in this batch: a later payload for the same identity
  // updates the slot instead of appending a second row.
  const staged = new Map<string, number>();
  const superseded = new Set<string>();
  for (const hit of batch) {
    const identity = hitIdentity(hit);
    const previous = byIdentity.get(identity);
    if (previous && sameHitContent(previous, hit)) {
      if (replacing && !staged.has(identity)) {
        staged.set(identity, fresh.length);
        fresh.push(previous);
      }
      continue;
    }
    if (previous) superseded.add(identity);
    byIdentity.set(identity, hit);
    const slot = staged.get(identity);
    if (slot != null) fresh[slot] = hit;
    else {
      staged.set(identity, fresh.length);
      fresh.push(hit);
    }
  }
  if (fresh.length === 0) return existingSorted;
  const kept =
    superseded.size === 0 || existingSorted.length === 0
      ? existingSorted
      : existingSorted.filter((hit) => !superseded.has(hitIdentity(hit)));
  return mergeStreamedHits(kept, fresh, sort);
}

/**
 * Reconnect delays for the live results tail. `/results/stream` answers one
 * page per response and closes it, so a live tail is a loop of short streams:
 * the 3s base matches the poll it replaces, backs off while reconnects bring
 * nothing new, and resets as soon as a connection merges a new/changed row.
 * Bounded: a dead backend is retried every 15s, never hammered.
 */
export const LIVE_TAIL_BACKOFF_MS = [3000, 5000, 10_000, 15_000] as const;
/** Hidden-tab wait; a `visibilitychange` wakes it early. */
const LIVE_TAIL_HIDDEN_WAIT_MS = 60_000;
/** Recheck while a regular results load owns the feed (see `runLiveResultsTail`). */
const LIVE_TAIL_BUSY_WAIT_MS = 250;

interface LiveResultsTail {
  refs: number;
  stopped: boolean;
  controller: AbortController | null;
  sleepTimer: ReturnType<typeof setTimeout> | null;
  wake: (() => void) | null;
  attempt: number;
  byIdentity: Map<string, PatternHitDTO>;
  removeVisibility: (() => void) | null;
}

let liveResultsTail: LiveResultsTail | null = null;

/** One interruptible delay shared by the tail loop (visibility aborts it early). */
function sleepLiveTail(tail: LiveResultsTail, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      if (tail.sleepTimer !== null) clearTimeout(tail.sleepTimer);
      tail.sleepTimer = null;
      tail.wake = null;
      resolve();
    };
    tail.wake = done;
    tail.sleepTimer = setTimeout(done, ms);
  });
}

/**
 * One `/results/stream` response: coalesce its items like a normal load, then
 * merge them by identity. Never replaces the list (a regular load owns that,
 * and aborts this connection first), so a reconnect can only add/update rows.
 * Returns true when the painted feed actually changed.
 */
async function streamLiveResultsOnce(
  tail: LiveResultsTail,
  query: PatternsQuery,
): Promise<boolean> {
  const controller = new AbortController();
  tail.controller = controller;
  const uiSort = state.filters.sort;
  const timeframe = state.timeframe;
  let pending: PatternHitDTO[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let changed = false;
  const current = (): boolean =>
    !tail.stopped && liveResultsTail === tail && tail.controller === controller;

  const flush = (): void => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!current()) return;
    const batch = pending;
    pending = [];
    if (batch.length === 0) return;
    if (liveBellSeedPending) liveBellSeedPending = false;
    const merged = mergeLiveHits(state.results, batch, uiSort, tail.byIdentity, false);
    // An unchanged re-send (the server replays the page on every reconnect)
    // returns the same array: no patch, no downstream render.
    if (merged === state.results) return;
    changed = true;
    patch({ results: merged });
  };
  const scheduleFlush = (): void => {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(flush, LIVE_STREAM_FLUSH_MS);
  };
  const armIdle = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), RESULTS_STREAM_IDLE_TIMEOUT_MS);
  };

  try {
    armIdle();
    await streamResults(query, {
      signal: controller.signal,
      onMeta: (meta) => {
        if (!current()) return;
        armIdle();
        patch({
          total: meta.total ?? 0,
          // A re-parsed but equal summary must not wake its subscribers.
          summary:
            meta.summary && !deepEqual(meta.summary, state.summary)
              ? meta.summary
              : state.summary,
          dataThrough: meta.data_through ?? state.dataThrough,
        });
      },
      onItem: (item) => {
        if (!current()) return;
        armIdle();
        maybeNotifyLiveBell(item);
        if (!passesResultFilters(item, state.filters, timeframe)) return;
        pending.push(item);
        scheduleFlush();
      },
      onDone: flush,
      onError: flush,
    });
  } catch {
    // `streamResults` reports failures via `onError` and never throws in
    // production; swallow anyway so one bad connection cannot kill the tail
    // loop — the finally below flushes buffered items and the caller
    // reconnects with backoff.
  } finally {
    // Aborted (release, hidden tab, superseding load, idle): the page is
    // re-sent on reconnect, so buffered items are dropped, never half-merged.
    if (!controller.signal.aborted) flush();
    if (flushTimer !== null) clearTimeout(flushTimer);
    if (idleTimer !== null) clearTimeout(idleTimer);
    if (tail.controller === controller) tail.controller = null;
  }
  return changed;
}

async function runLiveResultsTail(tail: LiveResultsTail): Promise<void> {
  while (!tail.stopped && liveResultsTail === tail) {
    if (document.visibilityState === "hidden") {
      await sleepLiveTail(tail, LIVE_TAIL_HIDDEN_WAIT_MS);
      continue;
    }
    // A regular load owns the feed while it streams (it replaces the list);
    // merging into its half-built window would interleave two identity maps.
    if (state.streaming) {
      await sleepLiveTail(tail, LIVE_TAIL_BUSY_WAIT_MS);
      continue;
    }
    // Add/update only: reseeding from the painted feed means a row a regular
    // load dropped cannot come back as an "unchanged" re-send.
    tail.byIdentity.clear();
    for (const hit of state.results) tail.byIdentity.set(hitIdentity(hit), hit);
    const changed = await streamLiveResultsOnce(tail, resolveResultsQuery({ offset: 0 }));
    if (tail.stopped || liveResultsTail !== tail) return;
    // `attempt` indexes the delay after a no-progress connection. Progress
    // waits only the base delay and arms the next step, so an active feed
    // stays responsive without paying the base delay twice in a row.
    const delayIndex = changed ? 0 : tail.attempt;
    const delay = LIVE_TAIL_BACKOFF_MS[Math.min(delayIndex, LIVE_TAIL_BACKOFF_MS.length - 1)];
    tail.attempt = changed
      ? Math.min(1, LIVE_TAIL_BACKOFF_MS.length - 1)
      : Math.min(tail.attempt + 1, LIVE_TAIL_BACKOFF_MS.length - 1);
    await sleepLiveTail(tail, delay);
  }
}

function stopLiveResultsTail(tail: LiveResultsTail): void {
  tail.stopped = true;
  tail.controller?.abort();
  tail.controller = null;
  tail.wake?.();
  tail.removeVisibility?.();
  tail.removeVisibility = null;
}

/**
 * Keep one live results stream open while the live pane is mounted.
 *
 * The server emits `meta` → `item`… → `done` for one page and closes the
 * response, so this is a self-renewing loop, not a single request: connect
 * with the active query, merge every item by identity (an unchanged re-send
 * keeps its painted object and patches nothing), reconnect after
 * `done`/`error` with bounded backoff, and abort on release or while the tab
 * is hidden. Reference-counted: each caller gets its own stop function.
 */
export function startLiveResultsTail(): () => void {
  if (!liveResultsTail) {
    const tail: LiveResultsTail = {
      refs: 0,
      stopped: false,
      controller: null,
      sleepTimer: null,
      wake: null,
      attempt: 0,
      byIdentity: new Map(),
      removeVisibility: null,
    };
    liveResultsTail = tail;
    const onVisibility = (): void => {
      if (tail.stopped) return;
      if (document.visibilityState === "hidden") {
        tail.controller?.abort();
        return;
      }
      // Back in the foreground: skip the remaining backoff.
      tail.attempt = 0;
      tail.wake?.();
    };
    document.addEventListener("visibilitychange", onVisibility);
    tail.removeVisibility = () => document.removeEventListener("visibilitychange", onVisibility);
    void runLiveResultsTail(tail);
  }
  const tail = liveResultsTail;
  tail.refs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    tail.refs = Math.max(0, tail.refs - 1);
    if (tail.refs > 0) return;
    if (liveResultsTail === tail) liveResultsTail = null;
    stopLiveResultsTail(tail);
  };
}

/**
 * `universe|timeframe` combinations we have already auto-requested a scan for
 * this session. Prevents repeatedly resubmitting a scan while an empty result
 * set is being viewed for a combo that genuinely has no hits yet.
 */
const autoScanRequested = new Set<string>();

type ChartPatternsField = keyof ChartPatternsState;

const { subscribe, subscribeToFields, notify } = createFieldSubscriber<ChartPatternsField>();
export { subscribe, subscribeToFields };

const ALL_FIELDS = Object.keys(createInitialState()) as ChartPatternsField[];

export function getChartPatternsState(): ChartPatternsState {
  return state;
}

function patch(partial: Partial<ChartPatternsState>): void {
  // Any patch that clears `error` also clears the typed detail, so a stale 401
  // can never survive a later successful load. Failure patches carry both.
  const next = "error" in partial ? { apiError: null, ...partial } : partial;
  // Drop fields already holding the given value: all consumers are field-scoped
  // (subscribeToFields / useStoreSnapshot), so an unchanged field cannot change
  // a rendered value, and repeated writes (a loader's `loading: true`, an
  // action's `error: null`) must not wake the whole panel tree.
  const fields: ChartPatternsField[] = [];
  for (const field of Object.keys(next) as ChartPatternsField[]) {
    // The job poll rebuilds its DTO every 2-10s tick; only its content matters
    // to consumers (all read fields), so a content-equal frame stays quiet.
    const unchanged =
      field === "job"
        ? deepEqual(state.job, next.job ?? null)
        : Object.is(state[field], next[field]);
    if (!unchanged) fields.push(field);
  }
  if (fields.length === 0) return;
  state = { ...state, ...next };
  // Notify only the fields in this patch: the 50ms stream flush only touches
  // `results`, so unrelated panel fields (timeframes/universe/scanning/error)
  // stay quiet until they actually change.
  notify(fields);
}

function toMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Additive typed detail alongside the string message every panel already reads. */
function failurePatch(
  error: unknown,
  fallback: string,
): Pick<ChartPatternsState, "error" | "apiError"> {
  return { error: toMessage(error, fallback), apiError: asApiError(error, fallback) };
}

function startLoading(): void {
  inflight += 1;
  // NOTE: never clear `error` here — this runs on every concurrent loader start
  // and would erase a real failure recorded by an overlapping loader. Actions
  // clear `error` explicitly at their own start (and on success) instead.
  patch({ loading: true });
}

function finishLoading(): void {
  inflight = Math.max(0, inflight - 1);
  if (inflight === 0) patch({ loading: false });
}

function isTerminal(status: JobStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function setTimeframes(timeframes: TFSpec[]): void {
  patch({ timeframes });
}

function clampedLookbackFor(
  timeframe: string,
  bars: number | null,
  catalog: TFSpec[] = state.timeframes,
): number | null {
  return clampLookbackBars(bars, timeframe, catalog);
}

export function setTimeframe(timeframe: string): void {
  // Minimum-one invariant: a blank primary would empty `selectedTimeframes`
  // and strip `timeframe` from every results/summary/matrix query.
  const resolved = timeframe?.trim() ? timeframe : DEFAULT_TIMEFRAME;
  patch({
    timeframe: resolved,
    selectedTimeframes: [resolved],
    // An over-cap lookback for the new primary would 422; clamp in the same patch.
    lookbackBars: clampedLookbackFor(resolved, state.lookbackBars),
  });
}

export function setUniverse(universe: string): void {
  patch({ universe });
}

/** Set the lookback window (null = Auto) and force a re-scan of the scope. */
export function setLookbackBars(bars: number | null): void {
  // Clamp to the active timeframe's backend cap so no caller (toolbar, URL
  // hydration, saved config) can put an over-cap value on the wire.
  const clamped = clampLookbackBars(bars, state.timeframe, state.timeframes);
  if (clamped === state.lookbackBars) return;
  const { universe, timeframe } = state;
  patch({ lookbackBars: clamped, error: null });
  if (selectionBatchDepth > 0) {
    batchReloadPending = true;
    // Never queue the batch-end scan for live: `batchSelectionLoads` would
    // fire `triggerScan` and its fail-fast would patch a spurious error.
    batchLookbackScanPending = universe !== LIVE_UNIVERSE;
    return;
  }
  void loadResults({ offset: 0 });
  void loadSummary();
  // Lookback still scopes the live results query above; only the scan trigger
  // is skipped — the live pseudo-universe has nothing to scan (see LIVE_UNIVERSE).
  if (universe !== LIVE_UNIVERSE) void triggerScan(true, { universe, timeframe });
}

/**
 * Search text is trimmed on commit: padding typed around a query (and a
 * spaces-only search box) must never reach the wire, the restrictive-filter
 * check, or the URL — whitespace-only means no query at all.
 */
export function normalizeSearchQuery(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function setFilters(filters: PatternFilters): void {
  patch({ filters: { ...filters, q: normalizeSearchQuery(filters.q) } });
}

/**
 * `patch()` notifies subscribers synchronously. The patterns URL-sync
 * subscriber re-parses the URL on that notification — before its own write has
 * landed — and calls `applyFilters()` with the *previous* filter values. Left
 * unchecked, that re-entrant call reverts the change the user just made, so the
 * `loadResults()` immediately below reads the old `state.filters` and issues a
 * stale query (chip disappears/grid never refreshes). Filter actions ignore
 * `applyFilters()` while their patch is notifying; the URL sync settles on the
 * new URL in its own follow-up pass.
 */
let filterActionNotifying = false;

function patchFilterAction(partial: Partial<ChartPatternsState>): void {
  filterActionNotifying = true;
  try {
    patch(partial);
  } finally {
    filterActionNotifying = false;
  }
}

/** Set one filter-rail value and reload the visible results/summary. */
export function setFilter<K extends keyof PatternFilters>(
  key: K,
  value: PatternFilters[K],
): void {
  const nextValue = key === "q" ? normalizeSearchQuery(value) : value;
  patchFilterAction({ filters: { ...state.filters, [key]: nextValue }, error: null });
  if (selectionBatchDepth > 0) {
    batchReloadPending = true;
    return;
  }
  void loadResults({ offset: 0 });
  void loadSummary();
}

/** Clear all filters back to defaults and reload results/summary. */
export function resetFilters(): void {
  patchFilterAction({ filters: { ...DEFAULT_PATTERN_FILTERS }, error: null });
  if (selectionBatchDepth > 0) {
    batchReloadPending = true;
    return;
  }
  void loadResults({ offset: 0 });
  void loadSummary();
}

/**
 * Apply a partial filter patch, merged onto `DEFAULT_PATTERN_FILTERS` (so
 * unspecified keys reset), then reload results/summary. Used by presets and by
 * the URL sync; re-entrant calls during another filter action's patch are
 * ignored (see `filterActionNotifying`).
 */
export function applyFilters(filters: Partial<PatternFilters>): void {
  if (filterActionNotifying) return;
  const merged = { ...DEFAULT_PATTERN_FILTERS, ...filters };
  merged.q = normalizeSearchQuery(merged.q);
  patchFilterAction({ filters: merged, error: null });
  if (selectionBatchDepth > 0) {
    batchReloadPending = true;
    return;
  }
  void loadResults({ offset: 0 });
  void loadSummary();
}

export function setJob(job: JobDTO | null): void {
  patch({ job });
}

export function setSummary(summary: PatternSummary | null): void {
  patch({ summary });
}

export function setResults(results: PatternHitDTO[], total: number): void {
  patch({ results, total });
}

export function setScanning(scanning: boolean): void {
  patch({ scanning });
}

export function setError(error: string | null): void {
  patch({ error });
}

export function setSelectedSymbol(selectedSymbol: string | null): void {
  if (!selectedSymbol) {
    patch({ selectedSymbol: null, detail: null, detailChart: null });
    return;
  }
  void loadSymbolDetail(selectedSymbol);
}

function baseQuery(): PatternsQuery {
  const custom = state.universe === CUSTOM_UNIVERSE;
  return {
    // A custom scope is defined by its symbols, not a universe: query by symbol
    // so known patterns for those symbols show regardless of which scan made them.
    universe: custom ? null : state.universe || null,
    timeframe: state.timeframe || null,
    family: state.filters.family,
    pattern_id: state.filters.pattern_id,
    direction: state.filters.direction,
    status: state.filters.status,
    quality: state.filters.quality,
    formed_within_bars: state.filters.formed_within_bars,
    volume_confirmed: state.filters.volume_confirmed,
    min_rr: state.filters.min_rr,
    symbol: state.filters.symbol,
    symbols: state.filters.symbols,
    q: normalizeSearchQuery(state.filters.q),
    min_base_days: state.filters.min_base_days,
    max_range_pct: state.filters.max_range_pct,
    max_52w_gap: state.filters.max_52w_gap,
    min_range_pos: state.filters.min_range_pos,
    min_breakout_score: state.filters.min_breakout_score,
    from_date: state.filters.from_date,
    to_date: state.filters.to_date,
    // `distance` is a client-only sort (honoured in `sortStreamedHits`); the
    // server does not know it, so coerce to the default before it reaches the
    // wire (`buildPatternsQuery` also omits `confidence` entirely).
    sort: state.filters.sort === "distance" ? "confidence" : state.filters.sort,
    // Card candle window: the cards fetch the active Lookback so mini-charts
    // span it (omitted when Auto so the server default applies).
    lookback_bars: state.lookbackBars ?? undefined,
  };
}

/** Load timeframe registry, universes and pattern catalog, then initial data.
 * `force` bypasses the API layer's registry cache (the Retry / admin-edit path).
 * Concurrent loads with the same `force` share one request; only the latest
 * load may patch state (latest-wins, so an older response cannot revert a
 * newer catalog or its trailing loads). */
export function loadCatalog(force = false): Promise<void> {
  return joinInFlight(inFlightCatalogs, String(force), () => loadCatalogImpl(force));
}

async function loadCatalogImpl(force: boolean): Promise<void> {
  const generation = ++catalogGeneration;
  const settleSeqAtStart = settleSeq;
  patch({ error: null });
  startLoading();
  try {
    const [timeframes, universes, catalog] = await Promise.all([
      fetchTimeframes(force),
      fetchUniverses(force),
      fetchPatternCatalog(force),
    ]);
    if (generation !== catalogGeneration) return;
    const known = new Set(timeframes.map((tf) => tf.id));
    const seed =
      state.selectedTimeframes.length > 0 ? state.selectedTimeframes : [state.timeframe];
    const selected = seed.filter((id) => known.has(id));
    if (known.has(state.timeframe) && !selected.includes(state.timeframe)) {
      selected.unshift(state.timeframe);
    }
    if (selected.length === 0 && known.has(DEFAULT_TIMEFRAME)) selected.push(DEFAULT_TIMEFRAME);
    const primary = selected.includes(state.timeframe)
      ? state.timeframe
      : (selected[0] ?? DEFAULT_TIMEFRAME);
    // Append the client-side live pseudo-universe (see `LIVE_UNIVERSE`) with
    // count 0: the live scope's size depends on backend mode/seed, so an honest
    // omission (UniverseBar hides zero counts) beats borrowing another pill's
    // number. Deduped in case a future backend registry ever returns `live`.
    const apiUniverses = universes.universes;
    const universesWithLive = apiUniverses.some((u) => u.id === LIVE_UNIVERSE)
      ? apiUniverses
      : [...apiUniverses, { id: LIVE_UNIVERSE, label: "Live Intraday", count: 0 }];
    // A bogus URL universe (?universe=banana) is replaced by the backend
    // default once the registry arrives, so no trailing load or auto-scan
    // ever carries an unregistered id.
    const defaultUniverse = universes.default || state.defaultUniverse;
    const requestedUniverse = state.universe || defaultUniverse;
    const initialUniverse = isKnownPatternUniverse(
      requestedUniverse,
      universesWithLive,
      defaultUniverse,
    )
      ? requestedUniverse
      : (defaultUniverse || universesWithLive[0]?.id || "");
    // Initial load into live (e.g. ?universe=live&timeframe=1D preseeded by
    // the URL sync): same 1D-primary fallback as selecting the pill.
    const liveFallback =
      initialUniverse === LIVE_UNIVERSE
        ? liveTimeframeFallback(selected, primary, timeframes)
        : null;
    patch({
      timeframes,
      selectedTimeframes: liveFallback?.selectedTimeframes ?? (selected.length > 0 ? selected : [primary]),
      timeframe: liveFallback?.timeframe ?? primary,
      // The catalog may have moved/validated the primary: clamp against it.
      lookbackBars: clampedLookbackFor(liveFallback?.timeframe ?? primary, state.lookbackBars, timeframes),
      universes: universesWithLive,
      defaultUniverse,
      universe: initialUniverse,
      patterns: catalog.patterns,
      families: catalog.families,
      error: null,
    });
  } catch (error) {
    if (generation !== catalogGeneration) return;
    if (isAbortError(error)) return;
    patch(failurePatch(error, "Failed to load chart-pattern catalog"));
  } finally {
    finishLoading();
  }

  // A newer catalog load owns state and the trailing loads from here on.
  if (generation !== catalogGeneration) return;

  // Skip a trailing loader whose identical query already settled during
  // this catalog fetch (the hydration pair): refetching it here is the
  // sequential duplicate the in-flight join cannot catch. A catalog patch
  // that changed the effective query (default universe, validated primary)
  // changes the key, so the trailing load still fires for the new query.
  const summaryAlreadySettled =
    !force &&
    lastSettledSummary?.key === JSON.stringify(baseQuery()) &&
    lastSettledSummary.seq > settleSeqAtStart;
  const resultsAlreadySettled =
    !force &&
    lastSettledResults?.key === JSON.stringify(resolveResultsQuery({ offset: 0 })) &&
    lastSettledResults.seq > settleSeqAtStart;
  await Promise.all([
    summaryAlreadySettled ? Promise.resolve() : loadSummary(),
    resultsAlreadySettled ? Promise.resolve() : loadResults({ offset: 0 }),
    loadActiveJobs(),
  ]);
  if (generation === catalogGeneration) maybeAutoScan(true);
}

/**
 * Single flight for the catalog bootstrap. The patterns page and any number of
 * PATTERNS windows mount independently, so they must share one metadata fetch.
 * A settled promise is kept: once the registries are here, reopening a window
 * is a no-op. `force` is the explicit Retry path for a failed bootstrap.
 *
 * `loadCatalog()` never rejects (it records failures in `state.error`), so a
 * settled promise is safe to cache on both the success and failure paths.
 */
let catalogBootstrap: Promise<void> | null = null;

export function ensureCatalogLoaded(force = false): Promise<void> {
  if (!force) {
    if (catalogBootstrap) return catalogBootstrap;
    if (state.timeframes.length > 0 && state.universes.length > 0) return Promise.resolve();
  }
  const promise = loadCatalog(force);
  catalogBootstrap = promise;
  return promise;
}

/**
 * True when a result row survives the client-only result-level filters
 * (`min_confidence` on `confidence`, `min_breakout_score` on
 * `breakout_score`). Missing scores never pass an active bound (null =
 * unknown conviction, not zero conviction).
 *
 * Setup-state filtering matches the backend `display_status` field exactly —
 * the same value the card pill renders — so filter and pill always agree.
 * Hits without the field never pass an active `display_statuses` filter.
 *
 * `timeframe` is kept for external callers' backward compatibility and is
 * intentionally unused.
 */
export function passesResultFilters(
  hit: PatternHitDTO,
  filters: PatternFilters,
  _timeframe?: string | null,
): boolean {
  if (filters.min_confidence != null && (hit.confidence ?? -Infinity) < filters.min_confidence)
    return false;
  if (
    filters.min_breakout_score != null &&
    (hit.breakout_score ?? -Infinity) < filters.min_breakout_score
  )
    return false;
  const displayStatuses = filters.display_statuses ?? [];
  if (displayStatuses.length > 0) {
    const label = String(hit.display_status ?? "").trim().toLowerCase();
    const wanted = displayStatuses.map((s) => String(s).trim().toLowerCase());
    if (!wanted.includes(label)) return false;
  }
  return true;
}

/** Narrow a result page to the client-only result-level filters (no-op when unset). */
export function applyResultFilters(
  hits: PatternHitDTO[],
  filters: PatternFilters,
  timeframe?: string | null,
): PatternHitDTO[] {
  const clientDisplayActive = (filters.display_statuses ?? []).length > 0;
  if (
    filters.min_confidence == null &&
    filters.min_breakout_score == null &&
    !clientDisplayActive
  )
    return hits;
  return hits.filter((hit) => passesResultFilters(hit, filters, timeframe));
}

/** True when any client-only result-level filter is active (server `total` is stale). */
function hasClientResultFilter(
  filters: PatternFilters,
  _timeframe?: string | null,
): boolean {
  return (
    filters.min_confidence != null ||
    filters.min_breakout_score != null ||
    (filters.display_statuses ?? []).length > 0
  );
}

function resolveResultsQuery(overrides: Partial<PatternsQuery> = {}): PatternsQuery {
  const limit = resultsPageLimit();
  return { ...baseQuery(), limit, offset: 0, ...overrides };
}

/**
 * Load a result page for the active universe/timeframe/filters.
 * Identical concurrent calls join the in-flight load (see `joinInFlight`).
 * `append` keeps the loaded window and merges the page into it (see
 * `loadMoreResults`); the default replaces the window.
 */
export interface LoadResultsOptions {
  append?: boolean;
}

export function loadResults(
  overrides: Partial<PatternsQuery> = {},
  options: LoadResultsOptions = {},
): Promise<void> {
  const key = JSON.stringify(resolveResultsQuery(overrides)) + (options.append ? "|append" : "");
  return joinInFlight(inFlightResults, key, () => loadResultsImpl(overrides, options));
}

/**
 * Load the next page of results, appending it to the loaded window. No-op
 * while a page is streaming or when the server reported no more rows; the
 * offset survives every streamed flush, so appends never reset the window.
 */
export function loadMoreResults(): Promise<void> {
  if (state.streaming) return Promise.resolve();
  if (!state.resultsHasMore) return Promise.resolve();
  return loadResults({ offset: state.resultsOffset ?? 0 }, { append: true });
}

async function loadResultsImpl(
  overrides: Partial<PatternsQuery> = {},
  options: LoadResultsOptions = {},
): Promise<void> {
  // Custom scope with no symbols has nothing to show — and must never fall back
  // to an unscoped query, which would return every universe's hits.
  if (state.universe === CUSTOM_UNIVERSE && state.filters.symbols.length === 0) {
    resultsStreamController?.abort();
    resultsStreamController = null;
    inFlightQuerySig = null;
    patch({ results: [], total: 0, streaming: false, resultsOffset: 0, resultsHasMore: false });
    return;
  }

  // The raw UI sort drives client-side ordering (`sortStreamedHits`). The wire
  // query (`query.sort`, from `baseQuery`) has `distance` coerced away, so it
  // is never sent to `/results` or `/results/stream`.
  const uiSort = state.filters.sort;
  const timeframe = state.timeframe;
  // The live pseudo-universe gets the wider coalescing window (see
  // LIVE_STREAM_FLUSH_MS); its scope is captured with the query, so a
  // mid-stream universe switch (a superseded generation) cannot flip it.
  const liveScope = isLiveUniverse(state.universe);
  const flushWindowMs = liveScope ? LIVE_STREAM_FLUSH_MS : STREAM_FLUSH_MS;
  const query = resolveResultsQuery(overrides);
  const pageOffset = query.offset ?? 0;
  const append = options.append === true;
  // Stable signature of the resolved query (key order is deterministic: it is
  // always `baseQuery()` plus the same override spread). The wrapper's join
  // handles same-key duplicates; this guards a same-sig re-entry.
  const sig = JSON.stringify(query);
  if (sig === inFlightQuerySig) return;

  const generation = ++resultsGeneration;
  resultsStreamController?.abort();
  // The live tail shares this feed: a regular load supersedes its connection
  // so two merges never interleave (the tail reconnects with the new query
  // once this load settles).
  liveResultsTail?.controller?.abort();
  const controller = new AbortController();
  resultsStreamController = controller;
  inFlightQuerySig = sig;
  startLoading();
  // Progressive path: open `/results/stream`, render `meta` (total/summary)
  // immediately and append each `item` in result order. Any stream failure
  // falls back to the plain `GET /results` fetch below.
  //
  // Stale-while-revalidate: any painted result set stays mounted while the
  // next query streams, so a scope/filter edit never blanks the grid to a
  // skeleton. The first incoming item replaces the old list (later items append
  // as usual). An empty new result set is still recognised from `meta.total`,
  // and the refresh badge owns the pending signal in the meantime.
  //
  // Append mode (the next page) never replaces: the loaded window stays
  // mounted and its offset is untouched by every flush below.
  let replaceOnFirstItem = false;
  if (append) {
    patch({ streaming: true, error: null });
  } else if (state.results.length > 0) {
    replaceOnFirstItem = true;
    patch({ streaming: true, error: null, resultsOffset: pageOffset, resultsHasMore: false });
  } else {
    patch({
      results: [],
      total: 0,
      streaming: true,
      error: null,
      resultsOffset: pageOffset,
      resultsHasMore: false,
    });
  }
  let streamOk = false;
  let streamFailed = false;
  // Server count for this page and raw items received (before client-only
  // filters): both feed the paging cursor, which must not depend on how many
  // rows the display filters kept.
  let serverTotal = 0;
  let received = 0;

  // Buffered streamed `onItem` appends, flushed once per coalescing window
  // (or immediately on done/error) so a 40+ item stream triggers ~one
  // store patch instead of one patch per item. Keeps the final list identical
  // to the unbatched behaviour; subscribers only see the coalesced result.
  let pendingItems: PatternHitDTO[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushScheduled = false;
  // Live identity index (see mergeLiveHits): seeded from the painted feed on
  // first use, then carried across this load's flushes.
  let liveByIdentity: Map<string, PatternHitDTO> | null = null;
  const liveIdentityMap = (): Map<string, PatternHitDTO> => {
    if (!liveByIdentity) {
      liveByIdentity = new Map();
      for (const hit of state.results) liveByIdentity.set(hitIdentity(hit), hit);
    }
    return liveByIdentity;
  };
  const flushPending = (): void => {
    flushScheduled = false;
    flushTimer = null;
    // Drop batches from a superseded or aborted stream.
    if (generation !== resultsGeneration) return;
    if (resultsStreamController !== controller) return;
    // First flush after enabling the bell ends the silent seed window.
    if (liveBellSeedPending) liveBellSeedPending = false;
    const batch = pendingItems;
    pendingItems = [];
    if (batch.length === 0) return;
    // `state.results` is already ordered by `uiSort`; a same-query reload's
    // first batch replaces the stale list instead of merging into it. An
    // appended page always merges into the loaded window (deduped by hit).
    const replacing = replaceOnFirstItem;
    const base = replacing ? [] : state.results;
    let merged: PatternHitDTO[];
    if (liveScope) {
      // Live feeds replay and evolve rows, so an unchanged re-emit keeps its
      // previous object (stable reference for downstream memos) and a changed
      // one updates its row in place of duplicating it.
      merged = mergeLiveHits(base, batch, uiSort, liveIdentityMap(), replacing);
      if (replacing && merged.length > 0) {
        // The rebuilt list is the new truth: forget identities it dropped.
        const byIdentity = liveIdentityMap();
        byIdentity.clear();
        for (const hit of merged) byIdentity.set(hitIdentity(hit), hit);
      }
    } else {
      merged = append
        ? mergeAppendedHits(base, batch, uiSort)
        : mergeStreamedHits(base, batch, uiSort);
    }
    if (replacing) replaceOnFirstItem = false;
    // A batch of unchanged re-emits leaves the feed identical: notifying would
    // only wake every derived slice for nothing.
    if (merged === state.results) return;
    patch({ results: merged });
  };
  const scheduleFlush = (): void => {
    if (flushScheduled) return;
    flushScheduled = true;
    flushTimer = setTimeout(flushPending, flushWindowMs);
  };
  const flushNow = (): void => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flushScheduled = false;
    flushPending();
  };
  // Stream idle bound (see `RESULTS_STREAM_IDLE_TIMEOUT_MS`): raced against
  // the stream promise because aborting alone never settles a stream
  // implementation that ignores the signal. Once abandoned, late frames from
  // the raced-out stream must not patch state (generation alone cannot tell —
  // the fallback/error path below is still this generation).
  let streamTimedOut = false;
  let streamAbandoned = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let fireIdleTimeout: (() => void) | null = null;
  const idleTimeout = new Promise<"timeout">((resolve) => {
    fireIdleTimeout = () => resolve("timeout");
  });
  const armIdleTimer = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      streamTimedOut = true;
      streamAbandoned = true;
      controller.abort();
      fireIdleTimeout?.();
    }, RESULTS_STREAM_IDLE_TIMEOUT_MS);
  };
  const stopIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
  try {
    try {
      armIdleTimer();
      const outcome = await Promise.race([
        streamResults(query, {
          signal: controller.signal,
          onMeta: (meta) => {
            if (generation !== resultsGeneration || streamAbandoned) return;
            armIdleTimer();
            serverTotal = meta.total ?? 0;
            patch({
              total: meta.total ?? 0,
              summary: meta.summary ?? state.summary,
              dataThrough: meta.data_through ?? state.dataThrough,
            });
            // Same-query reload whose stream reports nothing: the old results
            // are stale, blank them now.
            if (replaceOnFirstItem && (meta.total ?? 0) === 0) {
              replaceOnFirstItem = false;
              patch({ results: [] });
            }
          },
          onItem: (item) => {
            if (generation !== resultsGeneration || streamAbandoned) return;
            armIdleTimer();
            // Count before the client-only filters: the paging cursor follows
            // the server page, not the rows those filters keep.
            received += 1;
            maybeNotifyLiveBell(item);
            if (!passesResultFilters(item, state.filters, timeframe)) return;
            pendingItems.push(item);
            scheduleFlush();
          },
          onDone: () => {
            if (streamAbandoned) return;
            streamOk = true;
            flushNow();
            // Same-query reload with zero incoming items: nothing replaced the
            // list, so clear the now-stale results.
            if (replaceOnFirstItem) patch({ results: [] });
          },
          onError: () => {
            if (streamAbandoned) return;
            streamFailed = true;
            flushNow();
          },
        }).then(() => "stream" as const),
        idleTimeout,
      ]);
      if (outcome === "timeout") streamFailed = true;
    } catch {
      streamFailed = true;
    } finally {
      stopIdleTimer();
    }
    if (generation !== resultsGeneration) return;
    if (streamTimedOut) {
      // Land any buffered items, then fall through to the GET fallback below
      // (see `RESULTS_STREAM_IDLE_TIMEOUT_MS`): the idle bound aborted this
      // controller, so the aborted guards there must not mistake this
      // load's own timeout for a superseding load's cancel. The fallback
      // payload replaces any partial streamed items wholesale, mirroring
      // the mid-stream `onError` path. Clearing the controller ref here
      // keeps late frames from the abandoned stream out of state.
      flushNow();
      if (resultsStreamController === controller) resultsStreamController = null;
    }
    if (streamOk && !streamFailed) {
      if (resultsStreamController === controller) resultsStreamController = null;
      inFlightQuerySig = null;
      // The streamed `meta.total` is the server count; a client-only filter
      // narrows the rows, so the visible total is the filtered length.
      // The cursor advances by every received row (pre-filter); an empty page
      // is the end even if a stale total says otherwise.
      patch({
        streaming: false,
        resultsOffset: pageOffset + received,
        resultsHasMore: received > 0 && pageOffset + received < serverTotal,
        ...(hasClientResultFilter(state.filters, timeframe) ? { total: state.results.length } : {}),
      });
      recordResultsSettled(sig);
      return;
    }
    // Aborted by a newer load: stay silent, the newer generation owns state
    // (including `inFlightQuerySig`, which it already overwrote). A timeout
    // abort is this load's own doing, not a supersede — it falls through.
    if (controller.signal.aborted && !streamTimedOut) return;
    // Fallback: plain non-streaming fetch (also covers stream-capable backends
    // that error mid-stream — the full payload still renders).
    try {
      const data = await fetchResults(query);
      if (generation !== resultsGeneration) return;
      const items = applyResultFilters(data.items, state.filters, timeframe);
      patch({
        // An appended page merges into the loaded window (a partial stream
        // before this fallback may already have landed some of its rows).
        results: append
          ? mergeAppendedHits(state.results, items, uiSort)
          : sortStreamedHits(items, uiSort),
        total: hasClientResultFilter(state.filters, timeframe) ? items.length : data.total,
        dataThrough: data.data_through ?? null,
        streaming: false,
        resultsOffset: pageOffset + data.items.length,
        resultsHasMore: data.items.length > 0 && pageOffset + data.items.length < data.total,
      });
      inFlightQuerySig = null;
      recordResultsSettled(sig);
    } catch (error) {
      if (generation !== resultsGeneration) return;
      // Same timeout carve-out as above: this controller's aborted signal
      // must not swallow the fallback's own failure after an idle timeout.
      if (isAbortError(error) || (controller.signal.aborted && !streamTimedOut)) return;
      patch({ streaming: false, ...failurePatch(error, "Failed to load pattern results") });
      inFlightQuerySig = null;
    }
  } finally {
    finishLoading();
  }
}

/**
 * Load the aggregate summary for the active universe/timeframe/filters.
 * Identical concurrent calls join the in-flight load (see `joinInFlight`);
 * distinct queries run independently and supersede via the generation guard.
 */
export function loadSummary(overrides: Partial<PatternsQuery> = {}): Promise<void> {
  const query = { ...baseQuery(), ...overrides };
  return joinInFlight(inFlightSummaries, JSON.stringify(query), () => loadSummaryImpl(query));
}

async function loadSummaryImpl(query: PatternsQuery): Promise<void> {
  if (state.universe === CUSTOM_UNIVERSE && state.filters.symbols.length === 0) {
    patch({ summary: null, dataThrough: null });
    return;
  }
  const generation = ++summaryGeneration;
  startLoading();
  try {
    const summary = await fetchSummary(query);
    if (generation !== summaryGeneration) return;
    patch({ summary, dataThrough: summary.data_through ?? state.dataThrough });
    recordSummarySettled(JSON.stringify(query));
  } catch (error) {
    if (generation !== summaryGeneration) return;
    if (isAbortError(error)) return;
    patch(failurePatch(error, "Failed to load pattern summary"));
  } finally {
    finishLoading();
  }
}

/**
 * Adopt an in-flight job (if any) after a page reload. Prefers a queued/running
 * job for the current universe+timeframe; a job for another combo is only kept
 * as a fallback reference and must not flip `scanning` for this view.
 * Concurrent callers share one request, and only the latest load may patch.
 */
export function loadActiveJobs(): Promise<void> {
  return joinInFlight(inFlightActiveJobs, "active", () => loadActiveJobsImpl());
}

async function loadActiveJobsImpl(): Promise<void> {
  const generation = ++activeJobsGeneration;
  // A scan started while this request is in flight owns job/scanning now; this
  // bootstrap adoption must not replace it (or stop its poll).
  const scanGenerationAtStart = scanGeneration;
  try {
    const jobs = await fetchActiveJobs();
    if (generation !== activeJobsGeneration) return;
    if (scanGenerationAtStart !== scanGeneration) return;
    const active = jobs.filter((job) => job.status === "queued" || job.status === "running");
    const matching = active.find(
      (job) => job.universe === state.universe && job.timeframe === state.timeframe,
    );
    if (matching) {
      patch({ job: matching, scanning: true });
      void pollJob(matching.job_id);
      return;
    }
    if (active.length > 0) {
      if (!state.job) patch({ job: active[0] });
      return;
    }
    if (jobs.length > 0 && !state.job) {
      patch({ job: jobs[0] });
    }
  } catch {
    // Non-fatal: the page still works without a known active job.
  }
}

/**
 * True when the active combo's last completed scan is missing, unparseable, or
 * older than `STALE_SCAN_MINUTES`.
 */
function isScanStale(): boolean {
  const last = state.summary?.last_scan_at;
  if (!last) return true;
  // Scan stamps are naive UTC from the DB; a bare `Date.parse` would read them
  // as browser-local (or IST) and skew the staleness window.
  const ts = parseUtcTimestampMs(last);
  if (Number.isNaN(ts)) return true;
  return Date.now() - ts > STALE_SCAN_MINUTES * 60_000;
}

/**
 * True when any result-narrowing filter is active. An empty result set under a
 * restrictive filter is filter-caused, not a missing scan — so it must never
 * trigger an automatic scan. (`sort` is ordering-only, not restrictive.)
 */
export function hasRestrictiveFilter(filters: PatternFilters): boolean {
  return (
    filters.family.length > 0 ||
    filters.pattern_id.length > 0 ||
    filters.direction.length > 0 ||
    filters.status.length > 0 ||
    (filters.display_statuses ?? []).length > 0 ||
    filters.quality != null ||
    filters.formed_within_bars != null ||
    filters.volume_confirmed != null ||
    filters.min_rr != null ||
    (filters.symbol != null && filters.symbol !== "") ||
    filters.symbols.length > 0 ||
    normalizeSearchQuery(filters.q) !== "" ||
    filters.min_base_days != null ||
    filters.max_range_pct != null ||
    filters.max_52w_gap != null ||
    filters.min_range_pos != null ||
    filters.min_confidence != null ||
    filters.min_breakout_score != null ||
    filters.min_rel_volume != null ||
    filters.min_volume_m != null ||
    // The 10d-avg-volume floor is a system default, not user narrowing: only a
    // non-default value means the user deliberately shrank the result set.
    (filters.min_avg_volume_10d != null &&
      filters.min_avg_volume_10d !== DEFAULT_PATTERN_FILTERS.min_avg_volume_10d) ||
    (filters.from_date != null && filters.from_date !== "") ||
    (filters.to_date != null && filters.to_date !== "")
  );
}

/**
 * True for USA-alias pattern universes (`us`/`usa`/`america`, any case) —
 * mirrors `isUsaPatternUniverse` in `pages/patterns/page/usePatternsPage.ts`
 * exactly (same `normalizeHomeMarket` predicate). The backend `POST /scan`
 * contract is a pinned 422 for unknown universes, so the store must never
 * auto-scan these aliases; lenient 200-empty results/summary loads still run.
 * Keyed on the store universe only — a USA home market with an Indian
 * universe still auto-scans, so the USA guard's recovery path stays intact.
 * US index universes (`us_sp500`, …) are NOT aliases: see
 * `US_PATTERN_UNIVERSE_IDS`.
 */
export function isUsaPatternUniverse(value: unknown): boolean {
  return normalizeHomeMarket(value) === "usa";
}

/**
 * The US index pattern universes, in default preference order. Exactly the
 * market screen's ids (`config/marketUniverses.ts`): the backend registers
 * these as real pattern universes once the US lane ships, derives the market
 * from the universe id on `/scan`, and stamps their hits with US session
 * dates. They are deliberately not USA aliases (`isUsaPatternUniverse` is
 * false for them): results/scan are scoped by the universe id like any other
 * preset, and auto-scan is allowed.
 */
export const US_PATTERN_UNIVERSE_IDS = ["us_sp500", "us_nasdaq", "us_dow"] as const;
export type UsPatternUniverseId = (typeof US_PATTERN_UNIVERSE_IDS)[number];
/** The US universe a USA request lands on when the user picked none. */
export const US_PATTERN_UNIVERSE_DEFAULT: UsPatternUniverseId = "us_sp500";

/** True for a US index pattern universe id (trimmed, case-insensitive). */
export function isUsPatternUniverse(value: unknown): value is UsPatternUniverseId {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return (US_PATTERN_UNIVERSE_IDS as readonly string[]).includes(normalized);
}

/** Registered US pattern universes present in a universe list, default order first. */
export function availableUsPatternUniverses(
  universes: readonly { id: string }[] | null | undefined,
): UsPatternUniverseId[] {
  const present = new Set((universes ?? []).map((u) => u.id));
  return US_PATTERN_UNIVERSE_IDS.filter((id) => present.has(id));
}

/**
 * The US universe a USA request should land on: the user's picked US
 * universe when it is registered, else `us_sp500`, else the first available.
 * Null when the backend serves none of them (the USA guard fallback).
 */
export function preferredUsPatternUniverse(
  picked: unknown,
  available: readonly UsPatternUniverseId[],
): UsPatternUniverseId | null {
  if (isUsPatternUniverse(picked) && available.includes(picked)) return picked;
  if (available.includes(US_PATTERN_UNIVERSE_DEFAULT)) return US_PATTERN_UNIVERSE_DEFAULT;
  return available[0] ?? null;
}

/**
 * Chart market for a pattern universe: US index universes chart on the US
 * feed (`market=usa`); every other universe keeps the India default.
 */
export function patternUniverseMarket(value: unknown): "usa" | null {
  return isUsPatternUniverse(value) ? "usa" : null;
}

/**
 * Stored-hit universe scope for a raw patterns universe: `custom` and
 * USA-alias spellings have no backend universe (the list stays unscoped for
 * custom — see `baseQuery`/`loadSymbolDetail`), and empty means no scope was
 * ever chosen, so all three resolve to null (the unscoped newest-row read).
 * US index universes are real scopes and stay as-is.
 */
export function patternUniverseScope(universe: string | null | undefined): string | null {
  if (!universe || universe === CUSTOM_UNIVERSE || isUsaPatternUniverse(universe)) return null;
  return universe;
}

/**
 * Auto-submit a scan for the active universe+timeframe when its last completed
 * scan is missing/stale — including when hits are present but were produced by
 * an older detector (those payloads lack pivots). Skips while a scan is already
 * in flight and at most once per combination this session.
 * Only universe/timeframe transitions call this; filter-only changes never do.
 */
function maybeAutoScan(fromCatalogLoad = false): void {
  if (state.scanning) return;
  // A catalog bootstrap is still loading the universe registry: defer early
  // auto-scans (e.g. from URL hydration) so loadCatalog can replace a bogus
  // universe with the backend default before any /scan is submitted.
  if (!fromCatalogLoad && state.universes.length === 0 && inFlightCatalogs.size > 0) return;
  // A just-failed load (e.g. results timeout) owns the surface: auto-scan
  // would patch `error: null` at scan start and erase the error + Retry
  // before they can be seen. Explicit user scans still clear it themselves.
  if (state.error) return;
  const { universe, timeframe } = state;
  if (!universe || !timeframe) return;
  if (
    state.universes.length > 0 &&
    !isKnownPatternUniverse(universe, state.universes, state.defaultUniverse)
  ) {
    return;
  }
  // USA-alias universes have no backend scan universe (pinned 422): never
  // auto-submit — this is the single guard for both the `loadCatalog` and
  // `reloadSelection` auto-scan paths, which both funnel through here. US
  // index universes (`us_sp500`, …) are real scopes and are NOT matched by
  // the alias predicate, so they auto-scan like any other preset.
  if (isUsaPatternUniverse(universe)) return;
  const custom = universe === CUSTOM_UNIVERSE;
  // A custom scope with no symbols has nothing to scan.
  if (custom && state.filters.symbols.length === 0) return;
  // The live pseudo-universe is read-only: hits come from the backend live
  // loop, and `POST /scan` has no `live` universe to scan.
  if (universe === LIVE_UNIVERSE) return;
  // Results are present and fresh: nothing to refresh.
  if (state.results.length > 0 && !isScanStale()) return;
  // Empty under a restrictive filter is filter-caused only when this combo
  // already has a fresh completed scan: with no scan (or a stale one), zero
  // rows cannot be blamed on result-side filters such as `direction`, which
  // never reach /scan, so the initial auto-scan must still run.
  // In a custom scope the symbols ARE the scope (not a narrowing filter), so
  // they must not suppress the scan of that scope.
  const restrictive = custom
    ? hasRestrictiveFilter({ ...state.filters, symbols: [] })
    : hasRestrictiveFilter(state.filters);
  if (state.results.length === 0 && restrictive && !isScanStale()) return;
  const active = state.job;
  const activeForCombo =
    !!active &&
    (active.status === "queued" || active.status === "running") &&
    active.universe === universe &&
    active.timeframe === timeframe;
  if (activeForCombo) return;
  // A custom scope is keyed by its symbol set, so changing the set re-scans.
  const key = custom
    ? `${universe}:${[...state.filters.symbols].sort().join(",")}|${timeframe}`
    : `${universe}|${timeframe}`;
  if (autoScanRequested.has(key)) return;
  // The key is recorded only after the scan is successfully enqueued (inside
  // `triggerScan`), so a 429/network failure leaves the combo retryable.
  // Capture the combo now: `triggerScan` awaits, and state may move meanwhile.
  void triggerScan(false, { universe, timeframe, autoKey: key });
}

function jobFromScan(
  jobId: string,
  status: JobStatus,
  queuePosition: number | null,
  universe: string,
  timeframe: string,
  reused?: {
    reused?: boolean;
    reused_from?: string | null;
    reused_age_sec?: number | null;
    reused_finished_at?: string | null;
    provenance?: ScanProvenance | null;
  },
): JobDTO {
  return {
    job_id: jobId,
    universe,
    timeframe,
    status,
    total: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    queue_position: queuePosition,
    started_at: null,
    finished_at: null,
    data_through: null,
    error: null,
    ...(reused?.reused
      ? {
          reused: true,
          reused_from: reused.reused_from ?? null,
          reused_age_sec: reused.reused_age_sec ?? null,
          reused_finished_at: reused.reused_finished_at ?? null,
        }
      : {}),
    // Provenance rides along independently of reuse (a fresh scan still
    // reports its candle hit/miss counts); absent on older backends.
    ...(reused?.provenance ? { provenance: reused.provenance } : {}),
  };
}

/** Start a scan and begin polling. Defaults to the active combo, but callers
 * (notably `maybeAutoScan`) may pin an explicit universe/timeframe — the
 * request must use those, not whatever state holds when the await resolves.
 * `autoKey` (a `universe|timeframe` once-per-combo key) is recorded only after
 * the scan is successfully enqueued, so failures stay retryable.
 * `refresh` clears cached candles for the scope + timeframe before scanning.
 * Replay: explicit `asOfDate`/`fromDate` overrides win; otherwise the
 * `from_date`/`to_date` result filters double as the replay window and are
 * forwarded as `from_date`/`as_of_date` only when set. */
type TriggerScanOverrides = {
  universe?: string;
  timeframe?: string;
  autoKey?: string;
  refresh?: boolean;
  /** Replay cutoff (ISO local datetime); falls back to `filters.to_date`. */
  asOfDate?: string | null;
  /** Replay window start (ISO local datetime); falls back to `filters.from_date`. */
  fromDate?: string | null;
  /** Snake-case aliases for the replay overrides (accepted for convenience). */
  as_of_date?: string | null;
  from_date?: string | null;
};

interface ScanScope {
  universe: string;
  timeframe: string;
  symbols: string[] | undefined;
  lookback: number | null;
  refresh: boolean;
  asOfValue: string | null;
  fromValue: string | null;
}

function resolveScanScope(overrides: TriggerScanOverrides): ScanScope {
  const universe = overrides.universe ?? state.universe;
  const timeframe = overrides.timeframe ?? state.timeframe;
  const symbols = universe === CUSTOM_UNIVERSE ? state.filters.symbols : undefined;
  const asOf = overrides.asOfDate ?? overrides.as_of_date ?? state.filters.to_date ?? null;
  const from = overrides.fromDate ?? overrides.from_date ?? state.filters.from_date ?? null;
  return {
    universe,
    timeframe,
    symbols,
    lookback: state.lookbackBars,
    refresh: overrides.refresh ?? false,
    asOfValue: typeof asOf === "string" && asOf !== "" ? asOf : null,
    fromValue: typeof from === "string" && from !== "" ? from : null,
  };
}

/**
 * Identical concurrent scans (same universe/timeframe/force/refresh/scope)
 * join the in-flight POST instead of submitting a second job — this closes
 * the `maybeAutoScan` race where two post-load checks both pass before the
 * first enqueue lands.
 */
export function triggerScan(force = false, overrides: TriggerScanOverrides = {}): Promise<void> {
  const scope = resolveScanScope(overrides);
  const key = JSON.stringify({
    universe: scope.universe,
    timeframe: scope.timeframe,
    force,
    refresh: scope.refresh,
    symbols: scope.symbols ? [...scope.symbols].sort() : undefined,
    lookback_bars: scope.lookback,
    as_of_date: scope.asOfValue,
    from_date: scope.fromValue,
    min_rel_volume: state.filters.min_rel_volume,
    min_volume_m: state.filters.min_volume_m,
    min_avg_volume_10d: state.filters.min_avg_volume_10d,
  });
  return joinInFlight(inFlightScans, key, () => triggerScanImpl(force, overrides, scope));
}

async function triggerScanImpl(
  force: boolean,
  overrides: TriggerScanOverrides,
  scope: ScanScope,
): Promise<void> {
  const { universe, timeframe, symbols, lookback, refresh, asOfValue, fromValue } = scope;
  // An empty custom scope would be sent as `universe:"custom", symbols:[]`,
  // which the API rejects with a 422 "unknown universe". Fail fast with a
  // friendly message instead of a network round-trip.
  if (universe === CUSTOM_UNIVERSE && (!symbols || symbols.length === 0)) {
    patch({ error: "Custom scope is empty — add at least one symbol (or pick a universe)." });
    return;
  }
  // Same fail-fast for the live pseudo-universe: the scan endpoint knows no
  // `live` universe (422), so never spend a round-trip on a manual scan either.
  if (universe === LIVE_UNIVERSE) {
    patch({
      error: "Live Intraday updates automatically during market hours — scanning is not available for this scope.",
    });
    return;
  }
  if (
    state.universes.length > 0 &&
    !isKnownPatternUniverse(universe, state.universes, state.defaultUniverse)
  ) {
    patch({ error: `Unknown universe '${universe}' — pick a registered universe.` });
    return;
  }
  patch({ error: null });
  const generation = ++scanGeneration;
  try {
    const response = await startScan({
      universe,
      timeframe,
      force,
      ...(refresh ? { refresh: true } : {}),
      symbols,
      ...(lookback != null ? { lookback_bars: lookback } : {}),
      // Scan-time volume pre-filters (only sent when set; never null).
      ...(state.filters.min_rel_volume != null
        ? { min_rel_volume: state.filters.min_rel_volume }
        : {}),
      ...(state.filters.min_volume_m != null
        ? { min_volume_m: state.filters.min_volume_m }
        : {}),
      ...(state.filters.min_avg_volume_10d != null
        ? { min_avg_volume_10d: state.filters.min_avg_volume_10d }
        : {}),
      // Replay window (only sent when set; never null).
      ...(asOfValue != null ? { as_of_date: asOfValue } : {}),
      ...(fromValue != null ? { from_date: fromValue } : {}),
    });
    // A newer scan owns job/scanning now: this response is stale.
    if (generation !== scanGeneration) return;
    if (overrides.autoKey) autoScanRequested.add(overrides.autoKey);
    patch({
      job: jobFromScan(
        response.job_id,
        response.status,
        response.queue_position,
        universe,
        timeframe,
        response,
      ),
      scanning: true,
      error: null,
      lastScanAsOf: asOfValue,
      lastScanFrom: fromValue,
    });
    void pollJob(response.job_id);
  } catch (error) {
    // A stale failure must not clear the newer scan's `scanning` or post its error.
    if (generation !== scanGeneration) return;
    if (isAbortError(error)) return;
    if (error instanceof QueueFullError) {
      patch({
        scanning: false,
        error: error.message,
        // QueueFullError is an ApiError (429) carrying Retry-After and the
        // capacity metadata, so the surface can gate its Retry honestly.
        apiError: error,
        job: state.job
          ? { ...state.job, queue_position: null }
          : null,
      });
      return;
    }
    patch({ scanning: false, ...failurePatch(error, "Failed to start scan") });
  }
}

/**
 * Run an as-of replay scan: a forced scan with `as_of_date`/`from_date` so
 * the detector recomputes history up to the cutoff. Replay scans are slower
 * than live scans (full history recompute). Nulls mean live (no replay).
 */
export async function triggerReplayScan(
  asOf: string | null,
  from: string | null,
): Promise<void> {
  await triggerScan(true, { asOfDate: asOf, fromDate: from });
}

function stopPolling(): void {
  pollToken += 1;
  pollTick = 0;
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  jobStreamController?.abort();
  jobStreamController = null;
}

const JOB_STATUSES = new Set<JobStatus>(["queued", "running", "completed", "failed", "cancelled"]);

function jobFromStatusFrame(frame: JobStatusFrame, jobId: string): JobDTO | null {
  if (!frame || !JOB_STATUSES.has(frame.status)) return null;
  const current = state.job?.job_id === jobId ? state.job : null;
  const base: JobDTO = current ?? {
    job_id: jobId,
    universe: state.universe,
    timeframe: state.timeframe,
    status: frame.status,
    total: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    queue_position: null,
    started_at: null,
    finished_at: null,
    data_through: null,
    error: null,
  };
  const num = (value: unknown, fallback: number): number =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  // `error_code`/`retryable` are forwarded by the backend's status SSE as it
  // rolls out; read them defensively so an older frame simply omits them.
  const extras = frame as JobStatusFrame & {
    error_code?: unknown;
    retryable?: unknown;
  };
  const errorCode =
    typeof extras.error_code === "string" && extras.error_code ? extras.error_code : null;
  const retryable = typeof extras.retryable === "boolean" ? extras.retryable : null;
  return {
    ...base,
    status: frame.status,
    done: num(frame.done, base.done),
    total: num(frame.total, base.total),
    queue_position:
      frame.queue_position !== undefined ? frame.queue_position : base.queue_position,
    error: frame.error ?? null,
    ...(errorCode ? { error_code: errorCode } : {}),
    ...(retryable != null ? { retryable } : {}),
    ...(frame.reused != null
      ? {
          reused: frame.reused,
          reused_from: frame.reused_from ?? null,
          reused_age_sec: frame.reused_age_sec ?? null,
          reused_finished_at: frame.reused_finished_at ?? null,
        }
      : {}),
  };
}

/** Fresh scan rewrote stored hits: drop the shared per-TF matrix entry so
 *  the stamp-aware join cannot serve the pre-scan payload afterwards. */
function evictMatrixForFreshScan(job: JobDTO): void {
  evictPatternMatrixCache(getSharedPatternMatrixCache(), job.universe, job.timeframe);
}

async function finishTerminalJob(job: JobDTO): Promise<void> {
  patch({ job });
  stopPolling();
  patch({ scanning: false });
  if (job.status === "failed" && job.error) {
    patch({ error: job.error });
  }
  // A reused completion wrote no new hits (backend short-circuit), so the
  // results/summary already on screen are current — reloading would only
  // duplicate the fetches that preceded the scan. Fresh scans still reload.
  if (job.status === "completed" && !job.reused) {
    evictMatrixForFreshScan(job);
    if (job.universe === state.universe && job.timeframe === state.timeframe) {
      await Promise.all([loadResults({ offset: 0 }), loadSummary()]);
    }
  }
}

async function runPollLoop(jobId: string, token: number): Promise<void> {
  // One status request at a time: a slow fetchJob must not stack ticks. The
  // timer keeps its cadence; an overlapping tick is simply skipped.
  let tickRunning = false;
  const tick = async (): Promise<void> => {
    if (token !== pollToken || tickRunning) return;
    tickRunning = true;
    try {
      const job = await fetchJob(jobId);
      if (token !== pollToken) return;
      patch({ job });

      if (isTerminal(job.status)) {
        stopPolling();
        patch({ scanning: false });
        if (job.status === "failed" && job.error) {
          patch({ error: job.error });
        }
        if (job.status === "completed") {
          // Reload the combo the job actually scanned. If the user moved to a
          // different universe/timeframe while it ran, its payload belongs to
          // the old view — reloading it here would clobber the new combo.
          // A reused job changed no hits, so the visible load is already current.
          if (!job.reused) evictMatrixForFreshScan(job);
          if (
            !job.reused &&
            job.universe === state.universe &&
            job.timeframe === state.timeframe
          ) {
            await Promise.all([loadResults({ offset: 0 }), loadSummary()]);
          }
        }
      }
    } catch (error) {
      if (token !== pollToken) return;
      if (isAbortError(error)) return;
      stopPolling();
      patch({
        scanning: false,
        ...failurePatch(error, "Lost connection while polling scan job"),
      });
    } finally {
      tickRunning = false;
    }
  };

  const schedule = (): void => {
    const delay = POLL_BACKOFF_MS[Math.min(pollTick, POLL_BACKOFF_MS.length - 1)];
    pollTick += 1;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (token !== pollToken) return;
      void tick();
      // Re-arm after firing (like the old interval) so a slow request never
      // stalls polling; a terminal tick's stopPolling() clears it.
      if (token === pollToken && state.scanning) schedule();
    }, delay);
  };

  await tick();

  if (token === pollToken && state.scanning) {
    schedule();
  }
}

/**
 * Track a job: stream its status while the job stream is available, else fall
 * back to polling (2s fast ticks, backing off to a 10s cap for long scans). On
 * completion (or failure) tracking stops and the results/summary are refreshed.
 */
export function pollJob(jobId: string): Promise<void> {
  if (inFlightPoll?.jobId === jobId) return inFlightPoll.promise;
  const promise = pollJobImpl(jobId);
  inFlightPoll = { jobId, promise };
  const clear = (): void => {
    if (inFlightPoll?.promise === promise) inFlightPoll = null;
  };
  void promise.then(clear, clear);
  return promise;
}

async function pollJobImpl(jobId: string): Promise<void> {
  stopPolling();
  const token = pollToken;
  if (typeof streamJobStatus !== "function") {
    await runPollLoop(jobId, token);
    return;
  }
  const controller = new AbortController();
  jobStreamController = controller;
  let terminalPromise: Promise<void> | null = null;
  let sawTerminal = false;
  try {
    await streamJobStatus(jobId, {
      signal: controller.signal,
      onStatus: (frame) => {
        if (token !== pollToken || sawTerminal) return;
        if (frame?.job_id && frame.job_id !== jobId) return;
        const job = jobFromStatusFrame(frame, jobId);
        if (!job) return;
        if (isTerminal(job.status)) {
          sawTerminal = true;
          terminalPromise = finishTerminalJob(job);
        } else {
          patch({ job });
        }
      },
      onError: () => {},
      onResync: () => {},
    });
  } catch {
    // Transport never throws; a throwing stream must fall back to polling.
  }
  if (terminalPromise) {
    await terminalPromise;
    return;
  }
  if (token !== pollToken) return;
  jobStreamController = null;
  await runPollLoop(jobId, token);
}

/** Re-fetch results + summary, resuming polling if a job is still active. */
export function refresh(): void {
  patch({ error: null });
  void loadResults({ offset: 0 });
  void loadSummary();
  if (state.job && (state.job.status === "queued" || state.job.status === "running")) {
    void pollJob(state.job.job_id);
  }
}

/**
 * Force a fresh scan of the current scope: clears the cached candles for the
 * scope + timeframe, then runs a forced scan with polling (same machinery as
 * `triggerScan`).
 */
export function forceRefresh(): void {
  void triggerScan(true, { refresh: true });
}

/**
 * Run a multi-field selection adoption (URL hydration / popstate) with its
 * loads deferred: setters inside still patch state immediately, but their
 * per-setter reloads collapse into ONE pair for the final query at the end
 * of the outermost batch — plus the lookback forced scan, if one was
 * adopted. Intermediate queries never reach the network. Nested batches
 * join the outer one.
 */
export function batchSelectionLoads(fn: () => void): void {
  selectionBatchDepth += 1;
  try {
    fn();
  } finally {
    selectionBatchDepth -= 1;
    if (selectionBatchDepth === 0) {
      const reload = batchReloadPending;
      const lookbackScan = batchLookbackScanPending;
      batchReloadPending = false;
      batchLookbackScanPending = false;
      // Scan first so its POST lands before the reload pair's maybeAutoScan
      // check (the same race the unbatched setters exposed).
      if (lookbackScan && state.universe !== LIVE_UNIVERSE) {
        void triggerScan(true, { universe: state.universe, timeframe: state.timeframe });
      }
      if (reload) void reloadSelection({});
    }
  }
}

/** Reload results+summary for a new selection, then auto-scan if still empty. */
async function reloadSelection(overrides: Partial<PatternsQuery>): Promise<void> {
  if (selectionBatchDepth > 0) {
    batchReloadPending = true;
    return;
  }
  await Promise.all([loadResults({ ...overrides, offset: 0 }), loadSummary(overrides)]);
  maybeAutoScan();
}

/** Switch timeframe and reload results/summary; clears the open symbol detail. */
export function selectTimeframe(timeframe: string): void {
  selectTimeframes([timeframe]);
}

function sameSelection(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Select one or more timeframes; the first is the primary for results/scans. */
export function selectTimeframes(next: string[]): void {
  const order = new Map(state.timeframes.map((tf, index) => [tf.id, index]));
  const known = state.timeframes.length > 0 ? new Set(order.keys()) : null;
  const selected = normalizeFilterArray(next)
    .filter((id) => !known || known.has(id))
    .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  const resolved = selected.length > 0 ? selected : [DEFAULT_TIMEFRAME];
  const primary = resolved.includes(state.timeframe) ? state.timeframe : resolved[0];
  const primaryChanged = primary !== state.timeframe;
  if (!primaryChanged && sameSelection(resolved, state.selectedTimeframes)) return;
  patch({
    selectedTimeframes: resolved,
    timeframe: primary,
    // Clamp in the same patch that moves the primary, so the reload below
    // (and the one URL write) only ever carry a within-cap lookback.
    lookbackBars: clampedLookbackFor(primary, state.lookbackBars),
    ...(primaryChanged
      ? { selectedSymbol: null, detail: null, detailChart: null, error: null }
      : {}),
  });
  if (primaryChanged) void reloadSelection({ timeframe: primary });
}

/**
 * Live-loop 1D bars only confirm at session end, so a 1D-primary live view is
 * empty all session (and checking 5m alone in the multi-select would leave 1D
 * primary). When entering the live scope with a 1D primary, replace 1D with
 * 5m in the selection (other selections retained, registry order preserved).
 * No-op when the primary is not 1D or 5m is not in the known registry.
 */
function liveTimeframeFallback(
  selected: string[],
  primary: string,
  timeframes: TFSpec[],
): Pick<ChartPatternsState, "timeframe" | "selectedTimeframes"> | null {
  if (primary !== DEFAULT_TIMEFRAME) return null;
  const order = new Map(timeframes.map((tf, index) => [tf.id, index]));
  if (!order.has("5m")) return null;
  const withoutDaily = selected.filter((id) => id !== DEFAULT_TIMEFRAME);
  const resolved = [...new Set(withoutDaily.includes("5m") ? withoutDaily : ["5m", ...withoutDaily])].sort(
    (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0),
  );
  return { timeframe: "5m", selectedTimeframes: resolved };
}

/** Switch universe and reload results/summary; clears the open symbol detail. */
export function selectUniverse(universe: string): void {
  // Once the registry is loaded, an unknown id (?universe=banana) resolves to
  // the backend default so hydration never queries or auto-scans a 422 scope.
  const resolvedUniverse =
    state.universes.length > 0 &&
    !isKnownPatternUniverse(universe, state.universes, state.defaultUniverse)
      ? (state.defaultUniverse || state.universe)
      : universe;
  // No-op first: re-selecting the active preset must not wipe the open detail.
  // Re-selecting `custom` is allowed (it may need a reload after clearing).
  if (resolvedUniverse === state.universe && resolvedUniverse !== CUSTOM_UNIVERSE) return;
  // Preset scopes are not symbol-scoped; entering custom keeps the current set.
  const symbols = resolvedUniverse === CUSTOM_UNIVERSE ? state.filters.symbols : [];
  // Entering live from a 1D primary: fall back to 5m (see helper). The patch
  // below carries both changes, so the reload queries 5m in one pass.
  const enteringLive = resolvedUniverse === LIVE_UNIVERSE && state.universe !== LIVE_UNIVERSE;
  const liveFallback = enteringLive
    ? liveTimeframeFallback(state.selectedTimeframes, state.timeframe, state.timeframes)
    : null;
  patch({
    universe: resolvedUniverse,
    ...liveFallback,
    // The 5m fallback moves the primary: clamp lookback to the 5m cap in the
    // same patch so the reload never carries an over-cap value for 5m.
    ...(liveFallback
      ? { lookbackBars: clampedLookbackFor("5m", state.lookbackBars, state.timeframes) }
      : {}),
    filters: { ...state.filters, symbols },
    selectedSymbol: null,
    detail: null,
    detailChart: null,
    error: null,
  });
  void reloadSelection({});
}

/**
 * Set the custom symbol scope (switching to the `custom` universe) and reload.
 * Selecting symbols is what defines a custom scan — no preset universe needed.
 */
export function selectSymbols(symbols: string[]): void {
  const clean = normalizeSymbolList(symbols);
  patch({
    universe: clean.length > 0 ? CUSTOM_UNIVERSE : state.universe,
    filters: { ...state.filters, symbols: clean },
    selectedSymbol: null,
    detail: null,
    detailChart: null,
    error: null,
  });
  void reloadSelection({});
}

/** Load the symbol drill-down (detail + chart) for the active timeframe. */
export async function loadSymbolDetail(symbol: string, timeframe?: string): Promise<void> {
  const generation = ++symbolDetailGeneration;
  const tf = timeframe ?? state.timeframe;
  patch({ selectedSymbol: symbol, detail: null, detailChart: null, error: null });
  startLoading();
  // Mirror baseQuery: a custom symbol scope has no universe, so detail/chart
  // stay unscoped (newest overall) instead of filtering to `custom` jobs.
  const detailUniverse =
    state.universe && state.universe !== CUSTOM_UNIVERSE ? state.universe : undefined;
  const chartOpts = {
    ...(state.lookbackBars != null ? { lookbackBars: state.lookbackBars } : {}),
    ...(detailUniverse ? { universe: detailUniverse } : {}),
  };
  try {
    const [detail, chart] = await Promise.all([
      fetchSymbolDetail(symbol, tf, detailUniverse ? { universe: detailUniverse } : undefined),
      fetchSymbolChart(symbol, tf, chartOpts),
    ]);
    // The selection check alone cannot order two requests for the same symbol
    // (X -> Y -> X): the generation drops the older one.
    if (generation !== symbolDetailGeneration) return;
    if (state.selectedSymbol !== symbol) return;
    patch({ detail, detailChart: chart, error: null });
  } catch (error) {
    // A superseded request's failure must not erase the newer load's success.
    if (generation !== symbolDetailGeneration) return;
    if (isAbortError(error)) return;
    if (state.selectedSymbol !== symbol) return;
    patch(failurePatch(error, `Failed to load ${symbol}`));
  } finally {
    finishLoading();
  }
}

/** Reset all chart-pattern state (primarily for tests and route unmount). */
export function resetChartPatternsState(): void {
  stopPolling();
  resultsStreamController?.abort();
  resultsStreamController = null;
  if (liveResultsTail) {
    const tail = liveResultsTail;
    liveResultsTail = null;
    tail.refs = 0;
    stopLiveResultsTail(tail);
  }
  inflight = 0;
  resultsGeneration = 0;
  summaryGeneration = 0;
  symbolDetailGeneration = 0;
  activeJobsGeneration = 0;
  catalogGeneration = 0;
  scanGeneration = 0;
  inFlightQuerySig = null;
  inFlightResults.clear();
  inFlightSummaries.clear();
  inFlightScans.clear();
  inFlightActiveJobs.clear();
  inFlightCatalogs.clear();
  inFlightPoll = null;
  settleSeq = 0;
  lastSettledResults = null;
  lastSettledSummary = null;
  selectionBatchDepth = 0;
  batchReloadPending = false;
  batchLookbackScanPending = false;
  autoScanRequested.clear();
  catalogBootstrap = null;
  liveFallbackKey = null;
  liveFallbackAt = 0;
  state = createInitialState();
  notify(ALL_FIELDS);
}

onSessionReset(resetChartPatternsState);
