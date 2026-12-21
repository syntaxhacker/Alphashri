import { VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { typeSize } from "@/ui/typography";
import { descriptorForCurrency } from "@/config/marketUniverses";
import { displaySymbol, normalizeSymbol } from "@/config/tvSymbols";
import { hasLogo, logoUrl, symbolLogoUrl } from "@/config/logos";
import type { Week52BulkResponse, Week52BulkRow } from "@/api/levels";
import type { MarketRow } from "@/types/marketScreener";
import { formatSignedPct, isFiniteNumber as finite, medianFinite, robustScaleMax } from "./vis/visScale";

/**
 * Pure data/metric layer for the 52-week range lab. The view owns layout and
 * ECharts lifecycle; everything that decides a number, a filter or a sort lives
 * here so it can be asserted without a DOM.
 */

export type Range52Side = "high" | "low";

export const RANGE52_SIDES = [
  { value: "high", label: "High" },
  { value: "low", label: "Low" },
] as const;

export const RANGE52_MODES = [
  { value: "range", label: "Range" },
  { value: "quadrant", label: "Quadrant" },
] as const;

export type Range52Mode = (typeof RANGE52_MODES)[number]["value"];

export const RANGE52_FILTERS = [
  { id: "all", label: "All", threshold: null },
  { id: "0.5", label: "≤0.5%", threshold: 0.5 },
  { id: "1", label: "≤1%", threshold: 1 },
  { id: "2", label: "≤2%", threshold: 2 },
  { id: "3", label: "≤3%", threshold: 3 },
  { id: "5", label: "≤5%", threshold: 5 },
  { id: "10", label: "≤10%", threshold: 10 },
] as const;
export type Range52Filter = (typeof RANGE52_FILTERS)[number]["id"];

/**
 * High-side fast-glance presets. Within/All reuse the distance-filter ids
 * above (single source); atHigh is the one preset a distance cannot express
 * (touched the high on the snapshot session, even when the close fell away),
 * so it carries no distance and the view applies `filterAtLevelToday`.
 */
export const RANGE52_PRESETS = [
  { id: "atHigh", label: "At high today", distance: null },
  { id: "within1", label: "Within 1%", distance: "1" },
  { id: "within3", label: "Within 3%", distance: "3" },
  { id: "all", label: "All", distance: "all" },
] as const;
export type Range52Preset = (typeof RANGE52_PRESETS)[number]["id"];

export const RANGE52_TOUCH_FILTERS = [
  { id: "known", label: "Known", threshold: null, both: false, known: true },
  { id: "any", label: "Any", threshold: null, both: false, known: false },
  { id: "latestHigh", label: "Latest high", threshold: null, both: false, known: false },
  { id: "latestLow", label: "Latest low", threshold: null, both: false, known: false },
  { id: "recent10", label: "Touched 10d", threshold: 10, both: false, known: false },
  { id: "recent30", label: "Touched 30d", threshold: 30, both: false, known: false },
  { id: "10", label: "Untouched 10d", threshold: 10, both: false, known: false },
  { id: "30", label: "Untouched 30d", threshold: 30, both: false, known: false },
  { id: "both10", label: "Both ends >10d", threshold: 10, both: true, known: false },
] as const;
export type Range52TouchFilter = (typeof RANGE52_TOUCH_FILTERS)[number]["id"];

/** MarketRow plus the bulk endpoint's touch metadata, merged by symbol. */
export interface Range52Row extends MarketRow {
  highDaysAgo: number | null;
  lowDaysAgo: number | null;
  highTouches: number | null;
  lowTouches: number | null;
  highLastTouch: string | null;
  lowLastTouch: string | null;
  /**
   * Raw bulk distances exactly as shipped by B12, when the bulk merge ran:
   * `distance_to_high_pct` is the positive-below distance to the high
   * ((high − close) / high, the paper-endpoint convention for the same
   * field name) and `distance_from_low_pct` the signed distance above the
   * low. The merge also normalises them into `to52wHighPct` /
   * `from52wLowPct` (signed) so every distance consumer reads one shape.
   */
  distanceToHighPct?: number | null;
  distanceFromLowPct?: number | null;
  /** Raw bulk `pos_pct` (0–100) when merged; bulk wins over `pos52w`. */
  posPct?: number | null;
}

type RangedRow = MarketRow & { close: number; high52w: number; low52w: number };

const toNonNegativeInt = (value: unknown): number | null => {
  if (!finite(value)) return null;
  return Math.max(0, Math.trunc(value));
};

const toDate = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : null;
};

const pickLevel = (bulk: Week52BulkRow | undefined, key: "high" | "low" | "close", fallback: number | null) => {
  const value = bulk?.[key];
  return finite(value) ? value : fallback;
};

/**
 * Merge the bulk LevelBook rows into the screener rows by bare symbol. The bulk
 * values win when present; a symbol missing from the bulk endpoint keeps the
 * MarketRow high/low/close so the list never blanks out. This merge is a
 * presentation join over two backend payloads, not a recompute: when B12
 * ships distances they are normalised into the signed `to52wHighPct` /
 * `from52wLowPct` / `pos52w` fields (bulk wins over the snapshot's shipped
 * fields), and the raw bulk distances ride along on the row.
 */
export function mergeRange52Rows(
  rows: MarketRow[],
  bulk?: Week52BulkResponse | null,
): Range52Row[] {
  const bySymbol = new Map<string, Week52BulkRow>();
  for (const [symbol, entry] of Object.entries(bulk?.rows ?? {})) {
    bySymbol.set(normalizeSymbol(symbol), entry);
  }
  return (rows ?? EMPTY_ROWS).map((row) => {
    const entry = bySymbol.get(normalizeSymbol(row.symbol));
    const bulkToHigh = finite(entry?.distance_to_high_pct) ? entry.distance_to_high_pct : null;
    const bulkFromLow = finite(entry?.distance_from_low_pct) ? entry.distance_from_low_pct : null;
    const bulkPos = finite(entry?.pos_pct) ? entry.pos_pct : null;
    return {
      ...row,
      high52w: pickLevel(entry, "high", row.high52w),
      low52w: pickLevel(entry, "low", row.low52w),
      close: pickLevel(entry, "close", row.close),
      // Signed to match MarketRow: at/below the high is ≤ 0, so the bulk's
      // positive-below distance maps to its negation.
      to52wHighPct: bulkToHigh !== null ? -bulkToHigh : row.to52wHighPct,
      from52wLowPct: bulkFromLow !== null ? bulkFromLow : row.from52wLowPct,
      pos52w: bulkPos !== null ? bulkPos : row.pos52w,
      distanceToHighPct: bulkToHigh,
      distanceFromLowPct: bulkFromLow,
      posPct: bulkPos,
      highDaysAgo: toNonNegativeInt(entry?.days_ago),
      lowDaysAgo: toNonNegativeInt(entry?.low_days_ago),
      highTouches: toNonNegativeInt(entry?.high_touches),
      lowTouches: toNonNegativeInt(entry?.low_touches),
      highLastTouch: toDate(entry?.high_last_touch),
      lowLastTouch: toDate(entry?.low_last_touch),
    };
  });
}

const EMPTY_ROWS: MarketRow[] = [];

/** A null range is data we do not have, never a zero-width track. */
export function hasRange(row: MarketRow): row is RangedRow {
  return (
    !!row &&
    finite(row.close) &&
    finite(row.high52w) &&
    finite(row.low52w) &&
    row.high52w > row.low52w
  );
}

/**
 * Shipped signed distance to the high when the row carries one, else null:
 * bulk `distance_to_high_pct` first (bulk wins; positive-below raw, so the
 * signed form is its negation), then the snapshot's `to52wHighPct`. Both
 * camel (`distanceToHighPct`, set by the merge) and raw snake spellings are
 * read so an unmerged row carrying bulk fields still resolves.
 */
function shippedToHighPct(row: MarketRow): number | null {
  const record = row as MarketRow & {
    distanceToHighPct?: number | null;
    distance_to_high_pct?: number | null;
  };
  const bulk = record.distanceToHighPct ?? record.distance_to_high_pct;
  if (finite(bulk)) return -bulk;
  return finite(row.to52wHighPct) ? row.to52wHighPct : null;
}

/** Shipped signed distance above the low (bulk `distance_from_low_pct` first). */
function shippedToLowPct(row: MarketRow): number | null {
  const record = row as MarketRow & {
    distanceFromLowPct?: number | null;
    distance_from_low_pct?: number | null;
  };
  const bulk = record.distanceFromLowPct ?? record.distance_from_low_pct;
  if (finite(bulk)) return bulk;
  return finite(row.from52wLowPct) ? row.from52wLowPct : null;
}

/**
 * Signed: at the high is 0, below it is negative, above it is positive.
 * Backend-shipped distances (bulk B12, then the snapshot's `to52wHighPct`)
 * win whenever present — including when levels are missing, since the
 * backend computed the distance before the levels were dropped. The
 * ((close − high) / high) recompute is the documented fallback ONLY for
 * legacy rows carrying no shipped field.
 */
export function toHighPct(row: MarketRow): number | null {
  const shipped = shippedToHighPct(row);
  if (shipped !== null) return shipped;
  return hasRange(row) ? ((row.close - row.high52w) / row.high52w) * 100 : null;
}

/** Signed distance above the low: at the low is 0, above it is positive. Shipped-first, legacy fallback as `toHighPct`. */
export function toLowPct(row: MarketRow): number | null {
  const shipped = shippedToLowPct(row);
  if (shipped !== null) return shipped;
  return hasRange(row) ? ((row.close - row.low52w) / row.low52w) * 100 : null;
}

/** Selected-side distance as a percentage, signed against the level. */
export function distancePct(row: MarketRow, side: Range52Side = "high"): number | null {
  return side === "high" ? toHighPct(row) : toLowPct(row);
}

/** Selected-side distance used by filters/sorting: never negative. */
export function distanceAbsPct(row: MarketRow, side: Range52Side = "high"): number | null {
  const value = distancePct(row, side);
  return value === null ? null : Math.abs(value);
}

