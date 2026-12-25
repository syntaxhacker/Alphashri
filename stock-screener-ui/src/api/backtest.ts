import type {
  Strategy,
  StrategyVariation,
  BacktestResponse,
  SymbolChartData,
  BacktestProgress,
  BacktestHistoryItem,
  BacktestHistoryDetails,
  BacktestTotals,
  BacktestResult,
  BacktestStats,
  BuyHoldBenchmark,
  PooledRawTrade,
  RawChartPayload,
  SkippedStock,
} from "../types/backtest";
import {
  setStrategies,
  setStrategiesLoading,
  setVariations,
  setResults,
  setRunning,
  setProgress,
  setError,
  setChartData,
  setChartDataBatch,
  setChartLoading,
  getBacktestState,
} from "../state/backtest";
import { buildChartData } from "./chartBuilder";
import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "@/api/config";
import {
  ApiError,
  apiErrorFromResponse,
  formatErrorDetail,
  isAbortError,
  parseErrorBody,
} from "./apiError";

/**
 * Portfolio-level alpha strategies run on a basket through the dedicated
 * `/api/backtest/portfolio/run` endpoint, not the single-stock candle engine.
 */
export const PORTFOLIO_ALPHA_STRATEGIES = ["dd_dip_band", "momentum12_rotation"] as const;
export type PortfolioAlphaStrategy = (typeof PORTFOLIO_ALPHA_STRATEGIES)[number];
export const PORTFOLIO_BACKTEST_DEFAULT_DAYS = 2190;

export function isPortfolioAlphaStrategy(strategy: string | null | undefined): boolean {
  const id = strategy?.trim().toLowerCase();
  return !!id && (PORTFOLIO_ALPHA_STRATEGIES as readonly string[]).includes(id);
}

export interface PortfolioRunRequest {
  strategy: string;
  symbols: string[];
  days?: number;
  params?: Record<string, unknown>;
}

export interface PortfolioEquityPoint {
  date?: string;
  equity?: number;
  value?: number;
  exposure?: number | null;
  cash?: boolean;
  [key: string]: unknown;
}

export interface PortfolioSymbolContribution {
  symbol: string;
  net_pnl?: number | null;
  pnl?: number | null;
  contribution_pct?: number | null;
  [key: string]: unknown;
}

/** Compact carrier attached to `totals` so BacktestSummary can render portfolio detail. */
export interface PortfolioDetailCarrier {
  strategy: string;
  config: Record<string, unknown> | null;
  stats: BacktestStats | null;
  equity_curve: PortfolioEquityPoint[];
  portfolio_trades: Record<string, unknown>[];
  per_symbol: PortfolioSymbolContribution[];
}

export interface PortfolioBacktestResponse {
  strategy: string;
  config: Record<string, unknown> | null;
  results: BacktestResult[];
  totals: BacktestTotals;
  stats: BacktestStats | null;
  buy_hold: BuyHoldBenchmark | null;
  equity_curve: PortfolioEquityPoint[];
  portfolio_trades: Record<string, unknown>[];
  per_symbol: PortfolioSymbolContribution[];
}

/** Fixed actionable copy for a 503 Upstox credential outage on a backtest run. */
export const BACKTEST_UPSTOX_ERROR_COPY =
  "Upstox isn't connected. Connect Upstox in Settings → Brokers to run backtests.";

const CREDENTIAL_CODES = new Set([
  "upstox_credential_missing",
  "upstox_auth_required",
  "credential_missing",
]);

function isCredentialFailure(detail: string, code: string | null): boolean {
  if (code && CREDENTIAL_CODES.has(code)) return true;
  const lower = detail.toLowerCase();
  return (
    lower.includes("upstox_credential_missing") ||
    (lower.includes("upstox") && lower.includes("credential")) ||
    lower.includes("upstox isn't connected") ||
    lower.includes("upstox_analytics_token") ||
    lower.includes("market data token not configured")
  );
}

