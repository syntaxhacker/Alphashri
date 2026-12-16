import type { PatternMatrixHitDTO } from "@/types/chartPatterns";
import { formatSignedPct1, isBaseHit } from "@/components/patterns/patternFormat";
import { isRecord } from "@/utils/isRecord";
import type {
  IntradayMatrixData,
  IntradayMergedSymbol,
  IntradayTf,
} from "./intradayMatrix";

/* ------------------------------------------------------------------ */
/* Pure scoring — transparent criteria, no opaque total.               */
/* ------------------------------------------------------------------ */

export const INTRADAY_FRESH_MAX_BARS = 5;
export const INTRADAY_SCORE_MIN = 70;
export const INTRADAY_DAY_MIN_PCT = 0.5;
export const INTRADAY_DAY_MAX_PCT = 7.0;
/** A row joins the board when at least this many of the six criteria pass. */
export const INTRADAY_MIN_PASSED_CRITERIA = 4;
export const INTRADAY_MAX_ROWS = 60;

export type IntradayCriterionId = "fresh" | "score" | "bullish" | "dayBand" | "volume" | "multiTf";
export type IntradayBoardFilter = "all" | "5m" | "15m" | "both";

export interface IntradayCriterionResult {
  id: IntradayCriterionId;
  passed: boolean;
  /** Chip text with the row's own figure, e.g. `Score 82`. */
  detail: string;
}

export interface IntradayCriterionInput {
  bestHit: PatternMatrixHitDTO | null;
  /** Resolved day change (matrix first, snapshot fallback already applied). */
  dayChangePct: number | null;
  has5m: boolean;
  has15m: boolean;
}

export interface IntradayBoardCandidate {
  symbol: string;
  /** Matrix name ?? snapshot name; null when neither has one. */
  name: string | null;
  merged: IntradayMergedSymbol;
  bestHit: PatternMatrixHitDTO | null;
  bestTf: IntradayTf | null;
  bestConfidence: number | null;
  hitCount: number;
  /** Resolved day change: matrix `day_change_pct` ?? snapshot `change`. */
  dayChangePct: number | null;
  /** Day-% percentile (0–100) over the pool's resolved day changes. */
  dayChangeRank: number | null;
  ltp: number | null;
  /** Raw `range_pos` only for base hits (its only meaningful carrier); else null. */
  rangePos: number | null;
  criteria: IntradayCriterionResult[];
  passedCount: number;
  has5m: boolean;
  has15m: boolean;
}

export const INTRADAY_BOARD_FILTERS: readonly { id: IntradayBoardFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "5m", label: "5m" },
  { id: "15m", label: "15m" },
  { id: "both", label: "Both" },
];

const INTRADAY_FILTER_VALUES = new Set<string>(INTRADAY_BOARD_FILTERS.map((f) => f.id));

/** The panel-owned slice of the window bag: only the TF view filter persists. */
export interface PersistedIntradayBoardSettings {
  filter?: IntradayBoardFilter;
}

export function parseIntradayBoardSettings(raw: unknown): PersistedIntradayBoardSettings {
  if (!isRecord(raw)) return {};
  const filter = raw.filter;
  if (typeof filter === "string" && INTRADAY_FILTER_VALUES.has(filter)) {
    return { filter: filter as IntradayBoardFilter };
  }
  return {};
}

export function serializeIntradayBoardSettings(input: {
  filter: IntradayBoardFilter;
}): Record<string, unknown> {
  return { filter: input.filter };
}

const finiteOrNull = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * Resolved day change for one merged symbol: the matrix row's
 * `day_change_pct` (the dated frame paired with the hit) first, then the
 * snapshot join's `change`. Null inputs stay null — never fabricated.
 */
export function resolvedDayChangePct(
  merged: Pick<IntradayMergedSymbol, "dayChangePct" | "snapshot">,
): number | null {
  const matrix = finiteOrNull(merged.dayChangePct);
  if (matrix !== null) return matrix;
  return finiteOrNull(merged.snapshot?.change);
}

/**
 * Percentile of `value` within `sortedAsc` (day changes incl. the row
 * itself): `100 × (# values strictly below) / (n − 1)`, so the pool max is
 * 100 and the min 0. A lone value is its own max → 100.
 */
export function dayChangePercentile(
  sortedAsc: readonly number[],
  value: number | null,
): number | null {
  const v = finiteOrNull(value);
  if (v === null || sortedAsc.length === 0) return null;
  if (sortedAsc.length === 1) return 100;
  let lo = 0;
  let hi = sortedAsc.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((sortedAsc[mid] ?? Infinity) < v) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(100, (100 * lo) / (sortedAsc.length - 1));
}

