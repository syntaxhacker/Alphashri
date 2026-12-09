import { describe, expect, test } from "vitest";
import {
  formatNear,
  groupPositionsByStrategy,
  calcStrategySummary,
} from "./PositionsHelpers";
import { formatElapsed } from "../../utils/ui-helpers";
import type { PaperScanItem } from "../../types/paperTrading";
import { mockPosition } from "./testFixtures";

describe("formatElapsed", () => {
  test("returns dash for null", () => {
    expect(formatElapsed(null)).toBe("-");
  });

  test("returns dash for undefined", () => {
    expect(formatElapsed(undefined)).toBe("-");
  });

  test("returns dash for empty string", () => {
    expect(formatElapsed("")).toBe("-");
  });

  test("formats minutes only", () => {
    const fiveMinsAgo = new Date(Date.now() - 5 * 60000).toISOString();
    expect(formatElapsed(fiveMinsAgo)).toBe("5m");
  });

  test("formats hours and minutes", () => {
    const hourThirtyMinsAgo = new Date(Date.now() - 90 * 60000).toISOString();
    expect(formatElapsed(hourThirtyMinsAgo)).toBe("1h 30m");
  });

  test("formats exact hours", () => {
    const twoHoursAgo = new Date(Date.now() - 120 * 60000).toISOString();
    expect(formatElapsed(twoHoursAgo)).toBe("2h");
  });

  test("returns 0m for invalid date string", () => {
    expect(formatElapsed("not-a-date")).toBe("0m");
  });
});

describe("formatNear", () => {
  // Backend near_pct is canonical; 7.77 deliberately differs from the 5.00%
  // an OR-range recompute would produce for price 95 / or_high 100 / or_low 90.
  test("renders backend near_pct verbatim", () => {
    const item: PaperScanItem & { near_pct?: number } = {
      symbol: "TEST",
      status: "active",
      price: 95,
      or_high: 100,
      or_low: 90,
      near_pct: 7.77,
    };
    expect(formatNear(item)).toBe("7.77%");
  });

  test("returns em dash when near_pct absent even with OR levels present", () => {
    const item: PaperScanItem & { near_pct?: number } = {
      symbol: "TEST",
      status: "active",
      price: 95,
      or_high: 100,
      or_low: 90,
    };
    expect(formatNear(item)).toBe("—");
  });

  test("returns em dash for non-finite near_pct", () => {
    const item: PaperScanItem & { near_pct?: number } = { symbol: "TEST", status: "active", near_pct: NaN };
    expect(formatNear(item)).toBe("—");
  });
});

describe("groupPositionsByStrategy", () => {
  test("returns empty map for empty positions", () => {
    const result = groupPositionsByStrategy([]);
    expect(result.size).toBe(0);
  });

  test("groups positions by strategy_id", () => {
    const positions = [
      mockPosition({ symbol: "A", strategy_name: "Strat1", strategy_id: 10 }),
      mockPosition({ symbol: "B", strategy_name: "Strat1", strategy_id: 10 }),
      mockPosition({ symbol: "C", strategy_name: "Strat2", strategy_id: 20 }),
    ];
    const result = groupPositionsByStrategy(positions);
    expect(result.size).toBe(2);
    expect(result.get(10)!.length).toBe(2);
    expect(result.get(20)!.length).toBe(1);
  });

  test("uses id 0 when strategy_id is falsy", () => {
    const positions = [mockPosition({ symbol: "A", strategy_name: "", strategy_id: 0 })];
    const result = groupPositionsByStrategy(positions);
    expect(result.has(0)).toBe(true);
  });

  test("handles all positions with same strategy", () => {
    const positions = [mockPosition({ symbol: "A" }), mockPosition({ symbol: "B" })];
    const result = groupPositionsByStrategy(positions);
    expect(result.size).toBe(1);
    expect(result.get(1)!.length).toBe(2);
  });
});

describe("calcStrategySummary", () => {
  test("returns zeros for empty positions", () => {
    const result = calcStrategySummary([]);
    expect(result).toEqual({ totalPnl: 0, marginUsed: 0, count: 0 });
  });

  test("calculates summary for single position", () => {
    const positions = [mockPosition({ pnl: 5000, margin_used: 250000 })];
    const result = calcStrategySummary(positions);
    expect(result.totalPnl).toBe(5000);
    expect(result.marginUsed).toBe(250000);
    expect(result.count).toBe(1);
  });

  test("sums multiple positions", () => {
    const positions = [
      mockPosition({ pnl: 3000, margin_used: 100000 }),
      mockPosition({ pnl: -1000, margin_used: 150000 }),
    ];
    const result = calcStrategySummary(positions);
    expect(result.totalPnl).toBe(2000);
    expect(result.marginUsed).toBe(250000);
    expect(result.count).toBe(2);
  });

  test("handles positions with missing pnl (treats as 0)", () => {
    const positions = [mockPosition({ pnl: undefined as any })];
    const result = calcStrategySummary(positions);
    expect(result.totalPnl).toBe(0);
  });

  test("handles positions with missing margin_used (treats as 0)", () => {
    const positions = [mockPosition({ margin_used: undefined as any })];
    const result = calcStrategySummary(positions);
    expect(result.marginUsed).toBe(0);
  });
});
