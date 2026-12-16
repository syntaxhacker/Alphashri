import type { PatternMatrixHitDTO } from "@/types/chartPatterns";
import { formatScore } from "@/components/patterns/patternFormat";
import { directionGlyph } from "@/components/patterns/patternTone";
import { TZ_IST } from "@/config/constants";
import { formatChartTimeLabel, toEpochMs } from "@/utils/chart/time";
import { isRecord } from "@/utils/isRecord";
import {
  INTRADAY_TFS,
  rankIntradayHit,
  type IntradayMatrixData,
  type IntradayTf,
} from "./intradayMatrix";

/**
 * Pure row builder for the intraday Patterns window (spec §10). Slim matrix
 * hits lack the candles/trendlines `PatternListView` expects, so the panel
 * renders these bespoke rows instead — one per latest hit, per symbol, per TF.
 *
 * A hit's TF is its source section, never a payload field: the 5m and 15m
 * matrix fetches each contribute their own latest hits, and `All` is their
 * union (a symbol hit on both TFs yields two rows, one per TF chip).
 */

export const INTRADAY_PATTERNS_MAX_ROWS = 60;

export type IntradayPatternFilter = "all" | IntradayTf;

export const INTRADAY_PATTERN_FILTERS: readonly {
  id: IntradayPatternFilter;
  label: string;
}[] = [
  { id: "all", label: "All" },
  { id: "5m", label: "5m" },
  { id: "15m", label: "15m" },
];

const PATTERN_FILTER_VALUES = new Set<string>(
  INTRADAY_PATTERN_FILTERS.map((f) => f.id),
);

export interface IntradayPatternRow {
  /** Per latest-hit key: one row per symbol per TF, so `${symbol}-${tf}`. */
  key: string;
  symbol: string;
  /** Matrix name ?? snapshot-join name ?? slim-hit name; null when none has one. */
  name: string | null;
  patternName: string;
  patternId: string | null;
  /** Source-section TF this hit came from (the rendered TF chip). */
  tf: IntradayTf;
  /** Every TF with a latest hit for this symbol, in `INTRADAY_TFS` order. */
  symbolTfs: IntradayTf[];
  direction: string | null;
  directionGlyph: string;
  directionLabel: string;
  confidence: number | null;
  /** `formatScore` display form ("—" when no confidence was computed). */
  scoreLabel: string;
  barsAgo: number | null;
  endDate: string | null;
  /** HH:MM IST from `end_date`, else a `${bars}b ago` label, else "—". */
  timeLabel: string;
  /** Snapshot-join exchange for the dock open; null fails over to the desk market. */
  exchange: string | null;
  hit: PatternMatrixHitDTO;
}

/** The panel-owned slice of the window bag: only the TF view filter persists. */
export interface PersistedIntradayPatternsSettings {
  filter?: IntradayPatternFilter;
}

export function parseIntradayPatternsSettings(
  raw: unknown,
): PersistedIntradayPatternsSettings {
  if (!isRecord(raw)) return {};
  const filter = raw.filter;
  if (typeof filter === "string" && PATTERN_FILTER_VALUES.has(filter)) {
    return { filter: filter as IntradayPatternFilter };
  }
  return {};
}

export function serializeIntradayPatternsSettings(input: {
  filter: IntradayPatternFilter;
}): Record<string, unknown> {
  return { filter: input.filter };
}

const finiteOrNull = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const usableBars = (value: number | null | undefined): number | null => {
  const bars = finiteOrNull(value);
  return bars !== null && Number.isInteger(bars) && bars >= 0 ? bars : null;
};

/**
 * Row time: the hit's `end_date` as HH:MM IST when it carries a clock time,
 * else the bars-ago label (`2b ago`), else "—". A date-only stamp never
 * renders a fabricated midnight.
 */
export function intradayPatternTimeLabel(
  hit: Pick<PatternMatrixHitDTO, "end_date" | "bars_ago">,
): string {
  const raw = textOrNull(hit.end_date);
  if (raw !== null && /[T ]\d{1,2}:\d{2}/.test(raw)) {
    const ms = toEpochMs(raw, TZ_IST);
    if (Number.isFinite(ms)) {
      const label = formatChartTimeLabel(ms, "HM", TZ_IST);
      if (label) return label;
    }
  }
  const bars = usableBars(hit.bars_ago);
  return bars === null ? "—" : `${bars}b ago`;
}

