import type { MarketRow, MarketUniverse } from "../../types/marketScreener";
import { MARKET_SYMBOL_CAP } from "../../config/apiLimits";
import {
  CAP_TIER_KEYS,
  capTierLabel as descriptorCapTierLabel,
  marketCapOf,
  marketCapUnitLabel,
  marketUniverseDescriptor,
  type CapTierKey,
  type CapTierRange,
} from "../../config/marketUniverses";

export type MarketSortKey =
  | "day_desc"
  | "day_asc"
  | "relvol_desc"
  | "mcap_desc"
  | "rsi_desc"
  | "perf_1m_desc"
  | "perf_w_desc"
  | "pos_52w_desc"
  | "symbol_asc"
  | "volume_desc"
  | "value_traded_desc"
  | "range_vs_atr_desc"
  | "gap_desc"
  | "gap_asc"
  | "to_52w_high_desc"
  | "from_52w_low_asc";

export const DEFAULT_MARKET_SORT: MarketSortKey = "mcap_desc";

export const MARKET_SORT_OPTIONS: { value: MarketSortKey; label: string }[] = [
  { value: "day_desc", label: "Day % ↓" },
  { value: "day_asc", label: "Day % ↑" },
  { value: "relvol_desc", label: "Rel Volume ↓" },
  { value: "mcap_desc", label: "Market Cap ↓" },
  { value: "rsi_desc", label: "RSI ↓" },
  { value: "perf_1m_desc", label: "1M % ↓" },
  { value: "perf_w_desc", label: "1W % ↓" },
  { value: "pos_52w_desc", label: "52W Position ↓" },
  { value: "symbol_asc", label: "Symbol A–Z" },
  { value: "volume_desc", label: "Volume ↓" },
  { value: "value_traded_desc", label: "Value Traded ↓" },
  { value: "range_vs_atr_desc", label: "Range ÷ ATR ↓" },
  { value: "gap_desc", label: "Gap % ↓" },
  { value: "gap_asc", label: "Gap % ↑" },
  { value: "to_52w_high_desc", label: "To 52W High ↓" },
  { value: "from_52w_low_asc", label: "From 52W Low ↑" },
];

/** Derived from the descriptor registries — never a second hand-maintained list. */
export const CAP_TIERS: readonly CapTierKey[] = CAP_TIER_KEYS;
export type CapTier = CapTierKey;

export interface MarketFilterState {
  search: string;
  /** Empty set = every tier. */
  capTiers: Set<string>;
  priceMin: number | null;
  priceMax: number | null;
  dayChangeMin: number | null;
  dayChangeMax: number | null;
  /**
   * Market cap range in the active universe's unit (₹ crore / $ billions).
   * The legacy field names stay on the v1 wire; the unit comes from the descriptor.
   */
  mcapMinCr: number | null;
  mcapMaxCr: number | null;
  rsiMin: number | null;
  rsiMax: number | null;
  relVolMin: number | null;
  relVolMax: number | null;
  /** Mover bounds mirrored from api/screener_api/dashboard.py. null = off. */
  gapMin: number | null;
  gapMax: number | null;
  rangeVsAtrMin: number | null;
  to52wHighMin: number | null;
  to52wHighMax: number | null;
  from52wLowMin: number | null;
  from52wLowMax: number | null;
  volumeMin: number | null;
  valueTradedMin: number | null;
  /**
   * Value/fundamental bounds. Ratios and percentages are unit-neutral —
   * except `fcfYieldMin`, which is percent in state (5 = 5%, as labelled)
   * but ratio on the snapshot wire (fcf/mcap, 0.05); the builder converts.
   * The separate `fcf_yield_pct_min` percentile gate is 0..1 and is not
   * this field.
   */
  peMax: number | null;
  psMax: number | null;
  pbMax: number | null;
  roeMin: number | null;
  divYieldMin: number | null;
  fcfYieldMin: number | null;
  debtToEquityMax: number | null;
  revYoyMin: number | null;
  epsYoyMin: number | null;
  /**
   * Sector-relative gates, 0..1, "fraction of the row's own sector it beats":
   * 0 = best, 1 = worst. Preferred over the absolute bounds above for the
   * presets because a flat threshold means different things per sector and
   * rejects large caps on rounding. Sent to the backend as
   * `pe_pct_max`/`roe_pct_min`/`de_pct_max` (see buildSnapshotFilterParams);
   * ranks still ship per-row (`pct`/`pctAvail`) for display.
   */
  pePctMax: number | null;
  roePctMin: number | null;
  dePctMax: number | null;
  aboveSma20: boolean;
  aboveSma50: boolean;
  aboveSma200: boolean;
  fnoOnly: boolean;
  /** Exact sector match set; empty = all sectors. */
  sectors: string[];
  /**
   * Theme names for the client-side surfaced-rows predicate
   * (`surfacedRows` in `./surfacedRows`); empty/absent = inactive.
   * Optional so existing state literals stay valid across lanes.
   */
  themes?: string[];
  /** Selected index id for the surfaced-rows predicate; null/absent = inactive. */
  indexId?: string | null;
  /**
   * Persisted symbol query for the surfaced-rows predicate; absent = inactive.
   * Distinct from the session-local `search` above, which is never persisted.
   */
  symbolQuery?: string;
  sort: MarketSortKey;
}

