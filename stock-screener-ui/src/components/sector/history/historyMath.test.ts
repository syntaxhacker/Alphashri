import { describe, expect, test } from "vitest";
import type { SectorHistorySeasonality, SectorHistorySeries } from "../../../types/sectorHistory";
import {
  drawdownSeries,
  rankAt,
  relativeStrengthSeries,
  seasonalityByMonth,
  seasonalitySampleLabel,
} from "./historyMath";

function expectFiniteOrNull(values: (number | null)[]): void {
  for (const value of values) {
    if (value === null) continue;
    expect(Number.isFinite(value), `${String(value)} must be finite or null`).toBe(true);
  }
}

function makeSeries(name: string, ranks: (number | null)[]): SectorHistorySeries {
  return { name, is_benchmark: false, monthly_returns: [], ranks };
}

function makeCell(
  name: string,
  month: number,
  n: number,
  avg: number | null = 1,
  hitRate: number | null = 50,
): SectorHistorySeasonality {
  return { name, month, avg_return: avg, hit_rate: hitRate, n };
}

describe("drawdownSeries", () => {
  test("computes drawdown from the running peak of the index series", () => {
    const result = drawdownSeries([100, 110, 99]);

    expect(result[0]).toBe(0);
    expect(result[1]).toBe(0);
    expect(result[2]).toBeCloseTo(-0.1, 10);
  });

  test("uses the 100 base as the initial peak and preserves gaps", () => {
    const result = drawdownSeries([90, null, 110, 88]);

    expect(result[0]).toBeCloseTo(-0.1, 10);
    expect(result[1]).toBeNull();
    expect(result[2]).toBe(0);
    expect(result[3]).toBeCloseTo(-0.2, 10);
    expect(drawdownSeries([0])).toEqual([-1]);
    expectFiniteOrNull(result);
  });

  test("rejects non-finite indices", () => {
    expect(drawdownSeries([Number.NaN, Number.POSITIVE_INFINITY, null])).toEqual([
      null,
      null,
      null,
    ]);
  });
});

describe("relativeStrengthSeries", () => {
  test("normalizes the first common month to 100", () => {
    // Ratios 1.10 / 1.21 / 0.99 against a base ratio of 1.10.
    const result = relativeStrengthSeries([110, 121, 99], [100, 100, 100]);

    expect(result[0]).toBeCloseTo(100, 10);
    expect(result[1]).toBeCloseTo(110, 10);
    expect(result[2]).toBeCloseTo(90, 10);
  });

  test("keeps leading gaps and starts at the first common month", () => {
    const result = relativeStrengthSeries([null, 110, 110], [105, 100, 100]);

    expect(result[0]).toBeNull();
    expect(result[1]).toBeCloseTo(100, 10);
    expect(result[2]).toBeCloseTo(100, 10);
  });

  test("preserves gaps after the base while keeping the normalization", () => {
    const result = relativeStrengthSeries([110, null, 121], [100, 100, 100]);

    expect(result[0]).toBeCloseTo(100, 10);
    expect(result[1]).toBeNull();
    expect(result[2]).toBeCloseTo(110, 10);
  });

  test("keeps identical legs flat at 100", () => {
    const result = relativeStrengthSeries([110, 99, 104.5], [110, 99, 104.5]);

    expect(result).toEqual([100, 100, 100]);
  });

  test("returns null where either leg is non-finite or the benchmark is non-positive", () => {
    const nanLeg = relativeStrengthSeries([110, Number.NaN, 121], [100, 100, 100]);
    expect(nanLeg[0]).toBeCloseTo(100, 10);
    expect(nanLeg[1]).toBeNull();
    expect(nanLeg[2]).toBeCloseTo(110, 10);

    const zeroBench = relativeStrengthSeries([110, 121, 121], [100, 0, 100]);
    expect(zeroBench[0]).toBeCloseTo(100, 10);
    expect(zeroBench[1]).toBeNull();
    expect(zeroBench[2]).toBeCloseTo(110, 10);
  });

  test("returns null throughout without a positive common ratio", () => {
    const missing = relativeStrengthSeries([110, 121], [null, null]);
    expect(missing).toEqual([null, null]);

    const wipedOut = relativeStrengthSeries([110, 121], [0, 0]);
    expect(wipedOut).toEqual([null, null]);

    // A zero first common ratio is non-positive, so no normalization base exists.
    const zeroSector = relativeStrengthSeries([0, 110], [100, 100]);
    expect(zeroSector).toEqual([null, null]);
    expectFiniteOrNull([...missing, ...wipedOut, ...zeroSector]);
  });

  test("spans the longer leg, with nulls where a leg is absent", () => {
    const sectorLonger = relativeStrengthSeries([110, 121, 133.1], [100, 100]);
    expect(sectorLonger).toHaveLength(3);
    expect(sectorLonger[0]).toBeCloseTo(100, 10);
    expect(sectorLonger[1]).toBeCloseTo(110, 10);
    expect(sectorLonger[2]).toBeNull();

    // First month is exactly 100 by construction (ratio / itself * 100).
    expect(relativeStrengthSeries([110], [100, 100])).toEqual([100, null]);
    expect(relativeStrengthSeries([], [])).toEqual([]);
  });
});