/** Rank: confidence desc (nulls last) → bars_ago asc (nulls last) → symbol → TF → pattern. */
function comparePatternRows(a: IntradayPatternRow, b: IntradayPatternRow): number {
  const confDiff = (b.confidence ?? -Infinity) - (a.confidence ?? -Infinity);
  if (confDiff !== 0) return confDiff;
  const barsA = a.barsAgo ?? Infinity;
  const barsB = b.barsAgo ?? Infinity;
  if (barsA !== barsB) return barsA - barsB;
  const symbolDiff = a.symbol.localeCompare(b.symbol);
  if (symbolDiff !== 0) return symbolDiff;
  const tfDiff = INTRADAY_TFS.indexOf(a.tf) - INTRADAY_TFS.indexOf(b.tf);
  if (tfDiff !== 0) return tfDiff;
  const patternDiff = a.patternName.localeCompare(b.patternName);
  if (patternDiff !== 0) return patternDiff;
  return (b.hit.id ?? 0) - (a.hit.id ?? 0);
}

/**
 * Latest hits flattened from the merged 5m+15m matrix data. `all` unions both
 * TFs; `5m`/`15m` slice that TF only — a view filter over data the shared
 * hook already holds, so switching chips never refetches. Duplicate
 * symbol+pattern+TF entries collapse to the rank winner.
 */
export function flattenIntradayHits(
  data: IntradayMatrixData,
  filter: IntradayPatternFilter = "all",
): IntradayPatternRow[] {
  const tfs: readonly IntradayTf[] =
    filter === "all" ? INTRADAY_TFS : [filter];
  const byDedupeKey = new Map<string, IntradayPatternRow>();
  for (const merged of data?.symbols ?? []) {
    const symbol = textOrNull(merged?.symbol);
    if (symbol === null) continue;
    const effectiveHit = (tf: IntradayTf): PatternMatrixHitDTO | null => {
      const section = merged.byTf?.[tf];
      if (!section) return null;
      return section.latestHit ?? rankIntradayHit(section.hits ?? []);
    };
    const symbolTfs = INTRADAY_TFS.filter((tf) => effectiveHit(tf) !== null);
    for (const tf of tfs) {
      const hit = effectiveHit(tf);
      if (hit === null) continue;
      const patternId = textOrNull(hit.pattern_id);
      const patternName =
        textOrNull(hit.pattern_name) ?? patternId ?? "—";
      const direction = textOrNull(hit.direction);
      const glyph = directionGlyph(direction);
      const row: IntradayPatternRow = {
        key: `${symbol}-${tf}`,
        symbol,
        name:
          textOrNull(merged.name) ??
          textOrNull(merged.snapshot?.name) ??
          textOrNull(hit.name),
        patternName,
        patternId,
        tf,
        symbolTfs,
        direction,
        directionGlyph: glyph.glyph,
        directionLabel: glyph.label,
        confidence: finiteOrNull(hit.confidence),
        scoreLabel: formatScore(finiteOrNull(hit.confidence)),
        barsAgo: finiteOrNull(hit.bars_ago),
        endDate: textOrNull(hit.end_date),
        timeLabel: intradayPatternTimeLabel(hit),
        exchange: textOrNull(merged.snapshot?.exchange),
        hit,
      };
      const dedupeKey = `${symbol}\0${patternId ?? patternName}\0${tf}`;
      const existing = byDedupeKey.get(dedupeKey);
      if (!existing || comparePatternRows(row, existing) < 0) {
        byDedupeKey.set(dedupeKey, row);
      }
    }
  }
  return [...byDedupeKey.values()].sort(comparePatternRows);
}

/** View filter over the flattened rows (criteria-free; chips never refetch). */
export function filterIntradayPatternRows(
  rows: readonly IntradayPatternRow[],
  filter: IntradayPatternFilter,
): IntradayPatternRow[] {
  if (filter === "all") return [...rows];
  return rows.filter((row) => row.tf === filter);
}

export function countIntradayPatternRows(
  rows: readonly IntradayPatternRow[],
): Record<IntradayPatternFilter, number> {
  const counts: Record<IntradayPatternFilter, number> = {
    all: rows.length,
    "5m": 0,
    "15m": 0,
  };
  for (const row of rows) counts[row.tf] += 1;
  return counts;
}

/** DOM bound (spec §14): at most `limit` rows render. */
export function capIntradayPatternRows(
  rows: readonly IntradayPatternRow[],
  limit: number = INTRADAY_PATTERNS_MAX_ROWS,
): IntradayPatternRow[] {
  return rows.slice(0, Math.max(0, limit));
}
