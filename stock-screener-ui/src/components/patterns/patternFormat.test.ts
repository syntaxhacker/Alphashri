import { describe, expect, test, vi } from "vitest";
import {
  formatFixed2,
  formatGroupedFixed2,
  formatMatrixPct,
  formatMatrixPrice,
  formatOneDecimal,
  formatRangePos,
  formatScore,
  formatSignedPct1,
  hitChangePct,
  hitKnownMissingCandles,
  hitLastPrice,
  hitMissingCandles,
  isBaseHit,
  PATTERNS_EMPTY_COPY,
  patternsEmptyHeadline,
  patternAgeLabel,
  patternAgeTooltip,
  patternFreshnessBucket,
  patternFreshnessText,
} from "./patternFormat";
import type { PatternHitDTO, PatternMatrixHitDTO } from "@/types/chartPatterns";

describe("PATTERNS_EMPTY_COPY", () => {
  test("is the single no-results copy for every patterns surface", () => {
    expect(PATTERNS_EMPTY_COPY).toBe("No patterns match the current filters.");
  });
});

describe("patternsEmptyHeadline", () => {
  test("a first run with no filters names the missing scan", () => {
    expect(patternsEmptyHeadline()).toBe("No scan yet");
  });

  test("restrictive filters name the active filter count", () => {
    expect(patternsEmptyHeadline({ restrictiveFilters: true, filterCount: 1 })).toBe(
      "No matches for 1 filter",
    );
    expect(patternsEmptyHeadline({ restrictiveFilters: true, filterCount: 4 })).toBe(
      "No matches for 4 filters",
    );
  });

  test("a restrictive cause never reads as zero filters", () => {
    expect(patternsEmptyHeadline({ restrictiveFilters: true })).toBe("No matches for 1 filter");
    expect(patternsEmptyHeadline({ restrictiveFilters: true, filterCount: 0 })).toBe(
      "No matches for 1 filter",
    );
  });

  test("live scope waits for live hits instead of blaming filters or a scan", () => {
    expect(patternsEmptyHeadline({ live: true })).toBe("Waiting for live hits");
    // Filters still own the headline when they are the actual cause.
    expect(
      patternsEmptyHeadline({ live: true, restrictiveFilters: true, filterCount: 2 }),
    ).toBe("No matches for 2 filters");
  });

  test("a finished scan is not announced as 'No scan yet'", () => {
    expect(patternsEmptyHeadline({ scanned: true })).toBe("Scan finished — no matches");
    // The live loop never runs a scan, so its copy outranks the job flag.
    expect(patternsEmptyHeadline({ scanned: true, live: true })).toBe("Waiting for live hits");
    // Filters own the headline when they are what emptied the view.
    expect(
      patternsEmptyHeadline({ scanned: true, restrictiveFilters: true, filterCount: 1 }),
    ).toBe("No matches for 1 filter");
  });

  test("an empty custom scope names the missing symbols", () => {
    expect(patternsEmptyHeadline({ emptyCustom: true })).toBe("No symbols in custom scope");
  });
});

