import { describe, expect, test } from "vitest";
import { valueGateLabel } from "./gateLabels";

// The two FCF keys are different units and must not be conflated with each
// other (or with the market snapshot's ratio `fcf_yield_min` wire bound):
// `fcf_yield_pct_min` is a 0..1 sector percentile; `min_fcf_yield` is an
// absolute value-scan percent (that backend ships fcf/mcap×100).
describe("valueGateLabel — FCF units", () => {
  test("fcf_yield_pct_min reads as a percentile, scaling 0..1 to %", () => {
    expect(valueGateLabel("fcf_yield_pct_min", 0.65)).toBe("FCF yield percentile ≥ 65%");
    expect(valueGateLabel("fcf_yield_pct_min", 0.8)).toBe("FCF yield percentile ≥ 80%");
  });

  test("min_fcf_yield reads as an absolute percent, unscaled", () => {
    expect(valueGateLabel("min_fcf_yield", 1)).toBe("FCF yield ≥ 1%");
    expect(valueGateLabel("min_fcf_yield", 3)).toBe("FCF yield ≥ 3%");
  });
});
