import type {
  Strategy,
  StrategyVariation,
  BacktestResponse,
  SymbolChartData,
  BacktestProgress,
  BacktestHistoryItem,
  BacktestHistoryDetails,
  BacktestTotals,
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

export async function runBacktest(saveToHistory = false): Promise<BacktestResponse | null> {
  const state = getBacktestState();

  setError(null);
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
        msg = errBody.detail || errBody.error || msg;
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
      const totals = data.totals ?? { ...EMPTY_TOTALS };
      setResults(data.results, totals);

      if (data.chart_data) {
        for (const symbol of Object.keys(data.chart_data)) {
          const symbolChartData = data.chart_data[symbol];

          if (
            symbolChartData.pivot_levels ||
            symbolChartData.orb_zones ||
            symbolChartData.week52_levels
          ) {
            setChartData(symbol, symbolChartData);
          } else if (data.candles && symbolChartData.trades) {
            // Legacy: API returned raw trades, build chart data on frontend.
            // ORB zones come from the backend payload only — never recomputed here.
            const chartData = buildChartData(
              symbol,
              data.candles[symbol],
              symbolChartData.trades,
              symbolChartData.orb_zones ?? undefined,
            );
            setChartData(symbol, chartData);
          }
        }
      }

      return data;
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