describe("formatScore", () => {
  test("renders one decimal for finite scores", () => {
    expect(formatScore(80)).toBe("80.0");
    expect(formatScore(72.25)).toBe("72.3");
    expect(formatScore(0)).toBe("0.0");
    expect(formatScore(-3.25)).toBe("-3.3");
  });

  test("renders an em dash for missing or non-finite scores", () => {
    expect(formatScore(null)).toBe("—");
    expect(formatScore(undefined)).toBe("—");
    expect(formatScore(Number.NaN)).toBe("—");
    expect(formatScore(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatScore(Number.NEGATIVE_INFINITY)).toBe("—");
  });
});

describe("formatRangePos", () => {
  test("rounds to a whole percentage", () => {
    expect(formatRangePos(66.4)).toBe("66%");
    expect(formatRangePos(66.5)).toBe("67%");
    expect(formatRangePos(0)).toBe("0%");
    expect(formatRangePos(100)).toBe("100%");
  });

  test("renders an em dash for missing or non-finite values", () => {
    expect(formatRangePos(null)).toBe("—");
    expect(formatRangePos(undefined)).toBe("—");
    expect(formatRangePos(Number.NaN)).toBe("—");
    expect(formatRangePos(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatRangePos(Number.NEGATIVE_INFINITY)).toBe("—");
  });
});

describe("isBaseHit", () => {
  test("consolidation hits are bases by id, whatever their base_days", () => {
    expect(isBaseHit({ pattern_id: "consolidation", base_days: 80 })).toBe(true);
    expect(isBaseHit({ pattern_id: "consolidation", base_days: 0 })).toBe(true);
    expect(isBaseHit({ pattern_id: "consolidation", base_days: undefined })).toBe(true);
    expect(isBaseHit({ pattern_id: "consolidation", base_days: null })).toBe(true);
  });

  test("any hit with reported base days is a base, whatever its pattern id", () => {
    expect(isBaseHit({ pattern_id: "falling_wedge", base_days: 1 })).toBe(true);
    expect(isBaseHit({ pattern_id: "rectangle", base_days: 45 })).toBe(true);
  });

  test("non-consolidation hits without base days are not bases", () => {
    expect(isBaseHit({ pattern_id: "falling_wedge", base_days: 0 })).toBe(false);
    expect(isBaseHit({ pattern_id: "falling_wedge", base_days: undefined })).toBe(false);
    expect(isBaseHit({ pattern_id: "falling_wedge", base_days: null })).toBe(false);
  });

  test("missing hits are not bases", () => {
    expect(isBaseHit(null)).toBe(false);
    expect(isBaseHit(undefined)).toBe(false);
  });

  test("slim matrix hits (no base_days) are bases by pattern id only", () => {
    const slim = (pattern_id: string): PatternMatrixHitDTO =>
      ({ pattern_id }) as PatternMatrixHitDTO;
    expect(isBaseHit(slim("consolidation"))).toBe(true);
    expect(isBaseHit(slim("double_bottom"))).toBe(false);
    expect(isBaseHit(slim("rectangle"))).toBe(false);
  });
});

describe("formatOneDecimal", () => {
  test("drops a trailing .0", () => {
    expect(formatOneDecimal(13)).toBe("13");
    expect(formatOneDecimal(0)).toBe("0");
    expect(formatOneDecimal(-4)).toBe("-4");
  });

  test("keeps one decimal for fractional values", () => {
    expect(formatOneDecimal(13.25)).toBe("13.3");
    expect(formatOneDecimal(13.24)).toBe("13.2");
    expect(formatOneDecimal(0.5)).toBe("0.5");
    expect(formatOneDecimal(-2.25)).toBe("-2.3");
  });

  test("renders an em dash for missing or non-finite values", () => {
    expect(formatOneDecimal(null)).toBe("—");
    expect(formatOneDecimal(undefined)).toBe("—");
    expect(formatOneDecimal(Number.NaN)).toBe("—");
    expect(formatOneDecimal(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatOneDecimal(Number.NEGATIVE_INFINITY)).toBe("—");
  });
});

describe("formatSignedPct1", () => {
  test("prefixes positives with + and negatives with a true minus sign", () => {
    expect(formatSignedPct1(4.72)).toBe("+4.7%");
    expect(formatSignedPct1(0)).toBe("0.0%");
    expect(formatSignedPct1(-0.84)).toBe("−0.8%");
    expect(formatSignedPct1(100)).toBe("+100.0%");
  });

  test("a sub-precision move renders as zero, never −0.0%", () => {
    expect(formatSignedPct1(-0.04)).toBe("0.0%");
    expect(formatSignedPct1(-0.0001)).toBe("0.0%");
    expect(formatSignedPct1(0.04)).toBe("0.0%");
  });

  test("renders an em dash for missing or non-finite values", () => {
    expect(formatSignedPct1(null)).toBe("—");
    expect(formatSignedPct1(undefined)).toBe("—");
    expect(formatSignedPct1(Number.NaN)).toBe("—");
    expect(formatSignedPct1(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatSignedPct1(Number.NEGATIVE_INFINITY)).toBe("—");
  });
});

describe("hitLastPrice", () => {
  test("prefers the live close over the pattern end price", () => {
    expect(hitLastPrice({ last_close: 101, end_price: 110 })).toBe(101);
  });

  test("falls back to the pattern end price", () => {
    expect(hitLastPrice({ last_close: null, end_price: 110 })).toBe(110);
    expect(hitLastPrice({ last_close: undefined, end_price: 110 })).toBe(110);
  });

  test("returns null when both prices are missing", () => {
    expect(hitLastPrice({ last_close: null, end_price: null })).toBeNull();
    expect(hitLastPrice({ last_close: undefined, end_price: null })).toBeNull();
  });
});

describe("hitMissingCandles", () => {
  const candle = { t: "2026-01-01", o: 1, h: 1, l: 1, c: 1, v: 1 };

  test("missing or empty candles mean no chart data", () => {
    expect(hitMissingCandles({ candles: undefined })).toBe(true);
    expect(hitMissingCandles({ candles: [] })).toBe(true);
    expect(hitMissingCandles({ candles: null } as unknown as { candles?: typeof candle[] })).toBe(true);
  });

  test("a hit with candles has chart data", () => {
    expect(hitMissingCandles({ candles: [candle] })).toBe(false);
  });

  test("a missing hit is not missing-candles", () => {
    expect(hitMissingCandles(null)).toBe(false);
    expect(hitMissingCandles(undefined)).toBe(false);
  });
});

describe("hitKnownMissingCandles", () => {
  const candle = { t: "2026-01-01", o: 1, h: 1, l: 1, c: 1, v: 1 };
  const slim = { pattern_id: "consolidation" } as PatternMatrixHitDTO;

  test("only hits carrying candle info can be known-missing", () => {
    expect(hitKnownMissingCandles({ candles: [] })).toBe(true);
    expect(hitKnownMissingCandles({ candles: [candle] })).toBe(false);
    // Slim whitelist hits carry no candles key: unknown, never missing.
    expect(hitKnownMissingCandles(slim)).toBe(false);
    expect(hitKnownMissingCandles(null)).toBe(false);
    expect(hitKnownMissingCandles(undefined)).toBe(false);
  });
});

describe("hitChangePct", () => {
  const hit = (overrides: Partial<PatternHitDTO>) =>
    ({
      day_change_pct: null,
      start_price: 100,
      end_price: 110,
      ...overrides,
    }) as PatternHitDTO;

  test("uses the reported day change when present, including zero", () => {
    expect(hitChangePct(hit({ day_change_pct: 2.5 }))).toBe(2.5);
    expect(hitChangePct(hit({ day_change_pct: 0 }))).toBe(0);
    expect(hitChangePct(hit({ day_change_pct: -1.5 }))).toBe(-1.5);
  });

  test("is null when the day change is missing on both backend and enrichment paths", () => {
    // A pattern-window move (start→end) is not a day change: never fabricate it.
    expect(hitChangePct(hit({ day_change_pct: null }))).toBeNull();
    expect(hitChangePct(hit({ day_change_pct: undefined, end_price: 95 }))).toBeNull();
  });

  test("is null when the start price is zero instead of fabricating 0%", () => {
    expect(hitChangePct(hit({ start_price: 0, end_price: 110, day_change_pct: null }))).toBeNull();
  });

  test("slim matrix hits (no day_change_pct key) read as null, never fabricated", () => {
    expect(hitChangePct({ pattern_id: "consolidation" } as PatternMatrixHitDTO)).toBeNull();
  });
});

describe("formatMatrixPrice", () => {
  test("renders rupees with two decimals and Indian grouping", () => {
    expect(formatMatrixPrice(1234.5)).toBe("₹1,234.50");
    expect(formatMatrixPrice(1234567.891)).toBe("₹12,34,567.89");
    expect(formatMatrixPrice(100000)).toBe("₹1,00,000.00");
    expect(formatMatrixPrice(0)).toBe("₹0.00");
    expect(formatMatrixPrice(-12.3)).toBe("₹-12.30");
    expect(formatMatrixPrice(99)).toBe("₹99.00");
  });

  test("renders an em dash when the value is missing or not finite", () => {
    expect(formatMatrixPrice(null)).toBe("—");
    expect(formatMatrixPrice(undefined)).toBe("—");
    expect(formatMatrixPrice(Number.NaN)).toBe("—");
    expect(formatMatrixPrice(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatMatrixPrice(Number.NEGATIVE_INFINITY)).toBe("—");
  });
});

describe("formatFixed2 / formatGroupedFixed2", () => {
  test("formatFixed2 keeps two decimals without grouping (ratios)", () => {
    expect(formatFixed2(2.345)).toBe("2.35");
    expect(formatFixed2(1)).toBe("1.00");
    expect(formatFixed2(-12.345)).toBe("-12.35");
    expect(formatFixed2(null)).toBe("—");
    expect(formatFixed2(Number.NaN)).toBe("—");
  });

  test("formatGroupedFixed2 groups large readings in the Indian locale", () => {
    expect(formatGroupedFixed2(1234567.891)).toBe("12,34,567.89");
    expect(formatGroupedFixed2(123.456)).toBe("123.46");
    expect(formatGroupedFixed2(100000)).toBe("1,00,000.00");
    expect(formatGroupedFixed2(undefined)).toBe("—");
    expect(formatGroupedFixed2(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("grouped formatting memo", () => {
  test("shares cached readings across the grouped formatters without conflating -0", () => {
    // Same value, same grouped reading: one cache entry serves both callers.
    expect(formatGroupedFixed2(1234567.5)).toBe("12,34,567.50");
    expect(formatMatrixPrice(1234567.5)).toBe("₹12,34,567.50");
    expect(formatGroupedFixed2(1234567.5)).toBe("12,34,567.50");
    // -0 renders as "-0.00" while 0 renders as "0.00": the key keeps the sign.
    expect(formatGroupedFixed2(-0)).toBe("-0.00");
    expect(formatGroupedFixed2(0)).toBe("0.00");
    expect(formatGroupedFixed2(-0)).toBe("-0.00");
  });

  test("a repeated reading performs no new locale formatting", () => {
    // `formatGrouped` goes through `Number#toLocaleString`, which builds an
    // Intl.NumberFormat per call: the memo must skip it on a repeat.
    const localeFormat = vi.spyOn(Number.prototype, "toLocaleString");
    try {
      expect(formatGroupedFixed2(7654321.25)).toBe("76,54,321.25");
      const afterFirst = localeFormat.mock.calls.length;
      expect(afterFirst).toBeGreaterThan(0);

      expect(formatGroupedFixed2(7654321.25)).toBe("76,54,321.25");
      expect(localeFormat.mock.calls.length).toBe(afterFirst);

      // The matrix price shares the same cached reading (only ₹ is prefixed).
      expect(formatMatrixPrice(7654321.25)).toBe("₹76,54,321.25");
      expect(localeFormat.mock.calls.length).toBe(afterFirst);
    } finally {
      localeFormat.mockRestore();
    }
  });
});

describe("formatMatrixPct", () => {
  test("renders a signed two-decimal percentage", () => {
    expect(formatMatrixPct(2.5)).toBe("+2.50%");
    expect(formatMatrixPct(-1.234)).toBe("-1.23%");
    expect(formatMatrixPct(0)).toBe("+0.00%");
    expect(formatMatrixPct(-0.001)).toBe("0.00%");
    expect(formatMatrixPct(12)).toBe("+12.00%");
  });

  test("renders an em dash when the value is missing or not finite", () => {
    expect(formatMatrixPct(null)).toBe("—");
    expect(formatMatrixPct(undefined)).toBe("—");
    expect(formatMatrixPct(Number.NaN)).toBe("—");
    expect(formatMatrixPct(Number.NEGATIVE_INFINITY)).toBe("—");
    expect(formatMatrixPct(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

type AgeHit = Parameters<typeof patternAgeLabel>[0];

const ageHit = (overrides: Partial<AgeHit> = {}): AgeHit => ({
  bars_ago: 6,
  timeframe: "1D",
  end_date: "2026-09-26",
  ...overrides,
});

describe("patternAgeLabel", () => {
  test("latest-bar hits: still-forming reads 'forming now', formed reads 'just formed'", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: 0, status: "forming" }))).toBe("forming now");
    expect(patternAgeLabel(ageHit({ bars_ago: 0, status: "confirmed" }))).toBe("just formed");
    expect(patternAgeLabel(ageHit({ bars_ago: 0 }))).toBe("just formed");
  });

  test("a formed-but-waiting base (raw forming + armed) never reads 'forming now'", () => {
    expect(
      patternAgeLabel(ageHit({ bars_ago: 0, status: "forming", display_status: "armed" })),
    ).toBe("just formed");
    expect(
      patternAgeLabel(ageHit({ bars_ago: 2, status: "forming", display_status: "armed" })),
    ).toBe("just formed · 2d");
  });

  test("1–2 bars read 'just formed · N' with the timeframe unit", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: 1 }))).toBe("just formed · 1d");
    expect(patternAgeLabel(ageHit({ bars_ago: 2 }))).toBe("just formed · 2d");
    expect(patternAgeLabel(ageHit({ timeframe: "1W", bars_ago: 2 }))).toBe("just formed · 2w");
    expect(patternAgeLabel(ageHit({ timeframe: "5m", bars_ago: 1 }))).toBe("just formed · 1 bar");
    expect(patternAgeLabel(ageHit({ timeframe: "5m", bars_ago: 2 }))).toBe("just formed · 2 bars");
  });

  test("a still-forming hit 1–2 bars back reads 'forming · N', never 'just formed'", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: 2, status: "forming" }))).toBe("forming · 2d");
    expect(patternAgeLabel(ageHit({ timeframe: "5m", bars_ago: 1, status: "forming" }))).toBe(
      "forming · 1 bar",
    );
  });

  test("a raw-failed hit reads 'failed · N' at any age (no 'ago'), never 'just formed'", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: 2, status: "failed" }))).toBe("failed · 2d");
    expect(patternAgeLabel(ageHit({ bars_ago: 0, status: "failed" }))).toBe("failed · just now");
    expect(patternAgeLabel(ageHit({ bars_ago: 6, status: "failed" }))).toBe("failed · 6d");
    expect(patternAgeLabel(ageHit({ timeframe: "5m", bars_ago: 1, status: "failed" }))).toBe(
      "failed · 1 bar",
    );
    // The screenshot case: intraday failures must fit the Age cell whole.
    expect(patternAgeLabel(ageHit({ timeframe: "15m", bars_ago: 13, status: "failed" }))).toBe(
      "failed · 13 bars",
    );
    // Case-insensitive raw status.
    expect(patternAgeLabel(ageHit({ bars_ago: 2, status: "FAILED" }))).toBe("failed · 2d");
    // But a backend setup state overrides the raw status (the pill reads
    // FORMED · WAITING for an armed base), so the age stays formed-base
    // wording — armed hits are unchanged by the failed rule.
    expect(
      patternAgeLabel(ageHit({ bars_ago: 2, status: "failed", display_status: "armed" })),
    ).toBe("just formed · 2d");
  });

  test("3–15 and >15 bars read 'formed N ago', never the bare neutral bucket", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: 6 }))).toBe("formed 6d ago");
    expect(patternAgeLabel(ageHit({ bars_ago: 15 }))).toBe("formed 15d ago");
    expect(patternAgeLabel(ageHit({ bars_ago: 16 }))).toBe("formed 16d ago");
    expect(patternAgeLabel(ageHit({ bars_ago: 129, timeframe: "15m" }))).toBe("formed 129 bars ago");
    expect(patternAgeLabel(ageHit({ timeframe: "1W", bars_ago: 3 }))).toBe("formed 3w ago");
    // A formed-but-waiting base (raw forming + armed) stays formed past 2 bars.
    expect(
      patternAgeLabel(ageHit({ bars_ago: 6, status: "forming", display_status: "armed" })),
    ).toBe("formed 6d ago");
  });

  test("a still-forming hit >2 bars back reads 'forming · N ago', symmetric with 'formed'", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: 6, status: "forming" }))).toBe("forming · 6d ago");
    expect(patternAgeLabel(ageHit({ timeframe: "15m", bars_ago: 42, status: "forming" }))).toBe(
      "forming · 42 bars ago",
    );
    expect(patternAgeLabel(ageHit({ timeframe: "15m", bars_ago: 129, status: "forming" }))).toBe(
      "forming · 129 bars ago",
    );
    expect(patternAgeLabel(ageHit({ timeframe: "1W", bars_ago: 3, status: "forming" }))).toBe(
      "forming · 3w ago",
    );
  });

  test("worst-realistic labels fit the 168px Age cell (156px content box at 12px mono)", () => {
    // Live-measured mono advance ≈7.22px/char: 21ch ≈152px is the widest
    // label the cell must hold whole (2-digit intraday forming). 22ch
    // (≥100-bar intraday forming) ellipsises with the verb intact.
    const widest = patternAgeLabel(ageHit({ timeframe: "15m", bars_ago: 99, status: "forming" }));
    expect(widest).toBe("forming · 99 bars ago");
    expect(widest.length).toBeLessThanOrEqual(21);
    expect(patternAgeLabel(ageHit({ timeframe: "15m", bars_ago: 129, status: "failed" })).length).toBe(
      17,
    );
    expect(patternAgeLabel(ageHit({ timeframe: "15m", bars_ago: 129 })).length).toBeLessThanOrEqual(19);
    expect(patternAgeLabel(ageHit({ bars_ago: 365, status: "forming" })).length).toBeLessThanOrEqual(21);
  });

  test("the clock/date anchor moved to the tooltip; the label is bucket text only", () => {
    expect(
      patternAgeLabel(
        ageHit({ timeframe: "5m", bars_ago: 6, end_date: "2026-09-26T09:20:00+05:30" }),
      ),
    ).toBe("formed 6 bars ago");
    expect(
      patternAgeTooltip(
        ageHit({ timeframe: "5m", bars_ago: 6, end_date: "2026-09-26T09:20:00+05:30" }),
      ),
    ).toBe("Pattern completed 26 Sep, 09:20 — 6 5m bars before the latest scanned bar");
  });

  test("an unusable end_date still yields the bucket text (date lives in the tooltip)", () => {
    expect(patternAgeLabel(ageHit({ end_date: "not-a-date" }))).toBe("formed 6d ago");
    expect(patternAgeLabel(ageHit({ end_date: "" }))).toBe("formed 6d ago");
    expect(
      patternAgeLabel(ageHit({ timeframe: "5m", bars_ago: 3, end_date: "not-a-date" })),
    ).toBe("formed 3 bars ago");
  });

  test("a non-finite bars_ago renders an em dash", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: Number.NaN }))).toBe("—");
    expect(patternAgeLabel(ageHit({ bars_ago: null as unknown as number }))).toBe("—");
    expect(patternAgeLabel(ageHit({ bars_ago: Number.POSITIVE_INFINITY }))).toBe("—");
  });

  test("negative or fractional bar counts are not real ages", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: -1 }))).toBe("—");
    expect(patternAgeLabel(ageHit({ bars_ago: 1.5 }))).toBe("—");
  });

  test("large ages stay in days without inventing years or weeks", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: 365 }))).toBe("formed 365d ago");
    expect(patternAgeTooltip(ageHit({ bars_ago: 365 }))).toBe(
      "Pattern completed 26 Sep 2026 — 365 1D days before the latest scanned bar",
    );
  });
});

