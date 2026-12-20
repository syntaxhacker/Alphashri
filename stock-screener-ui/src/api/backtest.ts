import type {
  Strategy,
  StrategyVariation,
  BacktestResponse,
  SymbolChartData,
  BacktestProgress,
  BacktestHistoryItem,
  BacktestHistoryDetails,
  BacktestTotals,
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
import { showError } from "@/ui";
import { API_BASE } from "@/api/config";

function showBacktestError(message: string) {
  showError("Backtest Error", message);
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

/**
 * FastAPI 422 bodies carry `detail` as an array of {loc, msg, ...} objects;
 * stringifying that directly yields "[object Object]". Render each item as
 * "<last loc segment>: <msg>" (mirrors walkforward.ts) and never fall
 * through to object stringification. Prod 500/503 bodies instead nest the
 * message as `detail: {code, detail}` — recurse into the inner `detail`
 * (depth-guarded) so the actionable text renders instead of the generic
 * status fallback.
 */
function formatErrorDetail(detail: unknown, depth = 0): string | null {
  if (typeof detail === "string") return detail || null;
  if (typeof detail === "number") return String(detail);
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item || null;
        if (typeof item === "number") return String(item);
        if (item && typeof item === "object") {
          const rec = item as { loc?: unknown; msg?: unknown; message?: unknown };
          const loc = Array.isArray(rec.loc) ? rec.loc : [];
          const field = loc.length ? String(loc[loc.length - 1]) : "";
          const text =
            typeof rec.msg === "string" ? rec.msg : typeof rec.message === "string" ? rec.message : "";
          if (field && text) return `${field}: ${text}`;
          return text || field || null;
        }
        return null;
      })
      .filter((part): part is string => Boolean(part));
    return parts.length ? parts.join("; ") : null;
  }
  if (detail && typeof detail === "object") {
    const rec = detail as { msg?: unknown; message?: unknown; detail?: unknown };
    if (typeof rec.msg === "string" && rec.msg) return rec.msg;
    if (typeof rec.message === "string" && rec.message) return rec.message;
    if (depth < 2) return formatErrorDetail(rec.detail, depth + 1);
    return null;
  }
  return null;
}

/** A source is present only when it has entries: an empty array is "none", not "some". */
function hasEntries(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/**
 * `/run` sends built SymbolChartData for symbols with chart levels; legacy and
 * history payloads instead carry raw producer entries ({trades, visuals}).
 * Non-empty levels are the discriminator: an empty level array is truthy but
 * carries nothing, so it must fall through to the trade-building branches
 * instead of being seeded as an already-built chart.
 */
function isBuiltChartData(
  entry: SymbolChartData | RawChartPayload | undefined,
): entry is SymbolChartData {
  if (!entry) return false;
  const candidate = entry as Partial<SymbolChartData>;
  return (
    hasEntries(candidate.pivot_levels) ||
    hasEntries(candidate.orb_zones) ||
    hasEntries(candidate.week52_levels)
  );
}

export async function runBacktest(saveToHistory = false): Promise<BacktestResponse | null> {
  const state = getBacktestState();

  setError(null);
  // A failed/no-results run must not leave the previous run's provenance readable.
  lastRunCapture = null;
  setRunning(true);
  setProgress({ current: 0, total: state.selectedSymbols.length, message: "Starting..." });

  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/run?include_chart_data=true`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        strategy: state.selectedStrategy,
        variation_id: state.selectedVariation,
        symbols: state.selectedSymbols,
        params: state.params,
        days: state.days,
        include_costs: state.includeCosts,
        save_to_history: saveToHistory,
      }),
    });

    if (!response.ok) {
      let msg = `Request failed (${response.status})`;
      try {
        const errBody = await response.json();
        msg = formatErrorDetail(errBody?.detail) ?? formatErrorDetail(errBody?.error) ?? msg;
      } catch {}
      setError(msg);
      showBacktestError(msg);
      return null;
    }

    const data: BacktestResponse = await response.json();

    if (data.error) {
      setError(data.error);
      showBacktestError(data.error);
      return null;
    }

    if (data.results) {
      // Preserve what the old normaliser dropped: skipped symbols, the pooled
      // raw trades (captured before selective chart-store seeding below, so
      // level-less symbols are included), and config/run_time passthrough.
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
      // Totals values stay backend-canonical (never recomputed); skipped_stocks
      // rides along so BacktestSummary (totals-only prop) can surface it. The
      // spread is identical for a missing and a partial totals object, so a
      // field is unknown either way instead of zero-filled only when null.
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
            // Legacy: API returned raw trades, build chart data on frontend.
            // ORB zones come from the backend payload only — never recomputed here.
            batch[symbol] = buildChartData(
              symbol,
              rawCandles,
              rawTrades as Parameters<typeof buildChartData>[2],
              undefined,
            );
          } else if (rawTrades.length > 0) {
            // Trade-only symbol (no levels, no candle payload): seed the raw
            // entry rather than dropping it; setChartDataBatch converts raw
            // payloads when they enter the store.
            batch[symbol] = chartEntry as unknown as SymbolChartData;
          }
        }
        if (Object.keys(batch).length > 0) setChartDataBatch(batch);
      }

      const normalized: BacktestResponse = {
        ...data,
        totals,
        skipped_stocks: skippedStocks,
        pooled_trades: pooledTrades,
      };
      return normalized;
    }

    // 200 with no results and no error (e.g. unsupported strategy) — surface it
    // instead of leaving the UI stuck in the running state.
    const msg = data.error || "Backtest returned no results";
    setError(msg);
    showBacktestError(msg);
    return null;
  } catch (error) {
    console.error("Failed to run backtest:", error);
    setError(error instanceof Error ? error.message : "Unknown error");
    return null;
  } finally {
    // setResults() clears running on success; guarantee we never stay stuck.
    if (getBacktestState().isRunning) setRunning(false);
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
    return await response.json();
  } catch (error) {
    console.error("Failed to fetch progress:", error);
    return null;
  }
}

export async function fetchResults(): Promise<BacktestResponse | null> {
  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/results`);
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
