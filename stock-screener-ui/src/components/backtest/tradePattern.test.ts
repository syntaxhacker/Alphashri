import { describe, expect, test } from "vitest";
import { PATTERN_LABELS } from "@/config/patternCatalog";
import { tradePatternLabel, tradePatternNames } from "./tradePattern";

describe("tradePatternNames", () => {
  test("maps matched_patterns ids through PATTERN_LABELS", () => {
    const names = tradePatternNames({ matched_patterns: ["bear_flag", "head_shoulders"] });
    expect(names).toEqual([PATTERN_LABELS.bear_flag, PATTERN_LABELS.head_shoulders]);
    // Human labels, not the raw ids.
    expect(names).toEqual(["Bear Flag", "Head & Shoulders"]);
  });

  test("falls back to a pattern_id-only record", () => {
    expect(tradePatternNames({ pattern_id: "bull_flag" })).toEqual([
      PATTERN_LABELS.bull_flag,
    ]);
  });

  test("unknown ids stay readable instead of being dropped", () => {
    expect(tradePatternNames({ matched_patterns: ["legacy_unknown"] })).toEqual([
      "legacy_unknown",
    ]);
    expect(tradePatternNames({ pattern_id: "legacy_unknown" })).toEqual([
      "legacy_unknown",
    ]);
  });

  test("dedupes names preserving first-seen order", () => {
    expect(
      tradePatternNames({
        matched_pattern_names: ["Bear Flag", "Bear Flag", "Head & Shoulders"],
      }),
    ).toEqual(["Bear Flag", "Head & Shoulders"]);
    // Two ids resolving to the same catalog label collapse to one entry.
    expect(
      tradePatternNames({ matched_patterns: ["bear_flag", "bear_flag"] }),
    ).toEqual([PATTERN_LABELS.bear_flag]);
  });

  test("trims names and ignores blank entries", () => {
    expect(
      tradePatternNames({ matched_pattern_names: ["  Bear Flag  ", "   ", ""] }),
    ).toEqual(["Bear Flag"]);
    expect(tradePatternNames({ pattern_name: "  Head & Shoulders  " })).toEqual([
      "Head & Shoulders",
    ]);
    expect(tradePatternNames({ pattern_name: "   " })).toEqual([]);
    expect(tradePatternNames({ pattern_id: "   " })).toEqual([]);
    expect(tradePatternNames({ matched_patterns: ["", "bear_flag"] })).toEqual([
      PATTERN_LABELS.bear_flag,
    ]);
  });

  test("trims a padded pattern_id before the catalog lookup", () => {
    expect(tradePatternNames({ pattern_id: " bear_flag " })).toEqual([
      PATTERN_LABELS.bear_flag,
    ]);
  });

  test("precedence: matched_pattern_names → pattern_name → matched_patterns → pattern_id", () => {
    const allFields = {
      matched_pattern_names: ["Bear Flag"],
      pattern_name: "Head & Shoulders",
      matched_patterns: ["bull_flag"],
      pattern_id: "hammer",
    };
    expect(tradePatternNames(allFields)).toEqual(["Bear Flag"]);
    expect(
      tradePatternNames({ ...allFields, matched_pattern_names: [] }),
    ).toEqual(["Head & Shoulders"]);
    expect(
      tradePatternNames({ matched_patterns: ["bull_flag"], pattern_id: "hammer" }),
    ).toEqual([PATTERN_LABELS.bull_flag]);
  });

  test("returns an empty list for a missing trade", () => {
    expect(tradePatternNames(null)).toEqual([]);
    expect(tradePatternNames(undefined)).toEqual([]);
    expect(tradePatternNames({})).toEqual([]);
  });
});

describe("tradePatternLabel", () => {
  const names = ["Bear Flag", "Head & Shoulders"];

  test("joins with OR for match_mode any and for the default", () => {
    expect(
      tradePatternLabel({ matched_pattern_names: names, match_mode: "any" }),
    ).toBe("Bear Flag OR Head & Shoulders");
    expect(tradePatternLabel({ matched_pattern_names: names })).toBe(
      "Bear Flag OR Head & Shoulders",
    );
  });

  test("joins with AND for match_mode all", () => {
    expect(
      tradePatternLabel({ matched_pattern_names: names, match_mode: "all" }),
    ).toBe("Bear Flag AND Head & Shoulders");
  });

  test("a single name has no joiner", () => {
    expect(
      tradePatternLabel({ matched_pattern_names: ["Bear Flag"], match_mode: "all" }),
    ).toBe("Bear Flag");
  });

  test("returns an empty string when nothing matched", () => {
    expect(tradePatternLabel(null)).toBe("");
    expect(tradePatternLabel({})).toBe("");
    expect(tradePatternLabel({ matched_pattern_names: ["  "] })).toBe("");
  });
});
