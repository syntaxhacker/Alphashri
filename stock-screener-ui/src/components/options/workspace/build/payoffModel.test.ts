import { describe, expect, it } from "vitest";
import type { LegSide, OptionLeg, OptionRight } from "@/types/optionsWorkspace";
import { payoffAt } from "@/utils/optionsMath";
import {
  buildPayoffModel,
  legsToExpiries,
  payoffColumnExpiries,
  toMathLegs,
  toMatrixLegs,
  type PayoffModelInput,
} from "./payoffModel";

const EXP_A = "2026-12-24";
const EXP_B = "2027-01-28";

function leg(input: {
  id: string;
  side: LegSide;
  right: OptionRight;
  strike: number;
  entryPrice: number;
  qty?: number;
  multiplier?: number;
  expiry?: string;
}): OptionLeg {
  return {
    id: input.id,
    symbol: "NIFTY",
    expiry: input.expiry ?? EXP_A,
    strike: input.strike,
    right: input.right,
    side: input.side,
    qty: input.qty ?? 1,
    multiplier: input.multiplier ?? 100,
    entryPrice: input.entryPrice,
  };
}

const bearPut = [
  leg({ id: "p1", side: "buy", right: "P", strike: 110, entryPrice: 6 }),
  leg({ id: "p2", side: "sell", right: "P", strike: 100, entryPrice: 3 }),
];

const creditPut = [
  leg({ id: "c1", side: "sell", right: "P", strike: 110, entryPrice: 6 }),
  leg({ id: "c2", side: "buy", right: "P", strike: 100, entryPrice: 3 }),
];

const ironCondor = [
  leg({ id: "i1", side: "sell", right: "P", strike: 90, entryPrice: 3 }),
  leg({ id: "i2", side: "buy", right: "P", strike: 80, entryPrice: 1 }),
  leg({ id: "i3", side: "sell", right: "C", strike: 110, entryPrice: 4 }),
  leg({ id: "i4", side: "buy", right: "C", strike: 120, entryPrice: 1 }),
];

function input(over: Partial<PayoffModelInput> = {}): PayoffModelInput {
  return {
    legs: bearPut,
    spot: 105,
    iv: 0.15,
    dteYears: 30 / 365,
    widthPct: 0.1,
    rangePct: 0.1,
    expiries: [EXP_A],
    asOf: "2026-11-27",
    ...over,
  };
}