/** The six intraday criteria, each judged independently; null inputs fail closed. */
export function evaluateIntradayCriteria(
  input: IntradayCriterionInput,
): IntradayCriterionResult[] {
  const hit = input.bestHit;
  const barsAgo = finiteOrNull(hit?.bars_ago);
  const confidence = finiteOrNull(hit?.confidence);
  const day = finiteOrNull(input.dayChangePct);
  return [
    {
      id: "fresh",
      passed: barsAgo !== null && barsAgo >= 0 && barsAgo <= INTRADAY_FRESH_MAX_BARS,
      detail: barsAgo === null ? "Fresh —" : `Fresh ${barsAgo}b`,
    },
    {
      id: "score",
      passed: confidence !== null && confidence >= INTRADAY_SCORE_MIN,
      detail: confidence === null ? "Score —" : `Score ${Math.round(confidence)}`,
    },
    {
      id: "bullish",
      passed: hit?.direction === "bullish",
      detail: "Bullish ▲",
    },
    {
      id: "dayBand",
      passed: day !== null && day >= INTRADAY_DAY_MIN_PCT && day <= INTRADAY_DAY_MAX_PCT,
      detail: day === null ? "Day —" : `Day ${formatSignedPct1(day)}`,
    },
    {
      id: "volume",
      passed: hit?.volume_confirmed === true,
      detail: "Vol confirmed",
    },
    {
      id: "multiTf",
      passed: input.has5m && input.has15m,
      detail: "5m+15m",
    },
  ];
}

/** Criteria for one merged pool symbol (day change and TF presence resolved here). */
export function evaluateIntradayCriteriaForSymbol(
  merged: IntradayMergedSymbol,
): IntradayCriterionResult[] {
  return evaluateIntradayCriteria({
    bestHit: merged.bestHit,
    dayChangePct: resolvedDayChangePct(merged),
    has5m: merged.has5m,
    has15m: merged.has15m,
  });
}

/**
 * The board: pool symbols passing ≥`INTRADAY_MIN_PASSED_CRITERIA` of the six
 * criteria, ranked by best confidence desc → hit count desc → day-% rank
 * desc → symbol asc. The pool is already deduped by symbol across TFs.
 */
export function buildIntradayBoard(data: IntradayMatrixData): IntradayBoardCandidate[] {
  const dayValues = data.symbols
    .map((merged) => resolvedDayChangePct(merged))
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);
  const board: IntradayBoardCandidate[] = [];
  for (const merged of data.symbols) {
    const criteria = evaluateIntradayCriteriaForSymbol(merged);
    const passedCount = criteria.reduce((n, c) => n + (c.passed ? 1 : 0), 0);
    if (passedCount < INTRADAY_MIN_PASSED_CRITERIA) continue;
    const dayChangePct = resolvedDayChangePct(merged);
    const bestHit = merged.bestHit;
    board.push({
      symbol: merged.symbol,
      name: merged.name ?? merged.snapshot?.name ?? null,
      merged,
      bestHit,
      bestTf: merged.bestTf,
      bestConfidence: finiteOrNull(bestHit?.confidence),
      hitCount: merged.hitCount,
      dayChangePct,
      dayChangeRank: dayChangePercentile(dayValues, dayChangePct),
      ltp: merged.ltp,
      rangePos: isBaseHit(bestHit) ? finiteOrNull(bestHit?.range_pos) : null,
      criteria,
      passedCount,
      has5m: merged.has5m,
      has15m: merged.has15m,
    });
  }
  board.sort((a, b) => {
    const confDiff = (b.bestConfidence ?? -Infinity) - (a.bestConfidence ?? -Infinity);
    if (confDiff !== 0) return confDiff;
    if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount;
    const rankDiff = (b.dayChangeRank ?? -Infinity) - (a.dayChangeRank ?? -Infinity);
    if (rankDiff !== 0) return rankDiff;
    return a.symbol.localeCompare(b.symbol);
  });
  return board;
}

/**
 * View filters over the fixed board (criteria never change with the chip):
 * `all` · `5m`/`15m` (that TF present) · `both` (both TFs present).
 */
export function filterIntradayBoard(
  board: readonly IntradayBoardCandidate[],
  filter: IntradayBoardFilter,
): IntradayBoardCandidate[] {
  if (filter === "all") return [...board];
  if (filter === "5m") return board.filter((candidate) => candidate.has5m);
  if (filter === "15m") return board.filter((candidate) => candidate.has15m);
  return board.filter((candidate) => candidate.has5m && candidate.has15m);
}

export function countIntradayBoard(
  board: readonly IntradayBoardCandidate[],
): Record<IntradayBoardFilter, number> {
  const counts: Record<IntradayBoardFilter, number> = {
    all: board.length,
    "5m": 0,
    "15m": 0,
    both: 0,
  };
  for (const candidate of board) {
    if (candidate.has5m) counts["5m"] += 1;
    if (candidate.has15m) counts["15m"] += 1;
    if (candidate.has5m && candidate.has15m) counts.both += 1;
  }
  return counts;
}

export function capIntradayBoard(
  candidates: readonly IntradayBoardCandidate[],
  limit: number = INTRADAY_MAX_ROWS,
): IntradayBoardCandidate[] {
  return candidates.slice(0, Math.max(0, limit));
}
