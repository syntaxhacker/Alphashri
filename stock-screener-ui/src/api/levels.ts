/**
 * LevelBook API client.
 *
 * The fused book is the chart's single source for reference levels. The
 * pattern matrix is skipped for this read because the chart gets patterns from
 * its own endpoint.
 */

import { fetchWithAuth } from "../state/auth";
import type { LevelBookPayload } from "../types/levels";
import { apiErrorFromResponse } from "./apiError";
import { API_BASE } from "./config";

export async function fetchLevelBook(
  symbol: string,
  timeframe = "1D",
  options?: RequestInit,
): Promise<LevelBookPayload | null> {
  const params = new URLSearchParams({
    timeframe,
    source: "auto",
    include_patterns: "false",
  });
  const url = `${API_BASE}/api/levels/${encodeURIComponent(symbol)}?${params}`;
  const response = await fetchWithAuth(url, options);
  if (response.status === 404) return null;
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "Failed to load the LevelBook");
  }
  return (await response.json()) as LevelBookPayload;
}
