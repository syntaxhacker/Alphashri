import { fetchWithAuth } from "../state/auth";
import { jsonOrThrow } from "./utils/request";
import { API_BASE } from "./config";

export type ConnectionKind = "index" | "sector" | "theme";

export type ConnectionsUniverse = "all_equity" | "us";

export interface ConnectionMember {
  symbol: string;
  mcap_cr: number | null;
  /** USD billions (US rows); optional so old cached payloads without caps still parse. */
  mcap_usd_b?: number | null;
  sector: string | null;
}

export interface ConnectionNode {
  id: string;
  label: string;
  kind: ConnectionKind;
  members_count: number;
  in_snapshot_count: number;
  mcap_cr: number | null;
  empty: boolean;
  members: ConnectionMember[];
}

export interface ConnectionEdge {
  source: string;
  target: string;
  pair: string;
  shared_symbols: number;
  shared_mcap_cr: number | null;
  /** Sum of shared members' USD billions; null when no shared member has caps. */
  shared_usd_b?: number | null;
  top_symbols: string[];
}

export interface ConnectionsMeta {
  generated_at?: string | null;
  snapshot_as_of?: string | null;
  min_shared?: number;
  [key: string]: unknown;
}

export interface MarketConnectionsResponse {
  meta: ConnectionsMeta;
  nodes: ConnectionNode[];
  edges: ConnectionEdge[];
}

export interface FetchMarketConnectionsParams {
  minShared?: number;
  universe?: ConnectionsUniverse;
  signal?: AbortSignal;
}

export async function fetchMarketConnections(
  params: FetchMarketConnectionsParams = {},
): Promise<MarketConnectionsResponse> {
  const search = new URLSearchParams({ min_shared: String(params.minShared ?? 1) });
  if (params.universe) search.set("universe", params.universe);
  const response = await fetchWithAuth(`${API_BASE}/api/market/connections?${search.toString()}`, {
    signal: params.signal,
  });
  return jsonOrThrow<MarketConnectionsResponse>(response, "Failed to fetch market connections");
}
