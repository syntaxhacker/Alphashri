/**
 * LevelBook API client.
 *
 * The chart only needs the small synced 52W high/low read; the full fused book
 * remains a separate `/api/levels/{symbol}` call.
 */

import { fetchWithAuth } from "../state/auth";
import type { Week52Range } from "../types/levels";
import { apiErrorFromResponse } from "./apiError";
import { API_BASE } from "./config";

export async function fetchWeek52Range(symbol: string): Promise<Week52Range | null> {
  const url = `${API_BASE}/api/levels/${encodeURIComponent(symbol)}/week52`;
  const response = await fetchWithAuth(url);
  if (response.status === 404) return null;
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "Failed to load 52W range");
  }
  return (await response.json()) as Week52Range;
}
