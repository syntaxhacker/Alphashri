/**
 * One descriptor per market universe. Per-universe config lives here — except
 * currency symbol, grouping locale and cap suffix, which are derived from the
 * `CURRENCIES` registry so `$`/`₹`/`en-US`/`en-IN` are never restated. Components
 * read the descriptor (or the row's own currency) instead of branching on the
 * universe name.
 *
 * Mirrors `api/market_screen/config.py`: India universes are rank-tiered in
 * ₹ crore; the US universe is absolute-tiered in $ billions.
 */

import type { MarketRow, MarketUniverse } from "../types/marketScreener";
import {
  CURRENCIES,
  currencyFor,
  type CurrencyCode,
  type McapSuffix,
} from "./currency";

// The currency vocabulary has one owner (`currency.ts`); these aliases keep
// the market-facing names without a second literal union.
export type MarketCurrency = CurrencyCode;
export type MarketCapUnit = McapSuffix;
export type MarketCapField = "marketCapCr" | "marketCapUsdB";

/** Bounds are in the descriptor's cap unit. `null` means unbounded on that side. */
export interface CapTierRange {
  /** Inclusive lower bound. */
  min: number | null;
  /** Exclusive upper bound. */
  max: number | null;
  /** Instrument class, not a size rung (e.g. ETFs): never order it with sizes. */
  category?: boolean;
}

export interface MarketUniverseDescriptor {
  value: MarketUniverse;
  label: string;
  currency: MarketCurrency;
  currencySymbol: string;
  capUnit: MarketCapUnit;
  /** BCP 47 tag used for every grouped number in the universe. */
  priceLocale: string;
  /** Which MarketRow field carries this universe's market cap. */
  mcapField: MarketCapField;
  /** Cap-tier thresholds, descending. Indian tiers are rank-based → no bounds. */
  capTiers: Readonly<Partial<Record<CapTierKey, CapTierRange>>>;
}

const RANK_TIERS = {
  large: { min: null, max: null },
  mid: { min: null, max: null },
  small: { min: null, max: null },
  micro: { min: null, max: null },
  // A class, not a size: ETFs carry no market cap and sit outside the ladder.
  etf: { min: null, max: null, category: true },
} satisfies Record<string, CapTierRange>;

/** US absolute caps in $B: ≥200 mega, 10–200 large, 2–10 mid, 0.3–2 small, <0.3 micro. */
const USD_TIERS = {
  mega: { min: 200, max: null },
  large: { min: 10, max: 200 },
  mid: { min: 2, max: 10 },
  small: { min: 0.3, max: 2 },
  micro: { min: null, max: 0.3 },
} satisfies Record<string, CapTierRange>;

/**
 * The vocabulary has one source: the two tier registries above. `CapTierKey`
 * and `CAP_TIER_KEYS` are derived from their keys, so adding a tier to a
 * descriptor cannot leave a second list behind.
 */
export type CapTierKey = keyof typeof RANK_TIERS | keyof typeof USD_TIERS;
export const CAP_TIER_KEYS: readonly CapTierKey[] = [
  ...new Set([...Object.keys(RANK_TIERS), ...Object.keys(USD_TIERS)]),
] as CapTierKey[];

const INDIA = {
  currency: CURRENCIES.INR.code,
  currencySymbol: CURRENCIES.INR.symbol,
  capUnit: CURRENCIES.INR.mcapSuffix,
  priceLocale: CURRENCIES.INR.grouping,
  mcapField: "marketCapCr" as const,
  capTiers: RANK_TIERS,
};

