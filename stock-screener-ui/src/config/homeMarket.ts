/**
 * One descriptor per Home market. The FE vocabulary (`usa`) and the BE
 * vocabulary (`america`) meet only here, so no consumer restates the mapping
 * or branches on the market name. Universe, currency and price locale are
 * derived from the market-universe registry (itself derived from
 * `CURRENCIES`) rather than restated.
 */

import type { MarketUniverse } from "../types/marketScreener";
import { marketUniverseDescriptor, type MarketCurrency } from "./marketUniverses";
import { TZ_IST, TZ_IST_LABEL } from "./constants";

export type HomeMarket = "india" | "usa";
export type HomeApiMarket = "india" | "america";

export interface HomeMarketIndexDef {
  id: string;
  label: string;
}

export interface HomeMarketDescriptor {
  id: HomeMarket;
  label: string;
  apiMarket: HomeApiMarket;
  chartMarket: HomeMarket;
  universe: MarketUniverse;
  timezone: string;
  clockLabel: string;
  priceLocale: string;
  currency: MarketCurrency;
  defaultSymbol: string;
  benchmarkLabel: string;
  vixLabel: string;
  indices: readonly HomeMarketIndexDef[];
  supportsOptions: boolean;
}

const INDIA_UNIVERSE = marketUniverseDescriptor("all_equity");
const USA_UNIVERSE = marketUniverseDescriptor("us");

export const HOME_MARKET_DESCRIPTORS: readonly HomeMarketDescriptor[] = [
  {
    id: "india",
    label: "INDIA",
    apiMarket: "india",
    chartMarket: "india",
    universe: INDIA_UNIVERSE.value,
    timezone: TZ_IST,
    clockLabel: TZ_IST_LABEL,
    priceLocale: INDIA_UNIVERSE.priceLocale,
    currency: INDIA_UNIVERSE.currency,
    defaultSymbol: "NIFTY",
    benchmarkLabel: "NIFTY 50",
    vixLabel: "INDIA VIX",
    indices: [
      { id: "nifty", label: "NIFTY" },
      { id: "sensex", label: "SENSEX" },
    ],
    supportsOptions: true,
  },
  {
    id: "usa",
    label: "USA",
    apiMarket: "america",
    chartMarket: "usa",
    universe: USA_UNIVERSE.value,
    timezone: "America/New_York",
    clockLabel: "ET",
    priceLocale: USA_UNIVERSE.priceLocale,
    currency: USA_UNIVERSE.currency,
    defaultSymbol: "SPY",
    benchmarkLabel: "S&P 500",
    vixLabel: "VIX",
    indices: [
      { id: "spx", label: "S&P 500" },
      { id: "ndx", label: "NASDAQ 100" },
    ],
    supportsOptions: false,
  },
];

export function normalizeHomeMarket(value: unknown): HomeMarket {
  if (typeof value !== "string") return "india";
  const normalized = value.trim().toLowerCase();
  if (normalized === "usa" || normalized === "america" || normalized === "us") {
    return "usa";
  }
  return "india";
}

export function homeMarketDescriptor(value?: unknown): HomeMarketDescriptor {
  const id = normalizeHomeMarket(value);
  return HOME_MARKET_DESCRIPTORS.find((descriptor) => descriptor.id === id) ??
    HOME_MARKET_DESCRIPTORS[0];
}

export const HOME_MARKET_OPTIONS = HOME_MARKET_DESCRIPTORS.map((descriptor) => ({
  value: descriptor.id,
  label: descriptor.label,
}));
