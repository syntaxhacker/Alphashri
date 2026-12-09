// @vitest-environment node
/**
 * Fixture-literals guard for the patterns evidence payload (#9): labels and
 * families come from the catalog, SUMMARY counts are derived from the hits,
 * TIMEFRAMES match TFSpec (native is boolean), and non-base hits carry no
 * range_pos (POS % gates to "—" for them).
 */
import { describe, expect, test } from "vitest";
import { PATTERN_CATALOG, PATTERN_LABELS } from "@/config/patternCatalog";
import { HITS, SUMMARY, TIMEFRAMES } from "./patternEvidence";

describe("patternEvidence fixture derivation", () => {
  test("hit names/families equal the catalog values for their pattern ids", () => {
    expect(HITS.length).toBeGreaterThan(0);
    for (const hit of HITS) {
      expect(hit.pattern_name).toBe(PATTERN_LABELS[hit.pattern_id]);
      expect(hit.family).toBe(PATTERN_CATALOG.find((p) => p.id === hit.pattern_id)?.family);
    }
  });

  test("SUMMARY counts are derived from the hits and equal the captured values", () => {
    expect(SUMMARY.confirmed).toBe(HITS.filter((h) => h.status === "confirmed").length);
    expect(SUMMARY.bullish).toBe(HITS.filter((h) => h.direction === "bullish").length);
    expect(SUMMARY.bearish).toBe(HITS.filter((h) => h.direction === "bearish").length);
    expect(SUMMARY.patterns).toBe(HITS.length);
    expect(SUMMARY.in_view).toBe(HITS.length);
    // Before/after equality pin: derivation must not change the payload.
    expect(SUMMARY).toMatchObject({ scanned: 500, patterns: 3, in_view: 3, confirmed: 2, bullish: 2, bearish: 1 });
  });

  test("TIMEFRAMES match TFSpec: native is boolean", () => {
    for (const tf of TIMEFRAMES.timeframes) {
      expect(typeof tf.native).toBe("boolean");
    }
    expect(TIMEFRAMES.timeframes.map((tf) => tf.id)).toEqual(["1D", "1h"]);
  });

  test("non-base hits carry no range_pos", () => {
    for (const hit of HITS) {
      expect(hit.pattern_id === "consolidation" || (hit.base_days ?? 0) > 0).toBe(false);
      expect("range_pos" in hit).toBe(false);
    }
  });
});
