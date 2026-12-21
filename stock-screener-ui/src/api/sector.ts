import { fetchWithAuth } from "../state/auth";
import { jsonOrThrow } from "./utils/request";
import type {
  SectorClassify,
  SectorGroup,
  SectorGroupsPayload,
  SectorPeriod,
  SectorResponse,
} from "../types/sector";

import { API_ENDPOINTS } from "./config";

export async function fetchSectorPerformance(
  market: string = "india",
  signal?: AbortSignal,
  force = false,
): Promise<SectorResponse> {
  const params = new URLSearchParams({ market });
  if (force) params.set("force", "true");
  const response = await fetchWithAuth(`${API_ENDPOINTS.SECTOR}?${params.toString()}`, { signal });
  return jsonOrThrow<SectorResponse>(response, "Failed to fetch sector performance");
}

export interface FetchSectorGroupsParams {
  classify?: SectorClassify;
  period?: SectorPeriod;
  market?: string;
  limit?: number;
  signal?: AbortSignal;
}

export async function fetchSectorGroups({
  classify = "sector",
  period = "1D",
  market = "india",
  limit = 800,
  signal,
}: FetchSectorGroupsParams = {}): Promise<SectorGroupsPayload> {
  const params = new URLSearchParams({
    classify,
    period,
    market,
    limit: String(limit),
  });
  const response = await fetchWithAuth(`${API_ENDPOINTS.SECTOR}/groups?${params.toString()}`, {
    signal,
  });
  return jsonOrThrow<SectorGroupsPayload>(response, "Failed to fetch group performance");
}

/**
 * Multi-period groups payload: every requested period's groups from ONE
 * server-side frame fetch (see `GET /api/sector/groups?periods=...`).
 */
export interface SectorGroupsMultiPeriodPayload {
  classify: SectorClassify;
  market: string;
  periods: SectorPeriod[];
  last_updated: string;
  groups_by_period: Partial<Record<SectorPeriod, SectorGroup[]>>;
}

export interface FetchSectorGroupsMultiPeriodParams {
  periods: readonly SectorPeriod[];
  classify?: SectorClassify;
  market?: string;
  limit?: number;
  signal?: AbortSignal;
}

/**
 * Fetch several periods of group performance in one request.
 *
 * The server fetches the shared TradingView frame once and aggregates each
 * period from it, so this replaces N parallel single-period calls (each of
 * which could trigger its own scan on a cold cache).
 */
export async function fetchSectorGroupsMultiPeriod({
  periods,
  classify = "sector",
  market = "india",
  limit = 800,
  signal,
}: FetchSectorGroupsMultiPeriodParams): Promise<SectorGroupsMultiPeriodPayload> {
  const params = new URLSearchParams({
    classify,
    periods: periods.join(","),
    market,
    limit: String(limit),
  });
  const response = await fetchWithAuth(`${API_ENDPOINTS.SECTOR}/groups?${params.toString()}`, {
    signal,
  });
  return jsonOrThrow<SectorGroupsMultiPeriodPayload>(
    response,
    "Failed to fetch group performance",
  );
}

export interface ThemeMembership {
  slug: string;
  name: string;
  symbols: string[];
}

export interface ThemeMembershipPayload {
  themes: ThemeMembership[];
}

/**
 * Symbol -> theme display names, for the heatmap's Group by theme.
 *
 * One bulk request: theme membership is curated on the server (India is
 * DB-backed, the US taxonomy is file-backed), so the client never guesses it.
 * A symbol may belong to several themes and appears in each list; keys are
 * uppercased and trimmed so the market rows' symbols match regardless of
 * exchange prefix casing. ``market`` defaults to India; pass ``us`` for the
 * USA universe (the server also accepts ``america``).
 */
export async function fetchThemeMembership(
  signal?: AbortSignal,
  market: string = "india",
): Promise<Map<string, string[]>> {
  const params = new URLSearchParams({ market });
  const response = await fetchWithAuth(
    `${API_ENDPOINTS.SECTOR}/themes/members?${params.toString()}`,
    { signal },
  );
  const payload = await jsonOrThrow<ThemeMembershipPayload>(
    response,
    "Failed to fetch theme membership",
  );
  const bySymbol = new Map<string, string[]>();
  for (const theme of payload.themes ?? []) {
    for (const symbol of theme.symbols ?? []) {
      const key = String(symbol).trim().toUpperCase();
      if (!key) continue;
      const list = bySymbol.get(key);
      if (list) list.push(theme.name);
      else bySymbol.set(key, [theme.name]);
    }
  }
  return bySymbol;
}