export const MARKET_UNIVERSE_DESCRIPTORS: readonly MarketUniverseDescriptor[] = [
  { value: "all_equity", label: "All NSE", ...INDIA },
  { value: "nifty500", label: "Nifty 500", ...INDIA },
  { value: "nifty50", label: "Nifty 50", ...INDIA },
  { value: "nifty100", label: "NIFTY 100", ...INDIA },
  { value: "nifty200", label: "NIFTY 200", ...INDIA },
  { value: "nifty_midcap_150", label: "NIFTY Midcap 150", ...INDIA },
  { value: "nifty_midcap_100", label: "NIFTY Midcap 100", ...INDIA },
  { value: "nifty_smallcap_250", label: "NIFTY Smallcap 250", ...INDIA },
  { value: "nifty_smallcap_100", label: "NIFTY Smallcap 100", ...INDIA },
  { value: "banknifty", label: "Bank Nifty", ...INDIA },
  { value: "sensex", label: "Sensex", ...INDIA },
  { value: "nse_fo", label: "F&O", ...INDIA },
  {
    value: "us",
    label: "USA",
    currency: CURRENCIES.USD.code,
    currencySymbol: CURRENCIES.USD.symbol,
    capUnit: CURRENCIES.USD.mcapSuffix,
    priceLocale: CURRENCIES.USD.grouping,
    mcapField: "marketCapUsdB",
    capTiers: USD_TIERS,
  },
  // US index slices: the same US contract, filtered by index membership on the
  // backend (api/market_screen/config.py US_INDEX_UNIVERSES).
  {
    value: "us_sp500",
    label: "S&P 500",
    currency: CURRENCIES.USD.code,
    currencySymbol: CURRENCIES.USD.symbol,
    capUnit: CURRENCIES.USD.mcapSuffix,
    priceLocale: CURRENCIES.USD.grouping,
    mcapField: "marketCapUsdB",
    capTiers: USD_TIERS,
  },
  {
    value: "us_nasdaq",
    label: "Nasdaq-100",
    currency: CURRENCIES.USD.code,
    currencySymbol: CURRENCIES.USD.symbol,
    capUnit: CURRENCIES.USD.mcapSuffix,
    priceLocale: CURRENCIES.USD.grouping,
    mcapField: "marketCapUsdB",
    capTiers: USD_TIERS,
  },
  {
    value: "us_dow",
    label: "Dow 30",
    currency: CURRENCIES.USD.code,
    currencySymbol: CURRENCIES.USD.symbol,
    capUnit: CURRENCIES.USD.mcapSuffix,
    priceLocale: CURRENCIES.USD.grouping,
    mcapField: "marketCapUsdB",
    capTiers: USD_TIERS,
  },
];

/** Class tiers across every descriptor, derived from their own `category` flag. */
export const CATEGORY_CAP_TIERS: ReadonlySet<CapTierKey> = new Set(
  MARKET_UNIVERSE_DESCRIPTORS.flatMap((descriptor) =>
    Object.entries(descriptor.capTiers)
      .filter(([, range]) => range.category)
      .map(([tier]) => tier as CapTierKey),
  ),
);

const BY_VALUE = new Map<MarketUniverse, MarketUniverseDescriptor>(
  MARKET_UNIVERSE_DESCRIPTORS.map((descriptor) => [descriptor.value, descriptor]),
);

/** Unknown/legacy values fall back to India so an old payload still reads. */
export function marketUniverseDescriptor(
  universe: MarketUniverse | string | null | undefined,
): MarketUniverseDescriptor {
  return (typeof universe === "string" ? BY_VALUE.get(universe as MarketUniverse) : undefined) ??
    MARKET_UNIVERSE_DESCRIPTORS[0];
}

/** The market a universe belongs to, derived from its currency descriptor. */
export function marketUniverseMarket(
  universe: MarketUniverse | string | null | undefined,
): "India" | "USA" {
  return marketUniverseDescriptor(universe).currency === CURRENCIES.USD.code ? "USA" : "India";
}

/**
 * Flat option list for the universe picker. The design system's MultiSelect has
 * no group headers, so grouping travels in the label prefix instead:
 * `India · Nifty 50`, `USA · S&P 500`. The broad US universe keeps its bare
 * `USA` label rather than reading `USA · USA`.
 */
export function marketUniverseOptions(): { value: MarketUniverse; label: string }[] {
  return MARKET_UNIVERSE_DESCRIPTORS.map((descriptor) => {
    const market = marketUniverseMarket(descriptor.value);
    return {
      value: descriptor.value,
      label: descriptor.label === market ? market : `${market} · ${descriptor.label}`,
    };
  });
}

/** One market's branch of the universe picker tree. */
export interface MarketUniverseTreeGroup {
  /** Branch id, namespaced so it can never collide with a universe id. */
  value: string;
  label: "India" | "USA";
  children: { value: MarketUniverse; label: string }[];
}

/**
 * Hierarchical universe options for TreeSelect: one branch per market, leaves
 * in descriptor order. Derived from MARKET_UNIVERSE_DESCRIPTORS (never a second
 * hardcoded list) so a new universe appears under its market automatically.
 */
export function marketUniverseTree(): MarketUniverseTreeGroup[] {
  const groups = new Map<string, MarketUniverseTreeGroup>();
  for (const descriptor of MARKET_UNIVERSE_DESCRIPTORS) {
    const market = marketUniverseMarket(descriptor.value);
    const id = `group:${market.toLowerCase()}`;
    let group = groups.get(id);
    if (!group) {
      group = { value: id, label: market, children: [] };
      groups.set(id, group);
    }
    group.children.push({ value: descriptor.value, label: descriptor.label });
  }
  return [...groups.values()];
}

/**
 * Comma-separated universe ids (`?universe=`), order preserved: the first id is
 * the panel's primary universe (the one the filter rail describes). Unknown ids
 * and duplicates are dropped, so a stale or hand-edited link degrades to the
 * ids this build still ships.
 */
