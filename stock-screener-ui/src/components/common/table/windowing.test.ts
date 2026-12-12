import { describe, expect, it } from "vitest";
import { computeVirtualWindow } from "./windowing";

// rh 20px, viewport 400px => 20 visible rows; budget 80 => overscan 30/side.
const base = { total: 1000, clientHeight: 400, rowHeight: 20, windowSize: 80 };

describe("computeVirtualWindow — slice follows scrollTop", () => {
  it("starts at the first page at the top with a bottom spacer for the rest", () => {
    const win = computeVirtualWindow({ ...base, scrollTop: 0 });
    expect(win).toEqual({
      startIndex: 0,
      endIndex: 80,
      topSpacerHeight: 0,
      bottomSpacerHeight: 920 * 20,
    });
  });

  it("shifts by single rows as the scroll progresses (no page jumps)", () => {
    const at200 = computeVirtualWindow({ ...base, scrollTop: 200 * 20 });
    expect(at200.startIndex).toBe(170);
    expect(at200.endIndex).toBe(250);
    expect(at200.topSpacerHeight).toBe(170 * 20);
    expect(at200.bottomSpacerHeight).toBe(750 * 20);

    const oneRowDown = computeVirtualWindow({ ...base, scrollTop: 201 * 20 });
    expect(oneRowDown.startIndex).toBe(171);
    expect(oneRowDown.endIndex).toBe(251);
  });

  it("clamps overscan at the top so the slice never starts negative", () => {
    const win = computeVirtualWindow({ ...base, scrollTop: 5 * 20 });
    expect(win.startIndex).toBe(0);
    expect(win.endIndex).toBe(80);
  });

  it("backfills the slice at the bottom so the last row is always mounted", () => {
    const win = computeVirtualWindow({ ...base, scrollTop: 1000 * 20 });
    expect(win.endIndex).toBe(1000);
    expect(win.startIndex).toBe(920);
    expect(win.bottomSpacerHeight).toBe(0);
    expect(win.topSpacerHeight).toBe(920 * 20);
  });

  it("respects an explicit overscan", () => {
    const win = computeVirtualWindow({ ...base, scrollTop: 200 * 20, overscan: 5 });
    expect(win.startIndex).toBe(195);
    expect(win.endIndex).toBe(275);
  });

  it("mounts the whole set (no spacers) when it fits the budget", () => {
    const win = computeVirtualWindow({ total: 10, scrollTop: 0, clientHeight: 400, rowHeight: 20, windowSize: 80 });
    expect(win).toEqual({ startIndex: 0, endIndex: 10, topSpacerHeight: 0, bottomSpacerHeight: 0 });
  });

  it("returns an empty slice for an empty set", () => {
    const win = computeVirtualWindow({ total: 0, scrollTop: 500, clientHeight: 400, rowHeight: 20, windowSize: 80 });
    expect(win).toEqual({ startIndex: 0, endIndex: 0, topSpacerHeight: 0, bottomSpacerHeight: 0 });
  });

  it("never lets the slice be smaller than the viewport (no blank rows)", () => {
    // Viewport 4000px = 200 rows > budget 80: budget is a floor.
    const win = computeVirtualWindow({ total: 1000, scrollTop: 500 * 20, clientHeight: 4000, rowHeight: 20, windowSize: 80 });
    expect(win.endIndex - win.startIndex).toBeGreaterThanOrEqual(200);
    expect(win.startIndex).toBeLessThanOrEqual(500);
    expect(win.endIndex).toBeGreaterThanOrEqual(700);
  });

  it("falls back to mounting everything when the row height is unusable", () => {
    const win = computeVirtualWindow({ ...base, scrollTop: 4000, rowHeight: 0 });
    expect(win).toEqual({ startIndex: 0, endIndex: 1000, topSpacerHeight: 0, bottomSpacerHeight: 0 });
  });
});

describe("computeVirtualWindow — invariants across the scroll range", () => {
  it("spacers + slice always sum to the full scroll height", () => {
    for (let scrollTop = 0; scrollTop <= 1000 * 20; scrollTop += 137) {
      const win = computeVirtualWindow({ ...base, scrollTop });
      const mounted = win.endIndex - win.startIndex;
      expect(mounted).toBeLessThanOrEqual(80);
      expect(win.topSpacerHeight + mounted * 20 + win.bottomSpacerHeight).toBe(1000 * 20);
      expect(win.startIndex).toBeGreaterThanOrEqual(0);
      expect(win.endIndex).toBeLessThanOrEqual(1000);
      // The first visible row is always inside the slice.
      const firstVisible = Math.min(999, Math.floor(scrollTop / 20));
      expect(firstVisible).toBeGreaterThanOrEqual(win.startIndex);
      expect(firstVisible).toBeLessThan(win.endIndex);
    }
  });
});

describe("computeVirtualWindow — focus inclusion", () => {
  it("leaves the slice unchanged when the focus is already inside it", () => {
    const win = computeVirtualWindow({ ...base, scrollTop: 0, focusIndex: 40 });
    expect(win.startIndex).toBe(0);
    expect(win.endIndex).toBe(80);
  });

  it("shifts the slice to include a focus below the slice", () => {
    const win = computeVirtualWindow({ ...base, scrollTop: 0, focusIndex: 500 });
    expect(win.endIndex).toBe(501);
    expect(win.startIndex).toBe(421);
    expect(win.topSpacerHeight).toBe(421 * 20);
    expect(win.bottomSpacerHeight).toBe(499 * 20);
  });

  it("shifts the slice to include a focus above the slice", () => {
    const win = computeVirtualWindow({ ...base, scrollTop: 500 * 20, focusIndex: 10 });
    expect(win.startIndex).toBe(10);
    expect(win.endIndex).toBe(90);
  });

  it("clamps an out-of-range focus index into the set", () => {
    const below = computeVirtualWindow({ ...base, scrollTop: 0, focusIndex: -3 });
    expect(below.startIndex).toBe(0);
    const above = computeVirtualWindow({ ...base, scrollTop: 0, focusIndex: 5000 });
    expect(above.endIndex).toBe(1000);
    expect(above.startIndex).toBe(920);
  });

  it("ignores a missing or non-finite focus index", () => {
    const scrollBased = computeVirtualWindow({ ...base, scrollTop: 200 * 20 });
    expect(computeVirtualWindow({ ...base, scrollTop: 200 * 20, focusIndex: null })).toEqual(scrollBased);
    expect(computeVirtualWindow({ ...base, scrollTop: 200 * 20, focusIndex: Number.NaN })).toEqual(scrollBased);
  });
});
