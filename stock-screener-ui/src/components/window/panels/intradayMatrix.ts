import type {
  PatternMatrixCell,
  PatternMatrixHitDTO,
  PatternMatrixResponse,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import type { MarketRow } from "@/types/marketScreener";
import type { PatternMatrixSectionState } from "@/pages/patterns/patternMatrix";

/**
 * Shared intraday matrix contract for the Home intraday desk (Setup Board,
 * Sector Tailwind, Patterns). Pure data assembly only — fetching lives in
 * `useIntradayMatrix`, which wraps the Patterns-page per-TF matrix cache.
 */

export const INTRADAY_TFS = ["5m", "15m"] as const;
export type IntradayTf = (typeof INTRADAY_TFS)[number];

/** The desk is pinned to this pattern universe (spec §5); there is no `us` id yet. */
export const INTRADAY_UNIVERSE = "nifty500";

/** One copy source for every intraday panel's no-scan-yet state (spec §10). */
export const INTRADAY_NO_HITS_COPY =
  "No 5m/15m pattern hits stored for NIFTY 500 yet.";

/** USA-desk state: no pattern universe exists for the US market yet (spec §5, §8.4). */
export const INTRADAY_UNAVAILABLE_COPY =
  "Intraday desk is available for India (NIFTY 500) only.";

export type IntradayTfStatus = "idle" | "loading" | "ready" | "error";

export interface IntradayMatrixSection {
  timeframe: IntradayTf;
  status: IntradayTfStatus;
  /** True while this TF's section is (re)fetching; stale rows may still be present. */
  loading: boolean;
  data: PatternMatrixResponse | null;
  error: string | null;
  rows: PatternMatrixRow[];
  /** Backend `truncated` flag (top-1000 hit cap), when the payload carries it. */
  truncated: boolean;
  dataThrough: string | null;
}

export interface IntradaySymbolTf {
  /** A cell with `count > 0`, or a matching slim hit, exists for this TF. */
  present: boolean;
  row: PatternMatrixRow | null;
  cell: PatternMatrixCell | null;
  /** Latest hit for this TF: the cell's `best_id` slim hit, else the rank winner. */
  latestHit: PatternMatrixHitDTO | null;
  /** Every slim hit in the row carrying this timeframe. */
  hits: PatternMatrixHitDTO[];
}

export interface IntradayMergedSymbol {
  symbol: string;
  /** Matrix `name` (5m row first), null when neither TF nor the join names it. */
  name: string | null;
  /** Matrix `ltp` (5m row first); null when no dated frame reported one. */
  ltp: number | null;
  /** Matrix `day_change_pct` (5m row first); the snapshot fallback is applied by consumers. */
  dayChangePct: number | null;
  /** Sum of the per-TF row `hit_count` values (each a lower bound within its top-1000). */
  hitCount: number;
  byTf: Record<IntradayTf, IntradaySymbolTf>;
  has5m: boolean;
  has15m: boolean;
  /** Best latest hit across TFs: confidence desc, then `bars_ago` asc (spec §3.1). */
  bestHit: PatternMatrixHitDTO | null;
  bestTf: IntradayTf | null;
  /** Snapshot join by symbol; null on a miss (expected for renamed/non-NSE tickers). */
  snapshot: MarketRow | null;
}

export interface IntradayMatrixData {
  universe: string;
  byTf: Record<IntradayTf, IntradayMatrixSection>;
  /** True while any TF section is (re)fetching. */
  loading: boolean;
  /** Per-TF error copy; null unless that section settled in error. */
  errors: Record<IntradayTf, string | null>;
  /** Latest `data_through` across settled TF sections (ISO strings compare lexically). */
  dataThrough: string | null;
  /** True when either TF payload reported the top-1000 truncation. */
  truncated: boolean;
  truncatedByTf: Record<IntradayTf, boolean>;
  /** Union of symbols across the 5m/15m responses, sorted by symbol. */
  symbols: IntradayMergedSymbol[];
  bySymbol: Map<string, IntradayMergedSymbol>;
  /** Snapshot rows keyed by symbol (empty when the caller supplied no snapshot). */
  snapshotBySymbol: Map<string, MarketRow>;
  /** Number of distinct symbols with hits in the pool (`symbols.length`). */
  poolSize: number;
}

const finiteOrNull = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function responseTruncated(data: PatternMatrixResponse | null): boolean {
  if (!data) return false;
  return (data as unknown as { truncated?: unknown }).truncated === true;
}

/** Rank key shared with the backend: confidence desc, then `bars_ago` asc (nulls last). */
function compareHitsForBest(a: PatternMatrixHitDTO, b: PatternMatrixHitDTO): number {
  const confA = finiteOrNull(a.confidence) ?? -Infinity;
  const confB = finiteOrNull(b.confidence) ?? -Infinity;
  if (confB !== confA) return confB - confA;
  const barsA = finiteOrNull(a.bars_ago) ?? Infinity;
  const barsB = finiteOrNull(b.bars_ago) ?? Infinity;
  if (barsA !== barsB) return barsA - barsB;
  return (b.id ?? 0) - (a.id ?? 0);
}

/** The rank-winning hit, or null for an empty list. */
export function rankIntradayHit(hits: readonly PatternMatrixHitDTO[]): PatternMatrixHitDTO | null {
  let best: PatternMatrixHitDTO | null = null;
  for (const hit of hits) {
    if (!hit) continue;
    if (best === null || compareHitsForBest(hit, best) < 0) best = hit;
  }
  return best;
}

/** Slim hits carried by one matrix row for one timeframe. */
export function hitsForTimeframe(
  row: PatternMatrixRow,
  timeframe: IntradayTf,
): PatternMatrixHitDTO[] {
  const hits = Array.isArray(row.hits) ? row.hits : [];
  return hits.filter((hit) => hit != null && hit.timeframe === timeframe);
}

/**
 * The latest hit for one TF of one row: the slim hit named by the cell's
 * `best_id` when present, else the rank winner among that TF's slim hits.
 */
export function latestHitForTimeframe(
  row: PatternMatrixRow,
  timeframe: IntradayTf,
): PatternMatrixHitDTO | null {
  const hits = hitsForTimeframe(row, timeframe);
  if (hits.length === 0) return null;
  const cell = row.timeframes?.[timeframe] ?? null;
  const bestId = cell?.best_id ?? null;
  if (bestId !== null && bestId !== undefined) {
    const named = hits.find((hit) => hit.id === bestId);
    if (named) return named;
  }
  return rankIntradayHit(hits);
}

/** Snapshot rows keyed by symbol; blank-symboled rows are dropped, later duplicates win. */
export function buildIntradaySnapshotBySymbol(
  rows: readonly MarketRow[] | null | undefined,
): Map<string, MarketRow> {
  const map = new Map<string, MarketRow>();
  for (const row of rows ?? []) {
    const symbol = typeof row?.symbol === "string" ? row.symbol.trim() : "";
    if (symbol) map.set(symbol, row);
  }
  return map;
}

function buildSection(
  timeframe: IntradayTf,
  raw: PatternMatrixSectionState | undefined,
  universe: string,
  enabled: boolean,
): IntradayMatrixSection {
  const idle: IntradayMatrixSection = {
    timeframe,
    status: "idle",
    loading: false,
    data: null,
    error: null,
    rows: [],
    truncated: false,
    dataThrough: null,
  };
  if (!enabled) return idle;
  if (!raw) {
    return { ...idle, status: "loading", loading: true };
  }
  // A preserved section from a previous universe (the per-TF hook keeps stale
  // data while refetching) must never render under the new universe.
  const data =
    raw.data && universe && raw.data.universe && raw.data.universe !== universe
      ? null
      : raw.data;
  const error = data ? null : raw.error;
  const status: IntradayTfStatus = data ? "ready" : error ? "error" : "loading";
  return {
    timeframe,
    status,
    loading: raw.loading,
    data,
    error,
    rows: data && Array.isArray(data.rows) ? data.rows : [],
    truncated: responseTruncated(data),
    dataThrough: data?.data_through ?? null,
  };
}

interface SymbolAccumulator {
  symbol: string;
  name: string | null;
  ltp: number | null;
  dayChangePct: number | null;
  hitCount: number;
  byTf: Record<IntradayTf, IntradaySymbolTf>;
}

const emptyTf = (): IntradaySymbolTf => ({
  present: false,
  row: null,
  cell: null,
  latestHit: null,
  hits: [],
});

export interface BuildIntradayMatrixDataInput {
  universe: string;
  /** Per-TF sections as settled by `usePatternMatrixAll` (missing TF = not started). */
  sections?: readonly PatternMatrixSectionState[];
  snapshotRows?: readonly MarketRow[] | null;
  /** Prebuilt join map; takes precedence over `snapshotRows` when supplied. */
  snapshotBySymbol?: ReadonlyMap<string, MarketRow>;
  /** False renders every section idle and drops all rows (e.g. the USA desk). */
  enabled?: boolean;
}

/**
 * Merge the 5m/15m matrix sections by symbol and join the snapshot by symbol.
 * One TF in error keeps its own error state; the surviving TF still pools.
 */
export function buildIntradayMatrixData(
  input: BuildIntradayMatrixDataInput,
): IntradayMatrixData {
  const universe = input.universe;
  const enabled = input.enabled ?? true;
  const byTf = {} as Record<IntradayTf, IntradayMatrixSection>;
  for (const tf of INTRADAY_TFS) {
    const raw = enabled
      ? (input.sections ?? []).find((section) => section.timeframe === tf)
      : undefined;
    byTf[tf] = buildSection(tf, raw, universe, enabled);
  }

  const snapshotBySymbol =
    input.snapshotBySymbol instanceof Map
      ? new Map(input.snapshotBySymbol)
      : buildIntradaySnapshotBySymbol(input.snapshotRows);

  const accumulators = new Map<string, SymbolAccumulator>();
  if (enabled) {
    for (const tf of INTRADAY_TFS) {
      for (const row of byTf[tf].rows) {
        const symbol = typeof row?.symbol === "string" ? row.symbol.trim() : "";
        if (!symbol) continue;
        let acc = accumulators.get(symbol);
        if (!acc) {
          acc = {
            symbol,
            name: null,
            ltp: null,
            dayChangePct: null,
            hitCount: 0,
            byTf: { "5m": emptyTf(), "15m": emptyTf() },
          };
          accumulators.set(symbol, acc);
        }
        // Duplicate row for the same symbol+TF: the first response row wins.
        if (acc.byTf[tf].row) continue;
        const cell = row.timeframes?.[tf] ?? null;
        const hits = hitsForTimeframe(row, tf);
        const latestHit = latestHitForTimeframe(row, tf);
        const cellCount = finiteOrNull(cell?.count);
        acc.byTf[tf] = {
          present: latestHit !== null || (cellCount !== null && cellCount > 0),
          row,
          cell,
          latestHit,
          hits,
        };
        if (acc.name === null && typeof row.name === "string" && row.name.trim()) {
          acc.name = row.name;
        }
        if (acc.ltp === null) acc.ltp = finiteOrNull(row.ltp);
        if (acc.dayChangePct === null) acc.dayChangePct = finiteOrNull(row.day_change_pct);
        acc.hitCount += finiteOrNull(row.hit_count) ?? 0;
      }
    }
  }

  const symbols: IntradayMergedSymbol[] = [...accumulators.values()]
    .sort((a, b) => a.symbol.localeCompare(b.symbol))
    .map((acc) => {
      const candidates = INTRADAY_TFS.flatMap((tf) => {
        const hit = acc.byTf[tf].latestHit;
        return hit ? [{ tf, hit }] : [];
      });
      let bestHit: PatternMatrixHitDTO | null = null;
      let bestTf: IntradayTf | null = null;
      for (const candidate of candidates) {
        if (bestHit === null || compareHitsForBest(candidate.hit, bestHit) < 0) {
          bestHit = candidate.hit;
          bestTf = candidate.tf;
        }
      }
      return {
        symbol: acc.symbol,
        name: acc.name,
        ltp: acc.ltp,
        dayChangePct: acc.dayChangePct,
        hitCount: acc.hitCount,
        byTf: acc.byTf,
        has5m: acc.byTf["5m"].present,
        has15m: acc.byTf["15m"].present,
        bestHit,
        bestTf,
        snapshot: snapshotBySymbol.get(acc.symbol) ?? null,
      };
    });

  const dataThroughValues = INTRADAY_TFS.map((tf) => byTf[tf].dataThrough).filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const errors = {} as Record<IntradayTf, string | null>;
  const truncatedByTf = {} as Record<IntradayTf, boolean>;
  for (const tf of INTRADAY_TFS) {
    errors[tf] = byTf[tf].error;
    truncatedByTf[tf] = byTf[tf].truncated;
  }

  return {
    universe,
    byTf,
    loading: INTRADAY_TFS.some((tf) => byTf[tf].loading),
    errors,
    dataThrough: dataThroughValues.length
      ? dataThroughValues.reduce((max, value) => (value > max ? value : max))
      : null,
    truncated: INTRADAY_TFS.some((tf) => byTf[tf].truncated),
    truncatedByTf,
    symbols,
    bySymbol: new Map(symbols.map((symbol) => [symbol.symbol, symbol])),
    snapshotBySymbol,
    poolSize: symbols.length,
  };
}