// Repeated runs against the same missing credential must not spam the console.
const loggedRunErrors = new Set<string>();
function logRunErrorOnce(error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  if (loggedRunErrors.has(detail)) return;
  loggedRunErrors.add(detail);
  console.error("Failed to run backtest:", error);
}

/** Accepted job envelope from `POST /api/backtest/jobs`. */
export interface BacktestJobAccepted {
  job_id: string;
  status: string;
}

/** Status frame from `GET /api/backtest/jobs/{job_id}` (percent + stage from backtest/jobs.py). */
export interface BacktestJobStatus {
  status: "queued" | "running" | "completed" | "failed" | (string & {});
  progress?: number | Partial<BacktestProgress> | null;
  stage?: string | null;
  job_id?: string;
  queue_position?: number | null;
  result?: BacktestResponse | null;
  error?: string | null;
}

export const BACKTEST_JOB_POLL_INTERVAL_MS = 1000;
export const BACKTEST_JOB_MAX_POLLS = 900;
export const BACKTEST_JOB_MAX_DURATION_MS = 15 * 60 * 1000;

let activeRunController: AbortController | null = null;
let activeJobPoll: AbortController | null = null;
let activeRunGeneration = 0;

/** True while the queued-job poller owns progress, so the legacy poll stays out of its way. */
export function isBacktestJobPolling(): boolean {
  return activeJobPoll !== null;
}

function abortActiveRun(): void {
  activeRunGeneration += 1;
  activeRunController?.abort();
  activeRunController = null;
  activeJobPoll?.abort();
  activeJobPoll = null;
}

/** Cancel an in-flight run or job poll; the aborted request never writes to the store. */
export function cancelBacktestRun(): void {
  abortActiveRun();
  if (getBacktestState().isRunning) setRunning(false);
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Shared HTTP error contract for the sync and queued-job endpoints. */
async function errorFromRunResponse(response: Response): Promise<ApiError> {
  if (response.status === 429) {
    return apiErrorFromResponse(response, `Request failed (${response.status})`);
  }
  let msg = `Request failed (${response.status})`;
  let code: string | null = null;
  try {
    const errBody = await response.json();
    code = parseErrorBody(errBody).code;
    msg = formatErrorDetail(errBody?.detail) ?? formatErrorDetail(errBody?.error) ?? msg;
  } catch {}
  return new ApiError(
    isCredentialFailure(msg, code) ? BACKTEST_UPSTOX_ERROR_COPY : msg,
    response.status,
    null,
    undefined,
    code,
  );
}

function applyRunError(error: unknown): void {
  if (isAbortError(error)) return;
  if (error instanceof ApiError) {
    if (error.retryAfterMs != null) setError(error.message, error.retryAfterMs);
    else setError(error.message);
    return;
  }
  logRunErrorOnce(error);
  const detail = error instanceof Error ? error.message : "Unknown error";
  const code =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : null;
  setError(
    isCredentialFailure(detail, typeof code === "string" ? code : null)
      ? BACKTEST_UPSTOX_ERROR_COPY
      : detail,
  );
}

/** Apply a canonical backend response (sync or completed job) to the store. */
function applyBacktestResult(data: BacktestResponse): BacktestResponse | null {
  if (data.error) {
    setError(data.error);
    return null;
  }

  if (data.results) {
    // Preserve skipped symbols and the pooled raw trades (captured before
    // selective chart-store seeding, so level-less symbols still contribute),
    // plus config/run_time provenance.
    const skippedStocks: SkippedStock[] = Array.isArray(data.skipped_stocks)
      ? data.skipped_stocks
      : [];
    const pooledTrades = extractPooledTrades(data.chart_data);
    lastRunCapture = {
      skipped_stocks: skippedStocks,
      pooled_trades: pooledTrades,
      config: data.config,
      run_time: data.run_time,
      saved_uuid: data.saved_uuid,
    };
    // Totals stay backend-canonical (never recomputed); an absent field is
    // unknown, not zero, and skipped_stocks rides along for BacktestSummary.
    const totals: BacktestTotals = {
      ...UNKNOWN_TOTALS,
      ...data.totals,
      skipped_stocks: skippedStocks,
    };
    setResults(data.results, totals);

    if (data.chart_data) {
      const batch: Record<string, SymbolChartData> = {};
      for (const symbol of Object.keys(data.chart_data)) {
        const chartEntry = data.chart_data[symbol];
        if (!chartEntry) continue;
        const rawTrades = Array.isArray(chartEntry.trades) ? chartEntry.trades : [];
        const rawCandles = data.candles?.[symbol];

        if (isBuiltChartData(chartEntry)) {
          batch[symbol] = chartEntry;
        } else if (rawCandles) {
          batch[symbol] = buildChartData(
            symbol,
            rawCandles,
            rawTrades as Parameters<typeof buildChartData>[2],
            undefined,
          );
        } else if (rawTrades.length > 0) {
          batch[symbol] = chartEntry as unknown as SymbolChartData;
        }
      }
      if (Object.keys(batch).length > 0) setChartDataBatch(batch);
    }

    return {
      ...data,
      totals,
      skipped_stocks: skippedStocks,
      pooled_trades: pooledTrades,
    };
  }

  const msg = data.error || "Backtest returned no results";
  setError(msg);
  return null;
}

type JobSubmitResult =
  | { kind: "queued"; job: BacktestJobAccepted }
  | { kind: "unsupported" };

function backtestJobBody(saveToHistory: boolean) {
  const state = getBacktestState();
  return JSON.stringify({
    strategy: state.selectedStrategy,
    variation_id: state.selectedVariation,
    symbols: state.selectedSymbols,
    params: state.params,
    days: state.days,
    include_costs: state.includeCosts,
    save_to_history: saveToHistory,
  });
}

async function submitBacktestJob(
  saveToHistory: boolean,
  signal?: AbortSignal,
): Promise<JobSubmitResult> {
  const response = await fetchWithAuth(`${API_BASE}/api/backtest/jobs?include_chart_data=true`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: backtestJobBody(saveToHistory),
    ...(signal ? { signal } : {}),
  });
  if (response.status === 404 || response.status === 405 || response.status === 501) {
    return { kind: "unsupported" };
  }
  if (!response.ok) throw await errorFromRunResponse(response);

  const data = await response.json();
  if (data && typeof data.job_id === "string" && data.job_id) {
    return {
      kind: "queued",
      job: {
        job_id: data.job_id,
        status: typeof data.status === "string" ? data.status : "queued",
      },
    };
  }
  // A backend without the job queue answers 404/405/501 (or a 200 without a
  // job_id); let the caller use the sync /run path unchanged.
  return { kind: "unsupported" };
}

