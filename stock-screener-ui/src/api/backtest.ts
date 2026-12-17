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

/** Shown when the backend omits totals — totals are canonical backend stats, never recomputed client-side.
 *  pf is 0.0 (canonical no-profits PF per stats.py), not null — null means infinite PF. */
const EMPTY_TOTALS: BacktestTotals = {
  trades: 0,
  gross_pnl: 0,
  total_costs: 0,
  net_pnl: 0,
  win_rate: 0,
  pf: 0,
  expectancy: null,
  max_drawdown: null,
  sharpe_ratio: null,
};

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

    const data: BacktestResponse & { chart_data?: any; candles?: any; saved_uuid?: string } =
      await response.json();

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
      // rides along so BacktestSummary (totals-only prop) can surface it.
      const totals: BacktestTotals = {
        ...(data.totals ?? { ...EMPTY_TOTALS }),
        skipped_stocks: skippedStocks,
      };
      setResults(data.results, totals);

      if (data.chart_data) {
        const batch: Record<string, SymbolChartData> = {};
        for (const symbol of Object.keys(data.chart_data)) {
          const symbolChartData = data.chart_data[symbol];

          if (
            symbolChartData.pivot_levels ||
            symbolChartData.orb_zones ||
            symbolChartData.week52_levels
          ) {
            batch[symbol] = symbolChartData;
          } else if (data.candles && symbolChartData.trades) {
            // Legacy: API returned raw trades, build chart data on frontend.
            // ORB zones come from the backend payload only — never recomputed here.
            batch[symbol] = buildChartData(
              symbol,
              data.candles[symbol],
              symbolChartData.trades,
              symbolChartData.orb_zones ?? undefined,
            );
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
  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/history`);
    const data = await response.json();
    return data.history || [];
  } catch (error) {
    console.error("Failed to fetch backtest history:", error);
    return [];
  }
}

export async function fetchBacktestDetails(uuid: string): Promise<BacktestHistoryDetails | null> {
  try {
    const response = await fetchWithAuth(`${API_BASE}/api/backtest/history/${uuid}`);
    if (!response.ok) return null;
    return await response.json();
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
