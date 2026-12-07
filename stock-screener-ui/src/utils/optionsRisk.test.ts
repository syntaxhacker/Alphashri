import { describe, expect, it } from "vitest";
import { legsAreDefinedRisk, uncoveredShortCount, type OptionsRiskLeg } from "./optionsRisk";

function leg(side: OptionsRiskLeg["side"], right: OptionsRiskLeg["right"], strike: number, qty?: number): OptionsRiskLeg {
  return qty === undefined ? { side, right, strike } : { side, right, strike, qty };
}

describe("legsAreDefinedRisk", () => {
  it.each([
    ["bull call debit spread", [leg("buy", "C", 100), leg("sell", "C", 110)]],
    ["bear put debit spread", [leg("buy", "P", 110), leg("sell", "P", 100)]],
    ["bull put credit spread", [leg("sell", "P", 110), leg("buy", "P", 100)]],
    ["bear call credit spread", [leg("sell", "C", 100), leg("buy", "C", 110)]],
    [
      "iron condor",
      [leg("sell", "C", 110), leg("buy", "C", 120), leg("sell", "P", 90), leg("buy", "P", 80)],
    ],
    [
      "iron butterfly body covered by both wings in total",
      [
        leg("sell", "C", 100, 2),
        leg("buy", "C", 90),
        leg("buy", "C", 110),
        leg("sell", "P", 100, 2),
        leg("buy", "P", 90),
        leg("buy", "P", 110),
      ],
    ],
    ["short qty covered across two long legs", [leg("sell", "C", 100, 2), leg("buy", "C", 110), leg("buy", "C", 120)]],
    ["no-sell legs", [leg("buy", "C", 100), leg("buy", "P", 100)]],
    ["empty legs", []],
  ])("is defined-risk: %s", (_name, legs) => {
    expect(legsAreDefinedRisk(legs)).toBe(true);
    expect(uncoveredShortCount(legs)).toBe(0);
  });

  it.each([
    ["long synthetic future", [leg("buy", "C", 100), leg("sell", "P", 100)]],
    ["short synthetic future", [leg("sell", "C", 100), leg("buy", "P", 100)]],
    ["naked short put", [leg("sell", "P", 100)]],
    ["naked short call", [leg("sell", "C", 100)]],
    ["same-strike long does not cover", [leg("sell", "C", 100), leg("buy", "C", 100)]],
    ["opposite-right long does not cover", [leg("sell", "C", 100), leg("buy", "P", 90)]],
    ["short qty 2 against long qty 1", [leg("sell", "P", 110, 2), leg("buy", "P", 100)]],
    [
      "iron condor missing a wing",
      [leg("sell", "C", 110), leg("buy", "C", 120), leg("sell", "P", 90)],
    ],
  ])("is undefined-risk: %s", (_name, legs) => {
    expect(legsAreDefinedRisk(legs)).toBe(false);
  });

  it("counts each uncovered SELL leg once", () => {
    expect(uncoveredShortCount([leg("buy", "C", 100), leg("sell", "P", 100)])).toBe(1);
    expect(uncoveredShortCount([leg("sell", "C", 100), leg("sell", "P", 100)])).toBe(2);
    expect(uncoveredShortCount([leg("sell", "P", 110, 2), leg("buy", "P", 100)])).toBe(1);
  });

  // One long cannot cover two shorts: the tail −(S−100) −(S−110) +(S−120) is unbounded.
  it("does not spend one long twice across two shorts of the same right", () => {
    const legs = [leg("sell", "C", 100), leg("sell", "C", 110), leg("buy", "C", 120)];
    expect(legsAreDefinedRisk(legs)).toBe(false);
    expect(uncoveredShortCount(legs)).toBeGreaterThanOrEqual(1);
  });

  it("is defined when two shorts of one right have two longs to cover them", () => {
    const legs = [leg("sell", "C", 100), leg("sell", "C", 110), leg("buy", "C", 120), leg("buy", "C", 130)];
    expect(legsAreDefinedRisk(legs)).toBe(true);
    expect(uncoveredShortCount(legs)).toBe(0);
  });

  it("leaves the put short uncovered when only the call short has a long", () => {
    const legs = [leg("sell", "C", 100), leg("sell", "P", 100), leg("buy", "C", 120)];
    expect(legsAreDefinedRisk(legs)).toBe(false);
    expect(uncoveredShortCount(legs)).toBe(1);
  });

  it("allocates cover independently per right", () => {
    const legs = [leg("sell", "C", 100), leg("sell", "P", 100), leg("buy", "C", 120), leg("buy", "P", 90)];
    expect(legsAreDefinedRisk(legs)).toBe(true);
    expect(uncoveredShortCount(legs)).toBe(0);
  });

  // Sell C110 can only use the C120 long (C110 is same-strike), so it must be
  // allocated before sell C100 spends that long, whichever order legs arrive in.
  it("allocates the most-constrained short first", () => {
    const legs = [leg("sell", "C", 100), leg("sell", "C", 110), leg("buy", "C", 120), leg("buy", "C", 110)];
    expect(legsAreDefinedRisk(legs)).toBe(true);
    expect(uncoveredShortCount(legs)).toBe(0);
  });
});