/** The cap unit depends on the universe; every default below is unit-neutral today. */
export function defaultMarketFilters(
  universe: MarketUniverse = "all_equity",
): MarketFilterState {
  void universe;
  return {
    search: "",
    capTiers: new Set<string>(),
    priceMin: null,
    priceMax: null,
    dayChangeMin: null,
    dayChangeMax: null,
    mcapMinCr: null,
    mcapMaxCr: null,
    rsiMin: null,
    rsiMax: null,
    relVolMin: null,
    relVolMax: null,
    gapMin: null,
    gapMax: null,
    rangeVsAtrMin: null,
    to52wHighMin: null,
    to52wHighMax: null,
    from52wLowMin: null,
    from52wLowMax: null,
    volumeMin: null,
    valueTradedMin: null,
    peMax: null,
    psMax: null,
    pbMax: null,
    roeMin: null,
    divYieldMin: null,
    fcfYieldMin: null,
    debtToEquityMax: null,
    revYoyMin: null,
    epsYoyMin: null,
    pePctMax: null,
    roePctMin: null,
    dePctMax: null,
    aboveSma20: false,
    aboveSma50: false,
    aboveSma200: false,
    fnoOnly: false,
    sectors: [],
    themes: [],
    indexId: null,
    symbolQuery: "",
    sort: DEFAULT_MARKET_SORT,
  };
}

const has = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

const SORT_COMPARATORS: Record<MarketSortKey, (a: MarketRow, b: MarketRow) => number> = {
  day_desc: (a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity),
  day_asc: (a, b) => (a.change ?? Infinity) - (b.change ?? Infinity),
  relvol_desc: (a, b) => (b.relativeVolume ?? -Infinity) - (a.relativeVolume ?? -Infinity),
  // Reads the row's own currency, so a US snapshot sorts by $B even though the
  // filter field is still named mcapMinCr on the v1 wire.
  mcap_desc: (a, b) => (marketCapOf(b) ?? -Infinity) - (marketCapOf(a) ?? -Infinity),
  rsi_desc: (a, b) => (b.rsi ?? -Infinity) - (a.rsi ?? -Infinity),
  perf_1m_desc: (a, b) => (b.perf1m ?? -Infinity) - (a.perf1m ?? -Infinity),
  perf_w_desc: (a, b) => (b.perfW ?? -Infinity) - (a.perfW ?? -Infinity),
  pos_52w_desc: (a, b) => (b.pos52w ?? -Infinity) - (a.pos52w ?? -Infinity),
  symbol_asc: (a, b) => a.symbol.localeCompare(b.symbol),
  volume_desc: (a, b) => (b.volume ?? -Infinity) - (a.volume ?? -Infinity),
  value_traded_desc: (a, b) => (b.valueTraded ?? -Infinity) - (a.valueTraded ?? -Infinity),
  range_vs_atr_desc: (a, b) => (b.rangeVsAtr ?? -Infinity) - (a.rangeVsAtr ?? -Infinity),
  gap_desc: (a, b) => (b.gap ?? -Infinity) - (a.gap ?? -Infinity),
  gap_asc: (a, b) => (a.gap ?? Infinity) - (b.gap ?? Infinity),
  to_52w_high_desc: (a, b) =>
    (b.to52wHighPct ?? -Infinity) - (a.to52wHighPct ?? -Infinity),
  from_52w_low_asc: (a, b) =>
    (a.from52wLowPct ?? Infinity) - (b.from52wLowPct ?? Infinity),
};

export function sortMarketRows(rows: MarketRow[], sort: MarketSortKey): MarketRow[] {
  return [...rows].sort(SORT_COMPARATORS[sort] ?? SORT_COMPARATORS.day_desc);
}

/**
 * Maps {@link MarketFilterState} to `GET /api/market/snapshot` filter Query
 * params — the backend owns filtering (including pct gates and NaN
 * fail-closed semantics); this module only translates state to wire names.
 * Param names follow the B8 contract: `<field>_min` / `<field>_max` over the
 * snapshot row fields, `pe_pct_max` / `roe_pct_min` / `de_pct_max` for the
 * sector-percentile gates, `q` for search. Committed search tokens (the
 * panel's `options.symbols`) win over `q`: they emit the exact-match
 * `symbols=` param (trimmed, uppercased, deduped, capped at the backend's
 * 20) and `q` is omitted, so the two never AND against each other.
 *
 * `fcfYieldMin` is the one converted bound: percent in state, ratio on the
 * wire, because the snapshot ships `fcf_yield` as fcf/mcap (0.05 = 5%).
 *
 * US-floor decision (pinned — do not "convert"): the mover presets carry
 * `mcapMinCr = 500` (₹ crore, the India dashboard floor) and the backend
 * `mcap_min` is universe-native, so sending 500 for the US universe would
 * mean $500B and empty the board. No Cr→$B conversion is invented here:
 * `mcap_min`/`mcap_max` are omitted entirely for USD universes, mover
 * presets act as pure sorts there, and the preset label layer must not
 * claim a $500B floor (see `moverFloorLabel`).
 */
