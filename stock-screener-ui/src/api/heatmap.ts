import { API_BASE } from "./config";
import { apiErrorFromResponse } from "./apiError";
import { fetchWithAuth } from "../state/auth";

export interface HeatmapStock {
  symbol: string;
  name: string;
  sector: string;
  market_cap: number | null;
  pe_ratio: number | null;
  pb_ratio: number | null;
  dividend_yield: number | null;
  perf_1y: number | null;
  roe: number | null;
  high_52w: number | null;
  low_52w: number | null;
  price: number | null;
  change_pct: number | null;
}

export interface HeatmapResponse {
  stocks: HeatmapStock[];
  count: number;
  cached: boolean;
}

export interface SectorInfo {
  name: string;
  count: number;
  avg_pe: number;
}

export interface SectorsResponse {
  sectors: SectorInfo[];
}

const HEATMAP_API_BASE = `${API_BASE}/api/heatmap`;

/** A JSON number, or null for missing/non-finite/string-garbage values. */
function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Coerce one wire row into `HeatmapStock`. The backend can emit null for any
 * metric (a NaN-padded TradingView cell), and a stale cache or proxy can emit
 * NaN/Infinity or a string, so never trust the payload with a bare cast.
 */
function normalizeHeatmapStock(raw: unknown): HeatmapStock {
  const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    symbol: text(row.symbol),
    name: text(row.name),
    sector: text(row.sector),
    market_cap: finiteNumber(row.market_cap),
    pe_ratio: finiteNumber(row.pe_ratio),
    pb_ratio: finiteNumber(row.pb_ratio),
    dividend_yield: finiteNumber(row.dividend_yield),
    perf_1y: finiteNumber(row.perf_1y),
    roe: finiteNumber(row.roe),
    high_52w: finiteNumber(row.high_52w),
    low_52w: finiteNumber(row.low_52w),
    price: finiteNumber(row.price),
    change_pct: finiteNumber(row.change_pct),
  };
}

export async function fetchHeatmapData(
  minPe?: number,
  maxPe?: number,
  sector?: string,
  limit: number = 500,
  signal?: AbortSignal,
): Promise<HeatmapResponse> {
  const params = new URLSearchParams();
  if (minPe !== undefined) params.set("min_pe", minPe.toString());
  if (maxPe !== undefined) params.set("max_pe", maxPe.toString());
  if (sector) params.set("sector", sector);
  params.set("limit", limit.toString());

  const url = `${HEATMAP_API_BASE}/pe?${params}`;
  // public endpoint (no bearerAuth in openapi.yaml) — raw fetch intentional
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "Failed to fetch heatmap data");
  }
  const payload = (await response.json()) as Partial<HeatmapResponse> & {
    stocks?: unknown[];
  };
  return {
    stocks: Array.isArray(payload.stocks) ? payload.stocks.map(normalizeHeatmapStock) : [],
    count: finiteNumber(payload.count) ?? 0,
    cached: Boolean(payload.cached),
  };
}

export async function fetchHeatmapSectors(signal?: AbortSignal): Promise<SectorsResponse> {
  // public endpoint (no bearerAuth in openapi.yaml) — raw fetch intentional
  const response = await fetch(`${HEATMAP_API_BASE}/sectors`, { signal });
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "Failed to fetch sectors");
  }
  return response.json();
}

export async function refreshHeatmapCache(signal?: AbortSignal): Promise<{ status: string; count: number }> {
  // POST /api/heatmap/refresh requires a logged-in user (get_current_user) —
  // send the bearer token via fetchWithAuth instead of a raw fetch.
  const response = await fetchWithAuth(`${HEATMAP_API_BASE}/refresh`, {
    method: "POST",
    signal,
  });
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "Failed to refresh cache");
  }
  return response.json();
}