// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { cleanup } from "@solidjs/testing-library";
import type { Range52Row } from "./range52Metrics";
import { filterTouchRows, latestTouch, latestTouchText } from "./range52Metrics";

function makeRow(overrides: Partial<Range52Row> = {}): Range52Row {
  return {
    symbol: "TEST",
    name: "Test",
    sector: "Tech",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
    marketCapCr: 1000,
    capTier: "mid",
    rsi: 50,
    adx: 20,
    sma20: null,
    sma50: null,
    sma200: null,
    perfW: null,
    perf1m: null,
    high52w: 120,
    low52w: 80,
    pos52w: 50,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
    psRatio: null,
    fcfYield: null,
    revenue: null,
    netIncome: null,
    debtToEquity: null,
    currentRatio: null,
    grossMargin: null,
    operatingMargin: null,
    revYoy: null,
    epsYoy: null,
    volume: 1000,
    avgVolume: 1000,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: -16.66,
    from52wLowPct: 25,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    currency: "INR",
    logoid: null,
    highDaysAgo: null,
    lowDaysAgo: null,
    highTouches: null,
    lowTouches: null,
    highLastTouch: null,
    lowLastTouch: null,
    ...overrides,
  };
}

beforeEach(() => {
  // nothing
});

afterEach(cleanup);

describe("latestTouch", () => {
  test("returns null when both sides lack touch data", () => {
    const row = makeRow({ highDaysAgo: null, lowDaysAgo: null });
    expect(latestTouch(row)).toBeNull();
  });

  test("returns high when only high has data", () => {
    const row = makeRow({ highDaysAgo: 5, highLastTouch: "2026-11-25", lowDaysAgo: null });
    const result = latestTouch(row);
    expect(result).not.toBeNull();
    expect(result!.side).toBe("high");
    expect(result!.days).toBe(5);
    expect(result!.date).toBe("2026-11-25");
  });

  test("returns low when only low has data", () => {
    const row = makeRow({ highDaysAgo: null, lowDaysAgo: 12, lowLastTouch: "2026-11-18" });
    const result = latestTouch(row);
    expect(result).not.toBeNull();
    expect(result!.side).toBe("low");
    expect(result!.days).toBe(12);
    expect(result!.date).toBe("2026-11-18");
  });

  test("picks the smaller days when both sides have data", () => {
    const row = makeRow({
      highDaysAgo: 5,
      highLastTouch: "2026-11-25",
      lowDaysAgo: 12,
      lowLastTouch: "2026-11-18",
    });
    const result = latestTouch(row);
    expect(result).not.toBeNull();
    expect(result!.side).toBe("high");
    expect(result!.days).toBe(5);
    expect(result!.date).toBe("2026-11-25");
  });

  test("picks low when low days is smaller", () => {
    const row = makeRow({
      highDaysAgo: 20,
      highLastTouch: "2026-11-10",
      lowDaysAgo: 3,
      lowLastTouch: "2026-11-27",
    });
    const result = latestTouch(row);
    expect(result).not.toBeNull();
    expect(result!.side).toBe("low");
    expect(result!.days).toBe(3);
    expect(result!.date).toBe("2026-11-27");
  });

  test("tie goes to high (documented behavior)", () => {
    const row = makeRow({
      highDaysAgo: 7,
      highLastTouch: "2026-11-23",
      lowDaysAgo: 7,
      lowLastTouch: "2026-11-23",
    });
    const result = latestTouch(row);
    expect(result).not.toBeNull();
    expect(result!.side).toBe("high");
    expect(result!.days).toBe(7);
    expect(result!.date).toBe("2026-11-23");
  });
});

describe("latestTouchText", () => {
  test("returns 'Latest n/a' when neither side has data", () => {
    const row = makeRow({ highDaysAgo: null, lowDaysAgo: null });
    expect(latestTouchText(row)).toBe("Latest n/a");
  });

  test("returns 'Latest H 5d' when high is latest", () => {
    const row = makeRow({ highDaysAgo: 5, highLastTouch: "2026-11-25", lowDaysAgo: 12 });
    expect(latestTouchText(row)).toBe("Latest H 5d");
  });

  test("returns 'Latest L 3d' when low is latest", () => {
    const row = makeRow({ highDaysAgo: 20, lowDaysAgo: 3, lowLastTouch: "2026-11-27" });
    expect(latestTouchText(row)).toBe("Latest L 3d");
  });

  test("returns 'Latest H 7d' on tie (high wins)", () => {
    const row = makeRow({ highDaysAgo: 7, lowDaysAgo: 7 });
    expect(latestTouchText(row)).toBe("Latest H 7d");
  });
});