export function buildSnapshotFilterParams(
  state: MarketFilterState,
  universe: MarketUniverse = "all_equity",
  options?: { symbols?: readonly string[] },
): Record<string, string> {
  const params: Record<string, string> = {};
  const setNum = (key: string, value: number | null | undefined): void => {
    if (value != null && Number.isFinite(value)) params[key] = String(value);
  };

  const tokens: string[] = [];
  const seenTokens = new Set<string>();
  for (const raw of options?.symbols ?? []) {
    const token = raw.trim().toUpperCase();
    if (!token || seenTokens.has(token)) continue;
    seenTokens.add(token);
    tokens.push(token);
    if (tokens.length >= MARKET_SYMBOL_CAP) break;
  }
  if (tokens.length > 0) {
    params.symbols = tokens.join(",");
  } else {
    const q = state.search?.trim();
    if (q) params.q = q;
  }
  if (state.capTiers.size > 0) {
    params.cap_tiers = [...state.capTiers].filter(Boolean).sort().join(",");
  }
  setNum("price_min", state.priceMin);
  setNum("price_max", state.priceMax);
  setNum("change_min", state.dayChangeMin);
  setNum("change_max", state.dayChangeMax);
  // Universe-native: India only (see the US-floor decision above).
  if (marketUniverseDescriptor(universe).currency !== "USD") {
    setNum("mcap_min", state.mcapMinCr);
    setNum("mcap_max", state.mcapMaxCr);
  }
  setNum("rsi_min", state.rsiMin);
  setNum("rsi_max", state.rsiMax);
  setNum("relvol_min", state.relVolMin);
  setNum("relvol_max", state.relVolMax);
  setNum("gap_min", state.gapMin);
  setNum("gap_max", state.gapMax);
  setNum("range_vs_atr_min", state.rangeVsAtrMin);
  setNum("to_52w_high_min", state.to52wHighMin);
  setNum("to_52w_high_max", state.to52wHighMax);
  setNum("from_52w_low_min", state.from52wLowMin);
  setNum("from_52w_low_max", state.from52wLowMax);
  setNum("volume_min", state.volumeMin);
  setNum("value_traded_min", state.valueTradedMin);
  setNum("pe_max", state.peMax);
  setNum("ps_max", state.psMax);
  setNum("pb_max", state.pbMax);
  setNum("roe_min", state.roeMin);
  setNum("div_yield_min", state.divYieldMin);
  // State is percent (5 = 5%); snapshot ships fcf/mcap ratio, so convert.
  // Not `fcf_yield_pct_min`: that percentile gate is 0..1, a different field.
  // Round via toFixed before stringification: raw 0.07/100 stringifies as
  // "0.0007000000000000001" (1ulp high), which would exclude a row sitting
  // exactly on the backend's inclusive bound.
  const fcfYieldMin = state.fcfYieldMin;
  setNum(
    "fcf_yield_min",
    has(fcfYieldMin) ? Number((fcfYieldMin / 100).toFixed(10)) : null,
  );
  setNum("debt_to_equity_max", state.debtToEquityMax);
  setNum("rev_yoy_min", state.revYoyMin);
  setNum("eps_yoy_min", state.epsYoyMin);
  setNum("pe_pct_max", state.pePctMax);
  setNum("roe_pct_min", state.roePctMin);
  setNum("de_pct_max", state.dePctMax);
  if (state.aboveSma20) params.above_sma20 = "true";
  if (state.aboveSma50) params.above_sma50 = "true";
  if (state.aboveSma200) params.above_sma200 = "true";
  if (state.fnoOnly) params.fno_only = "true";
  const sectors = state.sectors.filter((s) => s.trim() !== "");
  if (sectors.length > 0) params.sectors = sectors.join(",");
  return params;
}

/** Distinct, alphabetically sorted sectors present in the snapshot. Works for
 *  any universe — US sectors come from the loaded US rows, never India's list. */
