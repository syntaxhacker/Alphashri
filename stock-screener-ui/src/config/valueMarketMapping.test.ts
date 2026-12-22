import { describe, expect, expectTypeOf, test } from "vitest";
import { marketUniverseToValueMarket } from "./valueMarketMapping";
import type { MappedValueMarket } from "./valueMarketMapping";
import type { ChartMarket } from "@/utils/chart/time";
import type { ValueMarket } from "@/api/valueScan";
import type { MarketUniverse } from "@/types/marketScreener";

// Every member of the MarketUniverse union, so the record stays exhaustive.
const ALL_UNIVERSES: MarketUniverse[] = [
  "all_equity",
  "nifty500",
  "nifty200",
  "nifty100",
  "nifty50",
  "nifty_midcap_150",
  "nifty_midcap_100",
  "nifty_smallcap_250",
  "nifty_smallcap_100",
  "banknifty",
  "sensex",
  "nse_fo",
  "us",
  "us_sp500",
  "us_nasdaq",
  "us_dow",
];

describe("marketUniverseToValueMarket", () => {
  test("maps every Market universe to its v1 value market", () => {
    expect(ALL_UNIVERSES.map((u) => marketUniverseToValueMarket(u))).toEqual([
      "india", "india", "india", "india", "india", "india", "india", "india",
      "india", "india", "india", "india",
      "usa", "usa", "usa", "usa",
    ]);
  });

  test("never yields GLOBAL in v1", () => {
    for (const universe of ALL_UNIVERSES) {
      expect(marketUniverseToValueMarket(universe)).not.toBe("global");
    }
  });

  test("an unknown universe maps to null", () => {
    expect(marketUniverseToValueMarket("global" as MarketUniverse)).toBeNull();
  });
});

describe("market identity guards", () => {
  test("ChartMarket is the canonical india/usa union", () => {
    expectTypeOf<ChartMarket>().toEqualTypeOf<"india" | "usa">();
  });

  test("MappedValueMarket reuses ChartMarket instead of restating the union", () => {
    expectTypeOf<MappedValueMarket>().toEqualTypeOf<ChartMarket>();
  });

  test("a mapped market stays a valid value-scan market", () => {
    expectTypeOf<MappedValueMarket>().toMatchTypeOf<ValueMarket>();
    // These were deliberately different unions while ValueMarket still carried
    // "global". With global retired both are exactly "india" | "usa", so they
    // are now identical on purpose — a future divergence should fail here.
    expectTypeOf<MappedValueMarket>().toEqualTypeOf<ValueMarket>();
  });
});
