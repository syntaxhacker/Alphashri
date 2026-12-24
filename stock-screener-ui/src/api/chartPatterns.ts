/**
 * Chart Patterns API client.
 *
 * Typed wrappers over the real `/api/chart-patterns` endpoints (CONTRACT §5).
 * Pure transport: functions throw on failure and never touch app state — the
 * store owns state, error surfacing and polling.
 */

import type {
  TFSpec,
  Universe,
  PatternDef,
  PatternFamily,
  JobDTO,
  JobStatus,
  MarketStatus,
  PatternHitDTO,
  IndexMembersResponse,
  PatternMatrixResponse,
  PatternSummary,
  IgnoredFilters,
  ScanProvenance,
  SymbolDetail,
  ChartPayload,
  PatternsQuery,
  WatchPayload,
  WatchRow,
  WatchSetup,
} from "../types/chartPatterns";
import { fetchWithAuth } from "../state/auth";
import type { ChartMarket } from "../utils/chart/time";
import {
  ApiError,
  apiErrorFromCode,
  apiErrorFromResponse,
  isAbortError,
  parseErrorBody,
  rateLimitMessage,
  rateLimitMetaOf,
  retryAfterMsOf,
} from "./apiError";
import { API_BASE } from "./config";
import { readSseStream } from "./sse";
import { appendParams, buildQueryString } from "./queryParams";
import { clampLookbackBars } from "@/config/patterns";

const CHART_PATTERNS_BASE = `${API_BASE}/api/chart-patterns`;

/**
 * Short-TTL, single-flight cache for the metadata registries. Every patterns
 * window mounts independently (and other pages read the same registries), so
 * without this each mount re-fetches byte-identical catalog payloads.
 *
 * Only successful payloads are cached: a failed request must stay retryable.
 * `force` bypasses both the settled value and an in-flight request, which is
 * the Retry path after an admin registry edit.
 */
export const REGISTRY_TTL_MS = 60_000;
type RegistryKey = "timeframes" | "universes" | "patterns" | "watchSetups";
interface RegistryEntry {
  expiresAt: number;
  value?: unknown;
  pending?: Promise<unknown>;
}
const registryCache = new Map<RegistryKey, RegistryEntry>();

/** Drop every cached registry payload (operator reset / tests). */
export function clearPatternsApiCache(): void {
  registryCache.clear();
}

async function cachedRegistry<T>(
  key: RegistryKey,
  force: boolean,
  load: () => Promise<T>,
): Promise<T> {
  if (!force) {
    const hit = registryCache.get(key);
    if (hit?.pending) return hit.pending as Promise<T>;
    if (hit && Date.now() < hit.expiresAt) return hit.value as T;
  }
  const pending = load();
  // Publish the promise before awaiting so concurrent mounts share one fetch.
  registryCache.set(key, { expiresAt: 0, pending });
  try {
    const value = await pending;
    registryCache.set(key, { expiresAt: Date.now() + REGISTRY_TTL_MS, value });
    return value;
  } catch (error) {
    // A forced call may have replaced this entry meanwhile; only drop ours.
    if (registryCache.get(key)?.pending === pending) registryCache.delete(key);
    throw error;
  }
}

/** Thrown by `startScan` when the compute queue or the per-user share is full (HTTP 429). */
export class QueueFullError extends ApiError {
  readonly queueSize: number | null;
  readonly maxQueue: number | null;

  constructor(
    detail: string,
    queueSize: number | null = null,
    maxQueue: number | null = null,
    retryAfterMs: number | null = null,
    code: string | null = null,
    maxInFlight: number | null = null,
    inFlight: number | null = null,
  ) {
    super(detail, 429, retryAfterMs, "rate_limited", code, maxInFlight, inFlight);
    this.name = "QueueFullError";
    this.queueSize = queueSize;
    this.maxQueue = maxQueue;
  }
}

export interface UniversesResponse {
  universes: Universe[];
  default: string;
}

export interface PatternCatalogResponse {
  families: PatternFamily[];
  patterns: PatternDef[];
}

