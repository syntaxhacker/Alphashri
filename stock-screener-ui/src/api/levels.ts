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

/** One symbol's populated 52-week range plus its touch history. */
export interface Week52BulkRow {
  high: number;
  low: number;
  close: number;
  days_ago?: number | null;
  low_days_ago?: number | null;
  high_touches?: number | null;
  low_touches?: number | null;
  high_last_touch?: string | null;
  low_last_touch?: string | null;
  updated_at?: string | null;
  /** Per-row session date (`YYYY-MM-DD`) this row was synced on; null when absent/invalid. Rows may differ when sessions were mixed. */
  as_of?: string | null;
  /** Percent below the 52w high: `(high-close)/high*100`. Positive below the high, negative above it; null for a degenerate/non-finite range. */
  distance_to_high_pct?: number | null;
  /** Percent above the 52w low: `(close-low)/low*100`. Positive above the low, negative below it; null for a degenerate/non-finite range. */
  distance_from_low_pct?: number | null;
  /** Close position in the range, percent: `(close-low)/(high-low)*100`, unclamped (below 0 under the low, above 100 over the high); null for a degenerate/non-finite range. */
  pos_pct?: number | null;
}

/** Bulk 52-week LevelBook snapshot keyed by bare NSE symbol. */
export interface Week52BulkResponse {
  /** Conservative global stamp: the oldest row session (equals `as_of_min` when present). */
  as_of: string | null;
  /** Oldest row session. Optional so legacy/mocked payloads without it stay valid. */
  as_of_min?: string | null;
  /** Newest row session; differs from `as_of` only when rows carry mixed sessions. */
  as_of_max?: string | null;
  /** True when rows carry more than one session date. */
  as_of_mixed?: boolean;
  source_hash: string | null;
  rows: Record<string, Week52BulkRow>;
}

/**
 * Every populated 52-week LevelBook row. The Market Vis merges this by symbol
 * onto the screener snapshot; a rejection is non-fatal there because MarketRow
 * still carries high52w/low52w/close.
 */
export async function fetchWeek52Bulk(options?: RequestInit): Promise<Week52BulkResponse> {
  const response = await fetchWithAuth(`${API_BASE}/api/levels/bulk/week52`, options);
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "Failed to load 52-week range data");
  }
  return (await response.json()) as Week52BulkResponse;
}

export type LevelBookSource = "auto" | "live" | "snapshot";

/**
 * Short-lived negative cache for a 404 (no book for this symbol/timeframe).
 * Long-tail symbols quoted by the snapshot screener have no LevelBook, and
 * every chart mount re-fired the same 404; absence is stable short-term,
 * while an explicit `source=live` recompute always bypasses the cache.
 */
const LEVEL_BOOK_MISS_TTL_MS = 60_000;
const LEVEL_BOOK_MISS_MAX = 512;
const levelBookMisses = new Map<string, number>();

/** Test seam, following the `__clearImpliedMoveCache` precedent. */
export const __clearLevelBookMissCache = () => levelBookMisses.clear();

function levelBookMissFresh(key: string, now: number): boolean {
  const expires = levelBookMisses.get(key);
  if (expires === undefined) return false;
  if (now < expires) return true;
  levelBookMisses.delete(key);
  return false;
}

function rememberLevelBookMiss(key: string, now: number): void {
  while (levelBookMisses.size >= LEVEL_BOOK_MISS_MAX) {
    levelBookMisses.delete(levelBookMisses.keys().next().value as string);
  }
  levelBookMisses.set(key, now + LEVEL_BOOK_MISS_TTL_MS);
}

export interface FetchLevelBookOptions extends RequestInit {
  /**
   * `auto` reads the precomputed book (falling back live); `live` forces a
   * candle fetch and detector run; `snapshot` returns 404 without one.
   */
  source?: LevelBookSource;
}

export async function fetchLevelBook(
  symbol: string,
  timeframe = "1D",
  options?: FetchLevelBookOptions,
): Promise<LevelBookPayload | null> {
  const { source = "auto", ...init } = options ?? {};
  const missKey = `${symbol.trim().toUpperCase()}|${timeframe}`;
  if (source !== "live" && levelBookMissFresh(missKey, Date.now())) return null;
  const params = new URLSearchParams({
    timeframe,
    source,
    include_patterns: "false",
  });
  const url = `${API_BASE}/api/levels/${encodeURIComponent(symbol)}?${params}`;
  const response = await fetchWithAuth(url, init);
  if (response.status === 404) {
    if (source !== "live") rememberLevelBookMiss(missKey, Date.now());
    return null;
  }
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "Failed to load the LevelBook");
  }
  levelBookMisses.delete(missKey);
  return (await response.json()) as LevelBookPayload;
}