export function parseMarketUniverseList(raw: string | null | undefined): MarketUniverse[] {
  if (!raw) return [];
  const out: MarketUniverse[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const id = part.trim().toLowerCase();
    if (!id || seen.has(id) || !BY_VALUE.has(id as MarketUniverse)) continue;
    seen.add(id);
    out.push(id as MarketUniverse);
  }
  return out;
}

/**
 * A selection is never empty: unchecking the last option restores the default
 * (the first descriptor, All NSE) instead of leaving the page universe-less.
 */
export function normalizeMarketUniverseList(
  values: readonly (MarketUniverse | string)[] | null | undefined,
): MarketUniverse[] {
  const parsed = parseMarketUniverseList((values ?? []).join(","));
  return parsed.length > 0 ? parsed : [MARKET_UNIVERSE_DESCRIPTORS[0].value];
}

/** Inverse of parse: the shareable `?universe=` value (a single id stays bare). */
export function formatMarketUniverseList(values: readonly MarketUniverse[]): string {
  return values.join(",");
}

/** Rows carry their own currency — the cell never has to ask which tab it is on. */
export function descriptorForCurrency(
  currency: string | null | undefined,
): MarketUniverseDescriptor {
  // One currency vocabulary: currencyFor trims, uppercases and accepts "$",
  // so "usd" or "$" cannot silently fall back to the INR descriptor.
  return currencyFor(currency).code === CURRENCIES.USD.code
    ? marketUniverseDescriptor("us")
    : MARKET_UNIVERSE_DESCRIPTORS[0];
}

/** Native market cap of a row in its universe's unit. */
export function marketCapOf(
  row: Pick<MarketRow, "marketCapCr" | "marketCapUsdB"> & { currency?: string | null },
  descriptor: MarketUniverseDescriptor = descriptorForCurrency(row.currency),
): number | null {
  const value = row[descriptor.mcapField];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const USD_B_TO_CR = 8300;

/** Common ₹Cr scale for chart sizing; unlike marketCapOf, USD rows are converted. */
export function marketCapCrForVisualization(
  row: Pick<MarketRow, "marketCapCr" | "marketCapUsdB"> | null | undefined,
): number | null {
  const cr = row?.marketCapCr;
  if (typeof cr === "number" && Number.isFinite(cr) && cr > 0) return cr;
  const usdB = row?.marketCapUsdB;
  if (typeof usdB === "number" && Number.isFinite(usdB) && usdB > 0) return usdB * USD_B_TO_CR;
  return null;
}

/**
 * Compact table value: `18.1L` / `1.5k` / `999` (India), `$12.3B` (US).
 * The ladder and its intentional divergence from `CURRENCIES.compact` live in
 * the currency descriptor; this function only owns the missing-value glyph.
 */
export function formatMarketCap(
  value: number | null,
  descriptor: MarketUniverseDescriptor,
): string {
  if (value === null) return "–";
  return currencyFor(descriptor.currency).formatMcapCompact(value);
}

/** Exact tooltip/aria value: `₹18,12,819 Cr` (India), `$12,345.7B` (US). */
export function marketCapLabel(
  value: number,
  descriptor: MarketUniverseDescriptor,
): string {
  if (descriptor.currency === "INR") {
    return `${descriptor.currencySymbol}${Math.round(value).toLocaleString(descriptor.priceLocale)} ${descriptor.capUnit}`;
  }
  return `${descriptor.currencySymbol}${value.toLocaleString(descriptor.priceLocale, {
    maximumFractionDigits: 1,
  })}${descriptor.capUnit}`;
}

/** Filter-bound/chip unit: ` Cr` (India) / ` B` (US). */
export function marketCapUnitLabel(descriptor: MarketUniverseDescriptor): string {
  return ` ${descriptor.capUnit}`;
}

function tierBound(bound: number, descriptor: MarketUniverseDescriptor): string {
  return `${bound}${descriptor.capUnit}`;
}

/** India keeps its bare labels; US labels carry the descriptor's thresholds. */
export function capTierLabel(tier: string, descriptor: MarketUniverseDescriptor): string {
  const range = descriptor.capTiers[tier as CapTierKey];
  // A class tier has no size bounds; its uppercase acronym is its whole label.
  const name = CATEGORY_CAP_TIERS.has(tier as CapTierKey)
    ? tier.toUpperCase()
    : tier.charAt(0).toUpperCase() + tier.slice(1);
  if (!range || (range.min === null && range.max === null)) return name;
  if (range.min !== null && range.max !== null) {
    return `${name} ${range.min}–${tierBound(range.max, descriptor)}`;
  }
  if (range.min !== null) return `${name} ≥${tierBound(range.min, descriptor)}`;
  return `${name} <${tierBound(range.max!, descriptor)}`;
}

/** Grouped price with the universe's locale — no symbol, so callers add it. */
export function formatPrice(
  value: number,
  descriptor: MarketUniverseDescriptor,
): string {
  return currencyFor(descriptor.currency).formatGrouped(value, 2);
}