export interface ScanRequest {
  universe: string;
  timeframe: string;
  force?: boolean;
  /** Clear cached candles for the scope + timeframe, then run a forced fresh scan. */
  refresh?: boolean;
  /** Explicit symbol scope: scan only these (stored under the `custom` universe). */
  symbols?: string[];
  /** Lookback window in bars (omitted/null = server default). */
  lookback_bars?: number | null;
  /** Minimum relative volume pre-filter (scan-time only; omitted/null = any). */
  min_rel_volume?: number | null;
  /** Minimum watched volume in millions (scan-time only; omitted/null = any). */
  min_volume_m?: number | null;
  /** Minimum 10-day average volume in thousands (K); scan-time only. */
  min_avg_volume_10d?: number | null;
  /** Replay cutoff: detect patterns as of this timestamp (omitted/null = live). */
  as_of_date?: string | null;
  /** Replay window start: only consider formations at/after this (omitted/null = any). */
  from_date?: string | null;
}

export interface ScanResponse {
  job_id: string;
  status: JobStatus;
  queue_position: number | null;
  queue_size: number;
  /**
   * Reuse markers echoed when a non-forced scan reused a previous scan
   * without re-detecting ( mirrors `JobDTO.reused*`; absent = fresh scan).
   */
  reused?: boolean;
  reused_from?: string | null;
  reused_age_sec?: number | null;
  reused_finished_at?: string | null;
  /**
   * Per-layer cache provenance echoed when the backend supplies it
   * (mirrors `JobDTO.provenance`; absent = older backend).
   */
  provenance?: ScanProvenance | null;
}

export interface ResultsResponse {
  items: PatternHitDTO[];
  total: number;
  summary: PatternSummary;
  data_through: string | null;
  /** Client-only filters supplied but not applied server-side (echo only). */
  ignored_filters?: IgnoredFilters;
}

export interface JobsResponse {
  jobs: JobDTO[];
}

interface ErrorBody {
  detail?: unknown;
  error?: unknown;
  queue_size?: number;
  max_queue?: number;
}

async function getJson<T>(
  url: string,
  fallback: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = signal
    ? await fetchWithAuth(url, { signal })
    : await fetchWithAuth(url);
  if (!response.ok) {
    throw await apiErrorFromResponse(response, fallback);
  }
  return (await response.json()) as T;
}

/**
 * Bound for one results/summary GET. Mirrors the #720 stuck-loading fix
 * (`SCREENER_FETCH_TIMEOUT_MS` in `src/api/index.ts`, `CORRELATION_FETCH_TIMEOUT_MS`
 * in `src/state/sectorCorrelation.ts`): race the fetch against a timeout that
 * also aborts the request, because aborting alone never settles a fetch
 * implementation that ignores the signal.
 */
export const RESULTS_FETCH_TIMEOUT_MS = 15_000;

export interface ResultsFetchOptions {
  /** Caller abort (e.g. a superseding load); forwarded to the request. */
  signal?: AbortSignal;
  /** Per-call override of `RESULTS_FETCH_TIMEOUT_MS` (<= 0 disables). */
  timeoutMs?: number;
  /**
   * Keep the fetch call shape identical to a plain `getJson` call: no
   * synthetic signal arg when the caller supplied none, and pass the caller's
   * own signal object through untouched when one is supplied. The timeout race
   * still bounds the promise; only the automatic internal abort is skipped.
   */
  preserveSignalShape?: boolean;
}

async function getJsonWithTimeout<T>(
  url: string,
  fallback: string,
  timeoutMessage: string,
  opts: ResultsFetchOptions = {},
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? RESULTS_FETCH_TIMEOUT_MS;
  const callerSignal = opts.signal;
  const preserveShape = opts.preserveSignalShape === true;
  const controller = new AbortController();
  const forwardAbort = (): void => controller.abort();
  if (!preserveShape && callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", forwardAbort, { once: true });
  }
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    if (timeoutMs > 0) {
      timeoutId = setTimeout(() => {
        timedOut = true;
        if (!preserveShape) controller.abort();
        reject(new ApiError(timeoutMessage, 0, null, "timeout"));
      }, timeoutMs);
    }
  });
  const requestSignal = preserveShape ? callerSignal : controller.signal;
  const request = requestSignal
    ? getJson<T>(url, fallback, requestSignal)
    : getJson<T>(url, fallback);
  try {
    return await Promise.race([request, timeout]);
  } catch (err) {
    // A fetch that honours the abort may surface AbortError from our own
    // timeout abort instead of the race rejection; it is still a timeout.
    if (timedOut && isAbortError(err)) {
      throw new ApiError(timeoutMessage, 0, null, "timeout");
    }
    throw err;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    callerSignal?.removeEventListener("abort", forwardAbort);
  }
}