/** POST /api/backtest/jobs; returns the 202 job envelope, or null if unsupported. */
export async function startBacktestJob(
  saveToHistory = true,
  signal?: AbortSignal,
): Promise<BacktestJobAccepted | null> {
  const submitted = await submitBacktestJob(saveToHistory, signal);
  return submitted.kind === "queued" ? submitted.job : null;
}

/** GET /api/backtest/jobs/{jobId}; throws on non-ok responses so the caller surfaces the error. */
export async function fetchBacktestJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<BacktestJobStatus> {
  const response = await fetchWithAuth(
    `${API_BASE}/api/backtest/jobs/${encodeURIComponent(jobId)}`,
    signal ? { signal } : undefined,
  );
  if (!response.ok) throw await errorFromRunResponse(response);
  const data = await response.json();
  if (!data || typeof data !== "object") {
    throw new Error("Backtest job status returned an invalid payload");
  }
  return data as BacktestJobStatus;
}

async function waitForBacktestJob(
  jobId: string,
  signal: AbortSignal,
  generation: number,
): Promise<BacktestResponse | null> {
  const poll = new AbortController();
  const onAbort = () => poll.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  activeJobPoll = poll;
  const deadline = Date.now() + BACKTEST_JOB_MAX_DURATION_MS;

  try {
    for (let count = 0; ; count += 1) {
      if (signal.aborted || generation !== activeRunGeneration) return null;
      if (count >= BACKTEST_JOB_MAX_POLLS || Date.now() > deadline) {
        throw new Error("Backtest job did not finish in time");
      }
      let frame: BacktestJobStatus;
      try {
        frame = await fetchBacktestJob(jobId, poll.signal);
      } catch (error) {
        if (signal.aborted || poll.signal.aborted || generation !== activeRunGeneration) return null;
        throw error;
      }
      if (signal.aborted || generation !== activeRunGeneration) return null;

      const stage = typeof frame.stage === "string" ? frame.stage : undefined;
      const progress = frame.progress;
      if (typeof progress === "number" && Number.isFinite(progress)) {
        // The queue reports percent completion and a text stage; show it as
        // current/100 so the existing progress bar and chip stay truthful.
        setProgress({
          current: progress,
          total: 100,
          ...(stage ? { message: stage } : {}),
        });
      } else if (progress && typeof progress === "object") {
        const message =
          stage ?? (typeof progress.message === "string" ? progress.message : undefined);
        setProgress({
          ...(typeof progress.current === "number" ? { current: progress.current } : {}),
          ...(typeof progress.total === "number" ? { total: progress.total } : {}),
          ...(message ? { message } : {}),
        });
      } else if (stage) {
        setProgress({ message: stage });
      }

      const message =
        typeof frame.error === "string" && frame.error.trim()
          ? frame.error
          : `Backtest job ${frame.status}`;
      if (frame.status === "failed" || frame.status === "cancelled" || frame.error) {
        throw new ApiError(
          isCredentialFailure(message, null) ? BACKTEST_UPSTOX_ERROR_COPY : message,
          null,
          null,
          undefined,
          frame.status === "failed" ? "backtest_job_failed" : null,
        );
      }
      if (frame.status === "completed") {
        if (!frame.result) throw new Error("Backtest job completed without results");
        return applyBacktestResult(frame.result);
      }
      await waitWithAbort(BACKTEST_JOB_POLL_INTERVAL_MS, poll.signal);
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (activeJobPoll === poll) activeJobPoll = null;
  }
}

/**
 * Absent totals, not zero totals. Totals are canonical backend stats and are
 * never recomputed client-side, so a field the backend omitted is unknown and
 * stays undefined (consumers render "—"). Defaulting to 0 fabricates a real
 * zero-PnL run; `pf` is absent for the same reason: 0 is the backend
 * "no profits" sentinel (stats.py) and null means infinite PF, so neither can
 * stand in for "unknown".
 *
 * BacktestTotals declares its core scalars required, but the wire payload may
 * omit them; the cast records that absent case. Consumers already treat a
 * missing value as unknown (BacktestSummary.finiteNumber → null → "—"), and
 * metrics derived from counts are gated on those counts there.
 */
const UNKNOWN_TOTALS = {} as BacktestTotals;

/**
 * Pool raw trades from every symbol's chart payload, unwrapping marker
 * envelopes (`{trade: {...}}`) where present and tagging each record with its
 * symbol. Captured before the selective chart-store seeding in runBacktest,
 * which only stores symbols carrying pivot/orb/week52 levels — a symbol
 * without levels must still contribute its trades to the pooled set.
 *
 * Backend markers come in entry+exit PAIRS with byte-identical inner trades
 * (backtest/chart_data.py) — keep only `type==="entry"` markers (the
 * chartBuilder.chartTradesToTrades precedent) so each real trade pools once;
 * entries without a string `type` are legacy raw trades and pass through.
 */
export function extractPooledTrades(
  chartData: Record<string, { trades?: unknown } | undefined> | null | undefined,
): PooledRawTrade[] {
  if (!chartData) return [];
  const pooled: PooledRawTrade[] = [];
  for (const symbol of Object.keys(chartData)) {
    const trades = chartData[symbol]?.trades;
    if (!Array.isArray(trades)) continue;
    for (const entry of trades) {
      if (!entry || typeof entry !== "object") continue;
      const markerType = (entry as { type?: unknown }).type;
      if (typeof markerType === "string" && markerType !== "entry") continue;
      const markerTrade = (entry as { trade?: unknown }).trade;
      const raw =
        markerTrade && typeof markerTrade === "object" ? markerTrade : entry;
      pooled.push({ ...(raw as Record<string, unknown>), symbol });
    }
  }
  return pooled;
}

/** Provenance captured from the last successful run response (no store field exists for these). */
export interface LastBacktestRunCapture {
  skipped_stocks: SkippedStock[];
  pooled_trades: PooledRawTrade[];
  // Route emits null when the producer omits config/run_time (52w_target).
  config: BacktestResponse["config"] | null | undefined;
  run_time: string | null | undefined;
  saved_uuid: string | null | undefined;
}

let lastRunCapture: LastBacktestRunCapture | null = null;

/** Latest run's preserved fields; `null` before any successful run. */
export function getLastBacktestRunCapture(): LastBacktestRunCapture | null {
  return lastRunCapture;
}

export async function fetchStrategies(): Promise<Strategy[]> {
  setStrategiesLoading(true);

  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/strategies`);
    const data = await response.json();

    if (data.strategies) {
      setStrategies(data.strategies);
      return data.strategies;
    }
    return [];
  } catch (error) {
    console.error("Failed to fetch strategies:", error);
    setStrategiesLoading(false);
    return [];
  }
}

export async function fetchVariations(): Promise<StrategyVariation[]> {
  try {
    const response = await fetchWithAuth(`${API_BASE}/api/strategies/variations`);
    const data = await response.json();

    if (Array.isArray(data)) {
      setVariations(data);
      return data;
    }
    return [];
  } catch (error) {
    console.error("Failed to fetch variations:", error);
    return [];
  }
}

/** A source is present only when it has entries: an empty array is "none", not "some". */
function hasEntries(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/** Built trade markers wrap the flat trade record in `trade` with an entry/exit `type`. */
function isChartTradeMarker(trade: unknown): boolean {
  if (!trade || typeof trade !== "object") return false;
  const candidate = trade as { type?: unknown; trade?: unknown };
  return (
    "trade" in candidate &&
    (candidate.type === "entry" || candidate.type === "exit")
  );
}

/**
 * `/run` sends built SymbolChartData; legacy and history payloads instead carry
 * raw producer entries ({trades, visuals}). Non-empty levels are one
 * discriminator, but strategies without ORB/pivot/52W levels (e.g. daily EMA
 * 9/21) still send a built payload: formatted candles plus entry/exit marker
 * envelopes and visuals. Feeding those markers to buildChartData (which expects
 * flat raw trades) would blank every marker's trade fields and drop
 * visuals.ema_series, pattern_overlays, rsi and timeframe.
 */
function isBuiltChartData(
  entry: SymbolChartData | RawChartPayload | undefined,
): entry is SymbolChartData {
  if (!entry) return false;
  const candidate = entry as Partial<SymbolChartData>;
  if (
    hasEntries(candidate.pivot_levels) ||
    hasEntries(candidate.orb_zones) ||
    hasEntries(candidate.week52_levels)
  ) {
    return true;
  }
  const trades = (entry as { trades?: unknown }).trades;
  if (Array.isArray(trades) && trades.length > 0 && trades.every(isChartTradeMarker)) {
    return true;
  }
  return Array.isArray((entry as { candles?: unknown }).candles) && Array.isArray(trades);
}

async function executeSyncRunBacktest(
  saveToHistory: boolean,
  signal: AbortSignal,
  generation: number,
): Promise<BacktestResponse | null> {
  const response = await fetchWithAuth(`${API_BASE}/api/backtest/run?include_chart_data=true`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: backtestJobBody(saveToHistory),
    signal,
  });
  if (generation !== activeRunGeneration || signal.aborted) return null;
  if (!response.ok) throw await errorFromRunResponse(response);
  const data: BacktestResponse = await response.json();
  if (generation !== activeRunGeneration || signal.aborted) return null;
  return applyBacktestResult(data);
}

export async function runBacktest(saveToHistory = true): Promise<BacktestResponse | null> {
  const state = getBacktestState();
  // A newer run (or explicit cancel) aborts the older request/poll so a late
  // frame from the stale generation cannot write results or progress.
  abortActiveRun();
  const controller = new AbortController();
  activeRunController = controller;
  const generation = activeRunGeneration;

  setError(null);
  // A failed/no-results run must not leave the previous run's provenance readable.
  lastRunCapture = null;
  setRunning(true);
  setProgress({ current: 0, total: state.selectedSymbols.length, message: "Starting..." });

  try {
    const submitted = await submitBacktestJob(saveToHistory, controller.signal);
    if (generation !== activeRunGeneration || controller.signal.aborted) return null;
    if (submitted.kind === "queued") {
      return await waitForBacktestJob(submitted.job.job_id, controller.signal, generation);
    }
    // Backend predates the job queue: keep the sync /run path working.
    return await executeSyncRunBacktest(saveToHistory, controller.signal, generation);
  } catch (error) {
    if (generation !== activeRunGeneration || controller.signal.aborted || isAbortError(error)) {
      return null;
    }
    applyRunError(error);
    return null;
  } finally {
    if (activeRunController === controller) activeRunController = null;
    // setResults()/setError() clear running on terminal outcomes; guarantee we
    // never stay stuck, without flipping running for a superseded run.
    if (generation === activeRunGeneration && getBacktestState().isRunning) setRunning(false);
  }
}

export async function fetchChartData(symbol: string, tf?: number): Promise<SymbolChartData | null> {
  setChartLoading(true);

  try {
    const params = tf != null ? `?tf=${tf}` : "";
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/chart/${symbol}${params}`);

    if (!response.ok) {
      console.error("Chart data error:", response.status);
      setChartLoading(false);
      return null;
    }

    const data = (await response.json()) as any;

    if (data.error || data.detail) {
      console.error("Chart data error:", data.error || data.detail);
      setChartLoading(false);
      return null;
    }

    if (!data.candles || !Array.isArray(data.candles)) {
      console.error("Chart data missing candles");
      setChartLoading(false);
      return null;
    }

    const chartData: SymbolChartData = data;
    setChartData(symbol, chartData);
    return chartData;
  } catch (error) {
    console.error("Failed to fetch chart data:", error);
    setChartLoading(false);
    return null;
  }
}

