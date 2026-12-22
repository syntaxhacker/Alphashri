import type { ChartMarket } from "@/utils/chart/time";
import { formatCurrency } from "@/utils/ui-helpers";
import { currencyFor, type CurrencyCode } from "@/config/currency";

export function chartCurrency(market?: ChartMarket): CurrencyCode {
  return market === "usa" ? "USD" : "INR";
}

/**
 * Per-value memo for the currency formatters. `formatCurrency` delegates to
 * locale-aware formatters that construct an `Intl.NumberFormat` on every call
 * (measured ~40x a cached formatter), and price cells run this on every table
 * render / stream update with values that repeat across renders. Bounded: the
 * map clears at the cap so live prices cannot grow it without limit.
 */
const FORMAT_CACHE_MAX = 4096;
const priceFormats = new Map<string, string>();

function cachedPrice(key: string, compute: () => string): string {
  const hit = priceFormats.get(key);
  if (hit !== undefined) return hit;
  const formatted = compute();
  if (priceFormats.size >= FORMAT_CACHE_MAX) priceFormats.clear();
  priceFormats.set(key, formatted);
  return formatted;
}

export function formatChartPrice(value: number | null | undefined, market?: ChartMarket): string {
  if (value == null) return "—";
  const currency = chartCurrency(market);
  // `String(-0)` is "0" but the formatters render -0 as "-0.00", so keep it.
  const key = `${currency}|${Object.is(value, -0) ? "-0" : value}`;
  return cachedPrice(key, () => formatCurrency(value, 2, currency));
}

export function chartPriceLocale(market?: ChartMarket): string {
  return currencyFor(chartCurrency(market)).grouping;
}