export function marketSectors(rows: MarketRow[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.sector && row.sector.trim() !== "") seen.add(row.sector);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** Select options built from the loaded rows for whichever universe is active. */
export function marketSectorOptions(rows: MarketRow[]): { value: string; label: string }[] {
  return marketSectors(rows).map((sector) => ({ value: sector, label: sector }));
}

export interface CapTierOption {
  value: CapTier;
  label: string;
  /** Class tiers are not size rungs; the rail renders them in their own group. */
  category: boolean;
}

/** Cap-tier labels from the descriptor: bare in India, thresholded in the US. */
export function capTierOptions(universe: MarketUniverse = "all_equity"): CapTierOption[] {
  const descriptor = marketUniverseDescriptor(universe);
  // Only tiers the active descriptor actually defines: India has no mega cap.
  return (Object.entries(descriptor.capTiers) as [CapTier, CapTierRange][]).map(
    ([tier, range]) => ({
      value: tier,
      label: descriptorCapTierLabel(tier, descriptor),
      category: range.category === true,
    }),
  );
}

/**
 * Universe switch: keep the unit-neutral conditions, drop every bound whose
 * unit/cap tier/sector vocabulary belonged to the previous universe.
 */
export function resetUniverseSpecificFilters(
  filters: MarketFilterState,
  universe: MarketUniverse,
): MarketFilterState {
  return {
    ...filters,
    ...defaultMarketFilters(universe),
    dayChangeMin: filters.dayChangeMin,
    dayChangeMax: filters.dayChangeMax,
    rsiMin: filters.rsiMin,
    rsiMax: filters.rsiMax,
    relVolMin: filters.relVolMin,
    relVolMax: filters.relVolMax,
    // Mover bounds describe percentages, counts and multiples; the traded value
    // is read from the row's own currency, so none of them is universe-bound.
    gapMin: filters.gapMin,
    gapMax: filters.gapMax,
    rangeVsAtrMin: filters.rangeVsAtrMin,
    to52wHighMin: filters.to52wHighMin,
    to52wHighMax: filters.to52wHighMax,
    from52wLowMin: filters.from52wLowMin,
    from52wLowMax: filters.from52wLowMax,
    volumeMin: filters.volumeMin,
    valueTradedMin: filters.valueTradedMin,
    // Ratios and growth rates carry no currency/cap unit, so a universe switch
    // must not silently drop them.
    peMax: filters.peMax,
    psMax: filters.psMax,
    pbMax: filters.pbMax,
    roeMin: filters.roeMin,
    divYieldMin: filters.divYieldMin,
    fcfYieldMin: filters.fcfYieldMin,
    debtToEquityMax: filters.debtToEquityMax,
    revYoyMin: filters.revYoyMin,
    epsYoyMin: filters.epsYoyMin,
    aboveSma20: filters.aboveSma20,
    aboveSma50: filters.aboveSma50,
    aboveSma200: filters.aboveSma200,
    // F&O is an NSE/BSE-only universe; a leftover switch would hide every US row.
    fnoOnly: false,
    sort: filters.sort,
  };
}

/** Rows per cap tier ("large" | …), useful for the rail checkbox labels. */
export function countByCapTier(rows: MarketRow[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const tier = (row.capTier ?? "").toLowerCase();
    if (!tier) continue;
    counts[tier] = (counts[tier] ?? 0) + 1;
  }
  return counts;
}

/**
 * F&O is an NSE/BSE instrument class — the US descriptor has no such universe.
 * Single source for the rail's toggle and the chip/count builders, so a saved
 * `fnoOnly: true` from an India session cannot surface as a dead US control.
 */
export function universeHasFno(universe: MarketUniverse = "all_equity"): boolean {
  return marketUniverseDescriptor(universe).currency !== "USD";
}

export interface MarketFilterChip {
  key: string;
  label: string;
}

/**
 * Total by construction: the filter state is `number | null`, but a caller that
 * writes `undefined` (or a stale persisted state) must not be able to throw
 * while rendering a chip — that blanks the whole panel behind the boundary.
 */
function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
}


function rangeChip(
  key: string,
  label: string,
  min: number | null | undefined,
  max: number | null | undefined,
  unit = "",
): MarketFilterChip | null {
  const lo = has(min);
  const hi = has(max);
  if (!lo && !hi) return null;
  if (lo && hi) return { key, label: `${label} ${fmtNum(min)}–${fmtNum(max)}${unit}` };
  if (lo) return { key, label: `${label} ≥ ${fmtNum(min)}${unit}` };
  return { key, label: `${label} ≤ ${fmtNum(max)}${unit}` };
}

function boundChip(
  key: string,
  label: string,
  value: number | null | undefined,
  direction: "min" | "max",
  unit = "",
): MarketFilterChip | null {
  if (!has(value)) return null;
  return { key, label: `${label} ${direction === "min" ? "≥" : "≤"} ${fmtNum(value)}${unit}` };
}

/**
 * A percentile bound reads as a share of the row's own sector, not a number the
 * user can compare across sectors — so the chip says so explicitly.
 */
function pctChip(
  key: string,
  label: string,
  value: number | null | undefined,
  direction: "min" | "max",
): MarketFilterChip | null {
  if (!has(value)) return null;
  const pct = Math.round(value * 100);
  const text = direction === "min" ? `top ${100 - pct}%` : `cheapest ${pct}%`;
  return { key, label: `${label} ${text} of sector` };
}

