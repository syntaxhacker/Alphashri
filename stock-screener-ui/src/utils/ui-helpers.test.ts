import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import {
  formatCurrency,
  formatCurrencyIN,
  formatNumber,
  formatCurrencyCompact,
  formatPercentage,
  parseUtcTimestampMs,
  formatPnl,
  formatSignedPnl,
  formatChainAsOf,
  formatDateTimeHuman,
  formatDateTimeCompact,
  formatTradeTime,
  formatAgeLong,
  formatDuration,
  formatElapsed,
  formatTimeOnly,
  formatTimeOnlyIst,
  formatDateHeader,
  getOrdinalSuffix,
  getPnLClass,
  getPnLColor,
  getPnLTextColor,
  getValueColor,
  getWinRateColor,
  getScoreColor,
  getExitReasonColor,
  formatExitReason,
  formatTimeAgo,
  getStatusColor,
  renderSortIndicator,
  getNextSortDirection,
  normalizeTime,
} from "./ui-helpers";
import { POSITIVE, NEGATIVE, MARKER_TP, MARKER_SL, MARKER_EOD, EXIT_DEFAULT } from "../config/colors";
import { currencyFor, type CurrencyCode } from "../config/currency";
import { THOUSANDS_K_CASES } from "./ui-helpers.test-fixtures";

describe("formatCurrency", () => {
  test("formats positive numbers with rupee symbol", () => {
    expect(formatCurrency(1000)).toBe("₹1000");
    expect(formatCurrency(1234.56)).toBe("₹1235"); // Default precision 0 rounds
  });

  test("formats with custom precision", () => {
    expect(formatCurrency(1234.567, 2)).toBe("₹1234.57");
    expect(formatCurrency(100, 1)).toBe("₹100.0");
  });

  test("handles zero", () => {
    expect(formatCurrency(0)).toBe("₹0");
  });

  test("handles negative numbers", () => {
    expect(formatCurrency(-500)).toBe("₹-500");
  });
});

describe("formatNumber", () => {
  test("formats numbers below 1000 without suffix", () => {
    expect(formatNumber(500)).toBe("500");
    expect(formatNumber(999)).toBe("999");
  });

  test("formats thousands with K suffix", () => {
    for (const [input, expected] of THOUSANDS_K_CASES) {
      expect(formatNumber(input)).toBe(expected);
    }
  });

  test("formats lakhs with L suffix", () => {
    expect(formatNumber(100000)).toBe("1.0L");
    expect(formatNumber(150000)).toBe("1.5L");
    expect(formatNumber(1000000)).toBe("10.0L");
  });

  test("handles negative numbers", () => {
    expect(formatNumber(-1500)).toBe("-1.5K");
    expect(formatNumber(-100000)).toBe("-1.0L");
  });

  test("handles zero", () => {
    expect(formatNumber(0)).toBe("0");
  });

  test("returns 0 for undefined", () => {
    expect(formatNumber(undefined)).toBe("0");
  });

  test("returns 0 for null", () => {
    expect(formatNumber(null)).toBe("0");
  });

  test("returns 0 for NaN", () => {
    expect(formatNumber(NaN)).toBe("0");
  });
});

describe("formatCurrencyCompact", () => {
  test("combines currency symbol with compact number", () => {
    expect(formatCurrencyCompact(1500)).toBe("₹1.5K");
    expect(formatCurrencyCompact(100000)).toBe("₹1.0L");
    expect(formatCurrencyCompact(500)).toBe("₹500");
  });
});

