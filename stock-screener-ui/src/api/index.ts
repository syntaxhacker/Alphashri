import type { ScreenerData, ScreenerOption } from "../types";
import { API_URL, DEFAULT_SCREENER_OPTIONS, SCREENERS_URL } from "../config/constants";
import * as state from "../state";
import { getBacktestState } from "../state/backtest";
import { detectAddedSymbols } from "../utils/runtime_utils";
import { pushNotification, markNewSymbols } from "../utils/notifications";
import { checkPriceSurges } from "../utils/surgeNotifications";
import { abortPendingRequest, isAbortError } from "../hooks/useFetch";
import { fetchWithAuth } from "../state/auth";
import { isMarketOpenNow } from "../state/holidays";
import { getSseLeaderState, startSseLeaderElection, subscribeSseLeader } from "../state/sseLeader";
import { readSseStream } from "./sse";
import { ApiError, apiErrorFromResponse } from "./apiError";

// Render callback - set by notifications module
let renderCallback: () => void = () => {};

export function setRenderCallback(cb: () => void) {
  renderCallback = cb;
}

export function detectAutoRefreshChanges(prev: ScreenerData | null, next: ScreenerData | null) {
  const { addedPrimary, addedSecondary } = detectAddedSymbols(prev, next);

  const screenLabel =
    state.screenerOptions.find((s) => s.id === next?.screener)?.label || next?.screener || "";

  // Check for price surges on every auto-refresh regardless of new symbols
  if (next) {
    checkPriceSurges(next, next.screener, screenLabel);
  }

  if (addedPrimary.length === 0 && addedSecondary.length === 0) return;

  markNewSymbols([...addedPrimary, ...addedSecondary]);

  if (addedPrimary.length > 0) {
    pushNotification(
      `${screenLabel} auto-refresh`,
      `Primary +${addedPrimary.length}: ${addedPrimary.slice(0, 8).join(", ")}`,
      "primary",
    );
  }
  if (addedSecondary.length > 0) {
    pushNotification(
      `${screenLabel} auto-refresh`,
      `Secondary +${addedSecondary.length}: ${addedSecondary.slice(0, 8).join(", ")}`,
      "secondary",
    );
  }
}

export type FetchSource = "manual" | "auto";

/** A hung upstream must lose the race too: aborting alone never settles a
 *  fetch implementation that ignores the signal, which is how the screener
 *  loading state used to spin forever (sector page had the same fix). */
export const SCREENER_FETCH_TIMEOUT_MS = 15_000;

export async function fetchData(
  provider = "upstox",
  mode = "intraday",
  screener = state.activeScreener,
  source: FetchSource = "manual",
) {
  const abortController = abortPendingRequest();

  // Only clear data when user manually switches to a different screener
  // Don't clear on auto-refresh or filter changes
  const isManualScreenerSwitch = source === "manual" && screener !== state.data?.screener;

  state.setIsLoading(true);
  state.setError(null);

  if (isManualScreenerSwitch) {
    state.setData({ ...state.DEFAULT_SCREENER_DATA });
  }

  const filters = state.profileFilters;
  const filterParams = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      filterParams.append(key, String(value));
    }
  });
  const filterString = filterParams.toString();

  const prevData = state.data;
  renderCallback();

  let wasAborted = false;
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      abortController.abort();
      reject(new Error("Screener fetch timed out"));
    }, SCREENER_FETCH_TIMEOUT_MS);
  });
  try {
    const baseUrl = `${API_URL}?provider=${provider}&mode=${mode}&screener=${screener}`;
    const url = filterString ? `${baseUrl}&${filterString}` : baseUrl;
    const res = await Promise.race([
      fetchWithAuth(url, {
        signal: abortController.signal,
      }),
      timeout,
    ]);
    if (!res.ok) {
      // Keep the structured body: a 503 carries {code, message, hint} plus a
      // Retry-After the error panel needs for an honest Retry countdown.
      throw await apiErrorFromResponse(res, `HTTP ${res.status}`);
    }
    const data = await res.json();
    state.setData(data);
    const resolvedScreener = (data?.screener || screener).replace(/^builtin:/, "");
    state.setActiveScreener(resolvedScreener);

    if (data?.profile_meta) {
      state.setProfileMetaById({
        ...state.profileMetaById,
        [resolvedScreener]: data.profile_meta,
      });
    }

    const defaultSort = data?.profile_meta?.default_sort;
    if (defaultSort?.column) {
      state.setSortColumn(defaultSort.column);
      state.setSortDirection(defaultSort.direction || "desc");
    }

    if (source === "auto") detectAutoRefreshChanges(prevData, data);
  } catch (e) {
    // Don't set error if request was aborted (user switched screeners);
    // a timeout abort is this request's own failure and must surface.
    if (!timedOut && isAbortError(e)) {
      wasAborted = true;
      return;
    }
    state.setError(
      timedOut ? "Screener fetch timed out" : e instanceof Error ? e.message : "Failed to fetch",
      timedOut || !(e instanceof ApiError) ? null : e,
    );
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    // Only update loading state if this request wasn't aborted
    // (another request is now in charge of the loading state)
    if (!wasAborted) {
      state.setIsLoading(false);
      renderCallback();
    }
  }
}