export async function fetchProgress(): Promise<BacktestProgress | null> {
  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/progress`);
    // A failed request must not be returned as data: the error envelope
    // ({detail: …}) is not a progress frame.
    if (!response.ok) {
      console.error("Failed to fetch progress:", response.status);
      return null;
    }
    return await response.json();
  } catch (error) {
    console.error("Failed to fetch progress:", error);
    return null;
  }
}

export async function fetchResults(): Promise<BacktestResponse | null> {
  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/results`);
    // Same as fetchProgress: a non-ok body is an error envelope, never results.
    if (!response.ok) {
      console.error("Failed to fetch results:", response.status);
      return null;
    }
    return await response.json();
  } catch (error) {
    console.error("Failed to fetch results:", error);
    return null;
  }
}

export async function fetchBacktestHistory(): Promise<BacktestHistoryItem[]> {
  const response = await fetchWithAuth(`${API_BASE}/api/backtest/history`);
  if (!response.ok) {
    throw new Error(`Failed to fetch backtest history (${response.status})`);
  }
  const data = await response.json();
  return data.history || [];
}

/**
 * Consumer-facing details shape: BacktestHistoryDetails.chart_data is the
 * honest union (history stores raw producer payloads), but its only consumer
 * setChartDataBatch is still typed to SymbolChartData even though it converts
 * raw payloads at runtime (chartActions.toSymbolChartData). Narrow here until
 * that action's signature is widened; the stored payload type stays intact on
 * BacktestHistoryDetails.
 */
