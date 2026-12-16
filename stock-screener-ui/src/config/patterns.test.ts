import { describe, expect, it } from "vitest";
import type { TFSpec } from "@/types/chartPatterns";
import {
  LOOKBACK_OPTIONS,
  clampLookbackBars,
  lookbackCapForMinutes,
  lookbackCapForTimeframe,
  lookbackOptionsForTimeframe,
} from "./patterns";

function tfSpec(id: string, minutes: number): TFSpec {
  return { id, label: id, minutes, native: true, source_tf: null, max_lookback_days: 3650, min_bars: 60 };
}

describe("lookback per-TF caps (mirror backend _achievable_bars, 3650d window)", () => {
  it("caps 1D/1W/1M at 2607/521/121", () => {
    expect(lookbackCapForTimeframe("1D")).toBe(2607);
    expect(lookbackCapForTimeframe("1W")).toBe(521);
    expect(lookbackCapForTimeframe("1M")).toBe(121);
  });

  it("keeps every intraday timeframe at the global 5000 cap", () => {
    for (const id of ["1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h"]) {
      expect(lookbackCapForTimeframe(id)).toBe(5000);
    }
  });

  it("falls back to the global cap for unknown/absent timeframes", () => {
    expect(lookbackCapForTimeframe("banana")).toBe(5000);
    expect(lookbackCapForTimeframe(null)).toBe(5000);
    expect(lookbackCapForTimeframe(undefined)).toBe(5000);
    expect(lookbackCapForMinutes(null)).toBe(5000);
    expect(lookbackCapForMinutes(0)).toBe(5000);
  });

  it("derives caps from minutes for custom TFs (spec object or catalog entry)", () => {
    expect(lookbackCapForTimeframe(tfSpec("customW", 10080))).toBe(521);
    expect(lookbackCapForTimeframe("customW", [tfSpec("customW", 10080)])).toBe(521);
    expect(lookbackCapForMinutes(43200)).toBe(121);
    expect(lookbackCapForMinutes(1440)).toBe(2607);
  });
});

describe("lookbackOptionsForTimeframe", () => {
  it("1M keeps only options ≤121", () => {
    expect(lookbackOptionsForTimeframe("1M")).toEqual([60, 120]);
  });

  it("1W keeps only options ≤521", () => {
    expect(lookbackOptionsForTimeframe("1W")).toEqual([60, 120, 250, 500]);
  });

  it("1D and intraday keep the full ladder", () => {
    expect(lookbackOptionsForTimeframe("1D")).toEqual(LOOKBACK_OPTIONS);
    expect(lookbackOptionsForTimeframe("15m")).toEqual(LOOKBACK_OPTIONS);
    expect(lookbackOptionsForTimeframe(null)).toEqual(LOOKBACK_OPTIONS);
  });
});

describe("clampLookbackBars", () => {
  it("clamps over-cap values to the largest allowed option", () => {
    expect(clampLookbackBars(1000, "1M")).toBe(120);
    expect(clampLookbackBars(250, "1M")).toBe(120);
    expect(clampLookbackBars(1000, "1W")).toBe(500);
  });

  it("leaves within-cap values (and null) unchanged", () => {
    expect(clampLookbackBars(120, "1M")).toBe(120);
    expect(clampLookbackBars(1000, "1D")).toBe(1000);
    expect(clampLookbackBars(1000, "5m")).toBe(1000);
    expect(clampLookbackBars(null, "1M")).toBeNull();
  });
});