/** Serialize a `PatternsQuery` into a query string (repeated keys for arrays). */
export function buildPatternsQuery(query: PatternsQuery = {}): string {
  // Param order is wire order — do not reorder entries.
  return buildQueryString([
    ["job_id", query.job_id],
    ["universe", query.universe],
    ["timeframe", query.timeframe],
    ["lookback_bars", query.lookback_bars],
    ["family", query.family],
    ["pattern_id", query.pattern_id],
    ["direction", query.direction],
    ["status", query.status],
    // `display_statuses`/`min_confidence` are client-only filters: never
    // serialised (the server echoes them in `ignored_filters` if supplied).
    ["quality", query.quality],
    ["formed_within_bars", query.formed_within_bars],
    ["volume_confirmed", query.volume_confirmed],
    ["min_rr", query.min_rr],
    ["min_base_days", query.min_base_days],
    ["max_range_pct", query.max_range_pct],
    ["max_52w_gap", query.max_52w_gap],
    ["min_range_pos", query.min_range_pos],
    ["min_breakout_score", query.min_breakout_score],
    ["symbol", query.symbol],
    ["symbol", query.symbols],
    ["q", query.q],
    ["from_date", query.from_date],
    ["to_date", query.to_date],
    // The default sort is implied by the server; only deviations hit the wire.
    ["sort", query.sort && query.sort !== "confidence" ? query.sort : null],
    ["limit", query.limit],
    ["offset", query.offset],
  ]);
}

export async function fetchTimeframes(force = false): Promise<TFSpec[]> {
  return cachedRegistry("timeframes", force, async () => {
    const data = await getJsonWithTimeout<{ timeframes: TFSpec[] }>(
      `${CHART_PATTERNS_BASE}/timeframes`,
      "Failed to fetch timeframes",
      "Timeframes timed out",
      { preserveSignalShape: true },
    );
    return data.timeframes ?? [];
  });
}

export async function fetchUniverses(force = false): Promise<UniversesResponse> {
  return cachedRegistry("universes", force, async () => {
    const data = await getJsonWithTimeout<UniversesResponse>(
      `${CHART_PATTERNS_BASE}/universes`,
      "Failed to fetch universes",
      "Universes timed out",
      { preserveSignalShape: true },
    );
    return { universes: data.universes ?? [], default: data.default ?? "" };
  });
}

export async function fetchPatternCatalog(force = false): Promise<PatternCatalogResponse> {
  return cachedRegistry("patterns", force, async () => {
    const data = await getJsonWithTimeout<PatternCatalogResponse>(
      `${CHART_PATTERNS_BASE}/patterns`,
      "Failed to fetch pattern catalog",
      "Pattern catalog timed out",
      { preserveSignalShape: true },
    );
    return { families: data.families ?? [], patterns: data.patterns ?? [] };
  });
}

export async function startScan(req: ScanRequest): Promise<ScanResponse> {
  const response = await fetchWithAuth(`${CHART_PATTERNS_BASE}/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });

  if (response.status === 429) {
    const body = (await response.json().catch(() => null)) as ErrorBody | null;
    const { code, detail } = parseErrorBody(body);
    const retryAfterMs = retryAfterMsOf(response);
    const { maxInFlight, inFlight } = rateLimitMetaOf(body);
    throw new QueueFullError(
      rateLimitMessage(code, detail, retryAfterMs, maxInFlight, "Pattern scan queue is full"),
      body?.queue_size ?? null,
      body?.max_queue ?? null,
      retryAfterMs,
      code,
      maxInFlight,
      inFlight,
    );
  }
  if (!response.ok) {
    throw await apiErrorFromResponse(response, `Failed to start scan (${response.status})`);
  }

  return (await response.json()) as ScanResponse;
}

export interface DetectResponse {
  symbol: string;
  timeframe: string;
  data_through: string | null;
  hits: PatternHitDTO[];
  count: number;
}

/**
 * Synchronous single-symbol detection (`POST /detect`).
 *
 * The queued scan is the right tool for a universe; a chart button needs an
 * answer in seconds even when a 500-symbol job owns the queue.
 */
export async function detectPatterns(
  symbol: string,
  timeframe: string,
  lookback_bars = 150,
): Promise<DetectResponse> {
  const response = await fetchWithAuth(`${CHART_PATTERNS_BASE}/detect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbol, timeframe, lookback_bars }),
  });
  if (!response.ok) {
    throw await apiErrorFromResponse(response, `Pattern check failed (${response.status})`);
  }
  return (await response.json()) as DetectResponse;
}

