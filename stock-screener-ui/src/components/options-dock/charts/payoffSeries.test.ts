import { describe, expect, it } from "vitest";
import { splitPayoffSeries } from "./payoffSeries";

/** A long call at 100 paying 5: profit above 105, loss below. */
const call = [
  { spot: 90, pnl: -5 },
  { spot: 100, pnl: -5 },
  { spot: 110, pnl: 5 },
  { spot: 120, pnl: 15 },
];

describe("splitPayoffSeries", () => {
  it("joins both colours at the exact breakeven instead of leaving a gap", () => {
    const split = splitPayoffSeries(call, [105]);
    const be = split.xs.indexOf(105);
    expect(be).toBeGreaterThan(0);
    expect(split.profit[be]).toBe(0);
    expect(split.loss[be]).toBe(0);
    expect(split.profit[be - 1]).toBeNull();
    expect(split.loss[be + 1]).toBeNull();
  });

  it("keeps one value per category and every original sample", () => {
    const split = splitPayoffSeries(call, [105]);
    expect(split.xs).toEqual([90, 100, 105, 110, 120]);
    expect(split.profit).toHaveLength(split.xs.length);
    expect(split.loss).toHaveLength(split.xs.length);
    expect(split.xs.filter((x) => x === 105)).toHaveLength(1);
  });

  it("ignores a breakeven outside the sampled window and non-finite points", () => {
    const split = splitPayoffSeries(
      [...call, { spot: Number.NaN, pnl: 1 }, { spot: 130, pnl: Number.NaN }],
      [50, 200],
    );
    expect(split.xs).toEqual([90, 100, 110, 120]);
  });

  it("returns empty series when there is nothing to plot", () => {
    expect(splitPayoffSeries([])).toEqual({ xs: [], profit: [], loss: [] });
  });
});