/**
 * One-click bundle mirroring the backend SERIOUS preset's percentile gates
 * that this rail can express (api/value_scan/presets.json: pe_pct_max 0.35,
 * roe_pct_min 0.55). Every bound is an ascending percentile inside the row's
 * own sector bucket, shipped per-row by the snapshot: cheaper ranks low,
 * stronger ROE ranks high. This is not a set of absolute cutoffs — the same
 * number means different things in Utilities and Technology, so the gates
 * are expressed relative to each row's peers.
 *
 * Measured on the live NSE frame, a flat `ROE ≥ 15` rejected SBIN (ROE 14.58)
 * and NTPC (14.66) — the two largest cheap banks/utilities in the index —
 * while admitting ROLLT at ROE 4200% off a one-off gain. It also halved the
 * large-cap matches (53 vs 106).
 *
 * SERIOUS also gates fcf_yield/eps_yoy/off_52w_high percentiles, but the
 * Market rail exposes no bounds for them (and no controls are invented
 * here); SERIOUS has no de_pct gate (only an absolute max_de), so the D/E
 * percentile bound is explicitly null — applying this preset clears any
 * manual D/E percentile the user had set.
 */
export const DEEP_VALUE_PRESET: Pick<
  MarketFilterState,
  "pePctMax" | "roePctMin" | "dePctMax"
> = {
  /** Ascending rank, so ≤ 0.35 = the cheapest 35% of the row's own sector. */
  pePctMax: 0.35,
  /** Ascending rank, so ≥ 0.55 = beats 55% of its sector on ROE. */
  roePctMin: 0.55,
  /** SERIOUS has no de_pct gate — explicitly off (see above). */
  dePctMax: null,
};

export function deepValuePresetActive(filters: MarketFilterState): boolean {
  return (
    filters.pePctMax === DEEP_VALUE_PRESET.pePctMax &&
    filters.roePctMin === DEEP_VALUE_PRESET.roePctMin &&
    filters.dePctMax === DEEP_VALUE_PRESET.dePctMax
  );
}

/** Gate labels for the gallery, derived from the preset so a retune cannot lie. */
export const DEEP_VALUE_PRESET_CHIPS: readonly MarketFilterChip[] = [
  {
    key: "pePctMax",
    label: `P/E cheapest ${Math.round(DEEP_VALUE_PRESET.pePctMax! * 100)}%`,
  },
  {
    key: "roePctMin",
    label: `ROE top ${Math.round((1 - DEEP_VALUE_PRESET.roePctMin!) * 100)}%`,
  },
  { key: "sector", label: "Inside each row's own sector" },
];

/** The exact patch that undoes the Deep Value bundle, in one write. */
export function clearDeepValuePresetPatch(): Partial<MarketFilterState> {
  return { pePctMax: null, roePctMin: null, dePctMax: null };
}

/**
 * A descriptor is filters + sort: applying one click must be able to replace
 * the current ordering as well as the bounds (Most Active / Top Turnover are
 * only sorts in dashboard.py).
 */
export interface MoverPreset {
  id: string;
  label: string;
  description: string;
  filters: Partial<MarketFilterState>;
  sort: MarketSortKey;
}

/**
 * Every mover preset carries a `min_market_cap_cr = 500` floor, so its boards
 * never show nano-caps. Without the same floor a preset matches noise:
 * measured on the live NSE frame, `gap >= 3` matches 132 rows across all
 * 3,593 but only 9 once the ₹500 Cr floor applies — the other 123 are ₹346-491 Cr
 * micro-caps. Every mover preset therefore carries this floor.
 */
export const MOVER_MIN_MCAP_CR = 500;

/**
 * The shared mover floor in the active universe's unit. Ten cards repeated it
 * as a chip (and printed "Cr" on a US session); the gallery states it once.
 * USD universes have no floor (US-floor decision on
 * {@link buildSnapshotFilterParams}): returning "$500B" there would restate
 * ₹500 Cr in dollars, so the label is empty and the gallery must not invent
 * one.
 */
export function moverFloorLabel(universe: MarketUniverse = "all_equity"): string {
  const descriptor = marketUniverseDescriptor(universe);
  if (descriptor.currency === "USD") return "";
  return `${descriptor.currencySymbol}${MOVER_MIN_MCAP_CR}${descriptor.capUnit}`;
}

/**
 * Mirrors of the ten panels in api/screener_api/dashboard.py plus the two
 * "New 52W" panels in the daily-moves report (ReportMovePanels.tsx), which have
 * no dashboard card. Gainers, Losers, Most Active, Top Turnover and Range
 * Expansion have no numeric gate there — they are pure top-N sorts, so their
 * only bound is the shared market-cap floor and the description says so. All
 * twelve carry that ₹500 Cr floor via `filters.mcapMinCr`.
 */