describe("payoffModel adapter", () => {
  it("converts canonical legs without re-deriving premium or units", () => {
    const math = toMathLegs([
      bearPut[0],
      { ...bearPut[1], qty: 2, multiplier: 75, side: "sell" },
    ]);
    expect(math[0]).toEqual({ side: "buy", type: "PE", strike: 110, premium: 6, lots: 1, lotSize: 100 });
    expect(math[1]).toEqual({ side: "sell", type: "PE", strike: 100, premium: 3, lots: 2, lotSize: 75 });
    expect(toMatrixLegs(bearPut)).toEqual([
      { action: "BUY", opt: "PE", strike: 110, premium: 6, qty: 100 },
      { action: "SELL", opt: "PE", strike: 100, premium: 3, qty: 100 },
    ]);
  });

  it("bear put spread: payoff, breakeven and bounded max P/L", () => {
    const model = buildPayoffModel(input());
    const math = toMathLegs(bearPut);
    expect(payoffAt(90, math)).toBe(700);
    expect(payoffAt(105, math)).toBe(200);
    expect(payoffAt(120, math)).toBe(-300);
    expect(model.curve.breakevens).toEqual([107]);
    expect(model.curve.maxProfit).toBe(700);
    expect(model.curve.maxLoss).toBe(-300);
    expect(model.curve.netPremium).toBe(-300);
    for (const point of model.curve.points) {
      expect(point.pnl).toBe(payoffAt(point.spot, math));
    }
  });

  it("doubling contracts doubles every payoff bound", () => {
    const doubled = buildPayoffModel(
      input({ legs: bearPut.map((leg) => ({ ...leg, qty: 2 })) }),
    );
    expect(doubled.curve.breakevens).toEqual([107]);
    expect(doubled.curve.maxProfit).toBe(1400);
    expect(doubled.curve.maxLoss).toBe(-600);
  });

  it("credit put spread keeps the credit positive and the loss bounded", () => {
    const model = buildPayoffModel(input({ legs: creditPut }));
    expect(model.curve.netPremium).toBe(300);
    expect(model.curve.breakevens).toEqual([107]);
    expect(model.curve.maxProfit).toBe(300);
    expect(model.curve.maxLoss).toBe(-700);
    expect(payoffAt(90, toMathLegs(creditPut))).toBe(-700);
  });

  it("iron condor has two breakevens and defined risk on both tails", () => {
    const model = buildPayoffModel(input({ legs: ironCondor, widthPct: 0.25 }));
    expect(model.curve.netPremium).toBe(500);
    expect(model.curve.breakevens).toEqual([85, 115]);
    expect(model.curve.maxProfit).toBe(500);
    expect(model.curve.maxLoss).toBe(-500);
    expect(model.matrix.kpis.maxProfit).toBe(500);
    expect(model.matrix.kpis.maxLoss).toBe(-500);
  });

  it("no legs yields an empty, unavailable model — never a 0 % POP or flat Greeks", () => {
    const model = buildPayoffModel(input({ legs: [], spot: Number.NaN }));
    expect(model.hasLegs).toBe(false);
    expect(model.curve.points).toEqual([]);
    expect(model.curve.maxProfit).toBeNull();
    expect(model.curve.maxLoss).toBeNull();
    expect(Number.isNaN(model.probability.pop)).toBe(true);
    expect(model.probability.density).toEqual([]);
    expect(Number.isNaN(model.sigma)).toBe(true);
    expect(model.greeks).toEqual({
      delta: null,
      gamma: null,
      theta: null,
      vega: null,
      partial: true,
    });
    expect(model.matrix.strikes).toEqual([]);
  });

  it("unbounded tails stay null so the strip can print ∞", () => {
    const longCall = [leg({ id: "l", side: "buy", right: "C", strike: 100, entryPrice: 5 })];
    const model = buildPayoffModel(input({ legs: longCall }));
    expect(model.curve.maxProfit).toBeNull();
    expect(model.curve.maxLoss).toBe(-500);
    const shortCall = [leg({ id: "s", side: "sell", right: "C", strike: 100, entryPrice: 5 })];
    expect(buildPayoffModel(input({ legs: shortCall })).curve.maxLoss).toBeNull();
  });

  it("multi-expiry legs produce one heatmap column per date, sorted", () => {
    const legs = [
      leg({ id: "a", side: "buy", right: "P", strike: 100, entryPrice: 4, expiry: EXP_B }),
      leg({ id: "b", side: "sell", right: "P", strike: 90, entryPrice: 2, expiry: EXP_A }),
    ];
    expect(legsToExpiries(legs)).toEqual([EXP_A, EXP_B]);
    const model = buildPayoffModel(input({ legs, expiries: legsToExpiries(legs) }));
    expect(model.matrix.expiries).toEqual([EXP_A, EXP_B]);
    expect(model.matrix.cells.length).toBe(model.matrix.strikes.length);
    for (const row of model.matrix.cells) {
      expect(row).toHaveLength(2);
      for (const cell of row) expect(cell.pnl).not.toBeNull();
    }
    // No explicit columns: still derived from the legs, not a single fallback.
    expect(buildPayoffModel(input({ legs, expiries: [] })).matrix.expiries).toEqual([EXP_A, EXP_B]);
  });

  it("payoff columns are leg expiries ∪ selected expiry — sorted, valid ISO only, never the listing", () => {
    const selected = "2026-12-15";
    const onSelected = [leg({ id: "a", side: "buy", right: "P", strike: 100, entryPrice: 4, expiry: selected })];
    // Leg on the selected expiry: exactly one column, not every listing expiry.
    expect(payoffColumnExpiries(onSelected, selected)).toEqual([selected]);
    expect(
      buildPayoffModel(input({ legs: onSelected, expiries: payoffColumnExpiries(onSelected, selected) }))
        .matrix.expiries,
    ).toEqual([selected]);

    // Legs spanning two expiries (given unsorted): both columns, ascending.
    const spanning = [
      leg({ id: "b", side: "buy", right: "P", strike: 110, entryPrice: 4, expiry: EXP_B }),
      ...onSelected.map((l) => ({ ...l, id: "a2" })),
    ];
    expect(payoffColumnExpiries(spanning, selected)).toEqual([selected, EXP_B]);

    // No legs: the selected view expiry alone is the single honest column.
    expect(payoffColumnExpiries([], selected)).toEqual([selected]);
    expect(
      buildPayoffModel(input({ legs: [], expiries: payoffColumnExpiries([], selected) })).matrix.expiries,
    ).toEqual([selected]);

    // An absent/invalid selected expiry adds nothing; leg columns still stand.
    expect(payoffColumnExpiries(onSelected, "")).toEqual([selected]);
    expect(payoffColumnExpiries(onSelected, "15 Dec 2026")).toEqual([selected]);
  });

  it("what-if DTE, IV and range change the model inputs", () => {
    const near = buildPayoffModel(input({ dteYears: 7 / 365 }));
    const far = buildPayoffModel(input({ dteYears: 30 / 365 }));
    expect(far.sigma).toBeGreaterThan(near.sigma);
    expect(far.probability.pop).not.toBe(near.probability.pop);

    const lowIv = buildPayoffModel(input({ iv: 0.05 }));
    const highIv = buildPayoffModel(input({ iv: 0.35 }));
    expect(highIv.sigma).toBeGreaterThan(lowIv.sigma);
    expect(highIv.probability.pop).not.toBe(lowIv.probability.pop);

    const narrow = buildPayoffModel(input({ rangePct: 0.02, widthPct: 0.02 }));
    const wide = buildPayoffModel(input({ rangePct: 0.2, widthPct: 0.2 }));
    expect(wide.matrix.strikes.length).toBeGreaterThan(narrow.matrix.strikes.length);
    expect(wide.curve.points[0].spot).toBeLessThan(narrow.curve.points[0].spot);
  });

  it("unavailable Greeks stay null; a missing component nulls only that aggregate", () => {
    expect(buildPayoffModel(input()).greeks).toEqual({
      delta: null,
      gamma: null,
      theta: null,
      vega: null,
      partial: true,
    });
    const partial = buildPayoffModel(
      input({
        greeksByLeg: (l) =>
          l.id === "p1"
            ? { delta: 0.4, gamma: 0.02, theta: -1, vega: 2 }
            : { delta: -0.3, gamma: -0.01, vega: 1 },
      }),
    );
    expect(partial.greeks.delta).toBeCloseTo(70);
    expect(partial.greeks.gamma).toBeCloseTo(3);
    expect(partial.greeks.theta).toBeNull();
    expect(partial.greeks.vega).toBeCloseTo(100);
    expect(partial.greeks.partial).toBe(true);
  });

  it("a leg without a carried lot size defaults to already-units (lotSize 1), consistently for math and matrix legs", () => {
    // Workspace legs normally carry the backend lot size in `multiplier`; a leg
    // reconstructed without one must not vanish from the payoff (qty × 1 units).
    const bare = [{ ...bearPut[0], multiplier: undefined as unknown as number }];
    expect(toMathLegs(bare)).toEqual([
      { side: "buy", type: "PE", strike: 110, premium: 6, lots: 1, lotSize: 1 },
    ]);
    expect(toMatrixLegs(bare)).toEqual([
      { action: "BUY", opt: "PE", strike: 110, premium: 6, qty: 1 },
    ]);
    // An explicit non-positive multiplier is still not a position.
    expect(toMathLegs([{ ...bearPut[0], multiplier: 0 }])).toEqual([]);
  });

  it("flags a leg without an entry price instead of silently free premium", () => {
    const bare = [{ ...bearPut[0], entryPrice: undefined }];
    expect(buildPayoffModel(input({ legs: bare })).missingEntryPrice).toBe(true);
    expect(buildPayoffModel(input({ legs: bearPut })).missingEntryPrice).toBe(false);
  });
});