describe("formatPercentage", () => {
  test("formats with sign prefix by default", () => {
    expect(formatPercentage(5.5)).toBe("+5.50%");
    expect(formatPercentage(-3.2)).toBe("-3.20%");
  });

  test("hides sign when showSign is false", () => {
    expect(formatPercentage(5.5, 2, false)).toBe("5.50%");
    expect(formatPercentage(-3.2, 2, false)).toBe("-3.20%");
  });

  test("uses custom precision", () => {
    expect(formatPercentage(5.567, 1)).toBe("+5.6%");
    expect(formatPercentage(5.567, 3)).toBe("+5.567%");
  });

  test("keeps the app-wide signed positive zero", () => {
    expect(formatPercentage(0)).toBe("+0.00%");
  });

  test("a sub-precision move renders 0.00%, never -0.00% or +0.00%", () => {
    expect(formatPercentage(-0.0001)).toBe("0.00%");
    expect(formatPercentage(-0.004)).toBe("0.00%");
    expect(formatPercentage(0.004)).toBe("0.00%");
    expect(formatPercentage(-0.04, 1)).toBe("0.0%");
  });

  test("returns dash for null, undefined, NaN and infinities without throwing", () => {
    expect(() => formatPercentage(null)).not.toThrow();
    expect(() => formatPercentage(undefined)).not.toThrow();
    expect(() => formatPercentage(NaN)).not.toThrow();
    expect(formatPercentage(null)).toBe("—");
    expect(formatPercentage(undefined)).toBe("—");
    expect(formatPercentage(NaN)).toBe("—");
    expect(formatPercentage(Infinity)).toBe("—");
    expect(formatPercentage(-Infinity)).toBe("—");
  });

  test("keeps exact formatting for finite values with the sign option", () => {
    expect(formatPercentage(5.5)).toBe("+5.50%");
    expect(formatPercentage(-3.2)).toBe("-3.20%");
    expect(formatPercentage(5.5, 2, false)).toBe("5.50%");
    expect(formatPercentage(-3.2, 2, false)).toBe("-3.20%");
    expect(formatPercentage(5.567, 1)).toBe("+5.6%");
    expect(formatPercentage(5.567, 3)).toBe("+5.567%");
  });
});

describe("parseUtcTimestampMs", () => {
  test("reads a naive backend scan stamp as UTC, not local/IST wall time", () => {
    expect(parseUtcTimestampMs("2026-09-30 10:00:00")).toBe(
      Date.parse("2026-09-30T10:00:00Z"),
    );
    expect(parseUtcTimestampMs("2026-09-30T10:00:00")).toBe(
      Date.parse("2026-09-30T10:00:00Z"),
    );
    expect(parseUtcTimestampMs("2026-09-30T10:00:00.123456")).toBe(
      Date.parse("2026-09-30T10:00:00.123456Z"),
    );
  });

  test("honours an explicit offset as the true instant", () => {
    expect(parseUtcTimestampMs("2026-09-30T15:30:00+05:30")).toBe(
      Date.parse("2026-09-30T10:00:00Z"),
    );
    expect(parseUtcTimestampMs("2026-09-30T10:00:00Z")).toBe(
      Date.parse("2026-09-30T10:00:00Z"),
    );
  });

  test("returns NaN for missing or unparseable input", () => {
    expect(parseUtcTimestampMs(null)).toBeNaN();
    expect(parseUtcTimestampMs(undefined)).toBeNaN();
    expect(parseUtcTimestampMs("")).toBeNaN();
    expect(parseUtcTimestampMs("not-a-stamp")).toBeNaN();
  });
});

describe("formatChainAsOf", () => {
  const instant = "2026-12-05T12:18:17.585883+05:30";

  test("renders a human IST label with the day when it is not today", () => {
    expect(formatChainAsOf(instant, new Date("2026-12-06T09:00:00+05:30"))).toBe(
      "05 Dec 2026, 12:18 PM IST",
    );
  });

  test("collapses the current IST day to Today", () => {
    expect(formatChainAsOf(instant, new Date("2026-12-05T23:00:00+05:30"))).toBe(
      "Today, 12:18 PM IST",
    );
  });

  test("keeps missing and unparseable input honest", () => {
    expect(formatChainAsOf(null)).toBe("—");
    expect(formatChainAsOf("not-a-date")).toBe("not-a-date");
  });
});

describe("formatDateTimeHuman", () => {
  test("formats ISO string to human readable", () => {
    const result = formatDateTimeHuman("2025-01-15T10:30:00+05:30");
    expect(result).toContain("15");
    expect(result).toContain("Jan");
    expect(result).toContain("10:30");
  });

  test("handles empty string", () => {
    expect(formatDateTimeHuman("")).toBe("-");
  });

  test("handles invalid input gracefully", () => {
    const result = formatDateTimeHuman("invalid");
    expect(typeof result).toBe("string");
  });

  test("spells September as Sep", () => {
    const result = formatDateTimeHuman("2025-09-15T10:30:00+05:30");
    expect(result).toContain("Sep");
    expect(result).not.toContain("Sept");
  });
});