export async function fetchJob(id: string): Promise<JobDTO> {
  return getJsonWithTimeout<JobDTO>(
    `${CHART_PATTERNS_BASE}/jobs/${encodeURIComponent(id)}`,
    "Failed to fetch scan job",
    "Scan job timed out",
    { preserveSignalShape: true },
  );
}

export async function fetchActiveJobs(): Promise<JobDTO[]> {
  const data = await getJsonWithTimeout<JobsResponse>(
    `${CHART_PATTERNS_BASE}/jobs?active=1`,
    "Failed to fetch active scan jobs",
    "Active scan jobs timed out",
    { preserveSignalShape: true },
  );
  return data.jobs ?? [];
}

export async function fetchResults(
  query: PatternsQuery = {},
  opts: ResultsFetchOptions = {},
): Promise<ResultsResponse> {
  const data = await getJsonWithTimeout<ResultsResponse>(
    `${CHART_PATTERNS_BASE}/results${buildPatternsQuery(query)}`,
    "Failed to fetch pattern results",
    "Pattern results timed out",
    opts,
  );
  return {
    items: data.items ?? [],
    total: data.total ?? 0,
    summary: data.summary,
    data_through: data.data_through ?? null,
    ...(data.ignored_filters ? { ignored_filters: data.ignored_filters } : {}),
  };
}

export async function fetchSummary(
  query: PatternsQuery = {},
  opts: ResultsFetchOptions = {},
): Promise<PatternSummary> {
  // Same bound as `fetchResults`: the summary loader shares the page's
  // in-flight `loading` counter, so a hung summary alone keeps the skeleton.
  return getJsonWithTimeout<PatternSummary>(
    `${CHART_PATTERNS_BASE}/summary${buildPatternsQuery(query)}`,
    "Failed to fetch pattern summary",
    "Pattern summary timed out",
    opts,
  );
}

export interface SymbolDetailOptions {
  /**
   * Stored-hit universe scope (`universe=`). When set, patterns come from
   * that universe's jobs — the same row `/results` showed — instead of the
   * newest row across universes. Omitted keeps the URL byte-identical.
   */
  universe?: string;
}

export async function fetchSymbolDetail(
  symbol: string,
  timeframe: string,
  opts?: SymbolDetailOptions,
): Promise<SymbolDetail> {
  const params = new URLSearchParams({ timeframe });
  appendParams(params, [["universe", opts?.universe]]);
  return getJsonWithTimeout<SymbolDetail>(
    `${CHART_PATTERNS_BASE}/symbol/${encodeURIComponent(symbol)}?${params.toString()}`,
    `Failed to load ${symbol}`,
    `Loading ${symbol} timed out`,
    { preserveSignalShape: true },
  );
}

export async function fetchIndexMembers(indexId: string): Promise<IndexMembersResponse> {
  return getJsonWithTimeout<IndexMembersResponse>(
    `${CHART_PATTERNS_BASE}/index/${encodeURIComponent(indexId)}/members`,
    "Failed to load index members",
    "Index members timed out",
    { preserveSignalShape: true },
  );
}

export async function fetchPatternHit(hitId: number): Promise<PatternHitDTO> {
  return getJsonWithTimeout<PatternHitDTO>(
    `${CHART_PATTERNS_BASE}/hit/${hitId}`,
    "Failed to fetch pattern hit",
    "Pattern hit timed out",
    { preserveSignalShape: true },
  );
}

export interface SymbolChartOptions {
  limit?: number;
  lookbackBars?: number | null;
  /**
   * Market feed selector. Only `usa` is sent on the wire (`market=usa`); an
   * omitted value keeps the India URL byte-identical.
   */
  market?: ChartMarket;
  /** Run live pattern detection on this timeframe (`detect_patterns=1`). */
  detectPatterns?: boolean;
  /** Replay cutoff: truncate candles at this timestamp (`as_of_date`). */
  asOf?: string;
  /** Replay window start: filter hits to this window (`from_date`). */
  fromDate?: string;
  /** Bypass the candle cache and force a fresh read (`refresh=1`). */
  refresh?: boolean;
  /**
   * Stored-hit universe scope (`universe=`). When set, stored hits/overlays
   * come from that universe's jobs — the same row `/results` showed — instead
   * of the newest row across universes. Omitted keeps the India URL unchanged.
   */
  universe?: string;
  /** Abort the in-flight request when the caller supersedes it. */
  signal?: AbortSignal;
}