describe("patternAgeTooltip", () => {
  test("explains the gap back to the latest scanned bar", () => {
    expect(patternAgeTooltip(ageHit({ bars_ago: 6 }))).toBe(
      "Pattern completed 26 Sep 2026 — 6 1D days before the latest scanned bar",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: 1 }))).toBe(
      "Pattern completed 26 Sep 2026 — 1 1D day before the latest scanned bar",
    );
  });

  test("the gap unit matches the visible label: 1D days, 1W weeks, intraday bars", () => {
    expect(patternAgeTooltip(ageHit({ bars_ago: 2, timeframe: "1D" }))).toBe(
      "Pattern completed 26 Sep 2026 — 2 1D days before the latest scanned bar",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: 1, timeframe: "1D" }))).toBe(
      "Pattern completed 26 Sep 2026 — 1 1D day before the latest scanned bar",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: 3, timeframe: "1W" }))).toBe(
      "Pattern completed 26 Sep 2026 — 3 1W weeks before the latest scanned bar",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: 1, timeframe: "1W" }))).toBe(
      "Pattern completed 26 Sep 2026 — 1 1W week before the latest scanned bar",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: 6, timeframe: "15m" }))).toBe(
      "Pattern completed 26 Sep 2026 — 6 15m bars before the latest scanned bar",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: 1, timeframe: "15m" }))).toBe(
      "Pattern completed 26 Sep 2026 — 1 15m bar before the latest scanned bar",
    );
  });

  test("a hit on the latest scanned bar says so", () => {
    expect(patternAgeTooltip(ageHit({ bars_ago: 0 }))).toBe(
      "Pattern completed 26 Sep 2026 — on the latest scanned bar",
    );
  });

  test("a still-forming hit says so instead of claiming completion", () => {
    expect(patternAgeTooltip(ageHit({ bars_ago: 0, status: "forming" }))).toBe(
      "Still forming — last bar 26 Sep 2026, the latest scanned bar",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: 3, status: "forming" }))).toBe(
      "Still forming — last bar 26 Sep 2026 — 3 1D days before the latest scanned bar",
    );
    // Armed (formed base) keeps the completed wording.
    expect(
      patternAgeTooltip(ageHit({ bars_ago: 0, status: "forming", display_status: "armed" })),
    ).toBe("Pattern completed 26 Sep 2026 — on the latest scanned bar");
  });

  test("a raw-failed hit says the pattern failed, anchored on its last bar", () => {
    expect(patternAgeTooltip(ageHit({ bars_ago: 2, status: "failed" }))).toBe(
      "Pattern failed — last bar 26 Sep 2026 — 2 1D days before the latest scanned bar",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: 0, status: "failed" }))).toBe(
      "Pattern failed — last bar 26 Sep 2026, the latest scanned bar",
    );
  });

  test("unusable input reports the age as unavailable", () => {
    expect(patternAgeTooltip(ageHit({ end_date: "not-a-date" }))).toBe(
      "Pattern age unavailable",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: Number.NaN }))).toBe("Pattern age unavailable");
  });
});

