/**
 * `/patterns` URL helpers.
 *
 * `PatternsContainer` owns the live serializer (state → query string) and the
 * mount/popstate adoption effects. This module only parses the pattern-related
 * query params back into an active selection + filter patch, plus the
 * order-insensitive filter comparison both sides use to decide whether the URL
 * already matches the store.
 *
 * Short keys keep links compact:
 *   universe, tf, pattern (repeat), family (repeat), direction (repeat),
 *   status (repeat), quality, within, volume_confirmed, min_rr, base, range,
 *   gap52, pos, score, breakout, relvol, volm, avgvol, seq, seqgap, seqbars,
 *   seqstatus, hist (patterns per
 *   symbol), from, to, sort, symbol (a lone `symbol=` is the singular symbol filter; repeated
 *   `symbol=` values are the multi-symbol filter), q.
 *   Table-only header sort: `tsort=col:asc|desc,col2:...` (defaults to the
 *   rail `sort=` seed, omitted when they match).
 *   Open chart dock: `chart=SYMBOL` (optional `ctf` timeframe, `asof`/`cfrom`
 *   replay frame; defaults omitted).
 *   Compact comma-separated forms are also accepted on parse: `symbols=a,b`,
 *   `patterns=a,b`, `families=a,b`, `directions=a,b`, `statuses=a,b`,
 *   `setup=armed,breakout`.
 *
 * The screener's `?screener=` param is left untouched — this module only reads
 * the keys listed below.
 */

import type { SortEntry } from "../components/common/TanStackTable";
import type { PatternFilters } from "../types/chartPatterns";
import type { IndexGroup } from "../config/indexGroups";
import { TIMEFRAME_ORDER, LOOKBACK_OPTIONS, clampLookbackBars } from "../config/patterns";
import { isHeaderSortColumn, sortingFor } from "../components/patterns/patternListSort";

/** Open chart-dock selection carried by `chart`/`ctf`/`asof`/`cfrom`. */
export interface PatternDockSelection {
  symbol: string;
  /** Concrete chart timeframe; null = the page's primary timeframe. */
  timeframe: string | null;
  asOf: string | null;
  fromDate: string | null;
}

/** Parsed URL: active selection plus a partial filter patch (defaults omitted). */
export interface ParsedPatternParams {
  universe: string | null;
  timeframe: string | null;
  timeframes: string[] | null;
  /** Matrix-only `tf=all` sentinel; absent for ordinary URLs (legacy-safe). */
  matrixAllTimeframes?: boolean;
  lookback: number | null;
  /** Active workspace tab (`scan`|`watch`); null when omitted (defaults to scan). */
  tab: "scan" | "watch" | null;
  /** Results view (`matrix`|`list`|`grid`); null when omitted (defaults to matrix). */
  view: "matrix" | "list" | "grid" | null;
  /** Index group filter (`all`|`big`|`others`); null when omitted (defaults to all). */
  indexGroup: IndexGroup | null;
  /** Open index-members drawer for this index id (null = closed). */
  members: string | null;
  filters: Partial<PatternFilters>;
  /** Table-only header sort (`tsort=`); absent when omitted or invalid. */
  tableSort?: SortEntry[];
  /** Open chart-dock selection (`chart=` + optional frame keys); absent when closed. */
  dock?: PatternDockSelection;
}

function numberOrNull(value: string | null): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The lookback ladder the selector offers (`Auto` is null). */
const LOOKBACK_OPTION_SET = new Set<number>(LOOKBACK_OPTIONS);

/**
 * Canonical timeframe ids (`TIMEFRAME_ORDER` is every id the detector can
 * emit). An exact match wins first — `1m` (minute) and `1M` (month) differ
 * only by case, so case-folding must never merge them; a case-folded match
 * is accepted only when unambiguous (`1d` → `1D`, `5M` → `5m`). Anything
 * else (`banana`, `99m`, blank) returns null so the caller falls back to
 * the default timeframe instead of adopting an un-selectable id that the
 * store can never match (which wedges URL hydration).
 */