export async function fetchSymbolChart(
  symbol: string,
  timeframe: string,
  opts?: number | SymbolChartOptions,
  signal?: AbortSignal,
): Promise<ChartPayload> {
  const params = new URLSearchParams({ timeframe });
  const limit = typeof opts === "number" ? opts : opts?.limit;
  const lookbackBars = typeof opts === "number" ? undefined : opts?.lookbackBars;
  const detectPatterns = typeof opts === "number" ? undefined : opts?.detectPatterns;
  const asOf = typeof opts === "number" ? undefined : opts?.asOf;
  const fromDate = typeof opts === "number" ? undefined : opts?.fromDate;
  const refresh = typeof opts === "number" ? undefined : opts?.refresh;
  const market = typeof opts === "number" ? undefined : opts?.market;
  const universe = typeof opts === "number" ? undefined : opts?.universe;
  const requestSignal =
    signal ?? (typeof opts === "number" ? undefined : opts?.signal);
  // A non-primary preview can carry the primary TF's lookback (the store only
  // clamps on a primary switch), so clamp against this chart's timeframe at
  // the wire — every fetchSymbolChart caller funnels through here.
  const clampedLookbackBars = clampLookbackBars(lookbackBars, timeframe) ?? lookbackBars;
  appendParams(params, [
    ["limit", limit],
    ["lookback_bars", clampedLookbackBars],
    ["detect_patterns", detectPatterns ? "1" : null],
    ["as_of_date", asOf],
    ["from_date", fromDate],
    ["refresh", refresh ? "1" : null],
    ["market", market],
    ["universe", universe],
  ]);
  return getJsonWithTimeout<ChartPayload>(
    `${CHART_PATTERNS_BASE}/symbol/${encodeURIComponent(symbol)}/chart?${params.toString()}`,
    `Failed to load ${symbol} chart`,
    `Loading ${symbol} chart timed out`,
    { signal: requestSignal, preserveSignalShape: true },
  );
}

export interface WatchQuery {
  setup: string;
  universe: string;
  timeframe: string;
  minBaseDays?: number | null;
  minRelVolume?: number | null;
}

/** `meta` event payload for `GET /results/stream` (same fields as `/results`). */
export interface ResultsStreamMeta {
  total: number;
  summary: PatternSummary;
  data_through: string | null;
  /** Client-only filters supplied but not applied server-side (echo only). */
  ignored_filters?: IgnoredFilters;
}

/** `meta` event payload for `GET /watch/stream`. */
export interface WatchStreamMeta {
  setup: string;
  min_rel_volume: number;
  updated_at?: string | null;
}

export interface StreamHandlers<TMeta, TItem> {
  onMeta?: (meta: TMeta) => void;
  onItem?: (item: TItem) => void;
  onDone?: () => void;
  onError?: (error: Error) => void;
  signal?: AbortSignal;
}

/**
 * Typed error for an SSE `error` frame. The frame may be a JSON object, a JSON
 * string or plain text; an object detail is never rendered as
 * `[object Object]`, and the code survives into the store so the UI can show
 * the same degraded notice as the REST path.
 */
function streamError(data: string, fallback: string): ApiError {
  if (!data) return new ApiError(fallback, null, null, "server");
  let parsed: unknown = data;
  try {
    parsed = JSON.parse(data);
  } catch {
    // Not JSON: the frame is already plain text.
  }
  const { code, detail } = parseErrorBody(parsed);
  return apiErrorFromCode(code, detail, fallback);
}

function dispatchSse<TMeta, TItem>(
  event: string,
  data: string,
  handlers: StreamHandlers<TMeta, TItem>,
): void {
  try {
    if (event === "meta" && handlers.onMeta) {
      handlers.onMeta((data ? JSON.parse(data) : {}) as TMeta);
    } else if (event === "item" && handlers.onItem) {
      handlers.onItem(JSON.parse(data) as TItem);
    } else if (event === "done") {
      handlers.onDone?.();
    } else if (event === "error") {
      handlers.onError?.(streamError(data, "Stream failed"));
    }
  } catch (err) {
    handlers.onError?.(err instanceof Error ? err : new Error("Malformed stream event"));
  }
}

/**
 * Open an authenticated SSE response. Aborts are silent; any other failure is
 * reported through `onError` and yields `null` so the caller stops cleanly.
 */
