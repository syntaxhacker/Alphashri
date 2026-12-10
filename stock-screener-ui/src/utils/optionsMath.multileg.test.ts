import { describe, expect, test } from "vitest";
import { netPremiumOf, payoffAt, payoffCurve, type OptionLeg } from "./optionsMath";
import goldenFixture from "../../tests/api/test_report_sim/fixtures/payoff_golden.json";

/** One lot = 100 units throughout; doubled legs use two lots. */
const U = 100;

const leg = (
  side: OptionLeg["side"],
  type: OptionLeg["type"],
  strike: number,
  premium: number,
  lots = 1,
): OptionLeg => ({ side, type, strike, premium, lots, lotSize: U });

interface StructureCase {
  name: string;
  legs: OptionLeg[];
  spot: number;
  /** Hand-summed from the structure itself — never calls payoffAt. */
  expected: (spot: number) => number;
  probes: number[];
  credit: boolean;
  netPremium: number;
  breakevens: number[];
  maxProfit: number | null;
  maxLoss: number | null;
}

const CASES: StructureCase[] = [
  {
    name: "bull call spread",
    legs: [leg("buy", "CE", 100, 6), leg("sell", "CE", 110, 3)],
    spot: 105,
    expected: (s) => U * (Math.max(0, s - 100) - 6) - U * (Math.max(0, s - 110) - 3),
    probes: [90, 100, 103, 110, 120],
    credit: false,
    netPremium: -300,
    breakevens: [103],
    maxProfit: 700,
    maxLoss: -300,
  },
  {
    name: "bear put spread",
    legs: [leg("buy", "PE", 110, 6), leg("sell", "PE", 100, 3)],
    spot: 105,
    expected: (s) => U * (Math.max(0, 110 - s) - 6) - U * (Math.max(0, 100 - s) - 3),
    probes: [90, 100, 107, 110, 120],
    credit: false,
    netPremium: -300,
    breakevens: [107],
    maxProfit: 700,
    maxLoss: -300,
  },
  {
    name: "long straddle",
    legs: [leg("buy", "CE", 100, 5), leg("buy", "PE", 100, 4)],
    spot: 100,
    expected: (s) => U * (Math.max(0, s - 100) - 5) + U * (Math.max(0, 100 - s) - 4),
    probes: [0, 80, 91, 100, 109, 120],
    credit: false,
    netPremium: -900,
    breakevens: [91, 109],
    maxProfit: null,
    maxLoss: -900,
  },
  {
    name: "short strangle",
    legs: [leg("sell", "CE", 110, 4), leg("sell", "PE", 90, 3)],
    spot: 100,
    expected: (s) => -U * (Math.max(0, s - 110) - 4) - U * (Math.max(0, 90 - s) - 3),
    probes: [0, 70, 83, 90, 100, 110, 117, 130],
    credit: true,
    netPremium: 700,
    breakevens: [83, 117],
    maxProfit: 700,
    maxLoss: null,
  },
  {
    name: "iron condor",
    legs: [
      leg("sell", "PE", 90, 3),
      leg("buy", "PE", 80, 1),
      leg("sell", "CE", 110, 4),
      leg("buy", "CE", 120, 1),
    ],
    spot: 100,
    expected: (s) =>
      -U * (Math.max(0, 90 - s) - 3) +
      U * (Math.max(0, 80 - s) - 1) -
      U * (Math.max(0, s - 110) - 4) +
      U * (Math.max(0, s - 120) - 1),
    probes: [0, 70, 85, 100, 115, 130],
    credit: true,
    netPremium: 500,
    breakevens: [85, 115],
    maxProfit: 500,
    maxLoss: -500,
  },
  {
    name: "butterfly",
    legs: [leg("buy", "CE", 90, 12), leg("sell", "CE", 100, 5, 2), leg("buy", "CE", 110, 1)],
    spot: 100,
    expected: (s) =>
      U * (Math.max(0, s - 90) - 12) -
      2 * U * (Math.max(0, s - 100) - 5) +
      U * (Math.max(0, s - 110) - 1),
    probes: [0, 80, 93, 100, 107, 120],
    credit: false,
    netPremium: -300,
    breakevens: [93, 107],
    maxProfit: 700,
    maxLoss: -300,
  },
  {
    name: "ratio spread",
    legs: [leg("buy", "CE", 100, 5), leg("sell", "CE", 110, 4, 2)],
    spot: 110,
    expected: (s) => U * (Math.max(0, s - 100) - 5) - 2 * U * (Math.max(0, s - 110) - 4),
    probes: [0, 90, 100, 110, 123, 140],
    credit: true,
    netPremium: 300,
    breakevens: [123],
    maxProfit: 1300,
    maxLoss: null,
  },
  {
    // Left tail floored at spot 0: max profit is finite and equals payoff(0).
    name: "long put",
    legs: [leg("buy", "PE", 100, 5)],
    spot: 100,
    expected: (s) => U * (Math.max(0, 100 - s) - 5),
    probes: [0, 90, 95, 100, 110],
    credit: false,
    netPremium: -500,
    breakevens: [95],
    maxProfit: 9500, // payoff(0) = (100 − 5) × 100
    maxLoss: -500,
  },
  {
    // Mirror image: max loss is finite and equals payoff(0), never null.
    name: "short put",
    legs: [leg("sell", "PE", 100, 5)],
    spot: 100,
    expected: (s) => -U * (Math.max(0, 100 - s) - 5),
    probes: [0, 90, 95, 100, 110],
    credit: true,
    netPremium: 500,
    breakevens: [95],
    maxProfit: 500,
    maxLoss: -9500, // payoff(0) = −(100 − 5) × 100
  },
  {
    // Peak ₹5 at spot 100 only: the profitable band (99.95, 100.05) is far
    // narrower than a chart step, so roots must come from the kink segments.
    name: "narrow-band butterfly",
    legs: [leg("buy", "CE", 90, 11), leg("sell", "CE", 100, 1.025, 2), leg("buy", "CE", 110, 1)],
    spot: 100,
    expected: (s) =>
      U * (Math.max(0, s - 90) - 11) - 2 * U * (Math.max(0, s - 100) - 1.025) + U * (Math.max(0, s - 110) - 1),
    probes: [0, 90, 99.95, 100, 100.05, 110, 130],
    credit: false,
    netPremium: -995,
    breakevens: [99.95, 100.05],
    maxProfit: 5,
    maxLoss: -995,
  },
  {
    // Root K + premium = 180 lies beyond the last (only) strike and the window.
    name: "long call far breakeven",
    legs: [leg("buy", "CE", 100, 80)],
    spot: 100,
    expected: (s) => U * (Math.max(0, s - 100) - 80),
    probes: [0, 90, 100, 150, 180, 220],
    credit: false,
    netPremium: -8000,
    breakevens: [180],
    maxProfit: null,
    maxLoss: -8000,
  },
];