const KNOWN_TIMEFRAMES = new Set(TIMEFRAME_ORDER);
const TIMEFRAME_BY_LOWER = (() => {
  const counts = new Map<string, number>();
  for (const id of TIMEFRAME_ORDER) {
    const lower = id.toLowerCase();
    counts.set(lower, (counts.get(lower) ?? 0) + 1);
  }
  const byLower = new Map<string, string>();
  for (const id of TIMEFRAME_ORDER) {
    if (counts.get(id.toLowerCase()) === 1) byLower.set(id.toLowerCase(), id);
  }
  return byLower;
})();

function canonicalTimeframe(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.toLowerCase() === "all") return "all";
  if (KNOWN_TIMEFRAMES.has(value)) return value;
  return TIMEFRAME_BY_LOWER.get(value.toLowerCase()) ?? null;
}

function canonicalConcreteTimeframe(raw: string): string | null {
  const value = canonicalTimeframe(raw);
  return value === "all" ? null : value;
}

/** Ticker shape accepted by the backend query parser (symbols only, no spaces). */
const DOCK_SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9&._-]{0,29}$/;
/** ISO date / local datetime as emitted by date and datetime-local inputs. */
const REPLAY_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)?$/;
const TABLE_SORT_ENTRY_PATTERN = /^([a-z][a-z0-9_]*):(asc|desc)$/i;

function parseReplayTimestamp(value: string | null): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed || !REPLAY_TIMESTAMP_PATTERN.test(trimmed)) return null;
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
}

/**
 * Table-only header sort (`tsort=col:asc,col2:desc`, repeated keys accepted).
 * Unknown columns / malformed entries are dropped individually; duplicates
 * keep the first occurrence; all-invalid returns null so the caller falls back
 * to the rail `sort=` seed.
 */
function parseTableSortParam(params: URLSearchParams): SortEntry[] | null {
  const out: SortEntry[] = [];
  for (const raw of params.getAll("tsort")) {
    for (const part of raw.split(",")) {
      const match = TABLE_SORT_ENTRY_PATTERN.exec(part.trim());
      if (!match) continue;
      const id = match[1].toLowerCase();
      if (!isHeaderSortColumn(id) || out.some((entry) => entry.id === id)) continue;
      out.push({ id, desc: match[2].toLowerCase() === "desc" });
    }
  }
  return out.length > 0 ? out : null;
}

/**
 * Open chart-dock selection (`chart=SYMBOL`, optional `ctf`, `asof`, `cfrom`).
 * A missing/invalid symbol drops the whole dock (orphan frame keys never open
 * a chart). An invalid `ctf` falls back to the page primary timeframe (null);
 * unparseable or reversed (`cfrom > asof`) replay frames fall back to live.
 */
export function parsePatternDockParams(params: URLSearchParams): PatternDockSelection | null {
  const rawSymbol = params.get("chart")?.trim();
  if (!rawSymbol) return null;
  const symbol = rawSymbol.toUpperCase();
  if (!DOCK_SYMBOL_PATTERN.test(symbol)) return null;

  const rawTimeframe = params.get("ctf")?.trim();
  const timeframe = rawTimeframe ? canonicalConcreteTimeframe(rawTimeframe) : null;

  let asOf = parseReplayTimestamp(params.get("asof"));
  let fromDate = parseReplayTimestamp(params.get("cfrom"));
  if (asOf && fromDate && Date.parse(fromDate) > Date.parse(asOf)) {
    asOf = null;
    fromDate = null;
  }
  return { symbol, timeframe, asOf, fromDate };
}

export const PATTERN_DOCK_QUERY_KEYS = ["chart", "ctf", "asof", "cfrom"] as const;

/**
 * Serialize a dock selection for the URL keys (`null` = omit). The chart
 * timeframe is emitted only when it differs from the page primary timeframe;
 * a closed/invalid dock clears every frame key so stale values cannot linger.
 */