export const MOVER_PRESETS: readonly MoverPreset[] = [
  {
    id: "gainers",
    label: "Top Gainers",
    description: "Pure top-N sort by day change — no threshold; every row is ranked highest first.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR },
    sort: "day_desc",
  },
  {
    id: "losers",
    label: "Top Losers",
    description: "Pure top-N sort by day change — no threshold; every row is ranked lowest first.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR },
    sort: "day_asc",
  },
  {
    id: "nearHigh",
    label: "Near 52W High",
    description: "Within -5% to +0.5% of the 52-week high, nearest to the high first.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR, to52wHighMin: -5, to52wHighMax: 0.5 },
    sort: "to_52w_high_desc",
  },
  {
    id: "newHigh",
    label: "New 52W High",
    description: "At or above the 52-week high — no upper bound — highest above the high first.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR, to52wHighMin: 0 },
    sort: "to_52w_high_desc",
  },
  {
    id: "nearLow",
    label: "Near 52W Low",
    description: "Within -0.5% to +5% of the 52-week low, nearest to the low first.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR, from52wLowMin: -0.5, from52wLowMax: 5 },
    sort: "from_52w_low_asc",
  },
  {
    id: "newLow",
    label: "New 52W Low",
    description: "At or below the 52-week low — no lower bound — lowest below the low first.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR, from52wLowMax: 0 },
    sort: "from_52w_low_asc",
  },
  {
    id: "volumeSurge",
    label: "Volume Surge",
    description: "Relative volume >= 3x, highest relative volume first.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR, relVolMin: 3 },
    sort: "relvol_desc",
  },
  {
    id: "mostActive",
    label: "Most Active",
    description: "Pure top-N sort by volume — no threshold; every row is ranked by volume descending.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR },
    sort: "volume_desc",
  },
  {
    id: "turnover",
    label: "Top Turnover",
    description: "Pure top-N sort by value traded — no threshold; every row is ranked by turnover descending.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR },
    sort: "value_traded_desc",
  },
  {
    id: "gapUp",
    label: "Gap Up",
    description: "Gap at open >= +3%, largest gap first.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR, gapMin: 3 },
    sort: "gap_desc",
  },
  {
    id: "gapDown",
    label: "Gap Down",
    description: "Gap at open <= -3%, largest down-gap first.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR, gapMax: -3 },
    sort: "gap_asc",
  },
  {
    id: "rangeExpansion",
    label: "Range Expansion",
    description: "Pure top-N sort by range ÷ ATR — no threshold; dashboard.py keeps every row with a usable ATR.",
    filters: { mcapMinCr: MOVER_MIN_MCAP_CR },
    sort: "range_vs_atr_desc",
  },
];

/**
 * Bounds any mover preset may set. A preset is a fresh screen, not an additive
 * filter: without clearing these, Gap Up followed by Top Gainers keeps the
 * previous `gapMin` (and 52W/rel-vol bounds) and the second preset returns a
 * misleading subset. Non-mover filters (sector, price, RSI, search) survive.
 */
export const MOVER_PRESET_FILTER_KEYS = [
  ...new Set(MOVER_PRESETS.flatMap((preset) => Object.keys(preset.filters))),
] as (keyof MarketFilterState)[];

/** Merge a mover patch, clearing only bounds owned by the previous mover preset. */
export function mergeMoverPresetFilters(
  filters: MarketFilterState,
  patch: Partial<MarketFilterState>,
): MarketFilterState {
  const moverKeys = new Set<string>(MOVER_PRESET_FILTER_KEYS);
  if (!Object.keys(patch).some((key) => moverKeys.has(key))) {
    return { ...filters, ...patch };
  }
  const cleared = Object.fromEntries(
    MOVER_PRESET_FILTER_KEYS.map((key) => [key, null]),
  ) as Partial<MarketFilterState>;
  return { ...filters, ...cleared, ...patch };
}

function patchActive(filters: MarketFilterState, patch: Partial<MarketFilterState>): boolean {
  for (const [key, value] of Object.entries(patch)) {
    if ((filters as unknown as Record<string, unknown>)[key] !== value) return false;
  }
  return true;
}

/** The mover preset whose bounds AND sort are currently applied, if any. */
export function activeMoverPreset(filters: MarketFilterState): MoverPreset | null {
  for (const preset of MOVER_PRESETS) {
    if (filters.sort === preset.sort && patchActive(filters, preset.filters)) return preset;
  }
  return null;
}

/**
 * What a mover preset will actually change, as removable-chip labels. Sort is
 * included because a mover is a fresh screen, not just a set of bounds; the
 * preset's own chip is omitted — the card already identifies itself.
 */