/**
 * Raw percentage along the track; the renderer clamps it to the rail. This
 * one stays geometric on purpose: it is the unclamped rail overshoot (a
 * close above the high reads >100), which the shipped clamped position
 * (0–100) cannot represent. `positionPct` below is the shipped-first one.
 */
export function dotOffsetPct(row: MarketRow): number | null {
  if (!hasRange(row)) return null;
  return ((row.close - row.low52w) / (row.high52w - row.low52w)) * 100;
}

export function positionPct(row: MarketRow): number | null {
  const record = row as MarketRow & { posPct?: number | null; pos_pct?: number | null };
  const bulkPos = record.posPct ?? record.pos_pct;
  if (finite(bulkPos)) return Math.min(100, Math.max(0, bulkPos));
  if (finite(row.pos52w)) return Math.min(100, Math.max(0, row.pos52w));
  if (!hasRange(row)) return null;
  return Math.min(100, Math.max(0, dotOffsetPct(row) ?? 0));
}

/**
 * Fixed-point percentage with negative zero suppressed. A value that rounds to
 * zero must read 0.0% — "-0.0%" is rejected by the evidence rules — while a
 * genuine small negative (e.g. -0.44 → -0.4%) keeps its sign.
 */
export function formatPct(value: number, digits = 1): string {
  const rounded = Number(value.toFixed(digits));
  return `${(rounded === 0 ? 0 : rounded).toFixed(digits)}%`;
}

export function distanceText(row: MarketRow, side: Range52Side = "high"): string {
  const value = distanceAbsPct(row, side);
  return value === null ? "n/a" : `${formatPct(value)} to ${side}`;
}

/** Plain-language selected-side distance: `16.7% below high`, `25.0% above low`, `at high`, or `n/a`. */
export function distancePlainText(row: MarketRow, side: Range52Side = "high"): string {
  const signed = distancePct(row, side);
  if (signed === null) return "n/a";
  if (Number(Math.abs(signed).toFixed(1)) === 0) return `at ${side}`;
  const direction =
    side === "high" ? (signed < 0 ? "below" : "above") : signed > 0 ? "above" : "below";
  return `${formatPct(Math.abs(signed))} ${direction} ${side}`;
}

/**
 * Compact gap chip for fast scanning: `0.8% to high` (high side) or
 * `25.0% above low` (low side, `below low` when the close is under it).
 * The high wording is a magnitude ("to"), so a close above the high still
 * reads `3.3% to high` — `gapChipTitle` and the plain distance column carry
 * the direction. At-level rows read `0.0% …` (the same 1-decimal rounding
 * `distancePlainText` calls "at high"); no distance reads `n/a`.
 */
export function gapChipText(row: MarketRow, side: Range52Side = "high"): string {
  const signed = distancePct(row, side);
  if (signed === null) return "n/a";
  const abs = Math.abs(signed);
  const pct = formatPct(abs);
  if (side === "high") return `${pct} to high`;
  if (Number(abs.toFixed(1)) === 0) return `${pct} above low`;
  return signed < 0 ? `${pct} below low` : `${pct} above low`;
}

/** Full tooltip behind the gap chip, e.g. `0.8% below 52-week high of ₹1,470`. */
export function gapChipTitle(row: MarketRow, side: Range52Side = "high"): string {
  const signed = distancePct(row, side);
  if (signed === null) return "No 52-week distance";
  const descriptor = descriptorForCurrency(row.currency);
  const fmt = (value: unknown): string =>
    Number(value).toLocaleString(descriptor.priceLocale, { maximumFractionDigits: 0 });
  const symbol = descriptor.currencySymbol;
  const abs = Math.abs(signed);
  const pct = formatPct(abs);
  const levelWord = side === "high" ? "high" : "low";
  const levelValue = side === "high" ? row.high52w : row.low52w;
  const level = `${symbol}${fmt(levelValue)}`;
  if (Number(abs.toFixed(1)) === 0) return `${pct} at 52-week ${levelWord} of ${level}`;
  const direction =
    side === "high" ? (signed < 0 ? "below" : "above") : signed > 0 ? "above" : "below";
  return `${pct} ${direction} 52-week ${levelWord} of ${level}`;
}

export function positionText(row: MarketRow): string {
  const value = positionPct(row);
  return value === null ? "n/a" : formatPct(value, 0);
}

/** Width of the 52W range: (high - low) / low, as a percent. */
export function rangeWidthPct(row: MarketRow): number | null {
  if (!hasRange(row)) return null;
  const low = row.low52w;
  if (!finite(low) || low === 0) return null;
  return ((row.high52w - row.low52w) / low) * 100;
}

export function rangeWidthText(row: MarketRow): string {
  const value = rangeWidthPct(row);
  return value === null ? "n/a" : formatPct(value, 0);
}

export interface PosHistogram {
  bins: number[];
  median: number | null;
  total: number;
}

export const POS_BIN_COUNT = 10;

/**
 * The one position bin for a 0–100 position value: bins are left-inclusive
 * ([0,10), [10,20), …) except 100, which folds into the last bin. The
 * histogram counts and the pinned-bin list filter both go through here so
 * they can never disagree about which bin a stock is in.
 */
export function posBinIndex(value: number | null | undefined): number | null {
  if (!finite(value)) return null;
  const clamped = Math.min(100, Math.max(0, value));
  return Math.min(POS_BIN_COUNT - 1, Math.floor(clamped / (100 / POS_BIN_COUNT)));
}

/** Percent bounds of a bin: bin 4 → { low: 40, high: 50 }, read as "40–50%". */
export function posBinRange(binIndex: number): { low: number; high: number } {
  const index = Math.max(0, Math.min(POS_BIN_COUNT - 1, Math.trunc(binIndex)));
  const low = index * (100 / POS_BIN_COUNT);
  return { low, high: low + 100 / POS_BIN_COUNT };
}

/** Rows whose position falls in `binIndex`; null keeps every row (including unknown positions). */
export function filterByPosBin<T extends MarketRow>(rows: readonly T[], binIndex: number | null): T[] {
  if (binIndex === null) return [...rows];
  return [...rows].filter((row) => posBinIndex(positionPct(row)) === binIndex);
}

/** Presentation binning over `positionPct` (shipped-first); the median is `medianFinite` over those shipped positions — B8 ships no range52 median. */
export function posHistogram(rows: MarketRow[]): PosHistogram {
  const values = rows
    .map(positionPct)
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);
  const bins = Array.from({ length: POS_BIN_COUNT }, () => 0);
  for (const value of values) {
    const bin = posBinIndex(value);
    if (bin !== null) bins[bin] += 1;
  }
  const median = medianFinite(values);
  return { bins, median, total: values.length };
}

/**
 * Per-row sort/filter keys, computed ONCE per row set: touch date (+ordinal),
 * selected-side distance and position bin. Sorting, grouping and histogram
 * pin-filtering then only compare/copy these numbers — pinning a bin never
 * re-derives a date or distance, and the comparator does no function calls.
 */
export interface Range52SortEntry<T extends Range52Row = Range52Row> {
  row: T;
  index: number;
  symbol: string;
  touchDate: string | null;
  touchMs: number | null;
  distanceAbs: number | null;
  posBin: number | null;
  display: Range52RowDisplay;
}

/**
 * Display-ready strings for one list row, computed ONCE during decoration so
 * mounting 150 rows on a pin toggle does no currency-descriptor, Intl or
 * formatter work. Byte-identical to the strings Range52ListItem used to
 * compose per mount; `lowLabel`/`highLabel` are "" exactly when the row has
 * no usable range (the n/a fallback renders instead).
 */
export interface Range52RowDisplay {
  lowLabel: string;
  highLabel: string;
  distanceText: string;
  /** Compact gap chip (`0.8% to high`), `n/a` when there is no distance. */
  gapText: string;
  /** Full tooltip behind the gap chip (`0.8% below 52-week high of ₹X`). */
  gapTitle: string;
  /** High-side badge predicate (`isNewHighToday`); the item renders it only on the high side. */
  showNewHighBadge: boolean;
  newHighBadgeTitle: string;
  recencyText: string;
  bothTouchesText: string;
  rowTitle: string;
  trackTitle: string;
  dotPct: number | null;
}

export function range52RowDisplay(
  row: Range52Row,
  side: Range52Side,
  asOf?: string | null,
): Range52RowDisplay {
  const descriptor = descriptorForCurrency(row.currency);
  const fmt = (value: unknown): string =>
    Number(value).toLocaleString(descriptor.priceLocale, { maximumFractionDigits: 0 });
  const symbol = descriptor.currencySymbol;
  const ranged = hasRange(row);
  const change = finite(row.change)
    ? `${row.change > 0 ? "+" : ""}${formatPct(row.change, 2)}`
    : "n/a";
  const distanceText = distancePlainText(row, side);
  const position = positionText(row);
  return {
    lowLabel: ranged ? `L${symbol}${fmt(row.low52w)}` : "",
    highLabel: ranged ? `H${symbol}${fmt(row.high52w)}` : "",
    distanceText,
    gapText: gapChipText(row, side),
    gapTitle: gapChipTitle(row, side),
    showNewHighBadge: isNewHighToday(row, asOf),
    newHighBadgeTitle: newHighBadgeTitle(row, asOf),
    recencyText: selectedTouchStatement(row, side, asOf),
    bothTouchesText: bothTouchesText(row),
    rowTitle:
      `${displaySymbol(row.symbol)} · ${row.name} · change ${change} · ` +
      `${distanceText} · position ${position} · ${touchTooltip(row)}`,
    trackTitle:
      `Low ${symbol}${fmt(row.low52w)} · High ${symbol}${fmt(row.high52w)} · ` +
      `width ${rangeWidthText(row)} · pos ${position}`,
    dotPct: dotOffsetPct(row),
  };
}