export function serializePatternDockParams(
  dock: PatternDockSelection | null | undefined,
  pageTimeframe: string | null | undefined,
): Record<(typeof PATTERN_DOCK_QUERY_KEYS)[number], string | null> {
  const empty: Record<(typeof PATTERN_DOCK_QUERY_KEYS)[number], string | null> = {
    chart: null,
    ctf: null,
    asof: null,
    cfrom: null,
  };
  if (!dock) return empty;
  const symbol = dock.symbol.trim().toUpperCase();
  if (!DOCK_SYMBOL_PATTERN.test(symbol)) return empty;
  return {
    chart: symbol,
    ctf: dock.timeframe && dock.timeframe !== pageTimeframe ? dock.timeframe : null,
    asof: dock.asOf?.trim() || null,
    cfrom: dock.fromDate?.trim() || null,
  };
}

function sameSortEntries(a: readonly SortEntry[], b: readonly SortEntry[]): boolean {
  return (
    a.length === b.length &&
    a.every((entry, index) => entry.id === b[index].id && entry.desc === b[index].desc)
  );
}

/**
 * Serialize the header sort for `tsort=` (null = omit). The rail `sort=` seed
 * (`sortingFor`) is the default, so a matching sort writes nothing and reloads
 * through `sort=`; order is significant (primary first).
 */
export function serializeTableSortParam(
  sorting: readonly SortEntry[] | undefined,
  railSort: string | undefined,
): string | null {
  const entries = sorting ?? [];
  if (entries.length === 0 || sameSortEntries(entries, sortingFor(railSort))) return null;
  const encoded = entries
    .filter((entry) => isHeaderSortColumn(entry.id))
    .map((entry) => `${entry.id}:${entry.desc ? "desc" : "asc"}`)
    .join(",");
  return encoded || null;
}

/**
 * Compare two dock selections, resolving an omitted timeframe against the page
 * primary timeframe. Used by the page↔URL bridge to stop echo loops.
 */
export function sameDockSelection(
  a: PatternDockSelection | null | undefined,
  b: PatternDockSelection | null | undefined,
  pageTimeframe: string | null,
): boolean {
  if (!a || !b) return !a && !b;
  return (
    a.symbol.toUpperCase() === b.symbol.toUpperCase() &&
    (a.timeframe ?? pageTimeframe) === (b.timeframe ?? pageTimeframe) &&
    (a.asOf ?? null) === (b.asOf ?? null) &&
    (a.fromDate ?? null) === (b.fromDate ?? null)
  );
}

/**
 * Multi-value query param accepting both repeats and comma-separated lists on
 * either the singular or plural alias (`pattern=a&pattern=b`, `patterns=a,b`).
 * Returns deduped values preserving order. Values are upper-cased for
 * symbols, left as-is otherwise.
 */
function multiParam(params: URLSearchParams, key: string, plural: string, upper = false): string[] {
  const out: string[] = [];
  const push = (v: string) => {
    const val = upper ? v.trim().toUpperCase() : v.trim();
    if (val !== "" && !out.includes(val)) out.push(val);
  };
  for (const raw of [...params.getAll(key), ...params.getAll(plural)]) {
    for (const part of raw.split(",")) push(part);
  }
  return out;
}

/** Direction ids the backend `IN` filter accepts (all lowercase). */
const KNOWN_DIRECTIONS = new Set(["bullish", "bearish", "neutral"]);

/** Fold known direction values to lowercase and drop unknown tokens. */
function directionParam(params: URLSearchParams): string[] {
  const out: string[] = [];
  for (const raw of [...params.getAll("direction"), ...params.getAll("directions")]) {
    for (const part of raw.split(",")) {
      const value = part.trim().toLowerCase();
      if (KNOWN_DIRECTIONS.has(value) && !out.includes(value)) out.push(value);
    }
  }
  return out;
}

/**
 * Comma-separated values from every repeat of `key`, trimmed, lowercased and
 * deduped in first-seen order (the `setup=` / `seqstatus=` shapes).
 */
function csvLowerValues(params: URLSearchParams, key: string): string[] {
  const out: string[] = [];
  for (const raw of params.getAll(key)) {
    for (const part of raw.split(",")) {
      const value = part.trim().toLowerCase();
      if (value && !out.includes(value)) out.push(value);
    }
  }
  return out;
}