describe("formatDateTimeHuman year disambiguation", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function pinNow(year: number, month: number, day: number) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(year, month, day, 12, 0, 0));
  }

  test("omits the year for a timestamp in the current year", () => {
    pinNow(2026, 5, 15);
    expect(formatDateTimeHuman("2026-06-14T09:30:00Z")).toBe("14th Sun Jun 15:00");
  });

  test("includes the year for a timestamp from another year", () => {
    pinNow(2026, 5, 15);
    expect(formatDateTimeHuman("2025-06-15T09:30:00Z")).toBe("15th Sun Jun 2025 15:00");
  });

  test("disambiguates timestamps on either side of a year boundary", () => {
    pinNow(2026, 0, 1);
    expect(formatDateTimeHuman("2025-12-31T23:59:00Z")).toBe("1st Thu Jan 05:29");
    expect(formatDateTimeHuman("2026-01-01T00:10:00Z")).toBe("1st Thu Jan 05:40");
  });

  test("names the weekday from the timestamp's own IST date", () => {
    pinNow(2026, 5, 15);
    // 31 Dec 2025 23:59Z is already 1 Jan 2026 in IST, a Thursday.
    expect(formatDateTimeHuman("2025-12-31T23:59:00Z")).toContain("Thu");
  });

  test("converts an explicit offset to IST instead of stripping it", () => {
    pinNow(2026, 5, 15);
    expect(formatDateTimeHuman("2026-06-14T09:30Z")).toBe("14th Sun Jun 15:00");
    expect(formatDateTimeHuman("2026-06-14T09:30:00+00:00")).toBe("14th Sun Jun 15:00");
    // An IST stamp is already the wall clock the desk reads.
    expect(formatDateTimeHuman("2026-06-14T09:30:00+05:30")).toBe("14th Sun Jun 09:30");
    // A west-of-UTC offset can roll over to the next IST day.
    expect(formatDateTimeHuman("2026-06-14T20:00:00-04:00")).toBe("15th Mon Jun 05:30");
  });

  test("keeps a naive stamp verbatim (it is already IST wall clock)", () => {
    pinNow(2026, 5, 15);
    expect(formatDateTimeHuman("2026-06-14T09:30")).toBe("14th Sun Jun 09:30");
  });
});

describe("formatDateTimeCompact", () => {
  test("formats ISO string compactly", () => {
    const result = formatDateTimeCompact("2025-06-20T14:45:00Z");
    expect(result).toBe("20th Jun 14:45");
  });

  test("spells September as Sep", () => {
    expect(formatDateTimeCompact("2025-09-20T14:45:00Z")).toBe("20th Sep 14:45");
  });

  test("handles ordinal suffixes correctly", () => {
    expect(formatDateTimeCompact("2025-01-01T09:00:00Z")).toContain("1st");
    expect(formatDateTimeCompact("2025-01-02T09:00:00Z")).toContain("2nd");
    expect(formatDateTimeCompact("2025-01-03T09:00:00Z")).toContain("3rd");
    expect(formatDateTimeCompact("2025-01-04T09:00:00Z")).toContain("4th");
    expect(formatDateTimeCompact("2025-01-21T09:00:00Z")).toContain("21st");
    expect(formatDateTimeCompact("2025-01-22T09:00:00Z")).toContain("22nd");
    expect(formatDateTimeCompact("2025-01-23T09:00:00Z")).toContain("23rd");
  });

  test("handles empty string", () => {
    expect(formatDateTimeCompact("")).toBe("-");
  });
});

describe("formatTradeTime", () => {
  test("formats trade time with seconds", () => {
    const result = formatTradeTime("2026-02-24T10:38:36Z");
    expect(result).toMatch(/\d{1,2} \w{3} \d{4}, \d{2}:\d{2}:\d{2}/);
  });

  test("spells September as Sep", () => {
    const result = formatTradeTime("2026-09-26T10:38:36+05:30");
    expect(result).toContain(" Sep ");
    expect(result).not.toContain("Sept");
  });

  test("handles empty string", () => {
    expect(formatTradeTime("")).toBe("-");
  });

  test("handles an unparseable date instead of rendering NaN fields", () => {
    expect(formatTradeTime("not-a-date")).toBe("-");
  });
});

