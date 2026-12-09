import { fetchWithAuth } from "../state/auth";
import { jsonOrThrow } from "./utils/request";

import { API_ENDPOINTS } from "./config";

export interface CorrelationRequest {
  symbols: string[];
  timeframe: "daily" | "intraday";
  period: number;
  period_unit: "days" | "minutes";
}

export interface CorrelationDataPoint {
  timestamp: string;
  value: number | null;
}

export interface CorrelationMeta {
  start_date: string | null;
  end_date: string | null;
  data_points: number;
  /** Backend `CorrelationMeta.timeframe: str`; emits the validated request timeframe ("daily" | "intraday"). */
  timeframe: string;
}

export interface CorrelationResponse {
  matrix: (number | null)[][];
  /** Authoritative axis symbols for `matrix`/`normalized`; may omit requested symbols the backend dropped. */
  symbols: string[];
  dropped_symbols: string[];
  pair_counts: (number | null)[][];
  method: "log-returns";
  cached?: boolean;
  warning?: string | null;
  normalized: Record<string, CorrelationDataPoint[]>;
  meta: CorrelationMeta;
}

export async function fetchCorrelation(params: CorrelationRequest): Promise<CorrelationResponse> {
  const response = await fetchWithAuth(API_ENDPOINTS.CORRELATION, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return jsonOrThrow<CorrelationResponse>(response, "Failed to fetch correlation data");
}
