/**
 * Structural perf guard: hot formatting helpers must reuse their
 * `Intl.DateTimeFormat` / `Intl.NumberFormat` instances instead of
 * constructing one per call (construction resolves locale data and options;
 * formatting is the cheap part).
 *
 * Counted with constructor/call wrappers rather than wall time so the
 * assertion is deterministic on a shared machine.
 */
import { describe, expect, it, vi } from "vitest";
import { etClock, istClock } from "./marketClock";
import {
  formatChainAsOf,
  formatCurrencyIN,
  formatDateHeader,
  formatDateTimeHuman,
  formatNumberIN,
  formatTimeOnlyIst,
} from "./ui-helpers";

const AT = new Date("2026-10-21T06:00:00Z"); // Wed 11:30 IST
const OFFSET_STAMP = "2026-10-21T06:00:00Z"; // explicit offset -> Intl path
const NAIVE_STAMP = "2026-10-21T11:30:00";

/** Count `new Intl.DateTimeFormat(...)` without breaking the real formatters. */
function countDateTimeFormatConstructions(fn: () => void): number {
  const Original = Intl.DateTimeFormat;
  let count = 0;
  const Counting = function (...args: unknown[]) {
    count += 1;
    return new (Original as unknown as new (...a: unknown[]) => Intl.DateTimeFormat)(...args);
  };
  (Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = Counting;
  try {
    fn();
  } finally {
    (Intl as unknown as { DateTimeFormat: unknown }).DateTimeFormat = Original;
  }
  return count;
}

describe("Intl formatter reuse", () => {
  it("reuses formatters in marketClock", () => {
    // Warm: the first call may build the cached instance.
    istClock(AT);
    etClock(AT);
    const count = countDateTimeFormatConstructions(() => {
      for (let i = 0; i < 50; i++) {
        istClock(AT);
        etClock(AT);
      }
    });
    expect(count).toBe(0);
  });

  it("reuses formatters in date/time helpers", () => {
    formatChainAsOf(OFFSET_STAMP, AT);
    formatTimeOnlyIst(OFFSET_STAMP);
    formatDateTimeHuman(OFFSET_STAMP);
    formatDateTimeHuman(NAIVE_STAMP);
    const count = countDateTimeFormatConstructions(() => {
      for (let i = 0; i < 25; i++) {
        formatChainAsOf(OFFSET_STAMP, AT);
        formatTimeOnlyIst(OFFSET_STAMP);
        formatDateTimeHuman(OFFSET_STAMP);
        formatDateTimeHuman(NAIVE_STAMP);
      }
    });
    expect(count).toBe(0);
  });

  it("reuses number formatters instead of re-localising per call", () => {
    formatCurrencyIN(1234.5);
    formatNumberIN(1234.5);
    const original = Number.prototype.toLocaleString;
    let calls = 0;
    Number.prototype.toLocaleString = function (...args: unknown[]) {
      calls += 1;
      return (original as (...a: unknown[]) => string).apply(this, args);
    };
    try {
      for (let i = 0; i < 50; i++) {
        formatCurrencyIN(1234.5);
        formatNumberIN(1234.5);
      }
    } finally {
      Number.prototype.toLocaleString = original;
    }
    expect(calls).toBe(0);
  });

  it("caches the date-header formatter per resolved zone and follows a TZ change", () => {
    // 02:00Z is the previous evening in New York but mid-morning in IST: the
    // rendered calendar day differs, so a stale cached formatter would show.
    const STAMP = "2026-03-20T02:00:00Z";
    const localeSpy = vi.spyOn(Date.prototype, "toLocaleDateString");
    try {
      vi.stubEnv("TZ", "America/New_York");
      expect(formatDateHeader(STAMP)).toBe("Thu, 19 Mar");
      localeSpy.mockClear();
      const repeatNy = countDateTimeFormatConstructions(() => {
        for (let i = 0; i < 50; i++) formatDateHeader(STAMP);
      });
      // Neither a per-call Intl construction nor a per-call toLocale… call.
      expect(repeatNy).toBe(0);
      expect(localeSpy).not.toHaveBeenCalled();

      vi.stubEnv("TZ", "Asia/Kolkata");
      const perSwitch = countDateTimeFormatConstructions(() => {
        expect(formatDateHeader(STAMP)).toBe("Fri, 20 Mar");
      });
      // Re-probe + build the new zone's formatter, then reuse it.
      expect(perSwitch).toBeLessThanOrEqual(2);
      expect(perSwitch).toBeGreaterThan(0);
      const repeatIst = countDateTimeFormatConstructions(() => {
        for (let i = 0; i < 50; i++) formatDateHeader(STAMP);
      });
      expect(repeatIst).toBe(0);
    } finally {
      localeSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
