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
  try {
    const baseUrl = `${API_URL}?provider=${provider}&mode=${mode}&screener=${screener}`;
    const url = filterString ? `${baseUrl}&${filterString}` : baseUrl;
    const res = await fetchWithAuth(url, {
      signal: abortController.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
    // Don't set error if request was aborted (user switched screeners)
    if (isAbortError(e)) {
      wasAborted = true;
      return;
    }
    state.setError(e instanceof Error ? e.message : "Failed to fetch");
  } finally {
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

export function setupAutoRefresh() {
  if (state.autoRefreshInterval) {
    clearInterval(state.autoRefreshInterval);
    state.setAutoRefreshInterval(null);
  }
  if (state.autoRefreshSeconds <= 0) {
    renderCallback();
    return;
  }
  // Intraday movers: refresh every 10s during market hours for live deltas
  const isIntradayMover = INTRADAY_PROFILES.has(state.activeScreener);
  const isOpen = isMarketOpenNow();
  const intervalMs = isIntradayMover && isOpen ? 10_000 : state.autoRefreshSeconds * 1000;
  const interval = setInterval(() => {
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
  }, intervalMs);
  state.setAutoRefreshInterval(interval);
  renderCallback();
}