describe("patternFreshnessBucket", () => {
  test("≤2 fresh, 3–15 recent, >15 stale, unusable unknown", () => {
    expect(patternFreshnessBucket(ageHit({ bars_ago: 0 }))).toBe("fresh");
    expect(patternFreshnessBucket(ageHit({ bars_ago: 2 }))).toBe("fresh");
    expect(patternFreshnessBucket(ageHit({ bars_ago: 3 }))).toBe("recent");
    expect(patternFreshnessBucket(ageHit({ bars_ago: 15 }))).toBe("recent");
    expect(patternFreshnessBucket(ageHit({ bars_ago: 16 }))).toBe("stale");
    expect(patternFreshnessBucket(ageHit({ bars_ago: 129 }))).toBe("stale");
    expect(patternFreshnessBucket(ageHit({ bars_ago: Number.NaN }))).toBe("unknown");
    expect(patternFreshnessBucket(ageHit({ bars_ago: null as unknown as number }))).toBe("unknown");
    expect(patternFreshnessBucket(ageHit({ bars_ago: -1 }))).toBe("unknown");
  });

  test("a raw-failed hit is the muted failed bucket regardless of bars", () => {
    expect(patternFreshnessBucket(ageHit({ bars_ago: 0, status: "failed" }))).toBe("failed");
    expect(patternFreshnessBucket(ageHit({ bars_ago: 2, status: "failed" }))).toBe("failed");
    expect(patternFreshnessBucket(ageHit({ bars_ago: 30, status: "failed" }))).toBe("failed");
    expect(patternFreshnessBucket(ageHit({ bars_ago: Number.NaN, status: "failed" }))).toBe(
      "failed",
    );
    // An armed base (setup state overrides raw failed) keeps its age bucket.
    expect(
      patternFreshnessBucket(ageHit({ bars_ago: 2, status: "failed", display_status: "armed" })),
    ).toBe("fresh");
  });
});

