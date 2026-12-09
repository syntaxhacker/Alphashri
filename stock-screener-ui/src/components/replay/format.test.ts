import { describe, expect, test } from "vitest";
import { fmtClock, fmtClockShort, fmtPts, fmtPtsBare } from "./format";

describe("replay format", () => {
  test("fmtClockShort renders IST HH:MM with zero padding, no seconds", () => {
    expect(fmtClockShort(1788300000)).toBe("03:30");
    expect(fmtClockShort(0)).toBe("05:30");
  });

  test("fmtClockShort wraps at IST midnight to 00:00, never 24:00", () => {
    // 2025-12-31T18:30:00Z is exactly midnight in Asia/Kolkata.
    expect(fmtClockShort(1767205800)).toBe("00:00");
    expect(fmtClockShort(1767205860)).toBe("00:01");
  });

  test("fmtClockShort passes invalid input through as 'Invalid Date' (no guard)", () => {
    expect(fmtClockShort(Number.NaN)).toBe("Invalid Date");
  });

  test("fmtClockShort agrees with fmtClock minus the seconds field", () => {
    for (const ts of [1788300000, 0, 1767205800]) {
      expect(fmtClockShort(ts)).toBe(fmtClock(ts).slice(0, 5));
    }
  });

  test("fmtPtsBare signs positives only; fmtPts appends ' pts'", () => {
    expect(fmtPtsBare(14.4)).toBe("+14.4");
    expect(fmtPtsBare(-3)).toBe("-3.0");
    expect(fmtPtsBare(0)).toBe("0.0");
    expect(fmtPts(14.4)).toBe("+14.4 pts");
    expect(fmtPts(-3)).toBe("-3.0 pts");
  });
});