describe("seasonalityByMonth", () => {
  const cells: SectorHistorySeasonality[] = [
    makeCell("NIFTY IT", 1, 5, 1.5, 60),
    makeCell("NIFTY IT", 2, 4, -0.5, 1),
    makeCell("NIFTY IT", 12, 5, 2, 50),
    makeCell("PSU BANK", 3, 9, 9, 90),
  ];

  test("returns twelve labelled rows for the selected sector", () => {
    const rows = seasonalityByMonth(cells, "NIFTY IT");

    expect(rows).toHaveLength(12);
    expect(rows[0]).toMatchObject({ month: 0, label: "Jan", n: 5 });
    expect(rows[0].avg).toBeCloseTo(1.5, 10);
    expect(rows[0].hitRate).toBeCloseTo(60, 10);

    expect(rows[1]).toMatchObject({ month: 1, label: "Feb", n: 4 });
    expect(rows[1].avg).toBeCloseTo(-0.5, 10);
    expect(rows[1].hitRate).toBe(1);

    expect(rows[2]).toMatchObject({ month: 2, label: "Mar", avg: null, hitRate: null, n: 0 });
    expect(rows[11]).toMatchObject({ month: 11, label: "Dec", n: 5 });
    expect(rows[11].avg).toBeCloseTo(2, 10);
    expect(rows[11].hitRate).toBeCloseTo(50, 10);
  });

  test("treats hit_rate as percent only: 1 means 1%, not 100%", () => {
    const rows = seasonalityByMonth(
      [
        makeCell("NIFTY IT", 1, 5, 1, 1),
        makeCell("NIFTY IT", 2, 5, 1, 0.5),
        makeCell("NIFTY IT", 3, 5, 1, 0),
        makeCell("NIFTY IT", 4, 5, 1, 100),
      ],
      "NIFTY IT",
    );

    expect(rows[0].hitRate).toBe(1);
    expect(rows[1].hitRate).toBe(0.5);
    expect(rows[2].hitRate).toBe(0);
    expect(rows[3].hitRate).toBe(100);
  });

  test("accepts zero-based months", () => {
    const rows = seasonalityByMonth(
      [makeCell("NIFTY IT", 0, 4, 1.2, 50), makeCell("NIFTY IT", 11, 2, -0.8, 100)],
      "NIFTY IT",
    );

    expect(rows[0].avg).toBeCloseTo(1.2, 10);
    expect(rows[0].hitRate).toBeCloseTo(50, 10);
    expect(rows[11].avg).toBeCloseTo(-0.8, 10);
    expect(rows[11].hitRate).toBeCloseTo(100, 10);
  });

  test("clamps hit rates and sanitizes sample sizes", () => {
    const rows = seasonalityByMonth(
      [
        makeCell("NIFTY IT", 1, 4.6, Number.NaN, 150),
        makeCell("NIFTY IT", 2, -3, 0, -5),
        makeCell("NIFTY IT", 3, Number.NaN, 2, Number.NaN),
      ],
      "NIFTY IT",
    );

    expect(rows[0].avg).toBeNull();
    expect(rows[0].hitRate).toBeCloseTo(100, 10);
    expect(rows[0].n).toBe(5);
    expect(rows[1].avg).toBe(0);
    expect(rows[1].hitRate).toBe(0);
    expect(rows[1].n).toBe(0);
    expect(rows[2].avg).toBe(2);
    expect(rows[2].hitRate).toBeNull();
    expect(rows[2].n).toBe(0);
  });
});

describe("seasonalitySampleLabel", () => {
  test("reports an exact count when every month has the same sample", () => {
    expect(
      seasonalitySampleLabel([makeCell("NIFTY IT", 1, 5), makeCell("NIFTY IT", 2, 5)], "NIFTY IT"),
    ).toBe("n=5 per month");
  });

  test("reports the min–max range with an en dash", () => {
    expect(
      seasonalitySampleLabel([makeCell("NIFTY IT", 1, 3), makeCell("NIFTY IT", 2, 5)], "NIFTY IT"),
    ).toBe("n=3–5 per month");
  });

  test("ignores empty, negative, duplicate and other-sector samples", () => {
    const cells = [
      makeCell("NIFTY IT", 1, 4),
      makeCell("NIFTY IT", 1, 2),
      makeCell("NIFTY IT", 2, 0),
      makeCell("NIFTY IT", 3, -1),
      makeCell("NIFTY IT", 4, Number.NaN),
      makeCell("PSU BANK", 5, 9),
    ];

    expect(seasonalitySampleLabel(cells, "NIFTY IT")).toBe("n=2 per month");
  });

  test("handles zero-based months and returns the fallback without samples", () => {
    expect(
      seasonalitySampleLabel([makeCell("NIFTY IT", 0, 2), makeCell("NIFTY IT", 11, 3)], "NIFTY IT"),
    ).toBe("n=2–3 per month");
    expect(seasonalitySampleLabel([], "NIFTY IT")).toBe("");
    expect(seasonalitySampleLabel([makeCell("PSU BANK", 1, 5)], "NIFTY IT", "n unavailable")).toBe(
      "n unavailable",
    );
  });
});

describe("rankAt", () => {
  const series = makeSeries("A", [1, null, Number.NaN, Number.POSITIVE_INFINITY, 0, -2]);

  test("reads finite ranks, including zero and negative values", () => {
    expect(rankAt(series, 0)).toBe(1);
    expect(rankAt(series, 4)).toBe(0);
    expect(rankAt(series, 5)).toBe(-2);
  });

  test("returns null for null, non-finite and out-of-bounds indices", () => {
    expect(rankAt(series, 1)).toBeNull();
    expect(rankAt(series, 2)).toBeNull();
    expect(rankAt(series, 3)).toBeNull();
    expect(rankAt(series, -1)).toBeNull();
    expect(rankAt(series, 6)).toBeNull();
    expect(rankAt(series, 99)).toBeNull();
  });
});