async function openSse(
  url: string,
  signal: AbortSignal | undefined,
  fallbackDetail: string,
  onError?: (error: Error) => void,
): Promise<Response | null> {
  let response: Response;
  try {
    response = await fetchWithAuth(url, {
      headers: { Accept: "text/event-stream" },
      signal,
    });
  } catch (err) {
    if ((err as Error)?.name === "AbortError" || signal?.aborted) return null;
    onError?.(err instanceof Error ? err : new Error("Stream request failed"));
    return null;
  }
  if (signal?.aborted) return null;
  if (!response.ok) {
    onError?.(await apiErrorFromResponse(response, fallbackDetail));
    return null;
  }
  return response;
}

/**
 * Shared SSE transport for the pattern/watch streams: open `url` with the
 * auth header, then drain frames into `dispatchSse`. Never throws — aborts
 * and failures are reported via `handlers.onError`.
 */
async function streamSse<TMeta, TItem>(
  url: string,
  handlers: StreamHandlers<TMeta, TItem>,
  fallbackDetail: string,
  /** Called for every frame (heartbeat included), before dispatch. */
  onFrame?: () => void,
): Promise<void> {
  const { signal, onError, ...rest } = handlers;
  const response = await openSse(url, signal, fallbackDetail, onError);
  if (!response) return;
  let finished = false;
  const wrapped: StreamHandlers<TMeta, TItem> = {
    ...rest,
    onDone: () => {
      finished = true;
      rest.onDone?.();
    },
    onError: (err) => {
      finished = true;
      onError?.(err);
    },
  };
  try {
    await readSseStream(
      response,
      (frame) => {
        onFrame?.();
        dispatchSse(frame.event, frame.data, wrapped);
      },
      { signal },
    );
  } catch (err) {
    if ((err as Error)?.name === "AbortError" || signal?.aborted) return;
    if (!finished) onError?.(err instanceof Error ? err : new Error("Stream read failed"));
  }
}

/**
 * Stream enriched pattern results (`GET /results/stream`): `meta` carries the
 * total/summary up front, then one `item` per result, then `done`. Uses
 * `fetchWithAuth` (NOT `EventSource`) so the `Authorization` header is sent.
 * Never throws — failures go to `onError`.
 */
export async function streamResults(
  query: PatternsQuery = {},
  handlers: StreamHandlers<ResultsStreamMeta, PatternHitDTO> = {},
): Promise<void> {
  return streamSse(
    `${CHART_PATTERNS_BASE}/results/stream${buildPatternsQuery(query)}`,
    handlers,
    "Failed to stream pattern results",
  );
}

/**
 * One idle watchdog for an SSE read: `arm()` (re)starts the window on every
 * frame, `stop()` disarms it, and `expired` resolves with `"idle"` once the
 * window elapses, after running `onExpire` (abort). `fired()` lets frame
 * callbacks ignore anything arriving from an abandoned read.
 */
function createIdleWatchdog(timeoutMs: number, onExpire: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fired = false;
  let fire: (() => void) | null = null;
  const expired = new Promise<"idle">((resolve) => {
    fire = () => resolve("idle");
  });
  const arm = (): void => {
    if (fired) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      fired = true;
      onExpire();
      fire?.();
    }, timeoutMs);
  };
  const stop = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return { arm, stop, expired, fired: () => fired };
}

/**
 * Idle bound for the watch stream, mirroring the results stream's
 * `RESULTS_STREAM_IDLE_TIMEOUT_MS`: the backend emits `heartbeat` events while
 * live rows compute, so a connection silent for this long is dead. Without the
 * bound a stalled watch stream left WatchView `streaming`/`loading` forever.
 */
export const WATCH_STREAM_IDLE_TIMEOUT_MS = 15_000;

/** Bound for the REST snapshot fallback so a hung fetch cannot pin the loader. */
export const WATCH_FETCH_TIMEOUT_MS = 15_000;

/**
 * Stream breakout-watch rows (`GET /watch/stream`): `meta` carries the setup
 * echo + gate up front, then one `item` per row, then `done`. Same transport
 * contract as `streamResults` (auth header via `fetchWithAuth`, never throws),
 * plus an idle watchdog: any frame resets it, and on expiry the stream is
 * aborted and reported as a terminal error so the consumer can fall back to the
 * REST snapshot instead of showing a permanent loader.
 */