describe("formatAgeLong", () => {
  test("formats finite millisecond deltas", () => {
    expect(formatAgeLong(30_000)).toBe("just now");
    expect(formatAgeLong(5 * 60_000)).toBe("5 min ago");
    expect(formatAgeLong(3 * 3_600_000)).toBe("3 h ago");
    expect(formatAgeLong(2 * 86_400_000)).toBe("2 d ago");
  });

  test("returns '-' for non-finite deltas instead of 'NaN d ago'", () => {
    expect(formatAgeLong(Number.NaN)).toBe("-");
    expect(formatAgeLong(Infinity)).toBe("-");
  });
});

describe("formatDuration", () => {
  test("formats minutes only", () => {
    expect(formatDuration(45)).toBe("45m");
    expect(formatDuration(5)).toBe("5m");
  });

  test("formats hours and minutes", () => {
    expect(formatDuration(90)).toBe("1h 30m");
    expect(formatDuration(125)).toBe("2h 5m");
    expect(formatDuration(60)).toBe("1h");
  });

  test("handles zero", () => {
    expect(formatDuration(0)).toBe("0m");
  });

  test("renders -- for negative and non-finite input", () => {
    expect(formatDuration(-5)).toBe("--");
    expect(formatDuration(-0.5)).toBe("--");
    expect(formatDuration(NaN)).toBe("--");
    expect(formatDuration(Infinity)).toBe("--");
  });
});

describe("getOrdinalSuffix", () => {
  test("returns st for 1, 21, 31", () => {
    expect(getOrdinalSuffix(1)).toBe("st");
    expect(getOrdinalSuffix(21)).toBe("st");
    expect(getOrdinalSuffix(31)).toBe("st");
  });

  test("returns nd for 2, 22", () => {
    expect(getOrdinalSuffix(2)).toBe("nd");
    expect(getOrdinalSuffix(22)).toBe("nd");
  });

  test("returns rd for 3, 23", () => {
    expect(getOrdinalSuffix(3)).toBe("rd");
    expect(getOrdinalSuffix(23)).toBe("rd");
  });

  test("returns th for other numbers", () => {
    expect(getOrdinalSuffix(4)).toBe("th");
    expect(getOrdinalSuffix(11)).toBe("th");
    expect(getOrdinalSuffix(12)).toBe("th");
    expect(getOrdinalSuffix(13)).toBe("th");
    expect(getOrdinalSuffix(15)).toBe("th");
    expect(getOrdinalSuffix(30)).toBe("th");
  });
});

describe("getPnLClass", () => {
  test("returns positive for positive values", () => {
    expect(getPnLClass(100)).toBe("positive");
    expect(getPnLClass(0.01)).toBe("positive");
  });

  test("returns negative for negative values", () => {
    expect(getPnLClass(-100)).toBe("negative");
    expect(getPnLClass(-0.01)).toBe("negative");
  });

  test("returns empty string for zero", () => {
    expect(getPnLClass(0)).toBe("");
  });
});

describe("getPnLColor", () => {
  test("returns green for positive/zero values", () => {
    expect(getPnLColor(100)).toBe(POSITIVE);
    expect(getPnLColor(0)).toBe(POSITIVE);
  });

  test("returns red for negative values", () => {
    expect(getPnLColor(-100)).toBe(NEGATIVE);
  });
});

describe("getExitReasonColor", () => {
  test("returns correct colors for exit reasons", () => {
    expect(getExitReasonColor("TP")).toBe(MARKER_TP); // palette green
    expect(getExitReasonColor("SL")).toBe(MARKER_SL); // palette red
    expect(getExitReasonColor("EOD")).toBe(MARKER_EOD); // palette cream
    expect(getExitReasonColor("UNKNOWN")).toBe(EXIT_DEFAULT);
  });
});

describe("renderSortIndicator", () => {
  test("returns empty string when column does not match", () => {
    expect(renderSortIndicator("name", "price", "asc")).toBe("");
    expect(renderSortIndicator("name", "price", "desc")).toBe("");
  });

  test("returns up arrow for ascending", () => {
    expect(renderSortIndicator("price", "price", "asc")).toBe(" ▲");
  });

  test("returns down arrow for descending", () => {
    expect(renderSortIndicator("price", "price", "desc")).toBe(" ▼");
  });
});

describe("getNextSortDirection", () => {
  test("returns desc for new column", () => {
    expect(getNextSortDirection("price", "name", "asc")).toBe("desc");
  });

  test("toggles direction for same column", () => {
    expect(getNextSortDirection("price", "price", "asc")).toBe("desc");
    expect(getNextSortDirection("price", "price", "desc")).toBe("asc");
  });
});

