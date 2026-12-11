import { describe, expect, test } from "vitest";
import {
  HOME_MARKET_DESCRIPTORS,
  HOME_MARKET_OPTIONS,
  homeMarketDescriptor,
  normalizeHomeMarket,
} from "./homeMarket";

describe("normalizeHomeMarket", () => {
  test("maps india to india", () => {
    expect(normalizeHomeMarket("india")).toBe("india");
    expect(normalizeHomeMarket("INDIA")).toBe("india");
    expect(normalizeHomeMarket("  India  ")).toBe("india");
  });

  test("maps every USA spelling to usa", () => {
    expect(normalizeHomeMarket("usa")).toBe("usa");
    expect(normalizeHomeMarket("USA")).toBe("usa");
    expect(normalizeHomeMarket("  Usa  ")).toBe("usa");
    expect(normalizeHomeMarket("america")).toBe("usa");
    expect(normalizeHomeMarket("America")).toBe("usa");
    expect(normalizeHomeMarket("AMERICA")).toBe("usa");
    expect(normalizeHomeMarket("us")).toBe("usa");
    expect(normalizeHomeMarket("US")).toBe("usa");
    expect(normalizeHomeMarket("  us  ")).toBe("usa");
  });

  test("falls back to india for unknown and missing values", () => {
    expect(normalizeHomeMarket("unknown")).toBe("india");
    expect(normalizeHomeMarket("")).toBe("india");
    expect(normalizeHomeMarket("   ")).toBe("india");
    expect(normalizeHomeMarket(null)).toBe("india");
    expect(normalizeHomeMarket(undefined)).toBe("india");
    expect(normalizeHomeMarket(42)).toBe("india");
    expect(normalizeHomeMarket({})).toBe("india");
  });
});

describe("HOME_MARKET_DESCRIPTORS", () => {
  test("india descriptor carries the exact contract fields", () => {
    expect(homeMarketDescriptor("india")).toEqual({
      id: "india",
      label: "INDIA",
      apiMarket: "india",
      chartMarket: "india",
      universe: "all_equity",
      timezone: "Asia/Kolkata",
      clockLabel: "IST",
      priceLocale: "en-IN",
      currency: "INR",
      defaultSymbol: "NIFTY",
      benchmarkLabel: "NIFTY 50",
      vixLabel: "INDIA VIX",
      indices: [
        { id: "nifty", label: "NIFTY" },
        { id: "sensex", label: "SENSEX" },
      ],
      supportsOptions: true,
    });
  });

  test("usa descriptor carries the exact contract fields", () => {
    expect(homeMarketDescriptor("usa")).toEqual({
      id: "usa",
      label: "USA",
      apiMarket: "america",
      chartMarket: "usa",
      universe: "us",
      timezone: "America/New_York",
      clockLabel: "ET",
      priceLocale: "en-US",
      currency: "USD",
      defaultSymbol: "SPY",
      benchmarkLabel: "S&P 500",
      vixLabel: "VIX",
      indices: [
        { id: "spx", label: "S&P 500" },
        { id: "ndx", label: "NASDAQ 100" },
      ],
      supportsOptions: false,
    });
  });

  test("apiMarkets are exactly india and america", () => {
    expect(new Set(HOME_MARKET_DESCRIPTORS.map((d) => d.apiMarket))).toEqual(
      new Set(["india", "america"]),
    );
  });

  test("usa keeps FE chartMarket separate from BE apiMarket", () => {
    const usa = homeMarketDescriptor("america");
    expect(usa.chartMarket).toBe("usa");
    expect(usa.apiMarket).toBe("america");
    expect(usa.id).toBe("usa");
  });

  test("homeMarketDescriptor resolves aliases and defaults to india", () => {
    expect(homeMarketDescriptor("US")).toBe(HOME_MARKET_DESCRIPTORS[1]);
    expect(homeMarketDescriptor("unknown")).toBe(HOME_MARKET_DESCRIPTORS[0]);
    expect(homeMarketDescriptor()).toBe(HOME_MARKET_DESCRIPTORS[0]);
    expect(homeMarketDescriptor(null)).toBe(HOME_MARKET_DESCRIPTORS[0]);
  });
});

describe("HOME_MARKET_OPTIONS", () => {
  test("maps descriptors to select options in order", () => {
    expect(HOME_MARKET_OPTIONS).toEqual([
      { value: "india", label: "INDIA" },
      { value: "usa", label: "USA" },
    ]);
    expect(HOME_MARKET_OPTIONS.map((o) => o.label)).toEqual(["INDIA", "USA"]);
  });
});