export async function streamWatch(
  query: WatchQuery,
  handlers: StreamHandlers<WatchStreamMeta, WatchRow> = {},
): Promise<void> {
  const { signal, onError } = handlers;
  // Internal controller: an idle timeout must abort the request without
  // touching the caller's signal (an aborted caller signal means "cancelled,
  // stay quiet"; an idle timeout means "failed, fall back").
  const controller = new AbortController();
  const forwardAbort = (): void => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", forwardAbort, { once: true });
  }
  const watchdog = createIdleWatchdog(WATCH_STREAM_IDLE_TIMEOUT_MS, () =>
    controller.abort(),
  );
  watchdog.arm();
  // Frames from an abandoned read must not reach the consumer.
  const guarded: StreamHandlers<WatchStreamMeta, WatchRow> = {
    onMeta: (meta) => {
      if (!watchdog.fired()) handlers.onMeta?.(meta);
    },
    onItem: (row) => {
      if (!watchdog.fired()) handlers.onItem?.(row);
    },
    onDone: () => {
      if (!watchdog.fired()) handlers.onDone?.();
    },
    onError: (error) => {
      if (!watchdog.fired()) handlers.onError?.(error);
    },
    signal: controller.signal,
  };
  try {
    const outcome = await Promise.race([
      streamSse(
        `${CHART_PATTERNS_BASE}/watch/stream${buildWatchQuery(query)}`,
        guarded,
        "Failed to stream breakout watch",
        watchdog.arm,
      ).then(() => "stream" as const),
      watchdog.expired,
    ]);
    if (outcome === "idle") {
      // Aborting alone cannot settle a transport that ignores the signal; the
      // race already frees the consumer, and this terminal error lets it fall
      // back to REST instead of leaving `streaming` on forever.
      onError?.(new Error("Breakout watch stream went idle; falling back to the snapshot."));
    }
  } finally {
    watchdog.stop();
    signal?.removeEventListener("abort", forwardAbort);
  }
}

/** Serialize a `WatchQuery` into a query string for `GET /watch`. */
export function buildWatchQuery(query: WatchQuery): string {
  // Param order is wire order — do not reorder entries.
  return buildQueryString([
    ["setup", query.setup],
    ["universe", query.universe],
    ["timeframe", query.timeframe],
    ["min_base_days", query.minBaseDays],
    ["min_rel_volume", query.minRelVolume],
  ]);
}

/** `connected` event payload for `GET /jobs/stream`. */
export interface JobStreamConnected {
  job_id: string;
  status: JobStatus;
  heartbeat_sec?: number;
}

/** `status` event payload for `GET /jobs/stream` (status notifications only). */
export interface JobStatusFrame {
  job_id: string;
  status: JobStatus;
  queue_position?: number | null;
  done: number;
  total: number;
  error?: string;
  /** Backend reuse short-circuit markers (mirrors `JobDTO.reused*`). */
  reused?: boolean;
  reused_from?: string | null;
  reused_age_sec?: number | null;
  reused_finished_at?: string | null;
}

export interface JobStreamHandlers {
  onConnected?: (frame: JobStreamConnected) => void;
  onStatus?: (frame: JobStatusFrame) => void;
  onResync?: () => void;
  onError?: (error: Error) => void;
  signal?: AbortSignal;
}

/**
 * Idle bound for the scan-job status stream. The job SSE can stall silently
 * (proxy, half-open connection); without this the store awaited the stream
 * forever, never reached its poll fallback, and `scanning` stuck on.
 */
export const JOB_STREAM_IDLE_TIMEOUT_MS = 15_000;

/**
 * Stream one scan job's status (`GET /jobs/stream?job_id=`). Never throws —
 * failures (including 404 when the gate is off / job unknown) go to `onError`
 * so the store can fall back to polling. A terminal `status` frame is
 * forwarded, then the server closes the stream. Any frame resets an idle
 * watchdog: when it expires the read is aborted and `onError` reports a
 * terminal idle error, so the caller's poll fallback always runs.
 */