/**
 * Parse the pattern-related query params into an active selection + filter
 * patch. Unknown/blank params are ignored; repeated keys map to array filters.
 * Blank or invalid `universe`/`tf` parse as null (no selection), never as "" —
 * an invalid `tf` token is dropped per-entry so valid siblings still apply
 * and an all-invalid `tf` leaves the default timeframe selected.
 */
export function parsePatternParams(params: URLSearchParams): ParsedPatternParams {
  const filters: Partial<PatternFilters> = {};
  // The custom scope is addressed by `universe=custom`; its constituent list
  // must hydrate `filters.symbols` even when the URL carries a single
  // `symbol=` (the compact serialization writes one key for one symbol).
  const universeParam = params.get("universe") || null;

  const pattern = multiParam(params, "pattern", "patterns");
  if (pattern.length > 0) filters.pattern_id = pattern;
  const family = multiParam(params, "family", "families");
  if (family.length > 0) filters.family = family;
  const direction = directionParam(params);
  if (direction.length > 0) filters.direction = direction;
  const status = multiParam(params, "status", "statuses");
  if (status.length > 0) filters.status = status;
  const setup = csvLowerValues(params, "setup");
  if (setup.length > 0) filters.display_statuses = setup;

  const quality = params.get("quality");
  if (quality) filters.quality = quality;

  const formedWithin = numberOrNull(params.get("within"));
  if (formedWithin != null) filters.formed_within_bars = formedWithin;
  const volumeConfirmed = params.get("volume_confirmed");
  if (volumeConfirmed === "true") filters.volume_confirmed = true;
  else if (volumeConfirmed === "false") filters.volume_confirmed = false;
  const minRr = numberOrNull(params.get("min_rr"));
  if (minRr != null) filters.min_rr = minRr;
  const minBaseDays = numberOrNull(params.get("base"));
  if (minBaseDays != null) filters.min_base_days = minBaseDays;
  const maxRangePct = numberOrNull(params.get("range"));
  if (maxRangePct != null) filters.max_range_pct = maxRangePct;
  const max52wGap = numberOrNull(params.get("gap52"));
  if (max52wGap != null) filters.max_52w_gap = max52wGap;
  const minRangePos = numberOrNull(params.get("pos"));
  if (minRangePos != null) filters.min_range_pos = minRangePos;
  const minConfidence = numberOrNull(params.get("score"));
  if (minConfidence != null) filters.min_confidence = minConfidence;
  const minBreakoutScore = numberOrNull(params.get("breakout"));
  if (minBreakoutScore != null) filters.min_breakout_score = minBreakoutScore;
  const minRelVolume = numberOrNull(params.get("relvol"));
  if (minRelVolume != null) filters.min_rel_volume = minRelVolume;
  const minVolumeM = numberOrNull(params.get("volm"));
  if (minVolumeM != null) filters.min_volume_m = minVolumeM;
  const minAvgVolume10d = numberOrNull(params.get("avgvol"));
  if (minAvgVolume10d != null && minAvgVolume10d > 0) filters.min_avg_volume_10d = minAvgVolume10d;

  // Ordered sequence matching: the toggle only counts as on for an explicit
  // truthy value, and the step-status list mirrors `setup=` (lowercased CSV).
  const seq = params.get("seq");
  if (seq === "1" || seq === "true") filters.sequence = true;
  const sequenceGapDays = numberOrNull(params.get("seqgap"));
  if (sequenceGapDays != null) filters.sequence_gap_days = sequenceGapDays;
  const sequenceMaxBars = numberOrNull(params.get("seqbars"));
  if (sequenceMaxBars != null) filters.sequence_max_bars = sequenceMaxBars;
  const sequenceStepStatus = csvLowerValues(params, "seqstatus");
  if (sequenceStepStatus.length > 0) filters.sequence_step_status = sequenceStepStatus;

  // Patterns-per-symbol view depth (1/3/5). Non-positive values mean "unset".
  const history = numberOrNull(params.get("hist"));
  if (history != null && history > 0) filters.history = Math.trunc(history);

  const from = params.get("from");
  if (from) filters.from_date = from;
  const to = params.get("to");
  if (to) filters.to_date = to;

  const sort = params.get("sort")?.trim().toLowerCase();
  if (sort && ["confidence", "newest", "range_pos", "breakout", "distance"].includes(sort)) {
    filters.sort = sort as PatternFilters["sort"];
  }

  // One `symbol=` is the singular symbol filter; several are the multi-symbol
  // filter (mirrors how the API layer serializes them onto one key).
  // A compact `symbols=a,b,c` form is also accepted (hand-typed URLs).
  const symbols = multiParam(params, "symbol", "symbols", true);
  if (symbols.length > 1) filters.symbols = symbols;
  else if (symbols.length === 1) {
    if (universeParam === "custom") filters.symbols = symbols;
    else filters.symbol = symbols[0];
  }

  const q = params.get("q")?.trim();
  if (q) filters.q = q;

  let lookback: number | null = null;
  const rawLookback = params.get("lookback");
  if (rawLookback != null && rawLookback !== "") {
    const n = Number.parseInt(rawLookback, 10);
    // Only the selector's ladder is valid; anything else means Auto (null), so
    // an off-ladder bookmark cannot force a backend-rejected lookback scan.
    if (LOOKBACK_OPTION_SET.has(n)) lookback = n;
  }

  const timeframes: string[] = [];
  for (const raw of params.getAll("tf")) {
    for (const part of raw.split(",")) {
      const value = canonicalTimeframe(part);
      if (value && !timeframes.includes(value)) timeframes.push(value);
    }
  }
  // `tf=all` is the matrix-only all-timeframes sentinel, never a concrete TF:
  // strip it so it cannot become the scan/results primary timeframe, and keep
  // any concrete ids alongside it as the fallback selection.
  const matrixAllTimeframes = timeframes.includes("all");
  const concreteTimeframes = timeframes.filter((tf) => tf !== "all");
  // A saved/bookmarked over-cap lookback (e.g. 1000 on 1M) clamps to the
  // largest option the parsed primary allows, so hydration never 422s.
  if (lookback != null) lookback = clampLookbackBars(lookback, concreteTimeframes[0] ?? null);

  const rawView = params.get("view")?.trim().toLowerCase();
  const view: "matrix" | "list" | "grid" | null =
    rawView === "list" || rawView === "grid" || rawView === "matrix" ? rawView : null;
  const rawGroup = params.get("igroup")?.trim().toLowerCase();
  const indexGroup: IndexGroup | null =
    rawGroup === "all" || rawGroup === "big" || rawGroup === "others" ? rawGroup : null;
  const rawMembers = params.get("members");
  const members = rawMembers ? rawMembers.trim().toUpperCase() : null;

  const tableSort = parseTableSortParam(params);
  const dock = parsePatternDockParams(params);

  return {
    universe: universeParam,
    timeframe: concreteTimeframes.length > 0 ? concreteTimeframes[0] : null,
    timeframes: concreteTimeframes.length > 0 ? concreteTimeframes : null,
    ...(matrixAllTimeframes ? { matrixAllTimeframes: true } : {}),
    view,
    indexGroup,
    members,
    lookback,
    tab: (() => {
      const rawTab = params.get("tab")?.trim().toLowerCase();
      return rawTab === "watch" ? "watch" : rawTab === "scan" ? "scan" : null;
    })(),
    filters,
    ...(tableSort ? { tableSort } : {}),
    ...(dock ? { dock } : {}),
  };
}

/**
 * Order-insensitive filter-value comparison: `["TCS","SBIN"]` and
 * `["SBIN","TCS"]` select the same symbols, so reordered repeats must count as
 * "already in sync" (otherwise hydration gates stall and writes loop).
 */
export function filterValuesEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    const sortedA = [...a].map(String).sort();
    const sortedB = [...b].map(String).sort();
    return sortedA.every((v, i) => v === sortedB[i]);
  }
  return a === b;
}