export function range52SortEntries<T extends Range52Row>(
  rows: readonly T[],
  side: Range52Side,
  asOf?: string | null,
): Range52SortEntry<T>[] {
  return (rows ?? []).map((row, index) => {
    const touchDate = sideLastTouchDate(row, side);
    const touchMs = touchDate ? civilDateMs(touchDate) : null;
    return {
      row,
      index,
      symbol: row.symbol,
      touchDate,
      touchMs: touchMs !== null && Number.isFinite(touchMs) ? touchMs : null,
      distanceAbs: distanceAbsPct(row, side),
      posBin: posBinIndex(positionPct(row)),
      display: range52RowDisplay(row, side, asOf),
    };
  });
}

/**
 * The view's two orderings over decorated entries, numbers only:
 * nearestFirst (older30/undated windows) = distance asc, nulls last, symbol;
 * otherwise dated first by touch date desc, then distance asc, symbol.
 * The final index tiebreak reproduces the old stable-sort result exactly.
 */
export function sortRange52Entries<T extends Range52Row>(
  entries: readonly Range52SortEntry<T>[],
  nearestFirst: boolean,
): Range52SortEntry<T>[] {
  const out = [...entries];
  const byDistanceThenSymbol = (a: Range52SortEntry<T>, b: Range52SortEntry<T>): number => {
    const av = a.distanceAbs;
    const bv = b.distanceAbs;
    if (av === null && bv === null) return a.symbol.localeCompare(b.symbol) || a.index - b.index;
    if (av === null) return 1;
    if (bv === null) return -1;
    return av - bv || a.symbol.localeCompare(b.symbol) || a.index - b.index;
  };
  out.sort((a, b) => {
    if (nearestFirst) return byDistanceThenSymbol(a, b);
    const aHas = a.touchMs !== null;
    const bHas = b.touchMs !== null;
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && bHas) {
      const dateDiff = (b.touchMs as number) - (a.touchMs as number);
      if (dateDiff !== 0) return dateDiff;
    }
    return byDistanceThenSymbol(a, b);
  });
  return out;
}

/**
 * User-facing sort modes. "closest" (the session default until the user
 * picks a sort) is the nearestFirst branch — gap to the selected level
 * ascending, nulls last; "recent" is the legacy touch-date-desc branch
 * the timeline grouping keys off.
 */
export type Range52SortMode = "closest" | "recent";
export const DEFAULT_RANGE52_SORT_MODE: Range52SortMode = "closest";

export function range52SortLabel(mode: Range52SortMode, side: Range52Side): string {
  if (mode === "recent") return "Most recently touched";
  return side === "high" ? "Closest to high" : "Closest to low";
}

export function sortRange52EntriesByMode<T extends Range52Row>(
  entries: readonly Range52SortEntry<T>[],
  mode: Range52SortMode,
): Range52SortEntry<T>[] {
  return sortRange52Entries(entries, mode === "closest");
}

/** Known touch history outranks distance; then nearest-to-side, then symbol. */
export function sortRangeRows<T extends MarketRow>(rows: T[], side: Range52Side = "high"): T[] {
  return [...rows].sort((a, b) => {
    const aKnown = hasTouchData(a, side);
    const bKnown = hasTouchData(b, side);
    if (aKnown !== bKnown) return aKnown ? -1 : 1;

    const av = distanceAbsPct(a, side);
    const bv = distanceAbsPct(b, side);
    if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
    if (av === null) return 1;
    if (bv === null) return -1;
    return av - bv || a.symbol.localeCompare(b.symbol);
  });
}

/** Distance presets are inclusive; unknown distances never pass except All. */
export function filterDistanceRows<T extends MarketRow>(
  rows: T[],
  filter: Range52Filter,
  side: Range52Side = "high",
): T[] {
  const threshold = RANGE52_FILTERS.find((option) => option.id === filter)?.threshold ?? null;
  if (threshold === null) return rows;
  return rows.filter((row) => {
    const value = distanceAbsPct(row, side);
    return value !== null && value <= threshold;
  });
}

export function sideDaysAgo(row: Range52Row, side: Range52Side): number | null {
  return side === "high" ? row.highDaysAgo : row.lowDaysAgo;
}

export type Range52TouchWindow =
  | "today"
  | "yesterday"
  | "last7"
  | "last30"
  | "30d+"
  | "untouched"
  | "all";

export interface Range52TouchBucket {
  date: string;
  count: number;
}

const RANGE52_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidCivilDate(key: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const normalizeRange52DateCache = new Map<string, string | null>();

/** Normalize a LevelBook touch/as-of value (date-only or ISO instant) to a civil YYYY-MM-DD key in IST. */
function normalizeRange52Date(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (normalizeRange52DateCache.has(trimmed)) {
    return normalizeRange52DateCache.get(trimmed) ?? null;
  }
  if (RANGE52_DATE_ONLY_RE.test(trimmed)) {
    const result = isValidCivilDate(trimmed) ? trimmed : null;
    normalizeRange52DateCache.set(trimmed, result);
    return result;
  }
  // A zone-less datetime is IST wall time by backend contract (config.IST).
  // Date.parse would read it as the host zone instead: on a UTC host 18:35
  // becomes 00:05 IST the NEXT civil date. Match the naive shape first so the
  // result never depends on the machine running the browser/test.
  const naive = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(trimmed);
  let ms = naive ? Date.parse(`${naive[1]}T${naive[2]}+05:30`) : Date.parse(trimmed);
  if (!Number.isFinite(ms) && !naive) {
    const normalized = trimmed.replace(" ", "T");
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(normalized)) {
      ms = Date.parse(normalized + "+05:30");
    }
  }
  if (!Number.isFinite(ms)) {
    const prefix = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
    if (prefix && isValidCivilDate(prefix[1])) {
      normalizeRange52DateCache.set(trimmed, prefix[1]);
      return prefix[1];
    }
    normalizeRange52DateCache.set(trimmed, null);
    return null;
  }
  const ist = new Date(ms + 5.5 * 60 * 60 * 1000);
  const key = `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}-${String(ist.getUTCDate()).padStart(2, "0")}`;
  const result = isValidCivilDate(key) ? key : null;
  normalizeRange52DateCache.set(trimmed, result);
  return result;
}

const civilDateMsCache = new Map<string, number>();

function civilDateMs(key: string): number {
  const cached = civilDateMsCache.get(key);
  if (cached !== undefined) return cached;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return Number.NaN;
  const value = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  civilDateMsCache.set(key, value);
  return value;
}

export function sideLastTouchDate(row: Range52Row, side: Range52Side): string | null {
  const record = row as Partial<Range52Row>;
  const value = side === "high" ? record.highLastTouch : record.lowLastTouch;
  return normalizeRange52Date(value);
}

/** Civil YYYY-MM-DD for a bulk snapshot `as_of` stamp, or null when unusable. */
export function asOfCivilDate(asOf: string | null | undefined): string | null {
  return normalizeRange52Date(asOf);
}

/** At the level within display rounding: gap rounds to 0.0% at 1 decimal (the `distancePlainText` "at high" test). */
function isAtLevelGap(row: MarketRow, side: Range52Side): boolean {
  const abs = distanceAbsPct(row, side);
  return abs !== null && Number(abs.toFixed(1)) === 0;
}

/**
 * "At the level today" in SNAPSHOT terms: the selected side's last-touch
 * date equals the bulk as-of civil date, OR the gap rounds to 0.0%.
 * "Today" is deliberately the snapshot session, never wall-clock today:
 * the bulk payload is one session's LevelBook (e.g. Friday's rows viewed
 * on Monday), so a Friday touch is the newest session in the data and
 * the badge title names its actual date. `days_ago` is never consulted.
 */
export function isAtLevelToday(
  row: MarketRow,
  side: Range52Side = "high",
  asOf?: string | null,
): boolean {
  if (isAtLevelGap(row, side)) return true;
  const ref = asOfCivilDate(asOf);
  if (!ref) return false;
  return sideLastTouchDate(row as Range52Row, side) === ref;
}

/** High-side badge predicate: touched the 52-week high on the snapshot date, or closing at it. */
export function isNewHighToday(row: MarketRow, asOf?: string | null): boolean {
  return isAtLevelToday(row, "high", asOf);
}

/** Rows at the selected level today (see `isAtLevelToday`); the At-high/[At-low] preset filter. */
export function filterAtLevelToday<T extends MarketRow>(
  rows: readonly T[],
  side: Range52Side = "high",
  asOf?: string | null,
): T[] {
  return [...(rows ?? [])].filter((row) => isAtLevelToday(row, side, asOf));
}

/** Tooltip behind the "New high today" badge, naming the actual snapshot date when touch-driven. */
export function newHighBadgeTitle(row: MarketRow, asOf?: string | null): string {
  const touch = sideLastTouchDate(row as Range52Row, "high");
  const ref = asOfCivilDate(asOf);
  if (touch !== null && ref !== null && touch === ref) {
    const plain = formatPlainDate(touch);
    return plain
      ? `New high today · touched the 52-week high on ${plain} (snapshot date)`
      : "New high today · touched the 52-week high on the snapshot date";
  }
  return "New high today · at the 52-week high (0.0% gap)";
}

