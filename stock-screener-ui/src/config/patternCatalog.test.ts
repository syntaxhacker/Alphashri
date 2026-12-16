import { describe, it, expect } from "vitest";
import {
  BUILTIN_PRESETS,
  PATTERN_CATALOG,
  PATTERN_FAMILIES,
  PATTERN_LABELS,
  QUALITY_INFO,
  STATUS_INFO,
} from "./patternCatalog";

const EXPECTED_IDS = [
  "falling_wedge",
  "rising_wedge",
  "diamond_bottom",
  "triple_bottom",
  "double_bottom",
  "w_pattern",
  "inverse_w",
  "head_shoulders",
  "inverse_head_shoulders",
  "rounding_bottom",
  "triple_top",
  "diamond_top",
  "v_bottom",
  "v_top",
  "one_two_three_reversal",
  "broadening_formation",
  "island_reversal",
  "exhaustion_gap",
  "ascending_channel",
  "descending_channel",
  "bull_flag",
  "bear_flag",
  "pennant",
  "rectangle",
  "ascending_triangle",
  "descending_triangle",
  "consolidation",
  "symmetric_triangle",
  "breakaway_gap",
  "curve_bearish",
  "cup_handle",
  "inverse_cup_handle",
  "hammer",
  "shooting_star",
  "bullish_engulfing",
  "bearish_engulfing",
  "morning_star",
  "evening_star",
  "bullish_harami",
  "bearish_harami",
  "piercing_line",
  "dark_cloud_cover",
  "three_white_soldiers",
  "black_crows",
  "abcd",
  "gartley",
  "bat",
  "butterfly",
  "crab",
];

describe("patternCatalog", () => {
  it("contains all 49 catalog patterns in a stable order", () => {
    expect(PATTERN_CATALOG.map((p) => p.id)).toEqual(EXPECTED_IDS);
    expect(PATTERN_FAMILIES.flatMap((f) => f.patterns)).toHaveLength(49);
  });

  it("groups patterns by family", () => {
    expect(PATTERN_FAMILIES.map((f) => f.id)).toEqual([
      "reversal",
      "continuation",
      "curve_cup",
      "candlestick",
      "harmonic",
    ]);
    expect(PATTERN_FAMILIES.find((f) => f.id === "reversal")?.patterns).toHaveLength(18);
    expect(PATTERN_FAMILIES.find((f) => f.id === "continuation")?.patterns).toHaveLength(11);
    expect(PATTERN_FAMILIES.find((f) => f.id === "curve_cup")?.patterns).toHaveLength(3);
    expect(PATTERN_FAMILIES.find((f) => f.id === "candlestick")?.patterns).toHaveLength(12);
    expect(PATTERN_FAMILIES.find((f) => f.id === "harmonic")?.patterns).toHaveLength(5);
  });

  it("exposes an id → name label map for every pattern", () => {
    for (const id of EXPECTED_IDS) {
      expect(PATTERN_LABELS[id]).toBeTruthy();
    }
    expect(PATTERN_LABELS.ascending_channel).toBe("Ascending Channel");
    expect(PATTERN_LABELS.w_pattern).toBe("W Pattern");
    expect(PATTERN_LABELS.inverse_w).toBe("Inverse W");
    expect(PATTERN_LABELS.one_two_three_reversal).toBe("1-2-3 Reversal");
    expect(PATTERN_LABELS.inverse_cup_handle).toBe("Inverse Cup & Handle");
    expect(PATTERN_LABELS.black_crows).toBe("Three Black Crows");
    expect(PATTERN_LABELS.three_white_soldiers).toBe("Three White Soldiers");
    expect(PATTERN_LABELS.abcd).toBe("ABCD");
  });

  it("documents every quality tier", () => {
    expect(Object.keys(QUALITY_INFO)).toEqual(["textbook", "strong", "fair", "marginal"]);
    for (const entry of Object.values(QUALITY_INFO)) {
      expect(entry.label).toBeTruthy();
      expect(entry.description.length).toBeGreaterThan(10);
    }
  });

  it("documents every detection status", () => {
    expect(Object.keys(STATUS_INFO)).toEqual(["confirmed", "forming", "failed", "marginal"]);
    for (const entry of Object.values(STATUS_INFO)) {
      expect(entry.label).toBeTruthy();
      expect(entry.description.length).toBeGreaterThan(10);
    }
    // Canonical tone per status lives here (marginal is warning, decided in
    // the status/direction canonicalisation audit).
    expect(STATUS_INFO.confirmed.tone).toBe("success");
    expect(STATUS_INFO.forming.tone).toBe("info");
    expect(STATUS_INFO.failed.tone).toBe("error");
    expect(STATUS_INFO.marginal.tone).toBe("warning");
  });

  it("ships a last_30d preset scoping the formation window", () => {
    const preset = BUILTIN_PRESETS.find((p) => p.id === "last_30d");
    expect(preset).toBeTruthy();
    expect(preset?.filters.from_date).toBeTruthy();
    const parsed = Date.parse(String(preset?.filters.from_date));
    expect(Number.isNaN(parsed)).toBe(false);
    const daysAgo = (Date.now() - parsed) / 86_400_000;
    expect(daysAgo).toBeGreaterThan(29);
    expect(daysAgo).toBeLessThan(31);
  });
});
