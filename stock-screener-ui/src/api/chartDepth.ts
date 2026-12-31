/**
 * Typed client for the chart order-book depth endpoint (`GET /api/chart/depth/{symbol}`).
 * Every read goes through `fetchWithAuth`; failures throw a typed `ApiError`
 * instead of returning an empty book, so "no depth" and "feed down" stay distinct.
 */

import { fetchWithAuth } from "../state/auth";
import { ApiError, apiErrorFromResponse } from "./apiError";
import { API_BASE } from "./config";

export interface DepthLevel { price: number; quantity: number; orders: number }
export interface ChartDepthResponse {
  symbol: string; instrument_key: string; source: string; as_of: string;
  latency_seconds: number | null; delayed: boolean;
  delay_label: "live" | "delayed" | "closed";
  market_state: "open" | "closed"; depth_levels: number;
  bids: DepthLevel[]; asks: DepthLevel[];
  ltp: number; prev_close: number;
  total_buy_quantity: number; total_sell_quantity: number;
  circuit_status: "none" | "lower" | "upper" | "unknown";
  cached: boolean; cache_age_seconds: number;
}

const FAILURE_LABEL = "Failed to load chart depth";

export function buildChartDepthUrl(symbol: string): string {
  return `/api/chart/depth/${encodeURIComponent((symbol ?? "").trim().toUpperCase())}`;
}

export async function fetchChartDepth(
  symbol: string,
  signal?: AbortSignal,
): Promise<ChartDepthResponse> {
  const clean = (symbol ?? "").trim();
  if (!clean) throw new ApiError("Chart depth requires a symbol", 400);
  const response = await fetchWithAuth(`${API_BASE}${buildChartDepthUrl(clean)}`, signal ? { signal } : {});
  if (!response.ok) {
    throw await apiErrorFromResponse(response, FAILURE_LABEL);
  }
  try {
    return (await response.json()) as ChartDepthResponse;
  } catch {
    throw new ApiError(`${FAILURE_LABEL} response was not valid JSON`, response.status);
  }
}
