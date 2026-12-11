// @vitest-environment node
import { describe, expect, test } from "vitest";
import {
  BREADTH_MIN_COVERAGE,
  computeMarketBreadth,
  marketBreadthFromAggregates,
  type MarketBreadth,
} from "./marketBreadth";

/**
 * Backend B8 ships breadth pre-gate over the universe. Values are
 * deliberately distinctive (1234 advances …) so a pass proves the shipped
 * numbers render verbatim — nothing in this module reads rows anymore.
 */
const AGGREGATES = {
  total: 2792,
  loadedRows: 2800,
  etfsExcluded: 8,
  advances: 1234,
  declines: 987,
  unchanged: 571,
  changeCoverage: { covered: 2700, total: 2792, ratio: 0.967, reliable: true },
  newHighs: 42,
  newLows: 17,
  high52Coverage: { covered: 2600, total: 2792, ratio: 0.931, reliable: true },
  low52Coverage: { covered: 2650, total: 2792, ratio: 0.949, reliable: true },
  avgChange: 0.1234,
  medianChange: -0.5678,
  upVolumeCount: 321,
  downVolumeCount: 234,
  volumeCoverage: { covered: 2500, total: 2792, ratio: 0.895, reliable: true },
};

describe("computeMarketBreadth — aggregates passthrough", () => {
  test("returns every shipped field verbatim, coverages included", () => {
    const b = computeMarketBreadth(AGGREGATES);
    expect(b).toEqual({
      total: 2792,
      loadedRows: 2800,
      etfsExcluded: 8,
      advances: 1234,
      declines: 987,
      unchanged: 571,
      changeCoverage: { covered: 2700, total: 2792, ratio: 0.967, reliable: true },
      newHighs: 42,
      newLows: 17,
      high52Coverage: { covered: 2600, total: 2792, ratio: 0.931, reliable: true },
      low52Coverage: { covered: 2650, total: 2792, ratio: 0.949, reliable: true },
      avgChange: 0.1234,
      medianChange: -0.5678,
      upVolumeCount: 321,
      downVolumeCount: 234,
      volumeCoverage: { covered: 2500, total: 2792, ratio: 0.895, reliable: true },
    });
    expect(marketBreadthFromAggregates(AGGREGATES)).toEqual(b);
  });

  test("snake_case payloads and a coverages container map onto the same shape", () => {
    const b = computeMarketBreadth({
      total: 100,
      loaded_rows: 104,
      etfs_excluded: 4,
      advances: 40,
      declines: 35,
      unchanged: 25,
      new_highs: 3,
      new_lows: 1,
      avg_change: 0.5,
      median_change: -0.25,
      up_volume_count: 20,
      down_volume_count: 11,
      change_coverage: { covered: 90, total: 100 },
      coverages: {
        high52: { covered: 85, total: 100, ratio: 0.85, reliable: true },
        volume: { covered: 50, total: 100 },
      },
    });
    expect(b.loadedRows).toBe(104);
    expect(b.etfsExcluded).toBe(4);
    expect(b.newHighs).toBe(3);
    expect(b.newLows).toBe(1);
    expect(b.avgChange).toBe(0.5);
    expect(b.medianChange).toBe(-0.25);
    expect(b.upVolumeCount).toBe(20);
    expect(b.downVolumeCount).toBe(11);
    // Missing ratio/reliable filled from shipped counts (presentation only).
    expect(b.changeCoverage).toEqual({ covered: 90, total: 100, ratio: 0.9, reliable: true });
    expect(b.high52Coverage).toEqual({ covered: 85, total: 100, ratio: 0.85, reliable: true });
    expect(b.volumeCoverage).toEqual({ covered: 50, total: 100, ratio: 0.5, reliable: false });
    // low52 coverage never shipped: empty/unreliable, never invented counts.
    expect(b.low52Coverage).toEqual({ covered: 0, total: 100, ratio: 0, reliable: false });
  });

  test("shipped nulls stay null even when coverage reads reliable (backend is authoritative)", () => {
    const b = computeMarketBreadth({ ...AGGREGATES, newHighs: null, avgChange: null });
    expect(b.newHighs).toBeNull();
    expect(b.avgChange).toBeNull();
    expect(b.advances).toBe(1234);
  });

  test("a shipped unreliable flag is preserved, not re-derived from the ratio", () => {
    const b = computeMarketBreadth({
      total: 100,
      changeCoverage: { covered: 99, total: 100, ratio: 0.99, reliable: false },
    });
    expect(b.changeCoverage.reliable).toBe(false);
    expect(BREADTH_MIN_COVERAGE).toBe(0.8);
  });

  test("NaN/Infinity shipped values never become counts or percentages", () => {
    const b = computeMarketBreadth({
      total: 1,
      advances: Number.NaN,
      avgChange: Number.POSITIVE_INFINITY,
      newHighs: Number.NaN,
      changeCoverage: { covered: Number.NaN, total: 1 },
    });
    expect(b.advances).toBeNull();
    expect(b.avgChange).toBeNull();
    expect(b.newHighs).toBeNull();
    expect(b.changeCoverage).toEqual({ covered: 0, total: 1, ratio: 0, reliable: false });
  });

  test("absent aggregates yield the empty breadth (zero totals, null derived stats)", () => {
    for (const input of [null, undefined, "junk", 42]) {
      const b: MarketBreadth = computeMarketBreadth(input);
      expect(b.total).toBe(0);
      expect(b.loadedRows).toBe(0);
      expect(b.advances).toBe(0);
      expect(b.unchanged).toBe(0);
      expect(b.newHighs).toBeNull();
      expect(b.upVolumeCount).toBeNull();
      expect(b.avgChange).toBeNull();
      expect(b.high52Coverage.reliable).toBe(false);
    }
  });

  test("a rows array is NOT recomputed — it returns the empty breadth", () => {
    const rows = [
      { symbol: "AAA", change: 2, etf: false },
      { symbol: "BBB", change: -1, etf: false },
    ];
    const b = computeMarketBreadth(rows);
    expect(b.total).toBe(0);
    expect(b.advances).toBe(0);
    expect(b.changeCoverage.covered).toBe(0);
  });

  test("an empty object keeps shipped totals at 0 and derived stats null", () => {
    const b = computeMarketBreadth({});
    expect(b.total).toBe(0);
    expect(b.advances).toBeNull();
    expect(b.declines).toBeNull();
    expect(b.medianChange).toBeNull();
    expect(b.volumeCoverage).toEqual({ covered: 0, total: 0, ratio: 0, reliable: false });
  });
});