describe("filterTouchRows - latest/recent filters", () => {
  const baseRows = [
    // high is latest (5d vs 171d)
    makeRow({ symbol: "A", highDaysAgo: 5, highLastTouch: "2026-11-25", lowDaysAgo: 171, lowLastTouch: "2026-03-23" }),
    // low is latest (12d vs 20d)
    makeRow({ symbol: "B", highDaysAgo: 20, highLastTouch: "2026-10-15", lowDaysAgo: 12, lowLastTouch: "2026-11-18" }),
    // both sides recent (high 3d, low 7d)
    makeRow({ symbol: "C", highDaysAgo: 3, highLastTouch: "2026-11-27", lowDaysAgo: 7, lowLastTouch: "2026-11-23" }),
    // only high has data
    makeRow({ symbol: "D", highDaysAgo: 8, highLastTouch: "2026-11-22", lowDaysAgo: null }),
    // only low has data
    makeRow({ symbol: "E", highDaysAgo: null, lowDaysAgo: 4, lowLastTouch: "2026-11-26" }),
    // neither has data
    makeRow({ symbol: "F", highDaysAgo: null, lowDaysAgo: null }),
    // both old (high 50d, low 60d)
    makeRow({ symbol: "G", highDaysAgo: 50, highLastTouch: "2026-10-10", lowDaysAgo: 60, lowLastTouch: "2026-09-30" }),
  ];

  describe("latestHigh", () => {
    test("keeps rows where high is the latest touch", () => {
      const result = filterTouchRows(baseRows, "latestHigh", "high");
      expect(result.map((r) => r.symbol)).toEqual(["A", "C", "D", "G"]);
    });

    test("excludes rows where low is latest", () => {
      const result = filterTouchRows(baseRows, "latestHigh", "high");
      expect(result.map((r) => r.symbol)).not.toContain("B");
    });

    test("excludes rows with no touch data", () => {
      const result = filterTouchRows(baseRows, "latestHigh", "high");
      expect(result.map((r) => r.symbol)).not.toContain("F");
    });

    test("excludes rows where only low has data", () => {
      const result = filterTouchRows(baseRows, "latestHigh", "high");
      expect(result.map((r) => r.symbol)).not.toContain("E");
    });
  });

  describe("latestLow", () => {
    test("keeps rows where low is the latest touch", () => {
      const result = filterTouchRows(baseRows, "latestLow", "high");
      expect(result.map((r) => r.symbol)).toEqual(["B", "E"]);
    });

    test("excludes rows where high is latest", () => {
      const result = filterTouchRows(baseRows, "latestLow", "high");
      expect(result.map((r) => r.symbol)).not.toContain("A");
    });

    test("excludes rows with no touch data", () => {
      const result = filterTouchRows(baseRows, "latestLow", "high");
      expect(result.map((r) => r.symbol)).not.toContain("F");
    });

    test("excludes rows where only high has data", () => {
      const result = filterTouchRows(baseRows, "latestLow", "high");
      expect(result.map((r) => r.symbol)).not.toContain("D");
    });
  });

  describe("recent10", () => {
    test("keeps rows where latest touch is ≤10 days ago", () => {
      const result = filterTouchRows(baseRows, "recent10", "high");
      expect(result.map((r) => r.symbol)).toEqual(["A", "C", "D", "E"]);
    });

    test("excludes rows where latest touch is >10 days ago", () => {
      const result = filterTouchRows(baseRows, "recent10", "high");
      expect(result.map((r) => r.symbol)).not.toContain("G");
    });

    test("excludes rows with no touch data", () => {
      const result = filterTouchRows(baseRows, "recent10", "high");
      expect(result.map((r) => r.symbol)).not.toContain("F");
    });
  });

  describe("recent30", () => {
    test("keeps rows where latest touch is ≤30 days ago", () => {
      const result = filterTouchRows(baseRows, "recent30", "high");
      expect(result.map((r) => r.symbol)).toEqual(["A", "B", "C", "D", "E"]);
    });

    test("excludes rows where latest touch is >30 days ago", () => {
      const result = filterTouchRows(baseRows, "recent30", "high");
      expect(result.map((r) => r.symbol)).not.toContain("G");
    });

    test("excludes rows with no touch data", () => {
      const result = filterTouchRows(baseRows, "recent30", "high");
      expect(result.map((r) => r.symbol)).not.toContain("F");
    });
  });
});