describe("normalizeTime", () => {
  test("strips +00:00 suffix", () => {
    const result = normalizeTime("2026-01-28T09:45:00+00:00");
    expect(result).toBe("2026-01-28T09:45");
  });

  test("handles Z suffix", () => {
    const result = normalizeTime("2026-01-28T09:45:00Z");
    expect(result).toBe("2026-01-28T09:45");
  });

  test("strips +05:30 suffix", () => {
    const result = normalizeTime("2026-01-28T15:15:00+05:30");
    expect(result).toBe("2026-01-28T15:15");
  });

  test("handles empty string", () => {
    expect(normalizeTime("")).toBe("");
  });

  test("handles time without timezone", () => {
    const result = normalizeTime("2026-01-28T09:45:00");
    expect(result).toBe("2026-01-28T09:45");
  });

  test("handles date-only format for daily candles", () => {
    const result = normalizeTime("2026-01-28");
    expect(result).toBe("2026-01-28");
  });
});

describe("formatElapsed", () => {
  test("returns dash for null, undefined, empty string", () => {
    expect(formatElapsed(null)).toBe("-");
    expect(formatElapsed(undefined)).toBe("-");
    expect(formatElapsed("")).toBe("-");
  });

  test("returns duration for valid ISO string", () => {
    const fiveMinsAgo = new Date(Date.now() - 5 * 60000).toISOString();
    const result = formatElapsed(fiveMinsAgo);
    expect(result).toBe("5m");
  });

  test("does not throw on an invalid date string", () => {
    // An unparseable stamp yields a non-finite minute count, which
    // formatDuration renders as "--" rather than a fake "0m".
    expect(formatElapsed("not-a-date")).toBe("--");
  });
});

describe("formatTimeOnly", () => {
  test("returns dash for empty string", () => {
    expect(formatTimeOnly("")).toBe("-");
  });

  test("returns HH:MM format for valid ISO string", () => {
    const result = formatTimeOnly("2026-03-20T14:30:00+05:30");
    expect(result).toMatch(/^\d{2}:\d{2}$/);
  });

  test("returns raw string for invalid input", () => {
    expect(formatTimeOnly("not-a-date")).toBe("not-a-date");
  });
});

// The market desk clock is IST whatever zone the browser runs in: the same
// instant ThemeBoard shows as 09:15 must not read 03:45 on a UTC browser.
describe("formatTimeOnlyIst", () => {
  test("renders the IST wall time for a UTC instant", () => {
    expect(formatTimeOnlyIst("2026-11-22T03:45:00Z")).toBe("09:15");
  });

  test("renders the IST wall time for an offset instant", () => {
    expect(formatTimeOnlyIst("2026-11-22T09:41:00+05:30")).toBe("09:41");
  });

  test("returns dash for empty string and raw string for invalid input", () => {
    expect(formatTimeOnlyIst("")).toBe("-");
    expect(formatTimeOnlyIst("not-a-date")).toBe("not-a-date");
  });
});