export async function streamJobStatus(
  jobId: string,
  handlers: JobStreamHandlers = {},
): Promise<void> {
  const { signal, onError, onConnected, onStatus, onResync } = handlers;
  const url = `${CHART_PATTERNS_BASE}/jobs/stream?job_id=${encodeURIComponent(jobId)}`;
  // Internal controller: same contract as streamWatch - an idle timeout
  // aborts the read and surfaces a terminal error, a caller abort stays quiet.
  const controller = new AbortController();
  const forwardAbort = (): void => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", forwardAbort, { once: true });
  }
  const idleError = () => new Error("Scan job stream went idle; falling back to polling.");
  const watchdog = createIdleWatchdog(JOB_STREAM_IDLE_TIMEOUT_MS, () =>
    controller.abort(),
  );
  watchdog.arm();
  let failed = false;
  const fail = (err: unknown): void => {
    if (failed || watchdog.fired() || controller.signal.aborted) return;
    failed = true;
    onError?.(err instanceof Error ? err : new Error("Stream read failed"));
  };
  try {
    const response = await openSse(url, controller.signal, "Failed to stream scan job", onError);
    if (!response) {
      // Idle during the open: the abort made openSse return null, but the
      // consumer still needs the terminal signal to start its poll fallback.
      if (watchdog.fired() && !failed) onError?.(idleError());
      return;
    }
    if (!response.body) {
      onError?.(new Error("Empty stream response"));
      return;
    }
    const outcome = await Promise.race([
      readSseStream(
        response,
        (frame) => {
          watchdog.arm();
          if (watchdog.fired() || failed) return;
          try {
            if (frame.event === "connected") {
              onConnected?.((frame.data ? JSON.parse(frame.data) : {}) as JobStreamConnected);
            } else if (frame.event === "status") {
              onStatus?.((frame.data ? JSON.parse(frame.data) : {}) as JobStatusFrame);
            } else if (frame.event === "resync") {
              onResync?.();
            } else if (frame.event === "error") {
              fail(streamError(frame.data, "Stream failed"));
            }
          } catch (err) {
            fail(err);
          }
        },
        { signal: controller.signal },
      ).then(() => "stream" as const),
      watchdog.expired,
    ]);
    if (outcome === "idle" && !failed) onError?.(idleError());
  } catch (err) {
    // A read that rejects on our own idle abort must still end terminally.
    if (watchdog.fired()) {
      if (!failed) onError?.(idleError());
      return;
    }
    if ((err as Error)?.name === "AbortError" || controller.signal.aborted) return;
    fail(err);
  } finally {
    watchdog.stop();
    signal?.removeEventListener("abort", forwardAbort);
  }
}

export async function fetchWatchSetups(force = false): Promise<WatchSetup[]> {
  return cachedRegistry("watchSetups", force, async () => {
    const data = await getJsonWithTimeout<{ setups: WatchSetup[] }>(
      `${CHART_PATTERNS_BASE}/watch/setups`,
      "Failed to fetch watch setups",
      "Watch setups timed out",
      { preserveSignalShape: true },
    );
    return data.setups ?? [];
  });
}

export async function fetchWatch(
  query: WatchQuery,
  signal?: AbortSignal,
): Promise<WatchPayload> {
  const data = await getJsonWithTimeout<WatchPayload>(
    `${CHART_PATTERNS_BASE}/watch${buildWatchQuery(query)}`,
    "Failed to fetch breakout watch",
    "Breakout watch timed out",
    { signal, timeoutMs: WATCH_FETCH_TIMEOUT_MS, preserveSignalShape: true },
  );
  return { ...data, items: data.items ?? [] };
}

export interface PatternMatrixOptions {
  limit?: number;
  timeframes?: string[];
}

export async function fetchPatternMatrix(
  universe: string,
  options: PatternMatrixOptions = {},
): Promise<PatternMatrixResponse> {
  const params = new URLSearchParams({ universe });
  appendParams(params, [
    ["limit", options.limit],
    ["timeframes", options.timeframes],
  ]);
  // Same transport bound as results/summary: the matrix hooks own a `loading`
  // flag with no other timeout, so a hung request must not pin it forever.
  return getJsonWithTimeout<PatternMatrixResponse>(
    `${CHART_PATTERNS_BASE}/matrix?${params.toString()}`,
    "Failed to fetch pattern matrix",
    "Pattern matrix timed out",
  );
}

/** Holiday-aware market open state (`GET /api/chart-patterns/market-status`). */
export async function fetchMarketStatus(): Promise<MarketStatus> {
  const data = await getJsonWithTimeout<MarketStatus>(
    `${CHART_PATTERNS_BASE}/market-status`,
    "Failed to fetch market status",
    "Market status timed out",
    { preserveSignalShape: true },
  );
  return {
    open: data.open ?? false,
    holiday: data.holiday ?? false,
    now_ist: data.now_ist ?? "",
    reason: data.reason ?? "",
  };
}
