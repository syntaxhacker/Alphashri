/**
 * Market breadth consumed from the backend snapshot aggregates
 * (`snapshot.aggregates.breadth`, universe-level / pre-gate). The numbers are
 * computed once server-side over the full snapshot; this module is only the
 * typed passthrough formatter the strip / status bar render. No row is read
 * and no statistic is recomputed here — a missing or malformed aggregate
 * stays missing (`null` / empty coverage), never a fabricated zero.
 *
 * Coordinate (F11b): `computeMarketBreadth` keeps its name and one-argument
 * shape, but the argument is now the aggregates breadth payload, NOT
 * `MarketRow[]`. Callers are the F10b panel lane (`MarketScreenerPanel`,
 * `MarketBreadthStrip`): pass `snapshot.aggregates.breadth` instead of rows.
 * Passing a rows array returns the empty breadth (deliberately no recompute).
 */
import { isFiniteNumber } from "./vis/visScale";

/** Below this share of usable rows a derived stat is hidden instead of shown as 0. */
export const BREADTH_MIN_COVERAGE = 0.8;

export interface BreadthFieldCoverage {
  /** Rows on which the field (or an equivalent substitute) was usable. */
  covered: number;
  total: number;
  ratio: number;
  reliable: boolean;
}

export interface MarketBreadth {
  /** Rows actually counted — ETFs are excluded by default (backend-side). */
  total: number;
  /** Length of the full snapshot, before the ETF exclusion. */
  loadedRows: number;
  etfsExcluded: number;
  advances: number | null;
  declines: number | null;
  /** Snapshot rows with no signed move (including a null change). */
  unchanged: number | null;
  changeCoverage: BreadthFieldCoverage;
  /**
   * Session touches (day high/low reached the 52W level in the snapshot's
   * session), computed backend-side. `null` means "not enough 52W data",
   * never "no new highs".
   */
  newHighs: number | null;
  newLows: number | null;
  high52Coverage: BreadthFieldCoverage;
  low52Coverage: BreadthFieldCoverage;
  avgChange: number | null;
  medianChange: number | null;
  /** Row COUNTS with a strong up/down move, not summed share volume. */
  upVolumeCount: number | null;
  downVolumeCount: number | null;
  volumeCoverage: BreadthFieldCoverage;
}

/**
 * Shipped shape of `aggregates.breadth` (backend B8). CamelCase field names
 * mirror `MarketBreadth`; snake_case aliases from the Python payload are
 * accepted too. All optional — the formatter preserves what shipped.
 */
export interface MarketBreadthAggregates {
  total?: number | null;
  loadedRows?: number | null;
  loaded_rows?: number | null;
  etfsExcluded?: number | null;
  etfs_excluded?: number | null;
  advances?: number | null;
  declines?: number | null;
  unchanged?: number | null;
  changeCoverage?: unknown;
  change_coverage?: unknown;
  newHighs?: number | null;
  new_highs?: number | null;
  newLows?: number | null;
  new_lows?: number | null;
  high52Coverage?: unknown;
  high52_coverage?: unknown;
  low52Coverage?: unknown;
  low52_coverage?: unknown;
  avgChange?: number | null;
  avg_change?: number | null;
  medianChange?: number | null;
  median_change?: number | null;
  upVolumeCount?: number | null;
  up_volume_count?: number | null;
  downVolumeCount?: number | null;
  down_volume_count?: number | null;
  volumeCoverage?: unknown;
  volume_coverage?: unknown;
  coverages?: Record<string, unknown> | null;
  [key: string]: unknown;
}

type BreadthRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is BreadthRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const numOrNull = (value: unknown): number | null => (isFiniteNumber(value) ? value : null);

const firstNum = (record: BreadthRecord, keys: readonly string[]): number | null => {
  for (const key of keys) {
    const value = numOrNull(record[key]);
    if (value !== null) return value;
  }
  return null;
};

const emptyCoverage = (total: number): BreadthFieldCoverage => ({
  covered: 0,
  total,
  ratio: 0,
  reliable: false,
});

/**
 * Normalise one shipped coverage block. Shipped `covered`/`total`/`ratio`/
 * `reliable` are authoritative and preserved; only a missing ratio/reliable
 * is filled from the shipped counts (presentation, mirrors the strip's
 * low-coverage note), and a missing total falls back to the shipped breadth
 * total. An absent block yields an empty, unreliable coverage.
 */
