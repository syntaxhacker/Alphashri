import { describe, expect, test } from "vitest";
import {
  initialPercentileXWindow,
  linearPercentileOfSorted,
  withoutInitialXWindow,
  zeroBasedAxisExtent,
} from "./scatterMath";

describe("linearPercentileOfSorted", () => {
  test("interpolates between adjacent ranks and preserves endpoints", () => {
    const sorted = [0, 10, 20, 30];
    expect(linearPercentileOfSorted(sorted, 0)).toBe(0);
    expect(linearPercentileOfSorted(sorted, 0.5)).toBe(15);
    expect(linearPercentileOfSorted(sorted, 0.25)).toBe(7.5);
    expect(linearPercentileOfSorted(sorted, 1)).toBe(30);
  });

  test("returns NaN for an empty input", () => {
    expect(linearPercentileOfSorted([], 0.5)).toBeNaN();
  });
});

describe("zeroBasedAxisExtent", () => {
  test("filters non-finite values and snaps both sides outward", () => {
    expect(zeroBasedAxisExtent([Number.NaN, -3, 2, Number.POSITIVE_INFINITY], 5)).toEqual([-5, 5]);
  });

  test("includes zero in one-sided extents", () => {
    expect(zeroBasedAxisExtent([7, 8], 5)).toEqual([0, 10]);
    expect(zeroBasedAxisExtent([-8, -7], 5)).toEqual([-10, 0]);
  });

  test("expands a degenerate extent and handles empty input", () => {
    expect(zeroBasedAxisExtent([0, 0], 5)).toEqual([-5, 5]);
    expect(zeroBasedAxisExtent([Number.NaN], 5)).toEqual([-5, 5]);
  });
});

describe("initialPercentileXWindow", () => {
  test("returns the full extent below the minimum point count", () => {
    expect(initialPercentileXWindow([1, 2, 3], [-10, 10], { step: 5, minPoints: 20, floor: 5 }))
      .toEqual([-10, 10]);
  });

  test("counts only finite values toward the minimum point count", () => {
    const values = [
      ...Array.from({ length: 19 }, (_, index) => index + 1),
      Number.POSITIVE_INFINITY,
    ];
    expect(initialPercentileXWindow(values, [-10, 10], { step: 5, minPoints: 20, floor: 5 }))
      .toEqual([-10, 10]);
  });

  test("snaps the p2–p98 window outward", () => {
    const values = Array.from({ length: 20 }, (_, index) => index - 10);
    expect(initialPercentileXWindow(values, [-20, 20], { step: 5, minPoints: 20, floor: 5 }))
      .toEqual([-10, 10]);
  });

  test("returns a degenerate full extent for an all-zero distribution", () => {
    expect(initialPercentileXWindow(Array(20).fill(0), [0, 0], { step: 5, minPoints: 20, floor: 5 }))
      .toEqual([0, 0]);
  });

  test("falls back to the full extent when clamping collapses the window", () => {
    expect(initialPercentileXWindow(Array(20).fill(0), [0, 10], { step: 5, minPoints: 20, floor: 0 }))
      .toEqual([0, 10]);
  });
});

describe("withoutInitialXWindow", () => {
  test("strips only the X seed without mutating the source option", () => {
    const option = {
      dataZoom: [
        { type: "inside", xAxisIndex: 0, startValue: 1, endValue: 2 },
        { type: "inside", yAxisIndex: 0, startValue: 3, endValue: 4 },
        { type: "inside", xAxisIndex: 1, startValue: 3, endValue: 4 },
      ],
      series: [],
    };
    const result = withoutInitialXWindow(option);

    expect(result).not.toBe(option);
    expect(result.dataZoom[0]).toEqual({ type: "inside", xAxisIndex: 0 });
    expect(result.dataZoom[1]).toEqual({ type: "inside", yAxisIndex: 0, startValue: 3, endValue: 4 });
    expect(result.dataZoom[1]).toBe(option.dataZoom[1]);
    expect(result.dataZoom[2]).toEqual({ type: "inside", xAxisIndex: 1, startValue: 3, endValue: 4 });
    expect(result.series).toBe(option.series);
    expect(option.dataZoom[0]).toHaveProperty("startValue", 1);
    expect(option.dataZoom[0]).toHaveProperty("endValue", 2);
  });
});
