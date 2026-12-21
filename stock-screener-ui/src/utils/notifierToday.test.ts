// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { intradayAlertTimeMs, isIntradayAlertToday } from "./notifierToday";

// 21 Dec 2026, 10:00 IST - a fixed "now" so the tests cannot drift with the clock.
const NOW = new Date("2026-12-21T10:00:00+05:30");

describe("intradayAlertTimeMs", () => {
  test("prefers occurred_at and falls back to created_at", () => {
    const both = {
      occurred_at: "2026-12-21T09:00:00+05:30",
      created_at: "2026-12-21T03:00:00Z",
    };
    expect(intradayAlertTimeMs(both)).toBe(Date.parse("2026-12-21T09:00:00+05:30"));
    const fallback = { occurred_at: "garbage", created_at: "2026-12-21T03:00:00Z" };
    expect(intradayAlertTimeMs(fallback)).toBe(Date.parse("2026-12-21T03:00:00Z"));
  });

  test("naive stamps pin to IST, never the host zone", () => {
    expect(intradayAlertTimeMs({ occurred_at: "2026-12-21T09:15:00" })).toBe(
      Date.parse("2026-12-21T09:15:00+05:30"),
    );
    // Python's default isoformat with microseconds must parse as IST too.
    expect(intradayAlertTimeMs({ occurred_at: "2026-12-21T09:15:00.123456" })).toBe(
      Date.parse("2026-12-21T09:15:00.123+05:30"),
    );
  });

  test("invalid or absent stamps yield null", () => {
    expect(intradayAlertTimeMs({})).toBeNull();
    expect(intradayAlertTimeMs({ occurred_at: "" })).toBeNull();
    expect(intradayAlertTimeMs({ occurred_at: "not a date" })).toBeNull();
    expect(intradayAlertTimeMs(null)).toBeNull();
    expect(intradayAlertTimeMs("2026-12-21T09:15:00")).toBeNull();
  });
});

describe("isIntradayAlertToday", () => {
  test("IST session day, not the UTC day, decides membership", () => {
    // 20 Dec 19:00Z is already 21 Dec 00:30 IST: today.
    expect(isIntradayAlertToday({ occurred_at: "2026-12-20T19:00:00Z" }, NOW)).toBe(true);
    // 20 Dec 18:00Z is 20 Dec 23:30 IST: yesterday.
    expect(isIntradayAlertToday({ occurred_at: "2026-12-20T18:00:00Z" }, NOW)).toBe(false);
    // A naive stamp is IST wallclock.
    expect(isIntradayAlertToday({ occurred_at: "2026-12-20T23:30:00" }, NOW)).toBe(false);
  });

  test("a future instant never counts as today's alert", () => {
    expect(isIntradayAlertToday({ occurred_at: "2026-12-21T10:30:00+05:30" }, NOW)).toBe(false);
    expect(isIntradayAlertToday({ occurred_at: "2026-12-21T09:59:00+05:30" }, NOW)).toBe(true);
  });

  test("invalid input never qualifies", () => {
    expect(isIntradayAlertToday({}, NOW)).toBe(false);
    expect(isIntradayAlertToday({ occurred_at: "nope" }, NOW)).toBe(false);
    expect(isIntradayAlertToday(null, NOW)).toBe(false);
    expect(isIntradayAlertToday({ occurred_at: "2026-12-21T09:00:00+05:30" }, new Date(NaN))).toBe(
      false,
    );
  });
});