describe("formatDateHeader", () => {
  test("formats date with day and month", () => {
    const result = formatDateHeader("2026-03-20");
    expect(result).toContain("20");
    expect(result).toContain("Mar");
  });

  test("includes weekday", () => {
    const result = formatDateHeader("2026-03-20");
    const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    expect(weekdays.some((d) => result.includes(d))).toBe(true);
  });

  // A bare YYYY-MM-DD is a calendar day; every zone must render that same day.
  const calendarDayCases: Array<[string, string]> = [
    ["2026-03-20", "Fri, 20 Mar"],
    ["2026-03-01", "Sun, 01 Mar"],
    ["2026-12-31", "Thu, 31 Dec"],
    ["2026-11-16", "Mon, 16 Nov"],
  ];

  describe.each(["America/New_York", "Asia/Kolkata", "UTC"])("in %s", (tz) => {
    test.each(calendarDayCases)("%s renders %s", (input, expected) => {
      vi.stubEnv("TZ", tz);
      try {
        expect(formatDateHeader(input)).toBe(expected);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  test("west and east of UTC agree on the same calendar day", () => {
    vi.stubEnv("TZ", "America/New_York");
    const newYork = calendarDayCases.map(([input]) => formatDateHeader(input));
    vi.stubEnv("TZ", "Asia/Kolkata");
    const kolkata = calendarDayCases.map(([input]) => formatDateHeader(input));
    vi.unstubAllEnvs();
    expect(newYork).toEqual(kolkata);
  });
});

describe("getPnLTextColor", () => {
  test("returns green for positive values", () => {
    expect(getPnLTextColor(100)).toBe("success");
  });

  test("returns red for negative values", () => {
    expect(getPnLTextColor(-100)).toBe("error");
  });

  // Legacy one-argument callers still bucket zero with non-negative values.
  test("returns green for zero in the legacy one-argument form", () => {
    expect(getPnLTextColor(0)).toBe("success");
  });

  test("treats zero as flat, not a gain, for P&L text and badges", () => {
    expect(getPnLTextColor(0, { neutralZero: true })).toBe("neutral");
    expect(getPnLTextColor(-0, { neutralZero: true })).toBe("neutral");
  });

  test("keeps positive and negative tones unchanged with flat-zero semantics", () => {
    expect(getPnLTextColor(1240.5, { neutralZero: true })).toBe("success");
    expect(getPnLTextColor(-318.25, { neutralZero: true })).toBe("error");
  });

  test("returns neutral for non-finite values in both forms", () => {
    expect(getPnLTextColor(NaN)).toBe("neutral");
    expect(getPnLTextColor(Infinity)).toBe("neutral");
    expect(getPnLTextColor(-Infinity)).toBe("neutral");
    expect(getPnLTextColor(NaN, { neutralZero: true })).toBe("neutral");
  });
});

describe("getValueColor", () => {
  test("returns undefined for null, undefined, NaN", () => {
    expect(getValueColor(null)).toBe(undefined);
    expect(getValueColor(undefined)).toBe(undefined);
    expect(getValueColor(NaN)).toBe(undefined);
  });

  test("returns green for positive values", () => {
    expect(getValueColor(10)).toBe("success");
  });

  test("returns red for negative values", () => {
    expect(getValueColor(-10)).toBe("error");
  });

  test("returns undefined for zero", () => {
    expect(getValueColor(0)).toBe(undefined);
  });
});

describe("getWinRateColor", () => {
  test("returns green for >= 50", () => {
    expect(getWinRateColor(50)).toBe("success");
    expect(getWinRateColor(75)).toBe("success");
  });

  test("returns dimmed for >= 40", () => {
    expect(getWinRateColor(40)).toBe("dimmed");
    expect(getWinRateColor(45)).toBe("dimmed");
  });

  test("returns red for < 40", () => {
    expect(getWinRateColor(39)).toBe("error");
    expect(getWinRateColor(0)).toBe("error");
  });

  test("returns the neutral (dimmed) bucket for non-finite values", () => {
    expect(getWinRateColor(NaN)).toBe("dimmed");
    expect(getWinRateColor(Infinity)).toBe("dimmed");
  });
});

describe("getScoreColor", () => {
  test("returns default for any score (simple single color)", () => {
    expect(getScoreColor(80)).toBe("default");
    expect(getScoreColor(60)).toBe("default");
    expect(getScoreColor(40)).toBe("default");
    expect(getScoreColor(20)).toBe("default");
    expect(getScoreColor(0)).toBe("default");
  });
});

describe("formatExitReason", () => {
  test("maps known reasons", () => {
    expect(formatExitReason("target")).toBe("Target");
    expect(formatExitReason("stop_loss")).toBe("Stop Loss");
    expect(formatExitReason("signal")).toBe("Signal");
    expect(formatExitReason("manual")).toBe("Manual");
    expect(formatExitReason("timeout")).toBe("Timeout");
  });

  test("returns raw string for unknown reason", () => {
    expect(formatExitReason("unknown_reason")).toBe("unknown_reason");
  });
});

describe("getStatusColor", () => {
  test("returns green for success (case-insensitive)", () => {
    expect(getStatusColor("success")).toBe("success");
    expect(getStatusColor("SUCCESS")).toBe("success");
  });

  test("returns red for error", () => {
    expect(getStatusColor("error")).toBe("error");
  });

  test("returns yellow for pending", () => {
    expect(getStatusColor("pending")).toBe("warning");
  });

  test("returns gray for unknown status", () => {
    expect(getStatusColor("something")).toBe("secondary");
  });
});

describe("formatPnl", () => {
  test("formats positive P&L with plus sign", () => {
    expect(formatPnl(5000)).toBe("+₹5.0K");
  });

  test("formats negative P&L with minus", () => {
    expect(formatPnl(-3000)).toBe("₹-3.0K");
  });

  test("formats zero P&L with plus sign", () => {
    expect(formatPnl(0)).toBe("+₹0.0K");
  });
});

describe("formatCurrencyIN", () => {
  test("formats number with Indian locale commas", () => {
    const result = formatCurrencyIN(1234567.89);
    expect(result).toContain(",");
  });

  test("returns 0 for null, undefined, NaN", () => {
    expect(formatCurrencyIN(null)).toBe("0");
    expect(formatCurrencyIN(undefined)).toBe("0");
    expect(formatCurrencyIN(NaN)).toBe("0");
  });
});

describe("formatTimeAgo", () => {
  const now = new Date("2025-06-15T12:00:00Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('returns "just now" for a date less than 1 minute ago', () => {
    expect(formatTimeAgo(new Date(now.getTime() - 30_000).toISOString())).toBe("just now");
  });

  test("returns minutes ago for a date within the last hour", () => {
    expect(formatTimeAgo(new Date(now.getTime() - 5 * 60_000).toISOString())).toBe("5m ago");
  });

  test('returns "1m ago" for exactly 1 minute ago', () => {
    expect(formatTimeAgo(new Date(now.getTime() - 60_000).toISOString())).toBe("1m ago");
  });

  test("returns hours ago for a date within the last 24 hours", () => {
    expect(formatTimeAgo(new Date(now.getTime() - 3 * 3600_000).toISOString())).toBe("3h ago");
  });

  test("returns days ago for a date within the last 7 days", () => {
    expect(formatTimeAgo(new Date(now.getTime() - 3 * 86400_000).toISOString())).toBe("3d ago");
  });

  test("returns a localized date string for dates older than 7 days", () => {
    const date = new Date(now.getTime() - 10 * 86400_000).toISOString();
    expect(formatTimeAgo(date)).toBe(new Date(date).toLocaleDateString());
  });

  test("handles invalid dates", () => {
    expect(formatTimeAgo("not-a-date")).toBe("-");
    expect(formatTimeAgo("")).toBe("-");
  });

  test("handles future dates", () => {
    expect(formatTimeAgo(new Date(now.getTime() + 60_000).toISOString())).toBe("just now");
  });
});

describe("currency-aware formatting", () => {
  test("INR stays byte-identical to the prior hardcoded output", () => {
    expect(formatCurrency(1000)).toBe("₹1000");
    expect(formatCurrency(1234.567, 2)).toBe("₹1234.57");
    expect(formatCurrency(1234.567, 2, "INR")).toBe("₹1234.57");
    expect(formatCurrencyCompact(1500)).toBe("₹1.5K");
    expect(formatCurrencyCompact(100000)).toBe("₹1.0L");
    expect(formatCurrencyCompact(10000000)).toBe("₹1.0Cr");
    expect(formatPnl(5000)).toBe("+₹5.0K");
    expect(formatSignedPnl(1500)).toBe("+₹1.5K");
    expect(formatSignedPnl(-100000)).toBe("₹-1.0L");
  });

  test("USD uses $ with en-US grouping and billion compacts", () => {
    expect(formatCurrency(1234.5, 2, "USD")).toBe("$1,234.50");
    expect(formatCurrency(1234567, 0, "USD")).toBe("$1,234,567");
    expect(formatCurrencyCompact(1200000000, "USD")).toBe("$1.2B");
    expect(formatCurrencyCompact(1500, "USD")).toBe("$1.5K");
    expect(formatPnl(5000, "USD")).toBe("+$5.0K");
    expect(formatPnl(-3000, "USD")).toBe("$-3.0K");
    expect(formatSignedPnl(1200000000, "USD")).toBe("+$1.2B");
  });

  test("unknown, null and missing currency codes default to INR", () => {
    expect(currencyFor().code).toBe("INR");
    expect(currencyFor(null).code).toBe("INR");
    expect(currencyFor("GBP").code).toBe("INR");
    expect(currencyFor(" inr ").code).toBe("INR");
    expect(currencyFor("usd").code).toBe("USD");
    expect(formatCurrency(1000, 0, undefined)).toBe("₹1000");
    expect(formatCurrency(1000, 0, "GBP" as CurrencyCode)).toBe("₹1000");
    expect(formatCurrencyCompact(1500, "GBP" as CurrencyCode)).toBe("₹1.5K");
  });
});
