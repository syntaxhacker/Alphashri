import { describe, expect, test } from "vitest";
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
  hitLastPrice,
  hitMissingCandles,
  isBaseHit,
  patternAgeLabel,
  patternAgeTooltip,
} from "./patternFormat";
import type { PatternHitDTO } from "@/types/chartPatterns";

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
  test("daily patterns anchor the date and count days", () => {
    expect(patternAgeLabel(ageHit({ bars_ago: 6 }))).toBe("26 Sep · 6d ago");
    expect(patternAgeLabel(ageHit({ bars_ago: 1 }))).toBe("26 Sep · 1d ago");
    expect(patternAgeLabel(ageHit({ bars_ago: 0 }))).toBe("26 Sep · latest");
    // A daily bar stamped 18:30Z belongs to the next IST session date; the
    // anchor must stay a date even though the input carries a time.
    expect(
      patternAgeLabel(ageHit({ end_date: "2026-09-26T18:30:00+00:00" })),
    ).toBe("27 Sep · 6d ago");
  });

  test("weekly patterns count weeks", () => {
    expect(patternAgeLabel(ageHit({ timeframe: "1W", bars_ago: 2 }))).toBe("26 Sep · 2w ago");
    expect(patternAgeLabel(ageHit({ timeframe: "1W", bars_ago: 0 }))).toBe("26 Sep · latest");
  });

  test("intraday patterns with a timestamp anchor the bar time and count bars", () => {
    expect(
      patternAgeLabel(
        ageHit({ timeframe: "5m", bars_ago: 6, end_date: "2026-09-26T09:20:00+05:30" }),
      ),
    ).toBe("09:20 · 6 bars ago");
    expect(
      patternAgeLabel(
        ageHit({ timeframe: "5m", bars_ago: 1, end_date: "2026-09-26T09:20:00+05:30" }),
      ),
    ).toBe("09:20 · 1 bar ago");
    expect(
      patternAgeLabel(
        ageHit({ timeframe: "5m", bars_ago: 0, end_date: "2026-09-26T09:20:00+05:30" }),
      ),
    ).toBe("09:20 · latest");
  });

  test("intraday patterns without a timestamp anchor the compact date", () => {
    expect(patternAgeLabel(ageHit({ timeframe: "5m", bars_ago: 6 }))).toBe("26 Sep · 6 bars ago");
    expect(patternAgeLabel(ageHit({ timeframe: "5m", bars_ago: 1 }))).toBe("26 Sep · 1 bar ago");
  });

  test("an unusable end_date falls back to the relative age only", () => {
    expect(patternAgeLabel(ageHit({ end_date: "not-a-date" }))).toBe("6d ago");
    expect(patternAgeLabel(ageHit({ end_date: "" }))).toBe("6d ago");
    expect(
      patternAgeLabel(ageHit({ timeframe: "5m", bars_ago: 3, end_date: "not-a-date" })),
    ).toBe("3 bars ago");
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
    expect(patternAgeLabel(ageHit({ bars_ago: 365 }))).toBe("26 Sep · 365d ago");
    expect(patternAgeTooltip(ageHit({ bars_ago: 365 }))).toBe(
      "Pattern completed 26 Sep 2026 — 365 1D bars before the latest scanned bar",
    );
  });
});

describe("patternAgeTooltip", () => {
  test("explains the gap back to the latest scanned bar", () => {
    expect(patternAgeTooltip(ageHit({ bars_ago: 6 }))).toBe(
      "Pattern completed 26 Sep 2026 — 6 1D bars before the latest scanned bar",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: 1 }))).toBe(
      "Pattern completed 26 Sep 2026 — 1 1D bar before the latest scanned bar",
    );
  });

  test("a hit on the latest scanned bar says so", () => {
    expect(patternAgeTooltip(ageHit({ bars_ago: 0 }))).toBe(
      "Pattern completed 26 Sep 2026 — on the latest scanned bar",
    );
  });

  test("unusable input reports the age as unavailable", () => {
    expect(patternAgeTooltip(ageHit({ end_date: "not-a-date" }))).toBe(
      "Pattern age unavailable",
    );
    expect(patternAgeTooltip(ageHit({ bars_ago: Number.NaN }))).toBe("Pattern age unavailable");
  });
});