export type BacktestDetailsResponse = Omit<BacktestHistoryDetails, "chart_data"> & {
  chart_data?: Record<string, SymbolChartData>;
};

export async function fetchBacktestDetails(uuid: string): Promise<BacktestDetailsResponse | null> {
  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/history/${uuid}`);
    if (!response.ok) return null;
    const details: BacktestDetailsResponse = await response.json();
    // Loading saved history replaces the displayed results, so provenance
    // captured from an earlier in-page run must not survive over it.
    lastRunCapture = null;
    return details;
  } catch (error) {
    console.error("Failed to fetch backtest details:", error);
    return null;
  }
}

export async function deleteBacktest(uuid: string): Promise<boolean> {
  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/history/${uuid}`, {
      method: "DELETE",
    });
    return response.ok;
  } catch (error) {
    console.error("Failed to delete backtest:", error);
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function recordArray(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (isRecord(value)) {
    return Object.entries(value)
      .map(([key, entry]): Record<string, unknown> | null =>
        isRecord(entry) ? { symbol: key, ...entry } : null,
      )
      .filter((entry): entry is Record<string, unknown> => entry !== null);
  }
  return [];
}

function stripLockedParams(params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (key !== "locked" && value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Seed descriptions use human-readable causal param names; translate them to
 * the backend strategy's canonical keys so a locked run actually executes the
 * validated configuration rather than silently falling back to defaults.
 */
export function portfolioRunParams(
  strategy: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const id = strategy.trim().toLowerCase();
  const aliases = id === "dd_dip_band"
    ? { lookback_peak: "peak_window", dd_low_pct: "dip_low_pct", dd_high_pct: "dip_high_pct" }
    : id === "momentum12_rotation"
      ? { lookback: "lookback_days", skip_recent: "skip_days" }
      : {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stripLockedParams(params))) {
    if (key === "timeframe" || key === "days") continue;
    if (id === "dd_dip_band" && key === "rebalance" && value === "month_start") {
      out.rebalance = "monthly";
      continue;
    }
    const canonical = (aliases as Record<string, string>)[key] ?? key;
    if (out[canonical] === undefined) out[canonical] = value;
  }
  return out;
}

/**
 * Normalize `POST /api/backtest/portfolio/run` into the same results/totals
 * contract the backtest store and BacktestSummary consume. Totals stay
 * backend-canonical (never recomputed); the benchmark and portfolio detail ride
 * on totals so the summary receives them through the existing store path.
 */
export function normalizePortfolioBacktest(data: unknown): PortfolioBacktestResponse | null {
  if (!isRecord(data)) return null;
  const perSymbol = recordArray(data.per_symbol).map((row) => ({
    ...row,
    ...(finiteOrNull(row.net_pnl ?? row.pnl) == null && finiteOrNull(row.contribution_pnl) != null
      ? { net_pnl: finiteOrNull(row.contribution_pnl) }
      : {}),
  })) as PortfolioSymbolContribution[];
  const rawResults = Array.isArray(data.results) ? recordArray(data.results) : perSymbol;
  const results = rawResults.map((row, index) => ({
    ...row,
    symbol: String(row.symbol ?? row.name ?? `S${index + 1}`),
    net_pnl: finiteOrNull(row.net_pnl ?? row.pnl ?? row.total_pnl ?? row.contribution_pnl) ?? 0,
  })) as unknown as BacktestResult[];

  const rawTotals = isRecord(data.totals) ? data.totals : {};
  const rawConfig = isRecord(data.config) ? data.config : null;
  const rawHold = isRecord(data.buy_hold) ? data.buy_hold : null;
  const capitalBasis = String(
    rawHold?.capital_basis ??
      (rawConfig
        ? `${rawConfig.symbol_count ?? "Equal-weight"} symbols · equal-weight basket · costs ${rawConfig.include_costs ? "on" : "off"}`
        : "equal-weight basket · costs on"),
  );
  const buyHold: BuyHoldBenchmark | null = rawHold
    ? {
        ...rawHold,
        net_pnl: finiteOrNull(rawHold.net_pnl ?? rawHold.hold_net_pnl ?? rawHold.total_pnl) ?? 0,
        pct_return: finiteOrNull(rawHold.pct_return ?? rawHold.total_pnl_pct) ?? 0,
        positive_symbols: finiteOrNull(rawHold.positive_symbols) ?? 0,
        total_symbols: finiteOrNull(rawHold.total_symbols ?? rawHold.symbol_count) ?? 0,
        per_symbol: (Array.isArray(rawHold.per_symbol) ? rawHold.per_symbol : []) as any,
        capital_basis: capitalBasis,
      }
    : null;

  const detail: PortfolioDetailCarrier = {
    strategy: String(data.strategy ?? ""),
    config: rawConfig,
    stats: isRecord(data.stats) ? (data.stats as BacktestStats) : null,
    equity_curve: recordArray(data.equity_curve) as PortfolioEquityPoint[],
    portfolio_trades: recordArray(data.portfolio_trades),
    per_symbol: perSymbol,
  };
  const netPnl = finiteOrNull(rawTotals.net_pnl) ?? finiteOrNull(rawTotals.total_pnl);
  const netPnlPct = finiteOrNull(rawTotals.net_pnl_pct) ?? finiteOrNull(rawTotals.total_pnl_pct);
  const maxDrawdownPct = finiteOrNull(rawTotals.max_drawdown_pct);
  const totals: BacktestTotals & { portfolio_detail: PortfolioDetailCarrier } = {
    ...UNKNOWN_TOTALS,
    ...(rawTotals as Partial<BacktestTotals>),
    ...(netPnl != null ? { net_pnl: netPnl } : {}),
    ...(netPnlPct != null ? { net_pnl_pct: netPnlPct } : {}),
    ...(!rawTotals.max_drawdown && maxDrawdownPct != null
      ? {
          max_drawdown: {
            abs_inr: finiteOrNull(rawTotals.max_drawdown) ?? 0,
            pct: maxDrawdownPct,
            peak_inr: finiteOrNull(rawTotals.final_capital) ?? 0,
          },
        }
      : {}),
    ...(buyHold ? { buy_hold: buyHold } : {}),
    skipped_stocks: [],
    portfolio_detail: detail,
  };

  return {
    strategy: detail.strategy,
    config: detail.config,
    results,
    totals,
    stats: detail.stats,
    buy_hold: buyHold,
    equity_curve: detail.equity_curve,
    portfolio_trades: detail.portfolio_trades,
    per_symbol: perSymbol,
  };
}

/** POST /api/backtest/portfolio/run for locked basket-level alpha strategies. */
export async function runPortfolioBacktest(
  request: Partial<PortfolioRunRequest> = {},
  signal?: AbortSignal,
): Promise<PortfolioBacktestResponse | null> {
  const state = getBacktestState();
  const strategy = request.strategy ?? state.selectedStrategy;
  const body: PortfolioRunRequest = {
    strategy,
    symbols: request.symbols ?? state.selectedSymbols,
    days: request.days ?? state.days ?? PORTFOLIO_BACKTEST_DEFAULT_DAYS,
    params: request.params ?? portfolioRunParams(strategy, state.params),
  };

  abortActiveRun();
  const controller = new AbortController();
  activeRunController = controller;
  if (signal) signal.addEventListener("abort", () => controller.abort(), { once: true });
  const generation = activeRunGeneration;

  setError(null);
  lastRunCapture = null;
  setRunning(true);
  setProgress({ current: 0, total: body.symbols.length, message: "Running portfolio backtest..." });

  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/portfolio/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (generation !== activeRunGeneration || controller.signal.aborted) return null;
    if (!response.ok) throw await errorFromRunResponse(response);
    const data = await response.json();
    if (generation !== activeRunGeneration || controller.signal.aborted) return null;
    const normalized = normalizePortfolioBacktest(data);
    if (!normalized) {
      setError("Portfolio backtest returned no results");
      return null;
    }
    setResults(normalized.results, normalized.totals);
    return normalized;
  } catch (error) {
    if (generation !== activeRunGeneration || controller.signal.aborted || isAbortError(error)) {
      return null;
    }
    applyRunError(error);
    return null;
  } finally {
    if (activeRunController === controller) activeRunController = null;
    if (generation === activeRunGeneration && getBacktestState().isRunning) setRunning(false);
  }
}