// Force reset loading state (useful for debugging/recovery)
export function resetLoadingState() {
  state.setIsLoading(false);
  renderCallback();
}

export async function loadScreeners(resetActive: boolean = true): Promise<void> {
  try {
    const res = await fetchWithAuth(SCREENERS_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    const screeners = (payload.screeners || []).map((s: any) => ({
      ...s,
      id: s.id.replace(/^builtin:/, ""),
    }));
    const meta_by_id: Record<string, any> = {};
    for (const s of screeners) {
      meta_by_id[s.id] = { section_labels: s.section_labels, section_descriptions: s.section_descriptions, default_sort: s.default_sort, score_formula: s.score_formula };
    }
    state.setProfileMetaById(meta_by_id);
    state.setScreenerOptions(screeners);
    const defaultScreener = (payload.default || "trending").replace(/^builtin:/, "");
    const has52wHigh = screeners.some((s: ScreenerOption) => s.id === "52w_high");
    const initialScreener = has52wHigh ? "52w_high" : defaultScreener;

    if (resetActive) {
      state.setActiveScreener(initialScreener);
      state.setActiveProvider("upstox");
      state.setActiveMode("intraday");
      state.setSortColumn("score");
      state.setSortDirection("asc");
    }
  } catch {
    state.setProfileMetaById({});
    state.setScreenerOptions(DEFAULT_SCREENER_OPTIONS);
    state.setActiveScreener("52w_high");
  }
}

const INTRADAY_PROFILES = new Set(["intraday_5m", "intraday_10m", "intraday_15m"]);

export const SCREENER_FRESHNESS_DEBOUNCE_MS = 500;

let screenerStreamController: AbortController | null = null;
let screenerStreamGeneration = 0;
let screenerStreamRunId = 0;
let screenerStreamActive = false;
let screenerStreamConnected = false;
let screenerStreamGatedOff = false;
let freshnessRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let autoRefreshVisibilityHandler: (() => void) | null = null;
let screenerLeaderStop: (() => void) | null = null;
let screenerLeaderUnsubscribe: (() => void) | null = null;

function detachAutoRefreshVisibilityHandler(): void {
  if (!autoRefreshVisibilityHandler) return;
  document.removeEventListener("visibilitychange", autoRefreshVisibilityHandler);
  autoRefreshVisibilityHandler = null;
}

function normalizeFreshnessScreener(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase().replace(/^builtin:/, "");
  return text || null;
}

function stopScreenerStream(): number {
  detachAutoRefreshVisibilityHandler();
  screenerStreamGeneration += 1;
  screenerStreamRunId += 1;
  screenerStreamActive = false;
  screenerStreamController?.abort();
  screenerStreamController = null;
  screenerStreamConnected = false;
  if (freshnessRefreshTimer !== null) {
    clearTimeout(freshnessRefreshTimer);
    freshnessRefreshTimer = null;
  }
  screenerLeaderUnsubscribe?.();
  screenerLeaderUnsubscribe = null;
  screenerLeaderStop?.();
  screenerLeaderStop = null;
  screenerStreamGatedOff = false;
  return screenerStreamGeneration;
}

function abortScreenerFreshnessStream(): void {
  screenerStreamRunId += 1;
  screenerStreamActive = false;
  screenerStreamController?.abort();
  screenerStreamController = null;
  screenerStreamConnected = false;
  if (freshnessRefreshTimer !== null) {
    clearTimeout(freshnessRefreshTimer);
    freshnessRefreshTimer = null;
  }
}

function isScreenerStreamLeader(): boolean {
  if (
    typeof document !== "undefined" &&
    (document.hidden === true || document.visibilityState === "hidden")
  ) {
    return false;
  }
  const leader = getSseLeaderState();
  return leader.isLeader && leader.visible;
}

function autoRefreshNow(): void {
  if (getBacktestState().currentView === "backtest") return;
  const params = new URLSearchParams(window.location.search);
  // Tabs live in the path (`/screener/config`); the query form is the legacy one.
  const pathTab = /^\/screener\/([^/]+)\/?$/.exec(window.location.pathname)?.[1] ?? null;
  const activeTab = params.get("tab") ?? pathTab;
  if (activeTab === "config" || activeTab === "correlation") return;
  if (!isMarketOpenNow()) return;
  if (state.data && !state.isLoading) {
    fetchData(
      state.data?.provider ?? "upstox",
      state.data?.mode ?? "intraday",
      state.activeScreener,
      "auto",
    );
  }
}

function scheduleFreshnessRefresh(): void {
  if (freshnessRefreshTimer !== null) clearTimeout(freshnessRefreshTimer);
  freshnessRefreshTimer = setTimeout(() => {
    freshnessRefreshTimer = null;
    autoRefreshNow();
  }, SCREENER_FRESHNESS_DEBOUNCE_MS);
}

function parseJsonFrame(data: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(data) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function connectedLastUpdated(data: string, wanted: string): string | null {
  const payload = parseJsonFrame(data);
  const value = payload?.last_updated;
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object") {
    const mapped = (value as Record<string, unknown>)[wanted];
    return typeof mapped === "string" && mapped ? mapped : null;
  }
  return null;
}

async function runScreenerFreshnessStream(
  generation: number,
  activeScreener: string,
  runId: number,
): Promise<void> {
  const wanted = normalizeFreshnessScreener(activeScreener);
  let lastSeen: string | null = null;
  const stillCurrent = () =>
    generation === screenerStreamGeneration &&
    runId === screenerStreamRunId &&
    isScreenerStreamLeader();
  try {
    while (stillCurrent()) {
      const connection = new AbortController();
      screenerStreamController = connection;
      let resync = false;
      try {
        const url = `${SCREENERS_URL}/stream?screener=${encodeURIComponent(activeScreener)}`;
        const response = await fetchWithAuth(url, {
          headers: { Accept: "text/event-stream" },
          signal: connection.signal,
        });
        if (!stillCurrent() || connection.signal.aborted) return;
        if (response.status === 404) {
          // Gate off / old server: poll-only for this setup's lifetime.
          screenerStreamConnected = false;
          screenerStreamGatedOff = true;
          return;
        }
        if (!response.ok || !response.body) {
          throw new Error(`screener SSE failed: HTTP ${response.status}`);
        }
        await readSseStream(
          response,
          (frame) => {
            if (!stillCurrent()) return;
            if (frame.event === "connected") {
              screenerStreamConnected = true;
              lastSeen = wanted ? connectedLastUpdated(frame.data, wanted) : null;
            } else if (frame.event === "snapshot-freshness") {
              const payload = parseJsonFrame(frame.data);
              if (!payload) return;
              const frameScreener = normalizeFreshnessScreener(payload.screener);
              if (frameScreener && wanted && frameScreener !== wanted) return;
              const lastUpdated = payload.last_updated;
              if (typeof lastUpdated !== "string" || !lastUpdated) return;
              if (lastUpdated === lastSeen) return;
              lastSeen = lastUpdated;
              screenerStreamConnected = true;
              scheduleFreshnessRefresh();
            } else if (frame.event === "resync") {
              resync = true;
              connection.abort();
            }
          },
          { signal: connection.signal },
        );
      } catch {
        if (!stillCurrent() || connection.signal.aborted) return;
        screenerStreamConnected = false;
        return;
      }
      if (!stillCurrent()) return;
      if (resync) {
        screenerStreamConnected = false;
        if (freshnessRefreshTimer !== null) {
          clearTimeout(freshnessRefreshTimer);
          freshnessRefreshTimer = null;
        }
        autoRefreshNow();
        continue;
      }
      screenerStreamConnected = false;
      return;
    }
  } finally {
    if (runId === screenerStreamRunId) {
      screenerStreamActive = false;
      screenerStreamController = null;
    }
  }
}

function startScreenerFreshnessStream(generation: number, activeScreener: string): void {
  if (generation !== screenerStreamGeneration) return;
  if (screenerStreamActive || screenerStreamGatedOff) return;
  if (!isScreenerStreamLeader()) return;
  screenerStreamActive = true;
  const runId = ++screenerStreamRunId;
  void runScreenerFreshnessStream(generation, activeScreener, runId);
}

function reconcileScreenerFreshnessStream(generation: number): void {
  if (generation !== screenerStreamGeneration) return;
  if (isScreenerStreamLeader()) {
    startScreenerFreshnessStream(generation, state.activeScreener);
  } else {
    abortScreenerFreshnessStream();
  }
}

export function setupAutoRefresh() {
  if (state.autoRefreshInterval) {
    clearInterval(state.autoRefreshInterval);
    state.setAutoRefreshInterval(null);
  }
  const generation = stopScreenerStream();
  if (state.autoRefreshSeconds <= 0) {
    renderCallback();
    return;
  }
  // Intraday movers: refresh every 10s during market hours for live deltas
  const isIntradayMover = INTRADAY_PROFILES.has(state.activeScreener);
  const isOpen = isMarketOpenNow();
  const intervalMs = isIntradayMover && isOpen ? 10_000 : state.autoRefreshSeconds * 1000;
  const interval = setInterval(() => {
    // Poll runs only while the freshness stream is not connected.
    if (document.visibilityState === "hidden") return;
    if (screenerStreamConnected) return;
    autoRefreshNow();
  }, intervalMs);
  state.setAutoRefreshInterval(interval);
  screenerLeaderStop = startSseLeaderElection();
  screenerLeaderUnsubscribe = subscribeSseLeader(() => {
    reconcileScreenerFreshnessStream(generation);
  });
  autoRefreshVisibilityHandler = () => {
    if (document.visibilityState === "hidden") return;
    if (screenerStreamConnected) return;
    autoRefreshNow();
  };
  document.addEventListener("visibilitychange", autoRefreshVisibilityHandler);
  reconcileScreenerFreshnessStream(generation);
  renderCallback();
}