export function moverPresetChips(
  preset: MoverPreset,
  universe: MarketUniverse = "all_equity",
): MarketFilterChip[] {
  const state: MarketFilterState = { ...defaultMarketFilters(universe), ...preset.filters, sort: preset.sort };
  // Every mover carries the same floor; the gallery states it once for the
  // whole section instead of repeating an identical chip on twelve cards.
  const chips = buildMarketFilterChips(state, universe).filter(
    (chip) => !chip.key.startsWith("mover:") && chip.key !== "mcap",
  );
  const sortLabel = MARKET_SORT_OPTIONS.find((option) => option.value === preset.sort)?.label;
  if (sortLabel) chips.push({ key: "sort", label: `Sort ${sortLabel}` });
  return chips;
}

/** The exact patch that undoes a mover preset's bounds and its ordering. */
export function clearMoverPresetPatch(preset: MoverPreset): Partial<MarketFilterState> {
  const bounds = Object.fromEntries(
    Object.keys(preset.filters).map((key) => [key, null]),
  ) as Partial<MarketFilterState>;
  return { ...bounds, sort: DEFAULT_MARKET_SORT };
}

/**
 * Removable chips for the active filters. Sort is a view control, not a
 * filter, so it is deliberately excluded — except as part of a mover preset,
 * whose single chip owns both the bounds and the ordering it replaced.
 */
export function buildMarketFilterChips(
  filters: MarketFilterState,
  universe: MarketUniverse = "all_equity",
): MarketFilterChip[] {
  const descriptor = marketUniverseDescriptor(universe);
  const chips: MarketFilterChip[] = [];
  const push = (chip: MarketFilterChip | null): void => {
    if (chip) chips.push(chip);
  };

  const search = filters.search.trim();
  if (search) chips.push({ key: "search", label: `Search: ${search}` });

  for (const tier of [...filters.capTiers].sort()) {
    chips.push({
      key: `capTier:${tier}`,
      label: `Cap: ${descriptorCapTierLabel(tier, descriptor)}`,
    });
  }

  push(rangeChip("price", "LTP", filters.priceMin, filters.priceMax, ""));
  push(rangeChip("day", "Day", filters.dayChangeMin, filters.dayChangeMax, "%"));
  // The cap range is the one chip the US cannot honour: mcap_min/max are not
  // sent for USD universes (US-floor decision on buildSnapshotFilterParams),
  // so a "$x B–$y B" chip would claim a bound the snapshot never receives.
  // Cap tiers still narrow US rows and keep their own chips.
  if (descriptor.currency !== "USD") {
    push(
      rangeChip(
        "mcap",
        "MCap",
        filters.mcapMinCr,
        filters.mcapMaxCr,
        marketCapUnitLabel(descriptor),
      ),
    );
  }
  push(rangeChip("rsi", "RSI", filters.rsiMin, filters.rsiMax, ""));
  push(rangeChip("relvol", "RelVol", filters.relVolMin, filters.relVolMax, ""));
  push(rangeChip("gap", "Gap", filters.gapMin, filters.gapMax, "%"));
  push(boundChip("rangeVsAtr", "Range ÷ ATR", filters.rangeVsAtrMin, "min", "x"));
  push(rangeChip("to52wHigh", "To 52W high", filters.to52wHighMin, filters.to52wHighMax, "%"));
  push(rangeChip("from52wLow", "From 52W low", filters.from52wLowMin, filters.from52wLowMax, "%"));
  push(boundChip("volume", "Volume", filters.volumeMin, "min"));
  push(boundChip("valueTraded", "Value traded", filters.valueTradedMin, "min"));
  push(boundChip("pe", "P/E", filters.peMax, "max"));
  push(boundChip("ps", "P/S", filters.psMax, "max"));
  push(boundChip("pb", "P/B", filters.pbMax, "max"));
  push(boundChip("roe", "ROE", filters.roeMin, "min", "%"));
  push(boundChip("divYield", "Div yield", filters.divYieldMin, "min", "%"));
  push(boundChip("fcfYield", "FCF yield", filters.fcfYieldMin, "min", "%"));
  push(boundChip("debtToEquity", "D/E", filters.debtToEquityMax, "max"));
  push(boundChip("revYoy", "Rev growth", filters.revYoyMin, "min", "%"));
  push(boundChip("epsYoy", "EPS growth", filters.epsYoyMin, "min", "%"));
  // Percentile gates share one chip when the preset set all three, otherwise
  // each is removable on its own.
  const preset = deepValuePresetActive(filters);
  if (preset) {
    chips.push({ key: "deepValue", label: "Deep value preset" });
  } else {
    push(pctChip("pePct", "P/E", filters.pePctMax, "max"));
    push(pctChip("roePct", "ROE", filters.roePctMin, "min"));
    push(pctChip("dePct", "D/E", filters.dePctMax, "max"));
  }
  if (filters.aboveSma20) chips.push({ key: "sma20", label: "Above SMA 20" });
  if (filters.aboveSma50) chips.push({ key: "sma50", label: "Above SMA 50" });
  if (filters.aboveSma200) chips.push({ key: "sma200", label: "Above SMA 200" });
  if (filters.fnoOnly && universeHasFno(universe)) chips.push({ key: "fno", label: "F&O only" });
  for (const sector of filters.sectors) {
    if (!sector) continue;
    chips.push({ key: `sector:${sector}`, label: `Sector: ${sector}` });
  }
  // Spotlight dimensions (client-side `surfacedRows` predicate, applied by
  // the panel — never sent to the snapshot): one chip per theme, mirroring
  // sectors, so each is visible and individually removable. The index chip
  // carries the raw id: a human title would pull the spotlight api loaders
  // into this pure model module for a label.
  for (const theme of filters.themes ?? []) {
    if (!theme) continue;
    chips.push({ key: `theme:${theme}`, label: `Theme: ${theme}` });
  }
  if (filters.indexId) {
    chips.push({ key: `index:${filters.indexId}`, label: `Index: ${filters.indexId}` });
  }

  const mover = activeMoverPreset(filters);
  if (mover) chips.push({ key: `mover:${mover.id}`, label: `${mover.label} preset` });

  return chips;
}