function coverageFrom(
  value: unknown,
  fallbackTotal: number,
  container: BreadthRecord | undefined,
  containerKeys: readonly string[],
): BreadthFieldCoverage {
  let block: unknown = value;
  if (!isRecord(block) && container) {
    for (const key of containerKeys) {
      if (isRecord(container[key])) {
        block = container[key];
        break;
      }
    }
  }
  if (!isRecord(block)) return emptyCoverage(fallbackTotal);
  const covered = Math.max(0, Math.trunc(numOrNull(block.covered) ?? 0));
  const total = Math.max(0, Math.trunc(numOrNull(block.total) ?? fallbackTotal));
  const ratio = numOrNull(block.ratio) ?? (total > 0 ? covered / total : 0);
  const reliable =
    typeof block.reliable === "boolean"
      ? block.reliable
      : total > 0 && ratio >= BREADTH_MIN_COVERAGE;
  return { covered, total, ratio, reliable };
}

const emptyBreadth = (): MarketBreadth => ({
  total: 0,
  loadedRows: 0,
  etfsExcluded: 0,
  advances: 0,
  declines: 0,
  unchanged: 0,
  changeCoverage: emptyCoverage(0),
  newHighs: null,
  newLows: null,
  high52Coverage: emptyCoverage(0),
  low52Coverage: emptyCoverage(0),
  avgChange: null,
  medianChange: null,
  upVolumeCount: null,
  downVolumeCount: null,
  volumeCoverage: emptyCoverage(0),
});

/**
 * Passthrough formatter over `aggregates.breadth`: every shipped number is
 * returned as-is (no rounding, no recompute); absent/non-finite fields stay
 * `null` so the strip shows a dash rather than a confident-looking zero.
 * `null`/absent/array input (the old rows-shaped call) yields the empty
 * breadth — the pre-F10b empty-snapshot shape.
 */
export function computeMarketBreadth(breadth: unknown): MarketBreadth {
  if (!isRecord(breadth)) return emptyBreadth();

  const total = Math.max(0, Math.trunc(firstNum(breadth, ["total"]) ?? 0));
  const etfsExcluded = Math.max(
    0,
    Math.trunc(firstNum(breadth, ["etfsExcluded", "etfs_excluded"]) ?? 0),
  );
  const loadedRows = Math.max(
    0,
    Math.trunc(firstNum(breadth, ["loadedRows", "loaded_rows"]) ?? total),
  );
  const coverages = isRecord(breadth.coverages) ? breadth.coverages : undefined;

  return {
    total,
    loadedRows,
    etfsExcluded,
    advances: firstNum(breadth, ["advances"]),
    declines: firstNum(breadth, ["declines"]),
    unchanged: firstNum(breadth, ["unchanged"]),
    changeCoverage: coverageFrom(
      breadth.changeCoverage ?? breadth.change_coverage,
      total,
      coverages,
      ["change", "changeCoverage", "change_coverage"],
    ),
    newHighs: firstNum(breadth, ["newHighs", "new_highs"]),
    newLows: firstNum(breadth, ["newLows", "new_lows"]),
    high52Coverage: coverageFrom(
      breadth.high52Coverage ?? breadth.high52_coverage,
      total,
      coverages,
      ["high52", "high52Coverage", "high52_coverage", "newHighs", "new_highs"],
    ),
    low52Coverage: coverageFrom(
      breadth.low52Coverage ?? breadth.low52_coverage,
      total,
      coverages,
      ["low52", "low52Coverage", "low52_coverage", "newLows", "new_lows"],
    ),
    avgChange: firstNum(breadth, ["avgChange", "avg_change"]),
    medianChange: firstNum(breadth, ["medianChange", "median_change"]),
    upVolumeCount: firstNum(breadth, ["upVolumeCount", "up_volume_count"]),
    downVolumeCount: firstNum(breadth, ["downVolumeCount", "down_volume_count"]),
    volumeCoverage: coverageFrom(
      breadth.volumeCoverage ?? breadth.volume_coverage,
      total,
      coverages,
      ["volume", "volumeCoverage", "volume_coverage"],
    ),
  };
}

/** Descriptive alias for new callers; `computeMarketBreadth` is the kept name. */
export const marketBreadthFromAggregates = computeMarketBreadth;