const PLAIN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-12-01` → `1 Dec`; null/invalid → null. Pure formatting of a delivered civil date. */
export function formatPlainDate(civil: string | null | undefined): string | null {
  if (!civil || !isValidCivilDate(civil)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(civil);
  return match ? `${Number(match[3])} ${PLAIN_MONTHS[Number(match[2]) - 1]}` : null;
}

/**
 * The one plain-language recency statement for a row, from the selected side's
 * delivered touch DATE. `days_ago` is calendar days since that side's last
 * touch (one unit end-to-end: trading/week52 contract), so it is printed as
 * plain days in the technical tooltips and never reinterpreted as sessions
 * here. The wording is "last touched {date}" even when the touch date equals
 * the snapshot as-of date: that equality names the last-touch DATE, not the
 * close — the snapshot close can sit well away from the level (e.g. "% above
 * low"), so "touched at close" contradicted the row's own distance.
 */
export function selectedTouchStatement(
  row: Range52Row,
  side: Range52Side,
  asOf?: string | null,
): string {
  const sideName = side === "high" ? "High" : "Low";
  const date = sideLastTouchDate(row, side);
  if (!date) return `No dated ${side} touch`;
  const plain = formatPlainDate(date);
  if (!plain) return `No dated ${side} touch`;
  return date === asOfCivilDate(asOf)
    ? `${sideName} last touched · ${plain}`
    : `${sideName} last touched ${plain}`;
}

/** Both sides' last-touch dates, compact: `H 15 Oct · L 18 Nov`, n/a per missing side. */
export function bothTouchesText(row: Range52Row): string {
  const high = formatPlainDate(sideLastTouchDate(row, "high")) ?? "n/a";
  const low = formatPlainDate(sideLastTouchDate(row, "low")) ?? "n/a";
  return `H ${high} · L ${low}`;
}

/**
 * Timeline windows are a CALENDAR-DAY partition of the selected side's exact
 * touch date against the snapshot as-of date — never trading sessions (the UI
 * owns no session/holiday calendar, and bulk as-of can fall on a Saturday
 * after Friday's close). Buckets are disjoint and exhaustive over dated rows
 * plus undated: atClose (0–1 calendar days before as-of, labelled with its
 * actual date range), recent7 (2–7), recent30 (8–29), older30 (30+), undated.
 * With no usable as-of, dated rows fall in older30 for counting only; the
 * view guards filtering off in that case.
 */
export type Range52DateWindow = "atClose" | "recent7" | "recent30" | "older30" | "undated" | "all";
export type Range52DateBucket = Exclude<Range52DateWindow, "all">;

function shiftCivilDate(key: string, deltaDays: number): string {
  const date = new Date(civilDateMs(key) + deltaDays * 86_400_000);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function dateWindowForTouch(
  touchDate: string | null | undefined,
  asOf: string | null | undefined,
): Range52DateBucket {
  const touch = normalizeRange52Date(touchDate);
  if (!touch) return "undated";
  const ref = asOfCivilDate(asOf);
  if (!ref) return "older30";
  const diffDays = Math.round((civilDateMs(ref) - civilDateMs(touch)) / 86_400_000);
  if (diffDays <= 1) return "atClose";
  if (diffDays <= 7) return "recent7";
  if (diffDays < 30) return "recent30";
  return "older30";
}

export function filterByDateWindow<T extends Range52Row>(
  rows: readonly T[],
  side: Range52Side,
  window: Range52DateWindow,
  asOf: string | null | undefined,
): T[] {
  if (window === "all") return [...(rows ?? [])];
  return [...(rows ?? [])].filter(
    (row) => dateWindowForTouch(sideLastTouchDate(row as Range52Row, side), asOf) === window,
  );
}

export function dateWindowCounts(
  rows: readonly Range52Row[],
  side: Range52Side,
  asOf: string | null | undefined,
): Record<Range52DateWindow, number> {
  const counts: Record<Range52DateWindow, number> = {
    atClose: 0,
    recent7: 0,
    recent30: 0,
    older30: 0,
    undated: 0,
    all: (rows ?? []).length,
  };
  for (const row of rows ?? []) {
    counts[dateWindowForTouch(sideLastTouchDate(row, side), asOf)] += 1;
  }
  return counts;
}

/** `2026-12-05` (Sat) → `At close · 4–5 Dec`; `2026-12-01` → `At close · 30 Nov–1 Dec`; no as-of → `At close`. */
export function atCloseWindowLabel(asOf: string | null | undefined): string {
  const ref = asOfCivilDate(asOf);
  if (!ref) return "At close";
  const start = shiftCivilDate(ref, -1);
  const startPlain = formatPlainDate(start);
  const refPlain = formatPlainDate(ref);
  if (!startPlain || !refPlain) return "At close";
  const sameMonth = start.slice(0, 7) === ref.slice(0, 7);
  const range = sameMonth
    ? `${Number(start.slice(8, 10))}–${refPlain}`
    : `${startPlain}–${refPlain}`;
  return `At close · ${range}`;
}

export function touchDateBuckets(
  rows: readonly Range52Row[],
  side: Range52Side,
  asOf?: string | null,
): Range52TouchBucket[] {
  const ref = normalizeRange52Date(asOf);
  const refMs = ref ? civilDateMs(ref) : null;
  const counts = new Map<string, number>();
  for (const row of rows ?? []) {
    const date = sideLastTouchDate(row, side);
    if (!date) continue;
    if (refMs !== null && civilDateMs(date) > refMs) continue;
    counts.set(date, (counts.get(date) ?? 0) + 1);
  }
  const dates = [...counts.keys()].sort((a, b) => civilDateMs(b) - civilDateMs(a));
  return dates.map((date) => ({ date, count: counts.get(date) as number }));
}

export function filterByTouchDate<T extends Range52Row>(
  rows: readonly T[],
  side: Range52Side,
  date: string | null | undefined,
): T[] {
  const target = normalizeRange52Date(date);
  if (!target) return [];
  return [...(rows ?? [])].filter(
    (row) => sideLastTouchDate(row as Range52Row, side) === target,
  );
}

export function filterByTouchWindow<T extends Range52Row>(
  rows: readonly T[],
  side: Range52Side,
  window: Range52TouchWindow,
  asOf: string | null | undefined,
): T[] {
  const ref = normalizeRange52Date(asOf);
  return [...(rows ?? [])].filter((row) => {
    const touchDate = sideLastTouchDate(row as Range52Row, side);
    if (window === "untouched") return touchDate === null;
    if (!touchDate) return false;
    if (window === "all") return true;
    if (!ref) return false;
    const diffDays = Math.round((civilDateMs(ref) - civilDateMs(touchDate)) / 86_400_000);
    if (diffDays < 0) return false;
    switch (window) {
      case "today":
        return diffDays === 0;
      case "yesterday":
        return diffDays === 1;
      case "last7":
        return diffDays < 7;
      case "last30":
        return diffDays < 30;
      case "30d+":
        return diffDays >= 30;
      default:
        return true;
    }
  });
}

export function sortByTouchThenDistance<T extends Range52Row>(
  rows: readonly T[],
  side: Range52Side,
): T[] {
  // Decorate once: parsing touch dates inside the comparator is O(n log n) work
  // and dominates the 2,792-row case. Civil-date ms and distance are precomputed
  // so the sort itself only compares numbers.
  const decorated = [...(rows ?? [])].map((row, index) => {
    const touch = sideLastTouchDate(row as Range52Row, side);
    return {
      row,
      index,
      touch,
      touchMs: touch ? civilDateMs(touch) : null,
      distance: distanceAbsPct(row as unknown as MarketRow, side),
    };
  });
  decorated.sort((a, b) => {
    const aHas = a.touchMs !== null;
    const bHas = b.touchMs !== null;
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && bHas) {
      const dateDiff = (b.touchMs as number) - (a.touchMs as number);
      if (dateDiff !== 0) return dateDiff;
    }
    const av = a.distance;
    const bv = b.distance;
    if (av === null && bv === null) {
      const as = String((a.row as { symbol?: unknown }).symbol ?? "");
      const bs = String((b.row as { symbol?: unknown }).symbol ?? "");
      if (as !== bs) return as.localeCompare(bs);
      return a.index - b.index;
    }
    if (av === null) return 1;
    if (bv === null) return -1;
    if (av !== bv) return av - bv;
    const as = String((a.row as { symbol?: unknown }).symbol ?? "");
    const bs = String((b.row as { symbol?: unknown }).symbol ?? "");
    if (as !== bs) return as.localeCompare(bs);
    return a.index - b.index;
  });
  return decorated.map((entry) => entry.row);
}

/** True when the selected side has a dated touch in the merged bulk data (exact touch date, not days_ago). */
export function hasTouchData(row: MarketRow, side: Range52Side = "high"): boolean {
  return sideLastTouchDate(row as Range52Row, side) !== null;
}

/** Selected-side coverage, used by the toolbar count and the default filter. */
export function touchCoverage(rows: MarketRow[], side: Range52Side = "high") {
  const known = rows.filter((row) => hasTouchData(row, side)).length;
  return { known, missing: rows.length - known, total: rows.length };
}

/** Untouched means strictly older than the threshold; unknown never passes. */
export function filterTouchRows(
  rows: Range52Row[],
  filter: Range52TouchFilter,
  side: Range52Side = "high",
): Range52Row[] {
  const option = RANGE52_TOUCH_FILTERS.find((item) => item.id === filter);
  if (!option) return rows;

  // Known/any pass-through (no threshold logic)
  if (option.known) return rows.filter((row) => hasTouchData(row, side));
  if (option.id === "any") return rows;

  // Latest-side filters: use latestTouch() to determine which side was touched most recently
  if (option.id === "latestHigh") {
    return rows.filter((row) => {
      const lt = latestTouch(row);
      return lt !== null && lt.side === "high";
    });
  }
  if (option.id === "latestLow") {
    return rows.filter((row) => {
      const lt = latestTouch(row);
      return lt !== null && lt.side === "low";
    });
  }

  // Recent filters: latest touch on either side within threshold days
  if (option.id === "recent10" || option.id === "recent30") {
    const threshold = option.threshold ?? 0;
    return rows.filter((row) => {
      const lt = latestTouch(row);
      return lt !== null && lt.days <= threshold;
    });
  }

  // Untouched thresholds (existing behavior)
  if (option.threshold !== null) {
    const threshold = option.threshold;
    return rows.filter((row) => {
      if (option.both) {
        return (
          row.highDaysAgo !== null &&
          row.lowDaysAgo !== null &&
          row.highDaysAgo > threshold &&
          row.lowDaysAgo > threshold
        );
      }
      const days = sideDaysAgo(row, side);
      return days !== null && days > threshold;
    });
  }

  return rows;
}

export function applyRange52Filters(
  rows: Range52Row[],
  options: { distance: Range52Filter; touch: Range52TouchFilter; side: Range52Side },
): Range52Row[] {
  return filterDistanceRows(filterTouchRows(rows, options.touch, options.side), options.distance, options.side);
}

type BulkAsOfMeta = Pick<Week52BulkResponse, "as_of_min" | "as_of_max" | "as_of_mixed">;

/**
 * True when a bulk payload's rows carry more than one session. The explicit
 * flag wins; min/max disagreement alone also counts so legacy payloads that
 * only gained the bounds (or only the flag) are still read honestly.
 */
export function bulkAsOfMixed(bulk?: BulkAsOfMeta | null): boolean {
  if (!bulk) return false;
  if (bulk.as_of_mixed === true) return true;
  const min = asOfCivilDate(bulk.as_of_min);
  const max = asOfCivilDate(bulk.as_of_max);
  return min !== null && max !== null && min !== max;
}

/**
 * `2026-12-02` → `Levels · 2 Dec`; an absent/invalid stamp reads n/a.
 * Formatting goes through asOfCivilDate + formatPlainDate — the SAME canonical
 * plain date as the "as of …" note and the group headers — instead of slicing
 * the raw stamp, which disagreed with them on ISO instants and zero-padding.
 * A mixed bulk payload appends the newest session it runs to
 * (`Levels · 2 Dec · mixed to 4 Dec`): the base date is the conservative
 * oldest session, so the chip never claims the newest date for every row.
 */
export function freshnessLabel(
  asOf: string | null | undefined,
  bulk?: BulkAsOfMeta | null,
): string {
  const plain = formatPlainDate(asOfCivilDate(asOf));
  const base = plain ? `Levels · ${plain}` : "Levels · n/a";
  if (!bulkAsOfMixed(bulk)) return base;
  const maxPlain = formatPlainDate(asOfCivilDate(bulk?.as_of_max));
  return maxPlain && maxPlain !== plain ? `${base} · mixed to ${maxPlain}` : `${base} · mixed dates`;
}

const touchDate = (date: string | null): string => date ?? "n/a";
const formatDays = (days: number): string => `${days} ${days === 1 ? "day" : "days"}`;
const touchDays = (days: number | null): string => (days === null ? "n/a" : formatDays(days));

/** `H 5 days · 2026-11-25 / L 171 days · 2026-03-23`, with n/a for missing sides. */
export function touchLine(row: Range52Row): string {
  return (
    `H ${touchDays(row.highDaysAgo)} · ${touchDate(row.highLastTouch)} / ` +
    `L ${touchDays(row.lowDaysAgo)} · ${touchDate(row.lowLastTouch)}`
  );
}

/**
 * Returns the side ("high" | "low") with the smallest non-null calendar
 * days-ago, plus its days and date. Tie → high. Null when neither side has
 * data. Both sides are delivered in the same unit, so comparing them is valid.
 */
export function latestTouch(row: Range52Row): { side: "high" | "low"; days: number; date: string } | null {
  const high = row.highDaysAgo;
  const low = row.lowDaysAgo;

  if (high === null && low === null) return null;
  if (high !== null && low === null) return { side: "high", days: high, date: row.highLastTouch ?? "n/a" };
  if (low !== null && high === null) return { side: "low", days: low, date: row.lowLastTouch ?? "n/a" };

  // Both present (non-null after checks above): pick smaller days; tie → high
  const h = high as number;
  const l = low as number;
  return h <= l
    ? { side: "high", days: h, date: row.highLastTouch ?? "n/a" }
    : { side: "low", days: l, date: row.lowLastTouch ?? "n/a" };
}

/** Compact text: `Latest H 5 days` / `Latest L 22 days` / `Latest n/a`. */
export function latestTouchText(row: Range52Row): string {
  const lt = latestTouch(row);
  if (!lt) return "No dated touch";
  return `Latest ${lt.side === "high" ? "H" : "L"} ${formatDays(lt.days)}`;
}

export function touchTooltip(row: Range52Row): string {
  const count = (value: number | null) => (value === null ? "n/a" : `${value}`);
  return (
    `H ${touchDays(row.highDaysAgo)} · ${touchDate(row.highLastTouch)} · ${count(row.highTouches)} touches` +
    ` · L ${touchDays(row.lowDaysAgo)} · ${touchDate(row.lowLastTouch)} · ${count(row.lowTouches)} touches`
  );
}

const MIN_POINT_SIZE = 7;
const MAX_POINT_SIZE = 26;
const QUADRANT_DISTANCE_MAX = 20;
const QUADRANT_DAYS_MAX = 365;

/** Nice y-axis ceilings for days-since-touch; the axis fits the plotted data. */
const QUADRANT_Y_MAX_STEPS = [30, 60, 90, 120, 180, 270, 365] as const;

/**
 * Data-driven y-max: the smallest nice ceiling at or above the largest
 * plotted age (365 cap, 30 floor). A <=90d snapshot gets a 90d axis instead
 * of wasting three quarters of the plot on empty 90-365d headroom, which
 * also un-compresses the label cluster near the x-axis.
 */
export function quadrantYMax(maxDays: number): number {
  const value = finite(maxDays) && maxDays > 0 ? maxDays : 0;
  for (const step of QUADRANT_Y_MAX_STEPS) {
    if (value <= step) return step;
  }
  return QUADRANT_DAYS_MAX;
}

/** Area ∝ √market cap; a null/unusable cap gets a fixed marker instead of NaN. */
export function range52PointSize(cap: number | null | undefined, maxCap: number): number {
  if (!finite(cap) || cap <= 0) return MIN_POINT_SIZE;
  const peak = finite(maxCap) && maxCap > 0 ? maxCap : cap;
  return MIN_POINT_SIZE + (MAX_POINT_SIZE - MIN_POINT_SIZE) * Math.sqrt(Math.max(0, Math.min(1, cap / peak)));
}

interface Range52Point {
  name: string;
  sym: string;
  symbol: string;
  logoid?: string | null;
  company: string;
  value: [number, number];
  distance: number;
  days: number;
  high: number;
  low: number;
  close: number;
  highDistance: number | null;
  lowDistance: number | null;
  highLastTouch: string | null;
  lowLastTouch: string | null;
  highDaysAgo: number | null;
  lowDaysAgo: number | null;
  highTouches: number | null;
  lowTouches: number | null;
  cap: number | null;
  symbolSize: number;
  itemStyle: { color: string };
}

const hasQuadrantData = (row: Range52Row, side: Range52Side): boolean =>
  distancePct(row, side) !== null && sideDaysAgo(row, side) !== null;

/** Rows with both a finite selected-side distance and a finite touch age. */
export function selectRange52Points(rows: Range52Row[], side: Range52Side = "high") {
  const eligible = rows.filter((row) => hasQuadrantData(row, side));
  // A point is only plotted inside the fixed 0-20 / 0-365 axes. Rows beyond
  // those limits are counted separately instead of being stacked on an edge.
  const plottedRows = eligible.filter((row) => {
    const distance = distancePct(row, side) ?? 0;
    const days = sideDaysAgo(row, side) ?? 0;
    return Math.abs(distance) <= QUADRANT_DISTANCE_MAX && days <= QUADRANT_DAYS_MAX;
  });
  const beyondDistance = eligible.filter((row) => {
    const distance = distancePct(row, side) ?? 0;
    return Math.abs(distance) > QUADRANT_DISTANCE_MAX;
  }).length;
  const beyondDays = eligible.filter((row) => {
    const distance = distancePct(row, side) ?? 0;
    const days = sideDaysAgo(row, side) ?? 0;
    return Math.abs(distance) <= QUADRANT_DISTANCE_MAX && days > QUADRANT_DAYS_MAX;
  }).length;
  const maxCap = Math.max(0, ...plottedRows.map((row) => (finite(row.marketCapCr) ? row.marketCapCr : 0)));
  // Bubble-radius peak: √cap is already compressive, but one mega-cap still
  // pins every other bubble to the minimum. Robust ceiling keeps the rest
  // distinguishable; a capped bubble draws at the maximum radius while its
  // tooltip/point key keep the true cap.
  const sizePeak = Math.max(0, robustScaleMax(plottedRows.map((row) => (finite(row.marketCapCr) ? row.marketCapCr : 0))) ?? 0);
  const top40Symbols = new Set(
    [...plottedRows]
      .sort((a, b) => (finite(b.marketCapCr) ? b.marketCapCr : 0) - (finite(a.marketCapCr) ? a.marketCapCr : 0))
      .slice(0, 40)
      .map((row) => row.symbol),
  );
  const color = side === "high" ? VIZ_UP : VIZ_DOWN;
  const points: Range52Point[] = plottedRows.map((row) => {
    const distance = distancePct(row, side) ?? 0;
    const days = sideDaysAgo(row, side) ?? 0;
    const cap = finite(row.marketCapCr) && row.marketCapCr > 0 ? row.marketCapCr : null;
    const bareSymbol = displaySymbol(row.symbol);
    const isImagePoint =
      top40Symbols.has(row.symbol) &&
      (hasLogo(row.logoid) || /^[A-Za-z0-9-]+$/.test(bareSymbol));
    const logoPath = hasLogo(row.logoid)
      ? logoUrl(row.logoid as string)
      : symbolLogoUrl(bareSymbol);
    const logoHref = isImagePoint
      ? (typeof window !== "undefined"
          ? new URL(logoPath, window.location.origin).href
          : logoPath)
      : "";
    return {
      name: row.symbol,
      sym: row.symbol,
      symbol: isImagePoint ? "image://" + logoHref : "circle",
      logoid: row.logoid ?? null,
      company: row.name || displaySymbol(row.symbol),
      value: [Math.abs(distance), days],
      distance,
      days,
      high: finite(row.high52w) ? row.high52w : 0,
      low: finite(row.low52w) ? row.low52w : 0,
      close: finite(row.close) ? row.close : 0,
      highDistance: toHighPct(row),
      lowDistance: toLowPct(row),
      highLastTouch: row.highLastTouch,
      lowLastTouch: row.lowLastTouch,
      highDaysAgo: row.highDaysAgo,
      lowDaysAgo: row.lowDaysAgo,
      highTouches: row.highTouches,
      lowTouches: row.lowTouches,
      cap,
      symbolSize: isImagePoint ? 18 : range52PointSize(cap, sizePeak),
      itemStyle: { color },
    };
  });
  const yMax = quadrantYMax(
    Math.max(0, ...plottedRows.map((row) => sideDaysAgo(row, side) ?? 0)),
  );
  return {
    points,
    eligible,
    plotted: points.length,
    missing: rows.length - eligible.length,
    beyondDistance,
    beyondDays,
    yMax,
    sizePeak,
    sizeCapped: sizePeak < maxCap,
  };
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) => {
    const escaped: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return escaped[ch] ?? ch;
  });

const level = (value: number): string => (finite(value) && value !== 0 ? value.toFixed(2) : "n/a");
const pct = (value: number | null): string => (value === null ? "n/a" : formatSignedPct(value));
const daysText = (days: number | null): string => (days === null ? "n/a" : formatDays(days));
const touchCount = (count: number | null): string => (count === null ? "n/a" : `${count}`);

type QuadrantLabelPoint = {
  sym: string;
  cap: number | null;
  value: [number, number];
  symbolSize?: number;
};

/** Cap rank order shared by numbers, placements and the point key: cap desc, symbol asc. */
function quadrantRankOrder<T extends QuadrantLabelPoint>(points: readonly T[]): T[] {
  return [...points].sort((a, b) => (b.cap ?? 0) - (a.cap ?? 0) || a.sym.localeCompare(b.sym));
}

/**
 * 1-based point-key numbers by cap rank. Every plotted point gets one, so the
 * point key (and any number label) resolves without hover.
 */
export function quadrantPointNumbers(
  points: readonly QuadrantLabelPoint[],
): Map<string, number> {
  const numbers = new Map<string, number>();
  quadrantRankOrder(points).forEach((point, index) => {
    if (!numbers.has(point.sym)) numbers.set(point.sym, index + 1);
  });
  return numbers;
}

export interface Range52QuadrantLegendEntry {
  number: number;
  sym: string;
  label: string;
}

/** Point-key entries in number order, capped for rendering; `total` is the plotted count. */
export function quadrantLegendEntries(
  points: readonly QuadrantLabelPoint[],
  limit = 120,
): { entries: Range52QuadrantLegendEntry[]; total: number } {
  const numbers = quadrantPointNumbers(points);
  const entries = quadrantRankOrder(points)
    .map((point) => ({
      number: numbers.get(point.sym) ?? 0,
      sym: point.sym,
      label: displaySymbol(point.sym),
    }))
    .filter((entry) => entry.number > 0)
    .slice(0, Math.max(0, Math.trunc(limit)));
  return { entries, total: points.length };
}

export type QuadrantLabelPosition = "right" | "top" | "left" | "bottom";

export interface QuadrantLabelPlacement {
  text: string;
  kind: "symbol" | "number";
  position: QuadrantLabelPosition;
  /** Chip-centre offset in planning px from the point centre, only when the
   * chip is displaced beyond its adjacent slot (narrow clusters); absent =
   * adjacent to the point. The builder renders it as an ECharts label offset
   * and draws a leader line from the point to the chip. */
  offset?: [number, number];
}

// Estimated plot boxes (px) the greedy placer steers by. The canvas flexes to
// its panel, so these are planning sizes, not layout: wide plots label by
// symbol, narrow plots by short point-key numbers (long symbols were struck
// through by neighbouring dots at 390px). Dense plots label only the highest
// caps — the point key still lists every plotted point. The wide box tracks
// the real 1600px canvas (the 460px-capped quadrant at panel width), not an
// idealised 1200x600: planning on a larger box than the render let chips
// that "cleared" in planning overlap in the cluster.
const QUADRANT_PLOT_WIDE = { width: 1000, height: 420 } as const;
// Narrow planning box tracks the real 390px plot area, measured on the
// range52-quadrant-high-390 frame: grid x 64→323 (~259px wide), 80d line to
// x-axis ~63px tall for a 90d axis. Planning slightly UNDER both real axes
// (255x58) so render-time centre separations are >= planned ones. The old
// 270x115 box overstated height ~1.8x: chips that cleared in planning by a
// few px overlapped in the render, and adjacent-only slots then dropped
// the rest of the cluster to the key with no on-plot trace.
export const QUADRANT_PLOT_NARROW = { width: 255, height: 58 } as const;
// Displaced-chip search (narrow only): candidate chip centres on an 11px
// grid around the point (half-chip stagger, so a chip can slot into the gap
// between two placed chips), nearest first, processed in cap-rank order —
// deterministic per (points, narrow), never random per render. The grid
// reaches +-264px, across the whole narrow plot.
const QUADRANT_DISPLACE_STEP_PX = 11;
const QUADRANT_DISPLACE_MAX_STEPS = 24;
const QUADRANT_MAX_LABELLED = 80;
const QUADRANT_LABEL_POSITIONS: readonly QuadrantLabelPosition[] = ["right", "top", "left", "bottom"];
const QUADRANT_LABEL_HEIGHT_PX = 18;

interface LabelBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function quadrantLabelBox(
  position: QuadrantLabelPosition,
  cx: number,
  cy: number,
  radius: number,
  width: number,
  // Extra outward shift in px beyond the adjacent slot (displaced chips).
  extra = 0,
): LabelBox {
  const h = QUADRANT_LABEL_HEIGHT_PX;
  const gap = radius + 3 + extra;
  switch (position) {
    case "left":
      return { x1: cx - gap, x0: cx - gap - width, y0: cy - h / 2, y1: cy + h / 2 };
    case "top":
      return { y1: cy - gap, y0: cy - gap - h, x0: cx - width / 2, x1: cx + width / 2 };
    case "bottom":
      return { y0: cy + gap, y1: cy + gap + h, x0: cx - width / 2, x1: cx + width / 2 };
    default:
      return { x0: cx + gap, x1: cx + gap + width, y0: cy - h / 2, y1: cy + h / 2 };
  }
}

const boxesOverlap = (a: LabelBox, b: LabelBox): boolean =>
  a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

interface LeaderSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Segment–AABB intersection (Liang–Barsky clip), bbox-rejected first. */
function segmentIntersectsBox(seg: LeaderSegment, box: LabelBox): boolean {
  if (
    Math.max(seg.x1, seg.x2) < box.x0 ||
    Math.min(seg.x1, seg.x2) > box.x1 ||
    Math.max(seg.y1, seg.y2) < box.y0 ||
    Math.min(seg.y1, seg.y2) > box.y1
  ) {
    return false;
  }
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return (
    clip(-dx, seg.x1 - box.x0) &&
    clip(dx, box.x1 - seg.x1) &&
    clip(-dy, seg.y1 - box.y0) &&
    clip(dy, box.y1 - seg.y1)
  );
}

/**
 * Collision-aware direct labels for every (labelled) point, highest cap first.
 * Wide: a point gets its symbol when a chip box on one of the four sides
 * clears already-placed chips AND every other point marker; failing that the
 * chip may cover dots (its backing fill keeps it readable) but never another
 * chip; failing that it falls back to its point-key number. Narrow: points
 * get their number steered around neighbours — adjacent slots first, then
 * displaced grid slots further out (carrying a leader offset), so a dense
 * cluster fans its chips into free plot space instead of dropping them;
 * a chip is dropped only when no grid slot fits clear of placed chips.
 * Wide last resort picks the least-colliding side so identity is never dropped.
 */
export function quadrantLabelPlacements(
  points: readonly QuadrantLabelPoint[],
  narrow = false,
): Map<string, QuadrantLabelPlacement> {
  const plot = narrow ? QUADRANT_PLOT_NARROW : QUADRANT_PLOT_WIDE;
  const numbers = quadrantPointNumbers(points);
  // Plan on the same data-driven y-max the axis renders with, so a <=90d
  // cluster is spread over the plot instead of compressed into its bottom.
  const yMax = quadrantYMax(Math.max(0, ...points.map((point) => point.value[1])));
  const centres = points.map((point) => ({
    sym: point.sym,
    x: (point.value[0] / QUADRANT_DISTANCE_MAX) * plot.width,
    y: plot.height - (point.value[1] / yMax) * plot.height,
    r: Math.max(4, (point.symbolSize ?? 14) / 2),
  }));
  const placed: LabelBox[] = [];
  // Displaced leaders (point centre → chip centre), registered as placed so
  // later chips steer clear of them and later leaders steer clear of chips:
  // ECharts draws markLines over labels, so a leader crossing a chip strikes
  // through its number (freeze frame: chip 3 under SBIN/ONGC leaders).
  const placedLeaders: LeaderSegment[] = [];
  const placements = new Map<string, QuadrantLabelPlacement>();

  const hitsPoint = (box: LabelBox, selfSym: string): boolean =>
    centres.some(
      (other) =>
        other.sym !== selfSym &&
        boxesOverlap(box, { x0: other.x - other.r, x1: other.x + other.r, y0: other.y - other.r, y1: other.y + other.r }),
    );
  const hitsPlaced = (box: LabelBox): boolean => placed.some((other) => boxesOverlap(box, other));
  // A leader only obscures a chip if it crosses the glyph area (the number
  // itself, inset from the chip rect) — clipping a corner is harmless and
  // treating the whole rect as occupied starves late-ranked points.
  const glyphBox = (box: LabelBox): LabelBox => ({
    x0: box.x0 + 4,
    y0: box.y0 + 3,
    x1: box.x1 - 4,
    y1: box.y1 - 3,
  });
  const hitsLeader = (box: LabelBox): boolean => {
    const glyph = glyphBox(box);
    return placedLeaders.some((seg) => segmentIntersectsBox(seg, glyph));
  };
  // Narrow only: the glyph must not cross the axis lines/tick labels at
  // the bottom/left/right (≥2px inset) — freeze chip 9 spilled 6px past
  // the bottom bound onto the axis line and vanished. The top bound allows
  // ≤6px into the empty top margin: chips 6/10/12 glyphs there were read
  // fine in the freeze frame, and a strict top inset starves late ranks.
  const glyphInsidePlot = (box: LabelBox): boolean => {
    const g = glyphBox(box);
    return g.x0 >= 2 && g.y0 >= -6 && g.x1 <= plot.width - 2 && g.y1 <= plot.height - 2;
  };
  // Chips may spill into the chart margins (grid insets + axis labels live
  // there): without this, every days=0 point on the x-axis lost its
  // right/left/bottom sides and all labels piled onto "top".
  const inBounds = (box: LabelBox): boolean =>
    box.x0 >= -16 && box.x1 <= plot.width + 28 && box.y0 >= -24 && box.y1 <= plot.height + 20;

  const tryPlace = (
    point: QuadrantLabelPoint,
    centre: { x: number; y: number; r: number },
    text: string,
    pointClear: boolean,
    extra = 0,
  ): { position: QuadrantLabelPosition; box: LabelBox; extra: number; offset: [number, number] } | null => {
    const width = Math.ceil(text.length * 6.5) + 10;
    // Narrow chips must clear placed chips and every other point with 2px
    // of air on each side: the render plot is a few px smaller than this
    // planning box, and unpadded clearance still collided at the left edge.
    const pad = narrow ? 2 : 0;
    for (const position of QUADRANT_LABEL_POSITIONS) {
      const box = quadrantLabelBox(position, centre.x, centre.y, centre.r, width, extra);
      const checkBox: LabelBox = pad
        ? { x0: box.x0 - pad, x1: box.x1 + pad, y0: box.y0 - pad, y1: box.y1 + pad }
        : box;
      if (!inBounds(box) || hitsPlaced(checkBox) || hitsLeader(checkBox)) continue;
      if (narrow && !glyphInsidePlot(box)) continue;
      if (pointClear && hitsPoint(checkBox, point.sym)) continue;
      return {
        position,
        box,
        extra,
        offset: [(box.x0 + box.x1) / 2 - centre.x, (box.y0 + box.y1) / 2 - centre.y],
      };
    }
    return null;
  };

  // Narrow only: fan the chip into the nearest grid slot that clears placed
  // chips (and, in the point-clear pass, every other dot). The candidate
  // list is built once (nearest-first, angle tie-break) and shared by all
  // points; points arrive in cap-rank order, so placement is deterministic.
  const displacedCandidates: Array<[number, number]> = [];
  if (narrow) {
    for (let iy = -QUADRANT_DISPLACE_MAX_STEPS; iy <= QUADRANT_DISPLACE_MAX_STEPS; iy++) {
      for (let ix = -QUADRANT_DISPLACE_MAX_STEPS; ix <= QUADRANT_DISPLACE_MAX_STEPS; ix++) {
        if (ix === 0 && iy === 0) continue;
        displacedCandidates.push([ix * QUADRANT_DISPLACE_STEP_PX, iy * QUADRANT_DISPLACE_STEP_PX]);
      }
    }
    displacedCandidates.sort((a, b) => {
      const da = a[0] * a[0] + a[1] * a[1];
      const db = b[0] * b[0] + b[1] * b[1];
      return da - db || Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]);
    });
  }
  const tryDisplaced = (
    point: QuadrantLabelPoint,
    centre: { x: number; y: number; r: number },
    text: string,
    pointClear: boolean,
  ): { position: QuadrantLabelPosition; box: LabelBox; extra: number; offset: [number, number] } | null => {
    const width = Math.ceil(text.length * 6.5) + 10;
    const h = QUADRANT_LABEL_HEIGHT_PX;
    const ownDot: LabelBox = {
      x0: centre.x - centre.r,
      x1: centre.x + centre.r,
      y0: centre.y - centre.r,
      y1: centre.y + centre.r,
    };
    for (const [dx, dy] of displacedCandidates) {
      // The chip centre must stay inside the plot: the leader line's
      // endpoint is that centre in data coords, and ECharts drops a
      // markLine whose endpoint falls outside the axes (390 evidence:
      // chips 9/11 fanned into the margins and lost their leaders).
      // The chip box may still spill into the margins (labels render
      // there); only the centre is constrained.
      const ccx = centre.x + dx;
      const ccy = centre.y + dy;
      if (ccx < 0 || ccx > plot.width || ccy < 0 || ccy > plot.height) continue;
      const box: LabelBox = {
        x0: centre.x + dx - width / 2,
        x1: centre.x + dx + width / 2,
        y0: centre.y + dy - h / 2,
        y1: centre.y + dy + h / 2,
      };
      if (!inBounds(box) || boxesOverlap(box, ownDot)) continue;
      if (!glyphInsidePlot(box)) continue;
      const checkBox: LabelBox = { x0: box.x0 - 2, x1: box.x1 + 2, y0: box.y0 - 2, y1: box.y1 + 2 };
      if (hitsPlaced(checkBox) || hitsLeader(checkBox)) continue;
      // This chip's own leader must not strike through an earlier chip.
      const ownLeader: LeaderSegment = { x1: centre.x, y1: centre.y, x2: ccx, y2: ccy };
      if (placed.some((other) => segmentIntersectsBox(ownLeader, glyphBox(other)))) {
        continue;
      }
      if (pointClear && hitsPoint(checkBox, point.sym)) continue;
      const position: QuadrantLabelPosition =
        Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "right" : "left") : dy < 0 ? "top" : "bottom";
      return { position, box, extra: 1, offset: [dx, dy] };
    }
    return null;
  };

  // Last resort (narrow): every clean slot is gone, so take the candidate
  // whose glyph crossings (own leader over placed chips + placed leaders
  // over this glyph) are fewest, nearest first on ties. Chip-chip overlap
  // and centre-inside-plot stay hard rules — a struck-through chip beats a
  // dropped one, and the graded fixture never reaches this stage.
  const tryLeastCrossing = (
    point: QuadrantLabelPoint,
    centre: { x: number; y: number; r: number },
    text: string,
  ): { position: QuadrantLabelPosition; box: LabelBox; extra: number; offset: [number, number] } | null => {
    const width = Math.ceil(text.length * 6.5) + 10;
    const h = QUADRANT_LABEL_HEIGHT_PX;
    const ownDot: LabelBox = {
      x0: centre.x - centre.r,
      x1: centre.x + centre.r,
      y0: centre.y - centre.r,
      y1: centre.y + centre.r,
    };
    let best: { position: QuadrantLabelPosition; box: LabelBox; extra: number; offset: [number, number]; score: number } | null = null;
    for (const [dx, dy] of displacedCandidates) {
      const ccx = centre.x + dx;
      const ccy = centre.y + dy;
      if (ccx < 0 || ccx > plot.width || ccy < 0 || ccy > plot.height) continue;
      const box: LabelBox = {
        x0: ccx - width / 2,
        x1: ccx + width / 2,
        y0: ccy - h / 2,
        y1: ccy + h / 2,
      };
      if (!inBounds(box) || boxesOverlap(box, ownDot)) continue;
      if (!glyphInsidePlot(box)) continue;
      const checkBox: LabelBox = { x0: box.x0 - 2, x1: box.x1 + 2, y0: box.y0 - 2, y1: box.y1 + 2 };
      if (hitsPlaced(checkBox)) continue;
      const glyph = glyphBox(box);
      let score = placedLeaders.filter((seg) => segmentIntersectsBox(seg, glyph)).length;
      const ownLeader: LeaderSegment = { x1: centre.x, y1: centre.y, x2: ccx, y2: ccy };
      score += placed.filter((other) => segmentIntersectsBox(ownLeader, glyphBox(other))).length;
      if (best === null || score < best.score) {
        const position: QuadrantLabelPosition =
          Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "right" : "left") : dy < 0 ? "top" : "bottom";
        best = { position, box, extra: 1, offset: [dx, dy], score };
        if (score === 0) break;
      }
    }
    return best;
  };

  const leastBad = (
    point: QuadrantLabelPoint,
    centre: { x: number; y: number; r: number },
    text: string,
  ): { position: QuadrantLabelPosition; box: LabelBox; score: number } => {
    const width = Math.ceil(text.length * 6.5) + 10;
    let best: { position: QuadrantLabelPosition; box: LabelBox; score: number } | null = null;
    for (const position of QUADRANT_LABEL_POSITIONS) {
      const box = quadrantLabelBox(position, centre.x, centre.y, centre.r, width);
      const score =
        (inBounds(box) ? 0 : 1000) +
        placed.filter((other) => boxesOverlap(box, other)).length * 100 +
        centres.filter(
          (other) =>
            other.sym !== point.sym &&
            boxesOverlap(box, { x0: other.x - other.r, x1: other.x + other.r, y0: other.y - other.r, y1: other.y + other.r }),
        ).length *
          10;
      if (best === null || score < best.score) best = { position, box, score };
    }
    return best as { position: QuadrantLabelPosition; box: LabelBox; score: number };
  };

  for (const point of quadrantRankOrder(points).slice(0, QUADRANT_MAX_LABELLED)) {
    const centre = centres.find((entry) => entry.sym === point.sym);
    if (!centre) continue;
    const numberText = String(numbers.get(point.sym) ?? "");
    const symbolText = displaySymbol(point.sym);
    let placement: QuadrantLabelPlacement | null = null;
    let box: LabelBox | null = null;
    if (!narrow) {
      const symbolHit =
        tryPlace(point, centre, symbolText, true) ?? tryPlace(point, centre, symbolText, false);
      if (symbolHit) {
        placement = { text: symbolText, kind: "symbol", position: symbolHit.position };
        box = symbolHit.box;
      }
    }
    if (placement === null) {
      // Narrow stages, in order: adjacent point-clear, displaced
      // point-clear, displaced cover-dots (chip backing keeps it readable;
      // the covered dot keeps its own chip elsewhere), then least-crossing
      // displaced. Dropping is the last resort only when no grid slot fits
      // in bounds clear of every
      // placed chip — the point key still lists the point, but its dot can
      // no longer be told apart where dots overlap (hover/click remain).
      // Wide keeps its adjacent point-clear then cover-dots stages.
      const numberHit = narrow
        ? (tryPlace(point, centre, numberText, true) ??
          tryDisplaced(point, centre, numberText, true) ??
          tryDisplaced(point, centre, numberText, false) ??
          tryLeastCrossing(point, centre, numberText))
        : (tryPlace(point, centre, numberText, true) ??
          tryPlace(point, centre, numberText, false));
      if (numberHit) {
        placement = {
          text: numberText,
          kind: "number",
          position: numberHit.position,
          ...(numberHit.extra > 0 ? { offset: numberHit.offset } : {}),
        };
        box = numberHit.box;
      }
    }
    if (placement === null && !narrow) {
      // Wide last resort only: narrow never piles a least-bad chip onto a
      // placed one — its displaced grid slots (above) must clear every placed
      // chip, and the builder disables labelLayout shift/hide at narrow so
      // a displaced chip (and its leader line) is never silently moved.
      const fallback = leastBad(point, centre, numberText);
      placement = { text: numberText, kind: "number", position: fallback.position };
      box = fallback.box;
    }
    if (placement !== null) placements.set(point.sym, placement);
    if (box) placed.push(box);
    if (placement?.offset && box) {
      placedLeaders.push({
        x1: centre.x,
        y1: centre.y,
        x2: (box.x0 + box.x1) / 2,
        y2: (box.y0 + box.y1) / 2,
      });
    }
  }
  return placements;
}

/** A placed chip's box in planning-plot px (see quadrantLabelBoxes). */
export type QuadrantLabelBox = LabelBox;

/**
 * Planning-px chip boxes for every placed point, keyed by symbol. Derived
 * from quadrantLabelPlacements with the same geometry the placer checks, so
 * tests (and the builder's leader lines) can assert/reuse the exact boxes
 * the placer cleared against each other.
 */
export function quadrantLabelBoxes(
  points: readonly QuadrantLabelPoint[],
  narrow = false,
): Map<string, QuadrantLabelBox> {
  const plot = narrow ? QUADRANT_PLOT_NARROW : QUADRANT_PLOT_WIDE;
  const yMax = quadrantYMax(Math.max(0, ...points.map((point) => point.value[1])));
  const placements = quadrantLabelPlacements(points, narrow);
  const boxes = new Map<string, QuadrantLabelBox>();
  for (const point of points) {
    const placement = placements.get(point.sym);
    if (!placement || boxes.has(point.sym)) continue;
    const cx = (point.value[0] / QUADRANT_DISTANCE_MAX) * plot.width;
    const cy = plot.height - (point.value[1] / yMax) * plot.height;
    const r = Math.max(4, (point.symbolSize ?? 14) / 2);
    const width = Math.ceil(placement.text.length * 6.5) + 10;
    boxes.set(
      point.sym,
      placement.offset
        ? {
            x0: cx + placement.offset[0] - width / 2,
            x1: cx + placement.offset[0] + width / 2,
            y0: cy + placement.offset[1] - QUADRANT_LABEL_HEIGHT_PX / 2,
            y1: cy + placement.offset[1] + QUADRANT_LABEL_HEIGHT_PX / 2,
          }
        : quadrantLabelBox(placement.position, cx, cy, r, width),
    );
  }
  return boxes;
}

/**
 * Which points carry a SYMBOL label (vs a point-key number): wide plots steer
 * symbol chips collision-aware for every point; narrow plots use numbers, so
 * the symbol set is empty there by design.
 */
export function quadrantLabelsToShow(
  points: readonly QuadrantLabelPoint[],
  narrow = false,
): Set<string> {
  const placements = quadrantLabelPlacements(points, narrow);
  return new Set(
    [...placements.entries()].filter(([, placement]) => placement.kind === "symbol").map(([sym]) => sym),
  );
}

/**
 * Pure option builder: x = selected-side distance (0–20%), y = calendar days
 * since that side's last touch (0 to the data-driven y-max, capped at 365).
 * Hue names the selected side and area is
 * √market cap. Identity never requires hover: wide plots steer a symbol chip
 * per point (collision-aware, number fallback — see quadrantLabelPlacements)
 * and narrow plots label points with point-key numbers, displaced chips
 * fanned out on leader lines so cluster identity needs no hover; the view's
 * point key lists each number against its symbol.
 */
export function buildRange52QuadrantOption(
  rows: Range52Row[],
  side: Range52Side = "high",
  narrow = false,
) {
  const { points, yMax } = selectRange52Points(rows, side);
  const axisLabel = { color: VIZ_MUTED, fontSize: typeSize("micro") };
  const splitLine = { show: true, lineStyle: { color: VIZ_GRID, type: "dashed" as const } };
  const markLabel = {
    show: !narrow,
    color: VIZ_MUTED,
    fontSize: typeSize("micro"),
    backgroundColor: VIZ_PANEL,
    padding: [2, 4],
    borderRadius: 4,
  };
  const placements = quadrantLabelPlacements(points, narrow);
  const labelledPoints = points.map((point) => {
    const placement = placements.get(point.sym);
    return placement
      ? {
          ...point,
          label: {
            show: true,
            formatter: placement.text,
            // Displaced chips: centre the chip on the point, then shift by
            // the planner offset in px (position "inside" anchors the chip
            // centre exactly, so the offset lands the box the placer cleared).
            ...(placement.offset
              ? { position: "inside" as const, offset: placement.offset }
              : { position: placement.position }),
            color: VIZ_TEXT,
            fontSize: typeSize("micro"),
            backgroundColor: VIZ_PANEL,
            padding: [2, 4],
            borderRadius: 4,
          },
        }
      : point;
  });
  // Leader lines for displaced chips: point coord -> chip-centre data coord
  // (from the planning box the placer cleared). Slips under the dot/chip, so
  // a fanned-out number still traces unambiguously to its point. Offset
  // placements only exist at narrow, so wide options are unchanged.
  const chipBoxes = quadrantLabelBoxes(points, narrow);
  const leaderLineStyle = { color: VIZ_MUTED, width: 1, type: "solid" as const };
  const leaderLines = points.flatMap((point) => {
    const placement = placements.get(point.sym);
    const box = placement?.offset ? chipBoxes.get(point.sym) : undefined;
    if (!placement?.offset || !box) return [];
    const plot = narrow ? QUADRANT_PLOT_NARROW : QUADRANT_PLOT_WIDE;
    const chipX = (((box.x0 + box.x1) / 2) / plot.width) * QUADRANT_DISTANCE_MAX;
    const chipY = yMax * (1 - ((box.y0 + box.y1) / 2) / plot.height);
    return [
      [
        { coord: [point.value[0], point.value[1]] as [number, number], lineStyle: leaderLineStyle, label: { show: false } },
        { coord: [chipX, chipY] as [number, number], lineStyle: leaderLineStyle, label: { show: false } },
      ],
    ];
  });
  return {
    backgroundColor: VIZ_BG,
    animation: false,
    grid: { left: 16, right: 28, top: 24, bottom: 24, containLabel: true },
    tooltip: {
      trigger: "item",
      backgroundColor: VIZ_PANEL,
      borderColor: VIZ_GRID,
      textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
      formatter: (params: { data?: Range52Point }) => {
        const point = params?.data;
        if (!point) return "";
        const logoImg = hasLogo(point.logoid)
          ? `<img src="${logoUrl(point.logoid as string)}" width="16" height="16" loading="lazy" decoding="async" fetchpriority="low" style="vertical-align:middle;margin-right:4px" />`
          : /^[A-Za-z0-9-]+$/.test(displaySymbol(point.sym))
            ? `<img src="${symbolLogoUrl(displaySymbol(point.sym))}" width="16" height="16" loading="lazy" decoding="async" fetchpriority="low" style="vertical-align:middle;margin-right:4px" />`
            : "";
        return (
          `${logoImg}<b>${escapeHtml(displaySymbol(point.sym))}</b> · ${escapeHtml(point.company)}` +
          `<br/>H ${level(point.high)} · L ${level(point.low)} · C ${level(point.close)}` +
          `<br/>To high ${pct(point.highDistance)} · to low ${pct(point.lowDistance)}` +
          `<br/>H ${daysText(point.highDaysAgo)} · ${point.highLastTouch ?? "n/a"} · ${touchCount(point.highTouches)} touches` +
          `<br/>L ${daysText(point.lowDaysAgo)} · ${point.lowLastTouch ?? "n/a"} · ${touchCount(point.lowTouches)} touches`
        );
      },
    },
    xAxis: {
      type: "value",
      min: 0,
      max: QUADRANT_DISTANCE_MAX,
      name: side === "high" ? "To high %" : "To low %",
      nameLocation: "middle",
      nameGap: 22,
      nameTextStyle: axisLabel,
      axisLabel: { ...axisLabel, formatter: "{value}%" },
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    yAxis: {
      type: "value",
      min: 0,
      max: yMax,
      name: "Days since touch",
      nameLocation: "middle",
      nameGap: 24,
      nameTextStyle: axisLabel,
      axisLabel,
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    series: [
      {
        type: "scatter",
        data: labelledPoints,
        // Wide: safety net for estimate drift (the canvas flexes) — ECharts
        // shifts/hides any chip that still lands on another chip. Narrow:
        // the placer is the collision authority (adjacent + displaced rings
        // on a measured, slightly-under planning box), so labelLayout must
        // not shift a displaced chip off its leader line or hide it back
        // into a dropped, untraceable number.
        labelLayout: narrow
          ? { hideOverlap: false }
          : { hideOverlap: true, moveOverlap: "shiftY" as const },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: VIZ_GRID, type: "dashed" as const, width: 1 },
          label: markLabel,
          data: [
            {
              xAxis: 5,
              label: {
                formatter: "5%",
                position: "insideEndTop" as const,
                rotate: 0,
                align: "right" as const,
              },
            },
            {
              yAxis: 10,
              label: { formatter: "10 days", position: "insideEndTop" as const },
            },
            // Displaced-chip leaders (narrow only; empty at wide).
            ...leaderLines,
          ],
        },
      },
    ],
  };
}
