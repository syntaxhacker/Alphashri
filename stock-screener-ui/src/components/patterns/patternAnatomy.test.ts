import { describe, expect, test } from "vitest";
import {
  PATTERN_ANATOMY,
  PATTERN_CONFIDENCE_TOOLTIP,
  PATTERN_SLOT_CLASS,
  confidenceTitle,
  formatConfidence,
  formatHitChange,
  formatHitPrice,
  formatPatternChange,
  formatPatternPrice,
  patternStatus,
  patternStatusBadgeTone,
} from "./patternAnatomy";

describe("PATTERN_ANATOMY", () => {
  test("defines one slot order for every card variant", () => {
    expect(PATTERN_ANATOMY).toEqual([
      "identity",
      "pattern",
      "direction",
      "status",
      "confidence",
      "price",
      "change",
      "age",
      "actions",
    ]);
  });

  test("fixed numeric slots are tabular and width-locked so live updates cannot reflow", () => {
    for (const key of ["confidence", "price", "change", "age"] as const) {
      expect(PATTERN_SLOT_CLASS[key]).toContain("tabular-nums");
      expect(PATTERN_SLOT_CLASS[key]).toMatch(/\bw-(11|14|20|28)\b/);
    }
  });
});

describe("formatConfidence", () => {
  test("prints one decimal with an explicit % unit", () => {
    expect(formatConfidence(80)).toBe("80.0%");
    expect(formatConfidence(72.25)).toBe("72.3%");
    expect(formatConfidence(0)).toBe("0.0%");
    expect(formatConfidence(-3.25)).toBe("-3.3%");
  });

  test("renders an em dash for missing or non-finite values, never 0%", () => {
    for (const value of [null, undefined, Number.NaN, Infinity, -Infinity]) {
      expect(formatConfidence(value)).toBe("—");
    }
  });

  test("title carries the unit and the fit-confidence explanation", () => {
    expect(confidenceTitle(78.4)).toBe(
      `Confidence 78.4% — ${PATTERN_CONFIDENCE_TOOLTIP}`,
    );
    expect(confidenceTitle(null)).toBe(
      `${PATTERN_CONFIDENCE_TOOLTIP} Confidence unavailable.`,
    );
  });
});

describe("formatPatternPrice / formatHitPrice", () => {
  test("formats INR with ₹ and exactly two decimals", () => {
    expect(formatPatternPrice(120)).toBe("₹120.00");
    expect(formatPatternPrice(2345.6789)).toBe("₹2345.68");
    expect(formatPatternPrice(0)).toBe("₹0.00");
  });

  test("formats USD with $ and exactly two decimals", () => {
    expect(formatPatternPrice(352.25, "usa")).toBe("$352.25");
  });

  test("renders an em dash for missing prices", () => {
    expect(formatPatternPrice(null)).toBe("—");
    expect(formatPatternPrice(undefined, "usa")).toBe("—");
  });

  test("uses the enriched last close, falling back to the pattern end price", () => {
    expect(formatHitPrice({ last_close: 120, end_price: 112.6 })).toBe("₹120.00");
    expect(formatHitPrice({ last_close: null, end_price: 112.6 })).toBe("₹112.60");
    expect(formatHitPrice({ end_price: 112.6 })).toBe("₹112.60");
    expect(formatHitPrice({ last_close: null, end_price: null })).toBe("—");
    expect(formatHitPrice({ end_price: 352.25 }, "usa")).toBe("$352.25");
  });
});

describe("formatPatternChange / formatHitChange", () => {
  test("prints signed two-decimal percentages", () => {
    expect(formatPatternChange(2.5)).toBe("+2.50%");
    expect(formatPatternChange(-1.234)).toBe("-1.23%");
    expect(formatPatternChange(0)).toBe("+0.00%");
    expect(formatPatternChange(-0.001)).toBe("0.00%");
  });

  test("renders an em dash for missing changes", () => {
    expect(formatPatternChange(null)).toBe("—");
    expect(formatPatternChange(undefined)).toBe("—");
  });

  test("reads day_change_pct only, never a pattern-window move", () => {
    expect(formatHitChange({ day_change_pct: 2.5, start_price: 100, end_price: 112 })).toBe("+2.50%");
    expect(formatHitChange({ day_change_pct: null, start_price: 100, end_price: 112 })).toBe("—");
  });
});

describe("patternStatus / patternStatusBadgeTone", () => {
  test("maps raw statuses to canonical display labels and badge tones", () => {
    expect(patternStatus({ status: "confirmed" }).label).toBe("CONFIRMED");
    expect(patternStatusBadgeTone({ status: "confirmed" })).toBe("success");
    expect(patternStatus({ status: "forming" }).label).toBe("FORMING");
    expect(patternStatusBadgeTone({ status: "forming" })).toBe("info");
    expect(patternStatusBadgeTone({ status: "failed" })).toBe("error");
    expect(patternStatusBadgeTone({ status: "marginal" })).toBe("warning");
  });

  test("backend display_status overrides raw status", () => {
    expect(patternStatus({ status: "forming", display_status: "armed" }).label).toBe("FORMED · WAITING");
    expect(patternStatusBadgeTone({ status: "forming", display_status: "armed" })).toBe("info");
    expect(patternStatusBadgeTone({ status: "forming", display_status: "breakout" })).toBe("success");
    expect(patternStatusBadgeTone({ status: "forming", display_status: "extended" })).toBe("warning");
    expect(patternStatusBadgeTone({ status: "forming", display_status: "invalid" })).toBe("error");
  });

  test("chip wash tone follows status, independent of direction", () => {
    const bearishConfirmed = { status: "confirmed", direction: "bearish" } as const;
    const bullishForming = { status: "forming", direction: "bullish" } as const;
    expect(patternStatusBadgeTone(bearishConfirmed)).toBe("success");
    expect(patternStatusBadgeTone(bullishForming)).toBe("info");
  });

  test("unknown status falls back to the muted default tone", () => {
    expect(patternStatusBadgeTone({ status: "sideways" as never })).toBe("default");
  });
});