describe("payoffModel — modelCurves today/target repricing", () => {
  const nearestIndex = (
    points: readonly { spot: number; pnl: number }[],
    target: number,
  ): number => {
    let best = 0;
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(points[i].spot - target) < Math.abs(points[best].spot - target)) best = i;
    }
    return best;
  };

  const longStraddle = [
    leg({ id: "sc", side: "buy", right: "C", strike: 100, entryPrice: 5 }),
    leg({ id: "sp", side: "buy", right: "P", strike: 100, entryPrice: 5 }),
  ];
  const longCall = [leg({ id: "lc", side: "buy", right: "C", strike: 100, entryPrice: 5 })];

  it("long straddle: today P&L beats expiry P&L at ATM (positive net time value)", () => {
    const model = buildPayoffModel(
      input({ legs: longStraddle, spot: 100, iv: 0.2, dteYears: 30 / 365 }),
    );
    expect(model.actualDteDays).toBe(27);
    expect(model.modelCurves.today).not.toBeNull();
    expect(model.modelCurves.today).toHaveLength(model.curve.points.length);
    const atm = nearestIndex(model.curve.points, 100);
    expect(model.curve.points[atm].spot).toBeCloseTo(100, 6);
    expect(model.curve.points[atm].pnl).toBeCloseTo(-1000, 6);
    expect(model.modelCurves.today![atm]).toBeGreaterThan(model.curve.points[atm].pnl);
    // Near ATM both legs still carry positive net time value; far tails are not
    // asserted — the mandated Black-76 (r = 6.5 %) gives a deep-ITM put
    // negative time value, so the net can dip below expiry there.
    for (const target of [95, 105]) {
      const idx = nearestIndex(model.curve.points, target);
      expect(model.modelCurves.today![idx]).toBeGreaterThan(model.curve.points[idx].pnl);
    }
  });

  it("single long call: today repricing sits above expiry at ATM and both OTM points", () => {
    const model = buildPayoffModel(
      input({ legs: longCall, spot: 100, iv: 0.2, dteYears: 30 / 365 }),
    );
    expect(model.modelCurves.today).not.toBeNull();
    for (const target of [90, 100, 110]) {
      const idx = nearestIndex(model.curve.points, target);
      expect(model.curve.points[idx].spot).toBeCloseTo(target, 6);
      expect(model.modelCurves.today![idx]).toBeGreaterThan(model.curve.points[idx].pnl);
    }
  });

  it("modelCurves are null when IV is unavailable", () => {
    for (const iv of [null, 0, Number.NaN]) {
      const model = buildPayoffModel(input({ legs: longCall, spot: 100, iv }));
      expect(model.modelCurves.today).toBeNull();
      expect(model.modelCurves.target).toBeNull();
      expect(model.targetDteDays).toBeNull();
      expect(model.actualDteDays).toBe(27);
    }
  });

  it("modelCurves are null when actual DTE is zero (expiry day) or past", () => {
    const onExpiry = buildPayoffModel(
      input({ legs: longCall, spot: 100, iv: 0.2, asOf: EXP_A }),
    );
    expect(onExpiry.actualDteDays).toBe(0);
    expect(onExpiry.modelCurves.today).toBeNull();
    expect(onExpiry.modelCurves.target).toBeNull();
    expect(onExpiry.targetDteDays).toBeNull();

    const past = buildPayoffModel(
      input({ legs: longCall, spot: 100, iv: 0.2, asOf: "2026-12-25" }),
    );
    expect(past.actualDteDays).toBe(-1);
    expect(past.modelCurves.today).toBeNull();
    expect(past.modelCurves.target).toBeNull();
  });

  it("target DTE clamps to actual DTE: 30 requested with 2 actual uses 2", () => {
    const model = buildPayoffModel(
      input({ legs: longCall, spot: 100, iv: 0.2, dteYears: 30 / 365, asOf: "2026-12-22" }),
    );
    expect(model.actualDteDays).toBe(2);
    expect(model.targetDteDays).toBeCloseTo(2, 6);
    expect(model.modelCurves.today).not.toBeNull();
    expect(model.modelCurves.target).not.toBeNull();
    expect(model.modelCurves.target).toHaveLength(model.curve.points.length);
    // Clamped target T equals today's T, so the two series coincide point for point.
    for (let i = 0; i < model.curve.points.length; i++) {
      expect(model.modelCurves.target![i]).toBeCloseTo(model.modelCurves.today![i]!, 6);
    }
  });

  it("target inside actual DTE decays toward expiry: expiry < target < today at ATM", () => {
    const model = buildPayoffModel(
      input({ legs: longStraddle, spot: 100, iv: 0.2, dteYears: 7 / 365 }),
    );
    expect(model.actualDteDays).toBe(27);
    expect(model.targetDteDays).toBeCloseTo(7, 6);
    const atm = nearestIndex(model.curve.points, 100);
    expect(model.modelCurves.target![atm]).toBeGreaterThan(model.curve.points[atm].pnl);
    expect(model.modelCurves.target![atm]).toBeLessThan(model.modelCurves.today![atm]!);
  });
});