export function countActiveMarketFilters(
  filters: MarketFilterState,
  universe: MarketUniverse = "all_equity",
): number {
  return buildMarketFilterChips(filters, universe).length;
}

/**
 * Pure chip → state mapping. The panel's `removeChip` owns the same switch today;
 * routing it through this function keeps every chip (including the value bounds
 * and the preset) removable without a second hand-maintained key list.
 */
export function clearMarketFilterChip(
  filters: MarketFilterState,
  key: string,
): MarketFilterState {
  if (key === "search") return { ...filters, search: "" };
  if (key.startsWith("capTier:")) {
    const tier = key.slice("capTier:".length);
    const next = new Set(filters.capTiers);
    next.delete(tier);
    return { ...filters, capTiers: next };
  }
  if (key.startsWith("mover:")) {
    const preset = MOVER_PRESETS.find((p) => `mover:${p.id}` === key);
    if (!preset) return filters;
    return {
      ...filters,
      ...(Object.fromEntries(
        Object.keys(preset.filters).map((field) => [field, null]),
      ) as Partial<MarketFilterState>),
      sort: DEFAULT_MARKET_SORT,
    };
  }
  switch (key) {
    case "price":
      return { ...filters, priceMin: null, priceMax: null };
    case "day":
      return { ...filters, dayChangeMin: null, dayChangeMax: null };
    case "mcap":
      return { ...filters, mcapMinCr: null, mcapMaxCr: null };
    case "rsi":
      return { ...filters, rsiMin: null, rsiMax: null };
    case "relvol":
      return { ...filters, relVolMin: null, relVolMax: null };
    case "gap":
      return { ...filters, gapMin: null, gapMax: null };
    case "rangeVsAtr":
      return { ...filters, rangeVsAtrMin: null };
    case "to52wHigh":
      return { ...filters, to52wHighMin: null, to52wHighMax: null };
    case "from52wLow":
      return { ...filters, from52wLowMin: null, from52wLowMax: null };
    case "volume":
      return { ...filters, volumeMin: null };
    case "valueTraded":
      return { ...filters, valueTradedMin: null };
    case "pe":
      return { ...filters, peMax: null };
    case "ps":
      return { ...filters, psMax: null };
    case "pb":
      return { ...filters, pbMax: null };
    case "roe":
      return { ...filters, roeMin: null };
    case "divYield":
      return { ...filters, divYieldMin: null };
    case "fcfYield":
      return { ...filters, fcfYieldMin: null };
    case "debtToEquity":
      return { ...filters, debtToEquityMax: null };
    case "revYoy":
      return { ...filters, revYoyMin: null };
    case "epsYoy":
      return { ...filters, epsYoyMin: null };
    case "deepValue":
      return {
        ...filters,
        pePctMax: null,
        roePctMin: null,
        dePctMax: null,
      };
    case "pePct":
      return { ...filters, pePctMax: null };
    case "roePct":
      return { ...filters, roePctMin: null };
    case "dePct":
      return { ...filters, dePctMax: null };
    case "sma20":
      return { ...filters, aboveSma20: false };
    case "sma50":
      return { ...filters, aboveSma50: false };
    case "sma200":
      return { ...filters, aboveSma200: false };
    case "fno":
      return { ...filters, fnoOnly: false };
    case "sector":
      return { ...filters, sectors: [] };
    case "index":
      return { ...filters, indexId: null };
    default:
      if (key.startsWith("sector:")) {
        const name = key.slice("sector:".length);
        return { ...filters, sectors: filters.sectors.filter((s) => s !== name) };
      }
      if (key.startsWith("theme:")) {
        const name = key.slice("theme:".length);
        return { ...filters, themes: (filters.themes ?? []).filter((t) => t !== name) };
      }
      if (key.startsWith("index:")) {
        return { ...filters, indexId: null };
      }
      return filters;
  }
}
