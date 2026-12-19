/**
 * Close attribution API client.
 * GET /api/reports/close-attribution?index=NIFTY|SENSEX&date=...&window=cas|15m
 */

import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "./config";

export type CloseAttributionIndex = "NIFTY" | "SENSEX";
export type CloseAttributionWindow = "cas" | "15m";

export interface CloseAttributionRow {
  symbol: string;
  ref_price: number;
  close_price: number;
  change_pct: number;
  weight_pct: number | null;
  contribution_points: number | null;
}

export interface CloseAttributionResponse {
  index: CloseAttributionIndex;
  date: string;
  window: CloseAttributionWindow;
  window_label: string;
  from_time: string;
  to_time: string;
  as_of: string;
  status: "available" | "pending" | "empty";
  message: string | null;
  stale: boolean;
  source: string;
  weights_source: string | null;
  weights_available: boolean;
  index_ref: number | null;
  index_close: number | null;
  index_points: number | null;
  index_change_pct: number | null;
  attributed_points: number | null;
  residual_points: number | null;
  weight_coverage_pct: number | null;
  coverage: { requested: number; with_data: number; missing: string[] };
  rows: CloseAttributionRow[];
}

export interface FetchCloseAttributionOptions {
  date?: string | null;
  window?: CloseAttributionWindow;
}

interface CloseAttributionErrorDetail {
  code?: string;
}

export async function fetchCloseAttribution(
  index: CloseAttributionIndex,
  options?: FetchCloseAttributionOptions,
  signal?: AbortSignal,
): Promise<CloseAttributionResponse> {
  const date = options?.date?.trim();
  const window = options?.window ?? "cas";
  const params = [`index=${index}`];
  if (date) params.push(`date=${encodeURIComponent(date)}`);
  params.push(`window=${window}`);
  const url = `${API_BASE}/api/reports/close-attribution?${params.join("&")}`;

  const response = await fetchWithAuth(url, { signal });

  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as
      | { detail?: CloseAttributionErrorDetail | string }
      | null;
    const detail = error?.detail;
    if (detail && typeof detail === "object" && detail.code === "close_attribution_unavailable") {
      throw new Error("CLOSE_ATTRIBUTION_UNAVAILABLE");
    }
    throw new Error(
      typeof detail === "string"
        ? detail
        : `Failed to fetch ${index} close attribution: ${response.status}`,
    );
  }

  return (await response.json()) as CloseAttributionResponse;
}