const deepFreeze = <T,>(value: T): T => {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

describe("multi-leg payoff parity", () => {
  test.each(CASES)("$name: payoffAt equals the hand-summed leg intrinsics", ({ legs, probes, expected }) => {
    expect(probes.length).toBeGreaterThanOrEqual(5);
    for (const s of probes) {
      expect(payoffAt(s, legs)).toBeCloseTo(expected(s), 6);
    }
  });

  test.each(CASES)("$name: net premium sign and amount", ({ legs, spot, credit, netPremium }) => {
    const curve = payoffCurve(legs, spot);
    expect(curve.netPremium).toBeCloseTo(netPremium, 6);
    expect(curve.netPremium >= 0).toBe(credit);
  });

  test.each(CASES)("$name: breakevens and bounded / unbounded tails", (item) => {
    const { legs, spot, probes, breakevens, maxProfit, maxLoss, expected } = item;
    const curve = payoffCurve(legs, spot);
    expect(curve.breakevens).toHaveLength(breakevens.length);
    breakevens.forEach((be, index) => expect(curve.breakevens[index]).toBeCloseTo(be, 6));
    // Roots really are roots: the hand-summed payoff flips sign across each one.
    for (const be of breakevens) {
      expect(payoffAt(be, legs)).toBeCloseTo(expected(be), 6);
      expect(Math.abs(payoffAt(be, legs))).toBeLessThan(1e-5);
    }

    if (maxProfit === null) expect(curve.maxProfit).toBeNull();
    else expect(curve.maxProfit).toBeCloseTo(maxProfit, 6);
    if (maxLoss === null) expect(curve.maxLoss).toBeNull();
    else expect(curve.maxLoss).toBeCloseTo(maxLoss, 6);

    // The default ±10 % chart window can sit entirely inside a condor's profit
    // band, so sample the structural extremes (spot 0 and past the last strike)
    // rather than the window when checking that a finite bound is attained.
    const farTail = Math.max(...legs.map((l) => l.strike)) * 3;
    const samples = [0, ...probes, farTail].map(expected);
    if (maxProfit !== null) expect(Math.max(...samples)).toBeGreaterThanOrEqual(maxProfit - 1e-5);
    if (maxLoss !== null) expect(Math.min(...samples)).toBeLessThanOrEqual(maxLoss + 1e-5);
  });

  test.each(CASES)("$name: curve spots stay finite and positive", ({ legs, spot }) => {
    const curve = payoffCurve(legs, spot, { points: 31 });
    expect(curve.points).toHaveLength(31);
    for (let i = 0; i < curve.points.length; i++) {
      expect(Number.isFinite(curve.points[i].spot)).toBe(true);
      expect(curve.points[i].spot).toBeGreaterThan(0);
      expect(Number.isFinite(curve.points[i].pnl)).toBe(true);
      if (i > 0) expect(curve.points[i].spot).toBeGreaterThan(curve.points[i - 1].spot);
    }
  });

  test.each(CASES)("$name: never mutates the input legs", ({ legs, spot }) => {
    const before = JSON.stringify(legs);
    const frozen = deepFreeze(legs.map((l) => ({ ...l })));
    expect(() => payoffAt(spot, frozen)).not.toThrow();
    expect(() => payoffCurve(frozen, spot)).not.toThrow();
    expect(JSON.stringify(frozen)).toBe(before);
  });
});

describe("tail bounds", () => {
  test("a short put's left tail is valued at spot 0, not at the right sentinel", () => {
    const shortPut = [leg("sell", "PE", 90, 3)];
    expect(payoffAt(0, shortPut)).toBeCloseTo(-U * (90 - 3), 6);
    const curve = payoffCurve(shortPut, 100);
    expect(curve.maxProfit).toBeCloseTo(300, 6);
    expect(curve.maxLoss).toBeCloseTo(-8700, 6);
    expect(curve.maxLoss).not.toBeNull();
    expect(curve.maxLoss).toBeCloseTo(payoffAt(0, shortPut), 6);
  });

  test("a long put's max profit is finite at payoff(0), not null", () => {
    const longPut = [leg("buy", "PE", 100, 5)];
    const curve = payoffCurve(longPut, 100);
    expect(curve.maxProfit).not.toBeNull();
    expect(curve.maxProfit).toBeCloseTo(payoffAt(0, longPut), 6);
    expect(curve.maxProfit).toBeCloseTo(U * (100 - 5), 6);
    expect(curve.maxLoss).toBeCloseTo(-500, 6);
  });

  test("narrow band: analytic roots 99.95/100.05 survive a sample grid that never lands in profit", () => {
    const legs = CASES.find((c) => c.name === "narrow-band butterfly")!.legs;
    // 240 points over ±90 %: step ≈ 0.75 straddles the 0.1-wide band entirely.
    const curve = payoffCurve(legs, 100, { widthPct: 0.9, points: 240 });
    expect(curve.points.every((p) => p.pnl <= 0)).toBe(true);
    expect(curve.breakevens).toHaveLength(2);
    expect(curve.breakevens[0]).toBeCloseTo(99.95, 6);
    expect(curve.breakevens[1]).toBeCloseTo(100.05, 6);
    expect(payoffAt(curve.breakevens[0], legs)).toBeCloseTo(0, 5);
    expect(payoffAt(curve.breakevens[1], legs)).toBeCloseTo(0, 5);
    expect(curve.maxProfit).toBeCloseTo(5, 6);
  });

  test("far root: long call breakeven K + premium far beyond the last strike", () => {
    const legs = [leg("buy", "CE", 100, 1000)];
    const curve = payoffCurve(legs, 100);
    expect(curve.breakevens).toHaveLength(1);
    expect(curve.breakevens[0]).toBeCloseTo(1100, 6);
    expect(curve.breakevens[0]).toBeGreaterThan(100);
    expect(curve.maxProfit).toBeNull();
    expect(curve.maxLoss).toBeCloseTo(-100000, 6);
  });

  test("far root: near-cancelling CE ratio (100:101) still finds the root past the sentinel", () => {
    // Gross CE units nearly cancel (net −100), so the final-segment root sits
    // at 110 + 90900/100 = 1019 — past any premium-scaled sentinel.
    const legs = [leg("buy", "CE", 100, 10, 100), leg("sell", "CE", 110, 9, 101)];
    const curve = payoffCurve(legs, 100);
    expect(curve.breakevens).toHaveLength(2);
    expect(curve.breakevens[0]).toBeCloseTo(100.91, 6);
    expect(curve.breakevens[1]).toBeCloseTo(1019, 6);
    expect(payoffAt(curve.breakevens[1], legs)).toBeCloseTo(0, 5);
    expect(curve.maxProfit).toBeCloseTo(90900, 6);
    expect(curve.maxLoss).toBeNull(); // right tail is the unbounded side here
    expect(curve.netPremium).toBeCloseTo(-9100, 6);
  });

  test("short strangle: finite PE left tail but unbounded CE right tail", () => {
    const strangle = CASES.find((c) => c.name === "short strangle")!.legs;
    expect(payoffAt(0, strangle)).toBeCloseTo(-8300, 6);
    const curve = payoffCurve(strangle, 100);
    expect(curve.maxProfit).toBeCloseTo(700, 6);
    expect(curve.maxLoss).toBeNull();
  });

  test("null marks an unbounded tail, never a truncated chart-window number", () => {
    const longCall = payoffCurve([leg("buy", "CE", 100, 6)], 100);
    expect(longCall.maxProfit).toBeNull();
    expect(longCall.maxLoss).toBeCloseTo(-600, 6);
    const shortCall = payoffCurve([leg("sell", "CE", 100, 6)], 100);
    expect(shortCall.maxLoss).toBeNull();
    expect(shortCall.maxProfit).toBeCloseTo(600, 6);
  });
});

// ---------------------------------------------------------------------------
// Shared cross-language lock: the same fixture drives the Python analytic
// payoff in tests/api/test_report_sim/test_structures.py, so a breakeven /
// bound divergence in either language fails here or there.
// ---------------------------------------------------------------------------

interface GoldenLeg {
  action: string;
  opt: string;
  strike: number;
  premium: number;
  qty: number;
}

interface GoldenCase {
  name: string;
  spot: number;
  legs: GoldenLeg[];
  breakevens: number[];
  maxProfit: number | null;
  maxLoss: number | null;
  netDebit: number;
}

/** Breakevens are stored 2dp in the fixture: abs tolerance 0.01 (stated). */
const GOLDEN_BE_TOL = 0.01;

function goldenLegs(c: GoldenCase): OptionLeg[] {
  return c.legs.map((l) => {
    if (l.action !== "BUY" && l.action !== "SELL") {
      throw new Error(`${c.name}: unknown golden action ${l.action}`);
    }
    if (l.opt !== "CE" && l.opt !== "PE") {
      throw new Error(`${c.name}: unknown golden opt ${l.opt}`);
    }
    // Fixture qty is a unit count (lotSize 1), matching the Python ResolvedLeg
    // construction in test_structures.py where qty doubles as lots × lotSize=1.
    return {
      side: l.action === "BUY" ? "buy" : "sell",
      type: l.opt,
      strike: l.strike,
      premium: l.premium,
      lots: l.qty,
      lotSize: 1,
    };
  });
}

/** Hand-summed intrinsic − premium from the raw fixture legs — never payoffAt. */
function handPayoffAt(spot: number, legs: readonly GoldenLeg[]): number {
  let total = 0;
  for (const l of legs) {
    const intrinsic =
      l.opt === "CE" ? Math.max(0, spot - l.strike) : Math.max(0, l.strike - spot);
    total += (l.action === "BUY" ? 1 : -1) * l.qty * (intrinsic - l.premium);
  }
  return total;
}

const GOLDEN_CASES = (goldenFixture as unknown as { cases: GoldenCase[] }).cases.map((c) => ({
  name: c.name,
  spot: c.spot,
  breakevens: c.breakevens,
  maxProfit: c.maxProfit,
  maxLoss: c.maxLoss,
  netDebit: c.netDebit,
  rawLegs: c.legs,
  legs: goldenLegs(c),
}));

describe("shared payoff_golden.json cross-language lock", () => {
  test("fixture carries the 11 shared cases with unique names", () => {
    expect(GOLDEN_CASES).toHaveLength(11);
    expect(new Set(GOLDEN_CASES.map((c) => c.name)).size).toBe(11);
  });

  test.each(GOLDEN_CASES)("$name: breakevens and unbounded tails match the fixture", (g) => {
    const curve = payoffCurve(g.legs, g.spot);
    // TS payoffCurve reports spots > 0 only (analysePayoff's pushRoot drops 0),
    // while the Python band API returns the lo edge 0 for a flat-zero segment.
    // That domain difference is the only permitted mismatch: the 0 root itself
    // is still verified as a payoffAt probe below.
    const expected = g.breakevens.filter((be) => be > 0);
    expect(curve.breakevens).toHaveLength(expected.length);
    expected.forEach((be, index) => {
      expect(Math.abs(curve.breakevens[index] - be)).toBeLessThanOrEqual(GOLDEN_BE_TOL);
    });

    // Finite money: toBeCloseTo(..., 6) is abs < 5e-7, stricter than the
    // 1e-6 × qty-scale bound (total qty ≥ 1 for every fixture case).
    if (g.maxProfit === null) expect(curve.maxProfit).toBeNull();
    else expect(curve.maxProfit).toBeCloseTo(g.maxProfit, 6);
    if (g.maxLoss === null) expect(curve.maxLoss).toBeNull();
    else expect(curve.maxLoss).toBeCloseTo(g.maxLoss, 6);
  });

  test.each(GOLDEN_CASES)("$name: netDebit is debit-positive −netPremiumOf", (g) => {
    // Abs tol 1e-6 via 6dp precision (abs < 5e-7), holding at any qty scale ≥ 1.
    expect(-netPremiumOf(g.legs)).toBeCloseTo(g.netDebit, 6);
    expect(payoffCurve(g.legs, g.spot).netPremium).toBeCloseTo(-g.netDebit, 6);
  });

  test.each(GOLDEN_CASES)("$name: payoffAt(spot) equals hand-summed intrinsic − premium", (g) => {
    for (const s of [0, g.spot, ...g.breakevens]) {
      expect(payoffAt(s, g.legs)).toBeCloseTo(handPayoffAt(s, g.rawLegs), 6);
    }
  });
});