describe("patternFreshnessText (dot sr-only sentence)", () => {
  test("forming now only for a still-forming latest-bar hit", () => {
    expect(patternFreshnessText(ageHit({ bars_ago: 0, status: "forming" }))).toBe("forming now");
    expect(
      patternFreshnessText(ageHit({ bars_ago: 0, status: "forming", display_status: "armed" })),
    ).toBe("just formed");
  });

  test("formed hits spell the unit out; unknown bars are honest", () => {
    expect(patternFreshnessText(ageHit({ bars_ago: 1, timeframe: "15m" }))).toBe("formed 1 bar ago");
    expect(patternFreshnessText(ageHit({ bars_ago: 12, timeframe: "15m" }))).toBe(
      "formed 12 bars ago",
    );
    expect(patternFreshnessText(ageHit({ bars_ago: 6 }))).toBe("formed 6 days ago");
    expect(patternFreshnessText(ageHit({ bars_ago: 2, timeframe: "1W" }))).toBe("formed 2 weeks ago");
    expect(patternFreshnessText(ageHit({ bars_ago: Number.NaN }))).toBe("formation time unknown");
  });

  test("a raw-failed hit reads as failed at any age", () => {
    expect(patternFreshnessText(ageHit({ bars_ago: 2, status: "failed" }))).toBe(
      "failed 2 days ago",
    );
    expect(patternFreshnessText(ageHit({ bars_ago: 0, status: "failed" }))).toBe(
      "failed just now",
    );
    expect(patternFreshnessText(ageHit({ bars_ago: Number.NaN, status: "failed" }))).toBe(
      "failed, formation time unknown",
    );
    // Setup-state override: an armed base reads as formed, not failed.
    expect(
      patternFreshnessText(ageHit({ bars_ago: 2, status: "failed", display_status: "armed" })),
    ).toBe("formed 2 days ago");
  });

  test("a stale still-forming hit does not claim freshness", () => {
    expect(patternFreshnessText(ageHit({ bars_ago: 25, timeframe: "15m", status: "forming" }))).toBe(
      "forming, last bar 25 bars ago",
    );
  });
});
