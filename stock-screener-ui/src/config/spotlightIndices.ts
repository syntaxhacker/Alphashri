import type { SpotlightIndexDef } from "@/components/search/spotlightTypes";
import { fetchIndexMembers } from "@/api/chartPatterns";
import { fetchMarketConnections } from "@/api/marketConnections";
import { INDIAN_MARKET_TREE } from "./indianMarketTree";

/**
 * Spotlight index registry (data + pure helpers + member loader).
 *
 * Audit (2026-12-11):
 * - India ids are the `isIndianIndex` set in `tvSymbols.ts` (52 ids;
 *   `INDEX_TV_SYMBOLS` maps id -> TradingView symbol only, so there is no
 *   frontend human-label map and `title` falls back to the canonical id,
 *   matching `indianMarketTree` leaf labels). The ids are consumed from
 *   `INDIAN_MARKET_TREE`'s indices group — the existing frontend copy of
 *   that set, in big-first/alphabetical order — never restated here.
 * - USA defs wrap `api/us_index_members.py` `US_INDICES` (ids SP500 /
 *   NASDAQ100 / DOW30, labels from that file) over
 *   `api/data/us_index_members.json` (fetched_at 2026-12-11; member lists
 *   of 503 / 101 / 30 — used as `memberCount`, the only cheap audited
 *   counts). Spotlight ids are the stable lowercase slugs of those keys.
 * - India members: clean existing endpoint
 *   `GET /api/chart-patterns/index/{id}/members`
 *   (`api/chart_patterns.py:2860`, client `fetchIndexMembers` in
 *   `src/api/chartPatterns.ts:356`, shape `{index,label,count,symbols}`).
 * - USA members: no direct members endpoint exists (`/api/chart-patterns/
 *   index/SP500/members` 404s). The only frontend-accessible source is
 *   `GET /api/market/connections?universe=us`
 *   (`api/market_connections.py:678`, client `fetchMarketConnections`),
 *   whose index-node `members` are intersected with the current snapshot
 *   (probed 2026-12-11: SP500 500 of 503, NASDAQ100 98 of 101, DOW30 30 of
 *   30) while `members_count` carries the full count. The loader therefore
 *   returns the snapshot-present members; tickers absent from the snapshot
 *   are not recoverable from any existing endpoint.
 */

const INDIA_INDEX_DEFS: SpotlightIndexDef[] = (
  INDIAN_MARKET_TREE.find((node) => node.id === "indices")?.children ?? []
)
  .filter((node) => node.kind === "index")
  .map((node) => ({
    id: node.id,
    title: node.label,
    universe: "india" as const,
    memberCount: null,
  }));

/** Backend node id (market-connections / us_index_members keys) per slug. */
const US_NODE_ID_BY_SLUG: Readonly<Record<string, string>> = {
  sp500: "SP500",
  nasdaq100: "NASDAQ100",
  dow30: "DOW30",
};

const USA_INDEX_DEFS: SpotlightIndexDef[] = [
  { id: "sp500", title: "S&P 500", universe: "usa", memberCount: 503 },
  { id: "nasdaq100", title: "Nasdaq-100", universe: "usa", memberCount: 101 },
  {
    id: "dow30",
    title: "Dow Jones Industrial Average",
    universe: "usa",
    memberCount: 30,
  },
];

export const SPOTLIGHT_INDICES: SpotlightIndexDef[] = [
  ...INDIA_INDEX_DEFS,
  ...USA_INDEX_DEFS,
];

function normalizeIndexId(id: unknown): string {
  let text = typeof id === "string" ? id.trim() : "";
  // Spotlight items carry `index:<defId>` ids; accept that form verbatim too.
  if (text.toLowerCase().startsWith("index:")) text = text.slice("index:".length).trim();
  return text.toLowerCase();
}

const INDEX_BY_NORMALIZED_ID: ReadonlyMap<string, SpotlightIndexDef> = new Map(
  SPOTLIGHT_INDICES.map((def) => [normalizeIndexId(def.id), def]),
);

/** Lookup by def id (any case, optional `index:` prefix); undefined on a miss. */
export function spotlightIndexById(id: unknown): SpotlightIndexDef | undefined {
  const key = normalizeIndexId(id);
  return key ? INDEX_BY_NORMALIZED_ID.get(key) : undefined;
}

export type SpotlightIndexMembersFetcher = (
  def: SpotlightIndexDef,
) => Promise<readonly string[]>;

async function fetchMembersDefault(def: SpotlightIndexDef): Promise<readonly string[]> {
  if (def.universe === "usa") {
    const nodeId = US_NODE_ID_BY_SLUG[normalizeIndexId(def.id)];
    const payload = await fetchMarketConnections({ universe: "us" });
    const node = payload.nodes.find(
      (candidate) => candidate.kind === "index" && candidate.id === nodeId,
    );
    return node ? node.members.map((member) => member.symbol) : [];
  }
  const response = await fetchIndexMembers(def.id);
  return response.symbols;
}

function normalizeMembers(symbols: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const symbol of symbols ?? []) {
    const text = typeof symbol === "string" ? symbol.trim().toUpperCase() : "";
    if (!text || seen.has(text)) continue;
    seen.add(text);
    normalized.push(text);
  }
  return normalized;
}

const membersCache = new Map<string, Promise<string[]>>();

/** Drop every memoised members payload (operator reset / tests). */
export function clearSpotlightIndexMembersCache(): void {
  membersCache.clear();
}

/**
 * Member symbols for a spotlight index, memoised per def id.
 *
 * Unknown ids resolve to `[]` without fetching. A failed fetch also
 * resolves to `[]` and is not memoised, so the next call retries (a
 * failure must never look like an empty index, nor poison the cache).
 * Returned arrays are copies; mutating one cannot corrupt the cache.
 */
export async function loadSpotlightIndexMembers(
  id: unknown,
  fetcher?: SpotlightIndexMembersFetcher,
): Promise<string[]> {
  const def = spotlightIndexById(id);
  if (!def) return [];

  const cached = membersCache.get(def.id);
  if (cached) return [...(await cached)];

  const pending = (async () => {
    try {
      const symbols = fetcher ? await fetcher(def) : await fetchMembersDefault(def);
      return normalizeMembers(symbols);
    } catch {
      membersCache.delete(def.id);
      return [];
    }
  })();
  membersCache.set(def.id, pending);
  return [...(await pending)];
}
