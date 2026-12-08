import { VIZ_BG, VIZ_DOWN, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { typeSize } from "@/ui/typography";
import { descriptorForCurrency } from "@/config/marketUniverses";
import { displaySymbol, normalizeSymbol } from "@/config/tvSymbols";
import { hasLogo, logoUrl } from "@/config/logos";
import type { Week52BulkResponse, Week52BulkRow } from "@/api/levels";
import type { MarketRow } from "@/types/marketScreener";
import { formatSignedPct, isFiniteNumber as finite } from "./vis/visScale";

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
  { id: "5", label: "≤5%", threshold: 5 },
  { id: "10", label: "≤10%", threshold: 10 },
] as const;
export type Range52Filter = (typeof RANGE52_FILTERS)[number]["id"];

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
 * MarketRow high/low/close so the list never blanks out.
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
    return {
      ...row,
      high52w: pickLevel(entry, "high", row.high52w),
      low52w: pickLevel(entry, "low", row.low52w),
      close: pickLevel(entry, "close", row.close),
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
 * Signed: at the high is 0, below it is negative, above it is positive. The
 * distance is always recomputed from the merged range; the percent fields on
 * MarketRow can outlive a missing close, and an unknown level must stay unknown.
 */
export function toHighPct(row: MarketRow): number | null {
  return hasRange(row) ? ((row.close - row.high52w) / row.high52w) * 100 : null;
}

/** Signed distance above the low: at the low is 0, above it is positive. */
export function toLowPct(row: MarketRow): number | null {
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

/** Raw percentage along the track; the renderer clamps it to the rail. */
export function dotOffsetPct(row: MarketRow): number | null {
  if (!hasRange(row)) return null;
  return ((row.close - row.low52w) / (row.high52w - row.low52w)) * 100;
}

export function positionPct(row: MarketRow): number | null {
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
  const middle = Math.floor(values.length / 2);
  const median =
    values.length === 0
      ? null
      : values.length % 2 === 1
        ? values[middle]
        : (values[middle - 1] + values[middle]) / 2;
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
  recencyText: string;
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
    recencyText: selectedTouchStatement(row, side, asOf),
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
 * here. "At close" is used only on exact equality of the two delivered fields
 * (touch date === snapshot as-of date).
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
    ? `${sideName} touched at close · ${plain}`
    : `${sideName} touched ${plain}`;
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

/** `2026-12-02` → `Levels · 02 Dec`; an absent/invalid stamp reads n/a. */
export function freshnessLabel(asOf: string | null | undefined): string {
  const day = typeof asOf === "string" ? asOf.slice(0, 10) : "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return "Levels · n/a";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[Number(match[2]) - 1] ?? "n/a";
  return `Levels · ${match[3]} ${month}`;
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
    const isImagePoint = top40Symbols.has(row.symbol) && hasLogo(row.logoid);
    const logoHref = isImagePoint
      ? (typeof window !== "undefined"
          ? new URL(logoUrl(row.logoid as string), window.location.origin).href
          : logoUrl(row.logoid as string))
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
      symbolSize: isImagePoint ? 18 : range52PointSize(cap, maxCap),
      itemStyle: { color },
    };
  });
  return {
    points,
    eligible,
    plotted: points.length,
    missing: rows.length - eligible.length,
    beyondDistance,
    beyondDays,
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

/**
 * Which points carry direct labels: the top three by market cap. Wide plots
 * take all three. Narrow plots (~300px wide) keep a label only when its
 * estimated chip box — drawn right of the point, ~6px per glyph plus padding
 * over a ~16px-tall chip — clears every already-kept box, highest cap first,
 * so the surviving labels never overlap each other.
 */
export function quadrantLabelsToShow(
  points: readonly { sym: string; cap: number | null; value: [number, number] }[],
  narrow = false,
): Set<string> {
  const top = [...points]
    .sort((a, b) => (b.cap ?? 0) - (a.cap ?? 0) || a.sym.localeCompare(b.sym))
    .slice(0, 3);
  if (!narrow) return new Set(top.map((point) => point.sym));
  const boxes: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const kept = new Set<string>();
  for (const point of top) {
    const width = (displaySymbol(point.sym).length * 6 + 8) / 300;
    const height = 16 / 180;
    const x = point.value[0] / QUADRANT_DISTANCE_MAX;
    const y = point.value[1] / QUADRANT_DAYS_MAX;
    const box = { x0: x, x1: x + width, y0: y - height / 2, y1: y + height / 2 };
    const overlaps = boxes.some(
      (other) => box.x0 < other.x1 && box.x1 > other.x0 && box.y0 < other.y1 && box.y1 > other.y0,
    );
    if (!overlaps) {
      boxes.push(box);
      kept.add(point.sym);
    }
  }
  return kept;
}

/**
 * Pure option builder: x = selected-side distance (0–20%), y = calendar days
 * since that side's last touch (0–365). Hue names the selected side and area is
 * √market cap. The three largest points by market cap carry direct symbol
 * labels, so the biggest names read without hover; at narrow widths a label
 * is dropped when its chip would collide with one already placed.
 */
export function buildRange52QuadrantOption(
  rows: Range52Row[],
  side: Range52Side = "high",
  narrow = false,
) {
  const { points } = selectRange52Points(rows, side);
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
  const labelledSymbols = quadrantLabelsToShow(points, narrow);
  const labelledPoints = points.map((point) =>
    labelledSymbols.has(point.sym)
      ? {
          ...point,
          label: {
            show: true,
            formatter: displaySymbol(point.sym),
            position: "right" as const,
            color: VIZ_TEXT,
            fontSize: typeSize("micro"),
            backgroundColor: VIZ_PANEL,
            padding: [2, 4],
            borderRadius: 4,
          },
        }
      : point,
  );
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
      max: QUADRANT_DAYS_MAX,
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
          ],
        },
      },
    ],
  };
}
