// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { cleanup } from "@solidjs/testing-library";
import type { Week52BulkResponse } from "@/api/levels";
import type { Range52Row } from "./range52Metrics";
import {
  asOfCivilDate,
  atCloseWindowLabel,
  buildRange52QuadrantOption,
  dateWindowCounts,
  dateWindowForTouch,
  distancePlainText,
  dotOffsetPct,
  mergeRange52Rows,
  positionPct,
  toHighPct,
  toLowPct,
  filterByDateWindow,
  filterByPosBin,
  filterByTouchDate,
  filterAtLevelToday,
  filterByTouchWindow,
  filterDistanceRows,
  filterTouchRows,
  formatPlainDate,
  gapChipText,
  gapChipTitle,
  hasTouchData,
  isAtLevelToday,
  isNewHighToday,
  latestTouch,
  latestTouchText,
  posBinIndex,
  posBinRange,
  posHistogram,
  quadrantLabelsToShow,
  range52RowDisplay,
  range52SortEntries,
  selectRange52Points,
  sortRange52Entries,
  bothTouchesText,
  freshnessLabel,
  bulkAsOfMixed,
  QUADRANT_PLOT_NARROW,
  quadrantLegendEntries,
  quadrantLabelBoxes,
  quadrantLabelPlacements,
  newHighBadgeTitle,
  quadrantPointNumbers,
  range52PointSize,
  range52SortLabel,
  selectedTouchStatement,
  sideLastTouchDate,
  sortByTouchThenDistance,
  sortRange52EntriesByMode,
  touchDateBuckets,
  touchLine,
  type Range52TouchWindow,
} from "./range52Metrics";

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
    // Shipped distances stay null here so the legacy recompute fallback is
    // the path under test; shipped-preference tests set them explicitly.
    to52wHighPct: null,
    from52wLowPct: null,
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
  test("returns 'No dated touch' when neither side has data", () => {
    const row = makeRow({ highDaysAgo: null, lowDaysAgo: null });
    expect(latestTouchText(row)).toBe("No dated touch");
  });

  test("returns 'Latest H 5 days' when high is latest", () => {
    const row = makeRow({ highDaysAgo: 5, highLastTouch: "2026-11-25", lowDaysAgo: 12 });
    expect(latestTouchText(row)).toBe("Latest H 5 days");
  });

  test("returns 'Latest L 3 days' when low is latest", () => {
    const row = makeRow({ highDaysAgo: 20, lowDaysAgo: 3, lowLastTouch: "2026-11-27" });
    expect(latestTouchText(row)).toBe("Latest L 3 days");
  });

  test("returns 'Latest H 7 days' on tie (high wins)", () => {
    const row = makeRow({ highDaysAgo: 7, lowDaysAgo: 7 });
    expect(latestTouchText(row)).toBe("Latest H 7 days");
  });
});

describe("distancePlainText", () => {
  test("below high in words (default makeRow: close 100, high 120)", () => {
    expect(distancePlainText(makeRow(), "high")).toBe("16.7% below high");
  });

  test("above high when close exceeds the high", () => {
    expect(distancePlainText(makeRow({ close: 124, high52w: 120 }), "high")).toBe("3.3% above high");
  });

  test("above low on the low side (close 100, low 80)", () => {
    expect(distancePlainText(makeRow(), "low")).toBe("25.0% above low");
  });

  test("below low when close is under the low", () => {
    expect(distancePlainText(makeRow({ close: 76, low52w: 80 }), "low")).toBe("5.0% below low");
  });

  test("at the level reads 'at high'/'at low', never -0.0%", () => {
    expect(distancePlainText(makeRow({ close: 120, high52w: 120 }), "high")).toBe("at high");
    expect(distancePlainText(makeRow({ close: 119.99, high52w: 120 }), "high")).toBe("at high");
    expect(distancePlainText(makeRow({ close: 80, low52w: 80 }), "low")).toBe("at low");
  });

  test("missing range reads n/a", () => {
    expect(distancePlainText(makeRow({ close: null, high52w: null, low52w: null }), "high")).toBe("n/a");
    expect(distancePlainText(makeRow({ high52w: 80, low52w: 120 }), "low")).toBe("n/a");
  });
});

describe("shipped 52W distances (backend wins; legacy recompute only when shipped fields are absent)", () => {
  test("snapshot shipped distances beat the ((close−level)/level) recompute", () => {
    // Geometry alone reads −16.7% to the high / +25.0% above the low.
    const shipped = makeRow({ to52wHighPct: -2.5, from52wLowPct: 7.5 });
    expect(toHighPct(shipped)).toBe(-2.5);
    expect(toLowPct(shipped)).toBe(7.5);
    expect(distancePlainText(shipped, "high")).toBe("2.5% below high");
    expect(distancePlainText(shipped, "low")).toBe("7.5% above low");
  });

  test("a shipped distance resolves even when the levels themselves are missing", () => {
    const shipped = makeRow({
      close: null,
      high52w: null,
      low52w: null,
      to52wHighPct: -3,
      from52wLowPct: 44,
    });
    expect(toHighPct(shipped)).toBe(-3);
    expect(toLowPct(shipped)).toBe(44);
  });

  test("legacy fallback: no shipped field recomputes from the merged range, and a missing range stays null", () => {
    expect(toHighPct(makeRow())).toBeCloseTo(-16.6667, 3);
    expect(toLowPct(makeRow())).toBe(25);
    const bare = makeRow({ close: null, high52w: null, low52w: null });
    expect(toHighPct(bare)).toBeNull();
    expect(distancePlainText(bare, "high")).toBe("n/a");
  });

  test("bulk raw distances win over snapshot shipped fields on an unmerged row", () => {
    const row = makeRow({
      distanceToHighPct: 4.5,
      distanceFromLowPct: 12,
      posPct: 88,
      to52wHighPct: -99,
      from52wLowPct: 99,
      pos52w: 1,
    });
    expect(toHighPct(row)).toBe(-4.5);
    expect(toLowPct(row)).toBe(12);
    expect(positionPct(row)).toBe(88);
  });

  test("mergeRange52Rows: bulk distances/pos win and normalise into the signed snapshot fields", () => {
    const base = makeRow({ symbol: "TEST", to52wHighPct: -16.66, from52wLowPct: 25, pos52w: 50 });
    const bulk = {
      as_of: "2026-12-02",
      source_hash: "h",
      rows: {
        TEST: {
          high: 121,
          low: 79,
          close: 101,
          days_ago: 5,
          low_days_ago: 40,
          high_touches: 2,
          low_touches: 1,
          high_last_touch: "2026-11-25",
          low_last_touch: "2026-10-20",
          distance_to_high_pct: 4.5,
          distance_from_low_pct: 12,
          pos_pct: 88,
        },
      },
    } as unknown as Week52BulkResponse;
    const [merged] = mergeRange52Rows([base], bulk);
    expect(merged).toMatchObject({
      high52w: 121,
      low52w: 79,
      close: 101,
      to52wHighPct: -4.5,
      from52wLowPct: 12,
      pos52w: 88,
      distanceToHighPct: 4.5,
      distanceFromLowPct: 12,
      posPct: 88,
    });
    expect(distancePlainText(merged!, "high")).toBe("4.5% below high");
    expect(positionPct(merged!)).toBe(88);
  });

  test("mergeRange52Rows without bulk distances keeps the snapshot's shipped fields", () => {
    const base = makeRow({ symbol: "TEST", to52wHighPct: -2.5, from52wLowPct: 7.5, pos52w: 61 });
    const bulk = {
      as_of: null,
      source_hash: null,
      rows: { TEST: { high: 121, low: 79, close: 101 } },
    } as unknown as Week52BulkResponse;
    const [merged] = mergeRange52Rows([base], bulk);
    expect(merged).toMatchObject({
      to52wHighPct: -2.5,
      from52wLowPct: 7.5,
      pos52w: 61,
      distanceToHighPct: null,
      distanceFromLowPct: null,
      posPct: null,
    });
    expect(toHighPct(merged!)).toBe(-2.5);
  });

  test("dotOffsetPct stays the raw unclamped rail geometry (shipped pos cannot represent overshoot)", () => {
    const row = makeRow({ close: 124, high52w: 120, low52w: 80, pos52w: 100, to52wHighPct: 3.33 });
    expect(dotOffsetPct(row)).toBeCloseTo(110, 6);
    expect(positionPct(row)).toBe(100);
  });

  test("posHistogram bins/median follow shipped positions, not recomputed geometry", () => {
    // All three rows share close/high/low (dot = 50) but ship distinct pos52w.
    const hist = posHistogram([
      makeRow({ symbol: "A", pos52w: 10 }),
      makeRow({ symbol: "B", pos52w: 50 }),
      makeRow({ symbol: "C", pos52w: 90 }),
    ]);
    expect(hist.bins).toEqual([0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(hist.median).toBe(50);
    expect(hist.total).toBe(3);
  });
});

describe("selectedTouchStatement", () => {
  test("date === as-of reads 'last touched' with the plain date (close can be away from the level)", () => {
    const row = makeRow({ highLastTouch: "2026-12-05" });
    expect(selectedTouchStatement(row, "high", "2026-12-05")).toBe("High last touched · 5 Dec");
  });

  test("DRREDDY regression: days_ago=0 with an old exact touch date stays a plain date, never 'at close'", () => {
    const row = makeRow({ highDaysAgo: 0, highLastTouch: "2026-06-29" });
    expect(selectedTouchStatement(row, "high", "2026-12-05")).toBe("High last touched 29 Jun");
  });

  test("TECHM regression: days_ago=0, exact touch 1 Dec, as-of 5 Dec", () => {
    const row = makeRow({ highDaysAgo: 0, highLastTouch: "2026-12-01", lowDaysAgo: 183, lowLastTouch: "2026-03-09" });
    expect(selectedTouchStatement(row, "high", "2026-12-05")).toBe("High last touched 1 Dec");
    expect(selectedTouchStatement(row, "low", "2026-12-05")).toBe("Low last touched 9 Mar");
  });

  test("missing/invalid dates fall back honestly per side", () => {
    const row = makeRow({ highLastTouch: null, lowLastTouch: "not-a-date" });
    expect(selectedTouchStatement(row, "high", "2026-12-05")).toBe("No dated high touch");
    expect(selectedTouchStatement(row, "low", "2026-12-05")).toBe("No dated low touch");
  });

  test("date without days_ago still states the date; no relative count is invented", () => {
    const row = makeRow({ highDaysAgo: null, highLastTouch: "2026-11-25" });
    expect(selectedTouchStatement(row, "high", null)).toBe("High last touched 25 Nov");
  });

  test("formatPlainDate / asOfCivilDate formatting", () => {
    expect(formatPlainDate("2026-12-01")).toBe("1 Dec");
    expect(formatPlainDate("2026-03-09")).toBe("9 Mar");
    expect(formatPlainDate("2026-02-30")).toBeNull();
    expect(formatPlainDate(null)).toBeNull();
    expect(asOfCivilDate("2026-12-05")).toBe("2026-12-05");
    expect(asOfCivilDate("2026-12-05T18:35:00+05:30")).toBe("2026-12-05");
    expect(asOfCivilDate(null)).toBeNull();
  });
});

describe("freshnessLabel (one canonical as-of format)", () => {
  test("uses the IST civil date in the same plain format as the as-of note", () => {
    expect(freshnessLabel("2026-12-02")).toBe("Levels · 2 Dec");
    // 18:35Z is 00:05 IST the next civil day: the old slice(0,10) read 5 Dec
    // while asOfCivilDate read 6 Dec — the two stamps in one frame disagreed.
    expect(freshnessLabel("2026-12-05T18:35:00Z")).toBe("Levels · 6 Dec");
    expect(freshnessLabel("2026-12-05 18:35:00")).toBe("Levels · 5 Dec");
    expect(freshnessLabel(null)).toBe("Levels · n/a");
    expect(freshnessLabel("not-a-date")).toBe("Levels · n/a");
  });

  test("mixed bulk sessions name the conservative date and the newest date", () => {
    // Global as_of is the OLDEST row session (2 Dec); rows run to 4 Dec.
    expect(bulkAsOfMixed({ as_of_min: "2026-12-02", as_of_max: "2026-12-04", as_of_mixed: true })).toBe(true);
    expect(
      freshnessLabel("2026-12-02", { as_of_min: "2026-12-02", as_of_max: "2026-12-04", as_of_mixed: true }),
    ).toBe("Levels · 2 Dec · mixed to 4 Dec");
    // Min/max disagreement alone is mixed even when the flag is absent (legacy payloads).
    expect(bulkAsOfMixed({ as_of_min: "2026-12-02", as_of_max: "2026-12-04" })).toBe(true);
    expect(bulkAsOfMixed({ as_of_mixed: true })).toBe(true);
    expect(freshnessLabel("2026-12-02", { as_of_mixed: true })).toBe("Levels · 2 Dec · mixed dates");
  });

  test("uniform or legacy bulk payloads keep the plain freshness label unchanged", () => {
    expect(bulkAsOfMixed({ as_of_min: "2026-12-02", as_of_max: "2026-12-02", as_of_mixed: false })).toBe(false);
    expect(bulkAsOfMixed({})).toBe(false);
    expect(bulkAsOfMixed(null)).toBe(false);
    expect(bulkAsOfMixed(undefined)).toBe(false);
    expect(
      freshnessLabel("2026-12-02", { as_of_min: "2026-12-02", as_of_max: "2026-12-02", as_of_mixed: false }),
    ).toBe("Levels · 2 Dec");
  });
});

describe("bothTouchesText (both-ends segment decodes both sides)", () => {
  test("states both last-touch dates compactly", () => {
    const row = makeRow({ highLastTouch: "2026-10-15", lowLastTouch: "2026-11-18" });
    expect(bothTouchesText(row)).toBe("H 15 Oct · L 18 Nov");
  });

  test("missing sides read n/a instead of inventing a date", () => {
    expect(bothTouchesText(makeRow({ highLastTouch: null, lowLastTouch: "2026-11-18" }))).toBe("H n/a · L 18 Nov");
    expect(bothTouchesText(makeRow({ highLastTouch: null, lowLastTouch: null }))).toBe("H n/a · L n/a");
  });

  test("row display carries both touches alongside the selected-side statement", () => {
    const row = makeRow({ highLastTouch: "2026-10-15", lowLastTouch: "2026-11-18" });
    const display = range52RowDisplay(row, "low", "2026-12-02");
    expect(display.bothTouchesText).toBe("H 15 Oct · L 18 Nov");
    expect(display.recencyText).toBe("Low last touched 18 Nov");
  });
});

describe("date normalization (host-timezone independent)", () => {
  test("naive backend datetimes are IST wall time, not host-local", () => {
    // A naive stamp is IST by backend contract (config.IST). Parsing it with
    // Date.parse would read it as the host zone: on a UTC host 18:35 rolls to
    // the next IST civil date. These three all stay on 5 Dec.
    expect(asOfCivilDate("2026-12-05 18:35:00")).toBe("2026-12-05");
    expect(asOfCivilDate("2026-12-05T23:45:00")).toBe("2026-12-05");
    expect(asOfCivilDate("2026-12-05T18:35:00")).toBe("2026-12-05");
  });

  test("offset-bearing instants still convert to the IST civil date", () => {
    expect(asOfCivilDate("2026-12-05T18:35:00Z")).toBe("2026-12-06");
    expect(asOfCivilDate("2026-12-05T18:35:00+05:30")).toBe("2026-12-05");
  });
});

describe("date windows (calendar partition vs as-of)", () => {
  const satAsOf = "2026-12-05"; // Saturday bulk as-of; last session Fri 4 Dec

  test("weekend as-of: Fri touch lands in the freshest (atClose) bucket", () => {
    expect(dateWindowForTouch("2026-12-05", satAsOf)).toBe("atClose");
    expect(dateWindowForTouch("2026-12-04", satAsOf)).toBe("atClose");
    expect(dateWindowForTouch("2026-12-03", satAsOf)).toBe("recent7");
  });

  test("bucket boundaries are calendar days vs as-of", () => {
    expect(dateWindowForTouch("2026-11-28", satAsOf)).toBe("recent7"); // 7
    expect(dateWindowForTouch("2026-11-27", satAsOf)).toBe("recent30"); // 8
    expect(dateWindowForTouch("2026-11-06", satAsOf)).toBe("recent30"); // 29
    expect(dateWindowForTouch("2026-11-05", satAsOf)).toBe("older30"); // 30
    expect(dateWindowForTouch("2026-06-29", satAsOf)).toBe("older30"); // DRREDDY exact touch
  });

  test("missing touch is undated; dated touch without as-of counts as older30 (counting only)", () => {
    expect(dateWindowForTouch(null, satAsOf)).toBe("undated");
    expect(dateWindowForTouch("not-a-date", satAsOf)).toBe("undated");
    expect(dateWindowForTouch("2026-12-04", null)).toBe("older30");
  });

  test("counts partition All exactly (DRREDDY-style row included)", () => {
    const rows = [
      makeRow({ symbol: "FRI", highLastTouch: "2026-12-04" }),
      makeRow({ symbol: "SAT", highLastTouch: "2026-12-05" }),
      makeRow({ symbol: "WEEK", highLastTouch: "2026-11-30" }),
      makeRow({ symbol: "MONTH", highLastTouch: "2026-11-20" }),
      makeRow({ symbol: "DRREDDY", highDaysAgo: 0, highLastTouch: "2026-06-29" }),
      makeRow({ symbol: "NONE", highLastTouch: null }),
    ];
    const counts = dateWindowCounts(rows, "high", satAsOf);
    expect(counts).toEqual({ atClose: 2, recent7: 1, recent30: 1, older30: 1, undated: 1, all: 6 });
    expect(counts.atClose + counts.recent7 + counts.recent30 + counts.older30 + counts.undated).toBe(counts.all);
    expect(dateWindowCounts(rows, "high", satAsOf).atClose).toBe(
      filterByDateWindow(rows, "high", "atClose", satAsOf).length,
    );
  });

  test("filterByDateWindow selects exactly its bucket; all keeps dated and undated", () => {
    const rows = [
      makeRow({ symbol: "FRI", highLastTouch: "2026-12-04" }),
      makeRow({ symbol: "JUN", highDaysAgo: 0, highLastTouch: "2026-06-29" }),
      makeRow({ symbol: "NONE", highLastTouch: null }),
    ];
    expect(filterByDateWindow(rows, "high", "atClose", satAsOf).map((r) => r.symbol)).toEqual(["FRI"]);
    expect(filterByDateWindow(rows, "high", "older30", satAsOf).map((r) => r.symbol)).toEqual(["JUN"]);
    expect(filterByDateWindow(rows, "high", "undated", satAsOf).map((r) => r.symbol)).toEqual(["NONE"]);
    expect(filterByDateWindow(rows, "high", "all", satAsOf)).toHaveLength(3);
  });

  test("atClose label names its actual calendar range; no 'Today' wording", () => {
    expect(atCloseWindowLabel("2026-12-05")).toBe("At close · 4–5 Dec");
    expect(atCloseWindowLabel("2026-12-01")).toBe("At close · 30 Nov–1 Dec");
    expect(atCloseWindowLabel(null)).toBe("At close");
    expect(atCloseWindowLabel("2026-12-05")).not.toContain("Today");
  });

  test("hasTouchData follows the exact date, not days_ago", () => {
    expect(hasTouchData(makeRow({ highDaysAgo: 0, highLastTouch: null }), "high")).toBe(false);
    expect(hasTouchData(makeRow({ highDaysAgo: null, highLastTouch: "2026-06-29" }), "high")).toBe(true);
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

describe("calendar-day contract (one unit: days, never bars)", () => {
  const asOf = "2026-12-07";
  const highTouch = "2026-11-27";
  const lowTouch = "2026-11-25";
  const highDays = 10; // 27 Nov → 7 Dec
  const lowDays = 12; // 25 Nov → 7 Dec

  test("a known touch date N days before as_of yields N in every days metric", () => {
    const row = makeRow({
      highDaysAgo: highDays,
      highLastTouch: highTouch,
      lowDaysAgo: lowDays,
      lowLastTouch: lowTouch,
    });

    expect(latestTouch(row)).toEqual({ side: "high", days: highDays, date: highTouch });
    expect(latestTouchText(row)).toBe("Latest H 10 days");
    expect(selectedTouchStatement(row, "high", asOf)).toBe("High last touched 27 Nov");
    expect(touchLine(row)).toBe("H 10 days · 2026-11-27 / L 12 days · 2026-11-25");
    expect(selectRange52Points([row], "high").points[0]?.value[1]).toBe(highDays);
  });

  test("quadrant y-axis is data-driven: a <=90d dataset does not waste a 0-365 axis", () => {
    const rowsFor = (days: number) => [makeRow({ highDaysAgo: days, highLastTouch: "2026-11-25" })];
    expect(buildRange52QuadrantOption(rowsFor(20), "high").yAxis.max).toBe(30);
    expect(buildRange52QuadrantOption(rowsFor(45), "high").yAxis.max).toBe(60);
    expect(buildRange52QuadrantOption(rowsFor(90), "high").yAxis.max).toBe(90);
    expect(buildRange52QuadrantOption(rowsFor(95), "high").yAxis.max).toBe(120);
    expect(buildRange52QuadrantOption(rowsFor(300), "high").yAxis.max).toBe(365);
    // The shared stats carry the same max the View captions use.
    expect(selectRange52Points(rowsFor(45), "high").yMax).toBe(60);
    expect(selectRange52Points([], "high").yMax).toBe(30);
  });

  test("bubble radius peak is capped so one mega-cap cannot pin every other bubble", () => {
    const rows = Array.from({ length: 44 }, (_, index) =>
      makeRow({ symbol: `S${index}`, marketCapCr: index + 1, highDaysAgo: 5 }),
    );
    const normal = selectRange52Points(rows, "high");
    // No domination: the peak is the plain maximum cap.
    expect(normal.sizeCapped).toBe(false);
    expect(normal.sizePeak).toBe(44);
    expect(normal.points.find((point) => point.sym === "S0")!.symbolSize).toBe(
      range52PointSize(1, 44),
    );

    const dominated = selectRange52Points(
      [...rows, makeRow({ symbol: "BIG", marketCapCr: 1_000_000, highDaysAgo: 5 })],
      "high",
    );
    expect(dominated.sizeCapped).toBe(true);
    expect(dominated.sizePeak).toBe(40);
    // The true cap survives on the point; only the drawn radius is clamped.
    expect(dominated.points.find((point) => point.sym === "BIG")!.cap).toBe(1_000_000);
    expect(dominated.points.find((point) => point.sym === "S0")!.symbolSize).toBe(
      range52PointSize(1, 40),
    );
    expect(range52PointSize(1, 40)).toBeGreaterThan(range52PointSize(1, 1_000_000));
  });

  test("wide label placer de-collides a <=90d cluster by planning on the data-driven y-max", () => {
    // Twelve points at one distance, ages 0..88d. On a fixed 0-365 axis they
    // compress into the bottom quarter and their chips collide; planning on
    // the data-driven y-max (90) spreads them over the plot, so every point
    // keeps its symbol chip instead of falling back to overlapping numbers.
    const points = Array.from({ length: 12 }, (_, index) => ({
      sym: `LONGNAME${String(index).padStart(2, "0")}`,
      cap: 1200 - index * 100,
      value: [5, index * 8] as [number, number],
    }));
    const placements = quadrantLabelPlacements(points, false);
    for (const point of points) {
      expect(placements.get(point.sym)?.kind, point.sym).toBe("symbol");
    }
  });

  test("narrow left-edge cluster fans out: every point keeps a displaced number chip and no two chips overlap", () => {
    // Twelve points within a few px at the left edge (distance ~0, age ~0d):
    // adjacent slots run out immediately, so chips fan into displaced grid
    // slots (leader offsets) instead of dropping to the key untraceable.
    const points = Array.from({ length: 12 }, (_, index) => ({
      sym: `C${String(index).padStart(2, "0")}`,
      cap: 1200 - index * 100,
      value: [index * 0.05, index * 0.4] as [number, number],
    }));
    const placements = quadrantLabelPlacements(points, true);
    expect(placements.size).toBe(points.length);
    for (const [sym, placement] of placements) {
      expect(placement.kind, sym).toBe("number");
    }
    expect([...placements.values()].filter((p) => p.offset).length).toBeGreaterThan(0);
    const boxes = [...quadrantLabelBoxes(points, true).values()];
    expect(boxes.length).toBe(12);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        expect(a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0, `chip ${i} vs ${j}`).toBe(false);
      }
    }
    // Every plotted point remains in the point key regardless of labelling.
    expect(quadrantLegendEntries(points).total).toBe(12);
  });

  test("390px 4-5% cluster fixture: every point keeps its number chip, no two chips overlap, displaced chips carry leader offsets", () => {
    // Mirrors range52-quadrant-high-390x844: a dozen cap-ranked points packed
    // at 1-8% distance / 8-48d (numbers 5/6/3/2 inside the 4-5% huddle,
    // 9/10/11 in the same blob) plus one isolated point at ~17%/82d.
    const cluster = [
      { sym: "P01", cap: 1200, dist: 1.2, days: 8, size: 26 },
      { sym: "P02", cap: 1100, dist: 5.2, days: 14, size: 25 },
      { sym: "P03", cap: 1000, dist: 4.6, days: 20, size: 24 },
      { sym: "P04", cap: 900, dist: 8.4, days: 12, size: 23 },
      { sym: "P05", cap: 800, dist: 4.2, days: 26, size: 22 },
      { sym: "P06", cap: 700, dist: 5.0, days: 30, size: 21 },
      { sym: "P07", cap: 600, dist: 1.8, days: 42, size: 20 },
      { sym: "P08", cap: 500, dist: 3.6, days: 48, size: 19 },
      { sym: "P09", cap: 400, dist: 3.0, days: 18, size: 18 },
      { sym: "P10", cap: 300, dist: 2.4, days: 24, size: 17 },
      { sym: "P11", cap: 200, dist: 4.8, days: 8, size: 16 },
      { sym: "P12", cap: 100, dist: 16.8, days: 82, size: 15 },
    ];
    const points = cluster.map((p) => ({
      sym: p.sym,
      cap: p.cap,
      value: [p.dist, p.days] as [number, number],
      symbolSize: p.size,
    }));
    const placements = quadrantLabelPlacements(points, true);
    // No dropped numbers in the cluster: every point (incl. 9/10/11) keeps
    // its point-key number on the plot, traceable via its leader offset.
    expect([...placements.keys()].sort()).toEqual(cluster.map((p) => p.sym).sort());
    for (const placement of placements.values()) expect(placement.kind).toBe("number");
    expect([...quadrantLabelPlacements(points, true)]).toEqual([...placements]);
    expect([...placements.values()].filter((p) => p.offset).length).toBeGreaterThan(0);
    // Zero chip-chip overlaps in planning px.
    const boxes = [...quadrantLabelBoxes(points, true).values()];
    expect(boxes.length).toBe(12);
    const overlaps = (a: (typeof boxes)[number], b: (typeof boxes)[number]) =>
      a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlaps(boxes[i]!, boxes[j]!), `chip ${i} vs ${j}`).toBe(false);
      }
    }
    // Builder: every point is labelled; displaced chips render offset from
    // their point with one two-point leader line each in markLine.
    const rows = cluster.map((p) =>
      makeRow({ symbol: p.sym, marketCapCr: p.cap, close: 120 * (1 - p.dist / 100), highDaysAgo: p.days }),
    );
    const option = buildRange52QuadrantOption(rows, "high", true);
    const data = option.series[0]!.data as Array<{
      sym: string;
      label?: { show: boolean; formatter: string; offset?: [number, number] };
    }>;
    for (const p of cluster) {
      expect(data.find((d) => d.sym === p.sym)?.label?.show, p.sym).toBe(true);
    }
    const displaced = data.filter((d) => d.label?.offset);
    expect(displaced.length).toBeGreaterThan(0);
    const markData = option.series[0]!.markLine.data as Array<unknown>;
    expect(markData.length).toBe(2 + displaced.length);
    expect(markData.slice(2).every((entry) => Array.isArray(entry))).toBe(true);
  });

  test("narrow displaced chip centres stay inside the plot so their leader lines render in-axis", () => {
    // Corner cluster (bottom-left): displaced chips fan toward the margins.
    // A chip centre outside the axes (data x<0/>20 or y<0/>yMax) makes
    // ECharts drop its markLine leader entirely — chips 9/11 in the 390
    // quadrant evidence frame rendered with no traceable line.
    const points = Array.from({ length: 8 }, (_, i) => ({
      sym: `K${i}`,
      cap: 900 - i * 100,
      value: [0.3 + i * 0.15, 1 + i] as [number, number],
      symbolSize: 20,
    }));
    const placements = quadrantLabelPlacements(points, true);
    expect(placements.size).toBe(points.length);
    const boxes = quadrantLabelBoxes(points, true);
    let displaced = 0;
    for (const [sym, placement] of placements) {
      if (!placement.offset) continue;
      displaced++;
      const box = boxes.get(sym)!;
      const cx = (box.x0 + box.x1) / 2;
      const cy = (box.y0 + box.y1) / 2;
      expect(cx, sym).toBeGreaterThanOrEqual(0);
      expect(cx, sym).toBeLessThanOrEqual(QUADRANT_PLOT_NARROW.width);
      expect(cy, sym).toBeGreaterThanOrEqual(0);
      expect(cy, sym).toBeLessThanOrEqual(QUADRANT_PLOT_NARROW.height);
    }
    expect(displaced).toBeGreaterThan(0);
  });

  test("graded 390 fixture (range52-evidence quadrant-high): all 12 chips placed, chip 3 discernible, no leader crosses another chip", () => {
    // Exact freeze fixture (tests/e2e/range52-evidence.spec.ts SNAPSHOT_ROWS +
    // FULL_BULK high side): symbol, cap, close, high52w, days since high touch.
    const graded: Array<[string, number, number, number, number, number]> = [
      ["RELIANCE", 5000, 240, 246, 200, 0],
      ["TCS", 1000, 100, 102.5, 80, 0],
      ["INFY", 800, 50, 51.6, 40, 1],
      ["HDFCBANK", 2000, 1000, 1010, 995, 7],
      ["SBIN", 900, 200, 210, 180, 14],
      ["ONGC", 1200, 260, 270, 220, 45],
      ["COALINDIA", 3000, 400, 420, 350, 33],
      ["TATAPOWER", 600, 150, 180, 120, 90],
      ["ITC", 4500, 420, 440, 350, 3],
      ["TITAN", 3000, 3300, 3600, 2700, 12],
      ["SUNPHARMA", 2500, 1650, 1720, 1300, 6],
      ["POWERGRID", 2200, 290, 305, 240, 21],
    ];
    const rows = graded.map(([symbol, cap, close, high52w, low52w, days]) =>
      makeRow({ symbol, marketCapCr: cap, close, high52w, low52w, highDaysAgo: days }),
    );
    const { points } = selectRange52Points(rows, "high");
    const placements = quadrantLabelPlacements(points, true);
    expect(placements.size, `points=${points.map((p) => p.sym).join(",")} placed=${[...placements.keys()].join(",")}`).toBe(12);
    // Chip 3 = COALINDIA (cap tie at 3000 broken by symbol asc): placed, in-plot.
    expect(placements.get("COALINDIA")?.text).toBe("3");
    const boxes = quadrantLabelBoxes(points, true);
    expect(boxes.size).toBe(12);
    const coal = boxes.get("COALINDIA")!;
    expect((coal.x0 + coal.x1) / 2).toBeGreaterThanOrEqual(0);
    expect((coal.x0 + coal.x1) / 2).toBeLessThanOrEqual(QUADRANT_PLOT_NARROW.width);
    expect((coal.y0 + coal.y1) / 2).toBeGreaterThanOrEqual(0);
    expect((coal.y0 + coal.y1) / 2).toBeLessThanOrEqual(QUADRANT_PLOT_NARROW.height);
    // Every glyph box clear of the axis lines/tick labels (≥2px inset at
    // bottom/left/right; ≤6px spill tolerated at the empty top margin,
    // where freeze chips 6/10/12 stayed readable): a glyph spilling past
    // the bottom bound lands on the axis line and stops being readable at
    // full frame (chip 9 = TCS in the freeze frame, glyph y1 was 64 > 56).
    for (const [sym, b] of boxes) {
      const glyph = { x0: b.x0 + 4, y0: b.y0 + 3, x1: b.x1 - 4, y1: b.y1 - 3 };
      expect(glyph.x0, sym).toBeGreaterThanOrEqual(2);
      expect(glyph.x1, sym).toBeLessThanOrEqual(QUADRANT_PLOT_NARROW.width - 2);
      expect(glyph.y0, sym).toBeGreaterThanOrEqual(-6);
      expect(glyph.y1, sym).toBeLessThanOrEqual(QUADRANT_PLOT_NARROW.height - 2);
    }
    const tcs = boxes.get("TCS")!;
    const tcsGlyph = { x0: tcs.x0 + 4, y0: tcs.y0 + 3, x1: tcs.x1 - 4, y1: tcs.y1 - 3 };
    expect(tcsGlyph.y0, "TCS glyph top inset ≥2").toBeGreaterThanOrEqual(2);
    // Zero chip-chip overlaps.
    const boxList = [...boxes.entries()];
    for (let i = 0; i < boxList.length; i++) {
      for (let j = i + 1; j < boxList.length; j++) {
        const a = boxList[i]![1];
        const b = boxList[j]![1];
        expect(a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0, `${boxList[i]![0]} vs ${boxList[j]![0]}`).toBe(false);
      }
    }
    // No displaced leader crosses another chip's box (leaders render over
    // labels in ECharts, so a crossing strikes through that chip's number —
    // exactly how chip 3 vanished in the freeze frame).
    const crosses = (x1: number, y1: number, x2: number, y2: number, b: { x0: number; y0: number; x1: number; y1: number }) => {
      if (Math.max(x1, x2) < b.x0 || Math.min(x1, x2) > b.x1 || Math.max(y1, y2) < b.y0 || Math.min(y1, y2) > b.y1) return false;
      const dx = x2 - x1;
      const dy = y2 - y1;
      let t0 = 0;
      let t1 = 1;
      const clip = (p: number, q: number) => {
        if (p === 0) return q >= 0;
        const r = q / p;
        if (p < 0) {
          if (r > t1) return false;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return false;
          if (r < t1) t1 = r;
        }
        return true;
      };
      return clip(-dx, x1 - b.x0) && clip(dx, b.x1 - x1) && clip(-dy, y1 - b.y0) && clip(dy, b.y1 - y1);
    };
    for (const point of points) {
      const placement = placements.get(point.sym);
      if (!placement?.offset) continue;
      const chip = boxes.get(point.sym)!;
      const seg = {
        x1: (point.value[0] / 20) * QUADRANT_PLOT_NARROW.width,
        y1: QUADRANT_PLOT_NARROW.height - (point.value[1] / 90) * QUADRANT_PLOT_NARROW.height,
        x2: (chip.x0 + chip.x1) / 2,
        y2: (chip.y0 + chip.y1) / 2,
      };
      for (const [sym, other] of boxList) {
        if (sym === point.sym) continue;
        // Glyph box (number inset from the chip rect): a leader clipping a
        // chip's corner is harmless; crossing the glyph strikes the digit.
        const glyph = { x0: other.x0 + 4, y0: other.y0 + 3, x1: other.x1 - 4, y1: other.y1 - 3 };
        expect(crosses(seg.x1, seg.y1, seg.x2, seg.y2, glyph), `leader ${point.sym} crosses chip ${sym}`).toBe(false);
      }
    }
  });

  test("quadrant axes and reference lines are labelled in days", () => {
    const option = buildRange52QuadrantOption(
      [makeRow({ highDaysAgo: highDays, highLastTouch: highTouch })],
      "high",
    );

    expect(option.yAxis.name).toBe("Days since touch");
    expect(option.series[0]!.markLine.data[1]!.label.formatter).toBe("10 days");
  });

  test("direct labels: symbols wide (number fallback), numbers narrow with cluster fan-out", () => {
    const rows = [
      makeRow({ symbol: "AAA", marketCapCr: 100, highDaysAgo: 10 }),
      makeRow({ symbol: "BBB", marketCapCr: 500, highDaysAgo: 10 }),
      makeRow({ symbol: "CCC", marketCapCr: 300, highDaysAgo: 10 }),
      makeRow({ symbol: "DDD", marketCapCr: 200, highDaysAgo: 10 }),
      makeRow({ symbol: "EEE", marketCapCr: 50, highDaysAgo: 10 }),
    ];
    const bySym = (option: ReturnType<typeof buildRange52QuadrantOption>) =>
      new Map((option.series[0]!.data as Array<{ sym: string; label?: { show: boolean; formatter: string } }>).map((p) => [p.sym, p]));

    const wide = bySym(buildRange52QuadrantOption(rows, "high"));
    // All five rows share one coordinate on the x-axis, so the four sides
    // fill by cap order: four symbol labels, and the smallest cap falls back
    // to its point-key number instead of vanishing.
    for (const sym of ["BBB", "CCC", "DDD", "AAA"]) {
      expect(wide.get(sym)?.label?.show, sym).toBe(true);
      expect(wide.get(sym)?.label?.formatter, sym).toBe(sym);
    }
    expect(wide.get("EEE")?.label?.show).toBe(true);
    expect(wide.get("EEE")?.label?.formatter).toBe("5");

    // Narrow: long symbols struck neighbouring dots in evidence, so points
    // carry point-key numbers instead (cap rank). All five share one
    // coordinate, so after the first adjacent chip the rest fan out to
    // displaced slots (label offset + leader) instead of dropping — every
    // point keeps its number traceable to its dot. Wide keeps the
    // least-bad number above.
    const narrow = bySym(buildRange52QuadrantOption(rows, "high", true));
    const expectedNumbers: Record<string, string> = { BBB: "1", CCC: "2", DDD: "3", AAA: "4", EEE: "5" };
    for (const [sym, num] of Object.entries(expectedNumbers)) {
      expect(narrow.get(sym)?.label?.show, sym).toBe(true);
      expect(narrow.get(sym)?.label?.formatter, sym).toBe(num);
    }
  });

  test("narrow quadrant labels: separated points all show their number", () => {
    const rows = [
      makeRow({ symbol: "HI1", marketCapCr: 500, close: 118, highDaysAgo: 10 }),
      makeRow({ symbol: "HI2", marketCapCr: 400, close: 110, highDaysAgo: 150 }),
      makeRow({ symbol: "HI3", marketCapCr: 300, close: 102, highDaysAgo: 300 }),
      makeRow({ symbol: "LO", marketCapCr: 100, close: 100, highDaysAgo: 20 }),
    ];
    const option = buildRange52QuadrantOption(rows, "high", true);
    const bySym = new Map(
      (option.series[0]!.data as Array<{ sym: string; label?: { show: boolean; formatter: string } }>).map((p) => [p.sym, p]),
    );
    expect(bySym.get("HI1")?.label?.formatter).toBe("1");
    expect(bySym.get("HI2")?.label?.formatter).toBe("2");
    expect(bySym.get("HI3")?.label?.formatter).toBe("3");
    expect(bySym.get("LO")?.label?.formatter).toBe("4");
    for (const sym of ["HI1", "HI2", "HI3", "LO"]) {
      expect(bySym.get(sym)?.label?.show, sym).toBe(true);
    }
  });

  test("quadrantLabelsToShow returns the symbol-labelled set (wide symbols, narrow none)", () => {
    const points = [
      { sym: "BIG", cap: 300, value: [5, 100] as [number, number] },
      { sym: "NEAR", cap: 200, value: [6, 110] as [number, number] },
      { sym: "FAR", cap: 100, value: [15, 300] as [number, number] },
    ];
    expect([...quadrantLabelsToShow(points)].sort()).toEqual(["BIG", "FAR", "NEAR"]);
    expect([...quadrantLabelsToShow(points, true)]).toEqual([]);
  });

  test("quadrant placements never reuse a colliding chip for coincident points", () => {
    const points = [
      { sym: "AAA", cap: 300, value: [2.4, 0] as [number, number] },
      { sym: "BBB", cap: 200, value: [2.4, 0] as [number, number] },
      { sym: "CCC", cap: 100, value: [2.4, 0] as [number, number] },
    ];
    const wide = quadrantLabelPlacements(points, false);
    const widePositions = ["AAA", "BBB", "CCC"].map((sym) => wide.get(sym)?.position);
    expect(new Set(widePositions).size).toBe(3);
    expect(wide.get("AAA")?.kind).toBe("symbol");

    // Narrow: the first two chips take adjacent slots; the third fans out
    // to a displaced slot (leader offset) instead of dropping to the key.
    // No two chip boxes overlap in planning px.
    const narrow = quadrantLabelPlacements(points, true);
    expect(["AAA", "BBB", "CCC"].map((sym) => narrow.get(sym)?.text)).toEqual(["1", "2", "3"]);
    expect(narrow.get("CCC")?.offset).toBeDefined();
    const boxes = [...quadrantLabelBoxes(points, true).values()];
    expect(boxes.length).toBe(3);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        expect(a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0, `chip ${i} vs ${j}`).toBe(false);
      }
    }
  });

  test("quadrantPointNumbers ranks by cap then symbol; legend entries cap with a total", () => {
    const points = [
      { sym: "ZZZ", cap: 100, value: [1, 1] as [number, number] },
      { sym: "AAA", cap: 100, value: [1, 1] as [number, number] },
      { sym: "BIG", cap: 900, value: [1, 1] as [number, number] },
      { sym: "NONE", cap: null, value: [1, 1] as [number, number] },
    ];
    const numbers = quadrantPointNumbers(points);
    expect(numbers.get("BIG")).toBe(1);
    expect(numbers.get("AAA")).toBe(2);
    expect(numbers.get("ZZZ")).toBe(3);
    expect(numbers.get("NONE")).toBe(4);

    const legend = quadrantLegendEntries(points, 2);
    expect(legend.total).toBe(4);
    expect(legend.entries).toEqual([
      { number: 1, sym: "BIG", label: "BIG" },
      { number: 2, sym: "AAA", label: "AAA" },
    ]);
  });

  test("recent10/recent30 compare calendar days on both sides", () => {
    const rows = [
      makeRow({ symbol: "TEN", highDaysAgo: 10, highLastTouch: highTouch }),
      makeRow({ symbol: "ELEVEN", highDaysAgo: 11, highLastTouch: highTouch }),
      makeRow({ symbol: "LOW30", highDaysAgo: null, lowDaysAgo: 30, lowLastTouch: lowTouch }),
      makeRow({ symbol: "LOW31", highDaysAgo: null, lowDaysAgo: 31, lowLastTouch: lowTouch }),
    ];

    expect(filterTouchRows(rows, "recent10", "high").map((r) => r.symbol)).toEqual(["TEN"]);
    expect(filterTouchRows(rows, "recent30", "high").map((r) => r.symbol)).toEqual([
      "TEN",
      "ELEVEN",
      "LOW30",
    ]);
  });
});

/*__TIMELINE_TESTS__*/

describe("sideLastTouchDate", () => {
  test("reads highLastTouch for high side", () => {
    const row = makeRow({ highLastTouch: "2026-11-25", lowLastTouch: "2026-11-18" });
    expect(sideLastTouchDate(row, "high")).toBe("2026-11-25");
  });

  test("reads lowLastTouch for low side", () => {
    const row = makeRow({ highLastTouch: "2026-11-25", lowLastTouch: "2026-11-18" });
    expect(sideLastTouchDate(row, "high")).not.toBe(sideLastTouchDate(row, "low"));
    expect(sideLastTouchDate(row, "low")).toBe("2026-11-18");
  });

  test("normalizes ISO instants to an IST civil date", () => {
    const row = makeRow({ highLastTouch: "2026-11-25T23:30:00+05:30" });
    expect(sideLastTouchDate(row, "high")).toBe("2026-11-25");
  });

  test("returns null for missing/invalid touches", () => {
    const row = makeRow({ highLastTouch: null, lowLastTouch: "not-a-date" });
    expect(sideLastTouchDate(row, "high")).toBeNull();
    expect(sideLastTouchDate(row, "low")).toBeNull();
  });
});

describe("touchDateBuckets", () => {
  const asOf = "2026-12-02";
  const rows = [
    makeRow({ symbol: "A", highLastTouch: "2026-12-02" }),
    makeRow({ symbol: "B", highLastTouch: "2026-12-02" }),
    makeRow({ symbol: "C", highLastTouch: "2026-12-01" }),
    makeRow({ symbol: "D", highLastTouch: null }),
  ];

  test("excludes null touches and counts per date", () => {
    const buckets = touchDateBuckets(rows, "high", asOf);
    expect(buckets).toEqual([
      { date: "2026-12-02", count: 2 },
      { date: "2026-12-01", count: 1 },
    ]);
  });

  test("newest first", () => {
    const buckets = touchDateBuckets(rows, "high", asOf);
    expect(buckets.map((b) => b.date)).toEqual(["2026-12-02", "2026-12-01"]);
  });

  test("excludes touch dates after the reference session", () => {
    const futureRows = [
      makeRow({ symbol: "FUTURE", highLastTouch: "2026-12-05" }),
      makeRow({ symbol: "TODAY", highLastTouch: "2026-12-02" }),
    ];
    const buckets = touchDateBuckets(futureRows, "high", asOf);
    expect(buckets.map((b) => b.date)).toEqual(["2026-12-02"]);
  });

  test("missing/invalid asOf keeps all dated buckets", () => {
    const mixedRows = [
      makeRow({ symbol: "FUTURE", highLastTouch: "2026-12-05" }),
      makeRow({ symbol: "TODAY", highLastTouch: "2026-12-02" }),
    ];
    const buckets = touchDateBuckets(mixedRows, "high", null);
    expect(buckets.map((b) => b.date)).toEqual(["2026-12-05", "2026-12-02"]);
  });

  test("side independence", () => {
    const sideRows = [
      makeRow({ symbol: "A", highLastTouch: "2026-12-02", lowLastTouch: null }),
      makeRow({ symbol: "B", highLastTouch: null, lowLastTouch: "2026-12-02" }),
    ];
    const highBuckets = touchDateBuckets(sideRows, "high", asOf);
    const lowBuckets = touchDateBuckets(sideRows, "low", asOf);
    expect(highBuckets).toEqual([{ date: "2026-12-02", count: 1 }]);
    expect(lowBuckets).toEqual([{ date: "2026-12-02", count: 1 }]);
  });
});

describe("filterByTouchDate", () => {
  const rows = [
    makeRow({ symbol: "A", highLastTouch: "2026-12-02" }),
    makeRow({ symbol: "B", highLastTouch: "2026-12-01" }),
    makeRow({ symbol: "C", highLastTouch: null }),
  ];

  test("exact date match", () => {
    const result = filterByTouchDate(rows, "high", "2026-12-02");
    expect(result.map((r) => r.symbol)).toEqual(["A"]);
  });

  test("null/invalid date returns empty", () => {
    expect(filterByTouchDate(rows, "high", null)).toEqual([]);
    expect(filterByTouchDate(rows, "high", "nope")).toEqual([]);
  });

  test("side independence", () => {
    const sideRows = [
      makeRow({ symbol: "A", highLastTouch: "2026-12-02", lowLastTouch: "2026-11-01" }),
      makeRow({ symbol: "B", highLastTouch: "2026-11-01", lowLastTouch: "2026-12-02" }),
    ];
    expect(filterByTouchDate(sideRows, "high", "2026-12-02").map((r) => r.symbol)).toEqual(["A"]);
    expect(filterByTouchDate(sideRows, "low", "2026-12-02").map((r) => r.symbol)).toEqual(["B"]);
  });
});

describe("filterByTouchWindow", () => {
  const asOf = "2026-12-02";
  const rows = [
    makeRow({ symbol: "TODAY", highLastTouch: "2026-12-02" }),
    makeRow({ symbol: "YEST", highLastTouch: "2026-12-01" }),
    makeRow({ symbol: "WEEK", highLastTouch: "2026-11-26" }),
    makeRow({ symbol: "MONTH", highLastTouch: "2026-11-03" }),
    makeRow({ symbol: "OLD", highLastTouch: "2026-09-01" }),
    makeRow({ symbol: "NULL", highLastTouch: null }),
  ];

  test("today", () => {
    expect(filterByTouchWindow(rows, "high", "today", asOf).map((r) => r.symbol)).toEqual(["TODAY"]);
  });

  test("yesterday", () => {
    expect(filterByTouchWindow(rows, "high", "yesterday", asOf).map((r) => r.symbol)).toEqual(["YEST"]);
  });

  test("last7", () => {
    expect(filterByTouchWindow(rows, "high", "last7", asOf).map((r) => r.symbol)).toEqual(["TODAY", "YEST", "WEEK"]);
  });

  test("last30", () => {
    expect(filterByTouchWindow(rows, "high", "last30", asOf).map((r) => r.symbol)).toEqual(["TODAY", "YEST", "WEEK", "MONTH"]);
  });

  test("all excludes null touches", () => {
    expect(filterByTouchWindow(rows, "high", "all", asOf).map((r) => r.symbol)).toEqual(["TODAY", "YEST", "WEEK", "MONTH", "OLD"]);
  });

  test("last7 boundary: 6 days included, 7/8 excluded", () => {
    const boundaryRows = [
      makeRow({ symbol: "SIX", highLastTouch: "2026-11-26" }),
      makeRow({ symbol: "SEVEN", highLastTouch: "2026-11-25" }),
      makeRow({ symbol: "EIGHT", highLastTouch: "2026-11-24" }),
    ];
    expect(filterByTouchWindow(boundaryRows, "high", "last7", asOf).map((r) => r.symbol)).toEqual(["SIX"]);
  });

  test("last30 boundary: 29 days included, 30/31 excluded", () => {
    const boundaryRows = [
      makeRow({ symbol: "TWENTYNINE", highLastTouch: "2026-11-03" }),
      makeRow({ symbol: "THIRTY", highLastTouch: "2026-11-02" }),
      makeRow({ symbol: "THIRTYONE", highLastTouch: "2026-11-01" }),
    ];
    expect(filterByTouchWindow(boundaryRows, "high", "last30", asOf).map((r) => r.symbol)).toEqual(["TWENTYNINE"]);
  });

  test("null touches excluded from every window", () => {
    for (const w of ["today", "yesterday", "last7", "last30", "all"] as Range52TouchWindow[]) {
      const result = filterByTouchWindow(rows, "high", w, asOf);
      expect(result.map((r) => r.symbol)).not.toContain("NULL");
    }
  });

  test("invalid asOf returns empty for date windows but all still works", () => {
    expect(filterByTouchWindow(rows, "high", "today", "not-a-date")).toEqual([]);
    expect(filterByTouchWindow(rows, "high", "all", "not-a-date").map((r) => r.symbol)).toEqual(["TODAY", "YEST", "WEEK", "MONTH", "OLD"]);
  });

  test("side independence", () => {
    const sideRows = [
      makeRow({ symbol: "HIGH", highLastTouch: asOf, lowLastTouch: "2026-01-01" }),
      makeRow({ symbol: "LOW", highLastTouch: "2026-01-01", lowLastTouch: asOf }),
    ];
    expect(filterByTouchWindow(sideRows, "high", "today", asOf).map((r) => r.symbol)).toEqual(["HIGH"]);
    expect(filterByTouchWindow(sideRows, "low", "today", asOf).map((r) => r.symbol)).toEqual(["LOW"]);
  });

  test("DST/IST: ISO instant stays on the same IST day", () => {
    const isoRows = [makeRow({ symbol: "ISO", highLastTouch: "2026-12-02T23:30:00+05:30" })];
    expect(filterByTouchWindow(isoRows, "high", "today", asOf).map((r) => r.symbol)).toEqual(["ISO"]);
  });
});

describe("sortByTouchThenDistance", () => {
  test("latest touch first", () => {
    const rows = [
      makeRow({ symbol: "OLD", highLastTouch: "2026-11-01", highDaysAgo: 31, close: 100, high52w: 120, low52w: 80 }),
      makeRow({ symbol: "NEW", highLastTouch: "2026-12-02", highDaysAgo: 0, close: 100, high52w: 120, low52w: 80 }),
    ];
    const sorted = sortByTouchThenDistance(rows, "high");
    expect(sorted.map((r) => r.symbol)).toEqual(["NEW", "OLD"]);
  });

  test("nearest distance as tiebreak on same touch date", () => {
    const near = makeRow({ symbol: "NEAR", highLastTouch: "2026-12-02", highDaysAgo: 0, close: 119, high52w: 120, low52w: 80 });
    const far = makeRow({ symbol: "FAR", highLastTouch: "2026-12-02", highDaysAgo: 0, close: 108, high52w: 120, low52w: 80 });
    const sorted = sortByTouchThenDistance([far, near], "high");
    expect(sorted.map((r) => r.symbol)).toEqual(["NEAR", "FAR"]);
  });

  test("null touches sort last", () => {
    const rows = [
      makeRow({ symbol: "NULL", highLastTouch: null, highDaysAgo: null }),
      makeRow({ symbol: "KNOWN", highLastTouch: "2026-12-02", highDaysAgo: 0, close: 100, high52w: 120, low52w: 80 }),
    ];
    const sorted = sortByTouchThenDistance(rows, "high");
    expect(sorted.map((r) => r.symbol)).toEqual(["KNOWN", "NULL"]);
  });

  test("sort stability for identical keys", () => {
    const rows = [
      makeRow({ symbol: "A", highLastTouch: "2026-12-02", highDaysAgo: 0, close: 100, high52w: 120, low52w: 80 }),
      makeRow({ symbol: "B", highLastTouch: "2026-12-02", highDaysAgo: 0, close: 100, high52w: 120, low52w: 80 }),
    ];
    const sorted = sortByTouchThenDistance(rows, "high");
    expect(sorted.map((r) => r.symbol)).toEqual(["A", "B"]);
  });

  test("side independence", () => {
    const rows = [
      makeRow({ symbol: "H", highLastTouch: "2026-12-02", lowLastTouch: "2026-01-01" }),
      makeRow({ symbol: "L", highLastTouch: "2026-01-01", lowLastTouch: "2026-12-02" }),
    ];
    expect(sortByTouchThenDistance(rows, "high").map((r) => r.symbol)).toEqual(["H", "L"]);
    expect(sortByTouchThenDistance(rows, "low").map((r) => r.symbol)).toEqual(["L", "H"]);
  });
});

describe("range52SortEntries / sortRange52Entries (decorated view sort)", () => {
  const rows = [
    makeRow({ symbol: "NEW_FAR", highLastTouch: "2026-12-02", close: 100, high52w: 120, low52w: 80, pos52w: 50 }),
    makeRow({ symbol: "NEW_NEAR", highLastTouch: "2026-12-02", close: 119, high52w: 120, low52w: 80, pos52w: 97 }),
    makeRow({ symbol: "OLD", highLastTouch: "2026-11-01", close: 119, high52w: 120, low52w: 80, pos52w: 97 }),
    makeRow({ symbol: "UNDATED", highLastTouch: null, close: 119, high52w: 120, low52w: 80, pos52w: 97 }),
  ];

  test("entries precompute touch ordinal, distance and posBin once per row", () => {
    const entries = range52SortEntries(rows, "high");
    expect(entries[0]).toMatchObject({ symbol: "NEW_FAR", touchDate: "2026-12-02", posBin: 5 });
    expect(entries[0]!.touchMs).toBe(Date.UTC(2026, 11, 2));
    expect(entries[0]!.distanceAbs).toBeCloseTo(16.67, 1);
    expect(entries[3]).toMatchObject({ touchDate: null, touchMs: null });
    const bare = range52SortEntries([makeRow({ close: null, high52w: null, low52w: null, pos52w: null, highLastTouch: null })], "high")[0]!;
    expect(bare).toMatchObject({ touchDate: null, distanceAbs: null, posBin: null });
  });

  test("date branch: dated desc, then distance, undated last (legacy order)", () => {
    const sorted = sortRange52Entries(range52SortEntries(rows, "high"), false);
    expect(sorted.map((e) => e.symbol)).toEqual(["NEW_NEAR", "NEW_FAR", "OLD", "UNDATED"]);
  });

  test("nearestFirst branch: distance asc regardless of date, symbol tiebreak", () => {
    const sorted = sortRange52Entries(range52SortEntries(rows, "high"), true);
    expect(sorted.map((e) => e.symbol)).toEqual(["NEW_NEAR", "OLD", "UNDATED", "NEW_FAR"]);
  });

  test("identical keys keep input order (stable, as the legacy sort did)", () => {
    const dups = [
      makeRow({ symbol: "DUP", name: "first", highLastTouch: "2026-12-02", close: 100, high52w: 120, low52w: 80 }),
      makeRow({ symbol: "DUP", name: "second", highLastTouch: "2026-12-02", close: 100, high52w: 120, low52w: 80 }),
    ];
    for (const nearestFirst of [false, true]) {
      const sorted = sortRange52Entries(range52SortEntries(dups, "high"), nearestFirst);
      expect(sorted.map((e) => e.row.name)).toEqual(["first", "second"]);
    }
  });

  test("posBin on entries matches posBinIndex(positionPct) incl. 100 -> last bin", () => {
    const entries = range52SortEntries(
      [makeRow({ symbol: "LO", pos52w: 5 }), makeRow({ symbol: "HI", pos52w: 100 }), makeRow({ symbol: "MID", pos52w: 50 })],
      "high",
    );
    expect(entries.map((e) => e.posBin)).toEqual([0, 9, 5]);
    expect(entries.filter((e) => e.posBin === 9).map((e) => e.symbol)).toEqual(["HI"]);
  });
});

describe("range52RowDisplay (precomputed row strings, wave-2 equivalence)", () => {
  test("ranged INR row: labels, distance, recency and both titles byte-identical to the legacy ListItem composition", () => {
    const row = makeRow({
      symbol: "TEST", name: "Test Corp", close: 100, high52w: 120, low52w: 80, pos52w: 50, change: 1,
      highDaysAgo: 5, highLastTouch: "2026-11-25", highTouches: 3,
      lowDaysAgo: 171, lowLastTouch: "2026-03-23", lowTouches: 1, currency: "INR",
    });
    const display = range52RowDisplay(row, "high", "2026-12-05");
    expect(display.lowLabel).toBe("L₹80");
    expect(display.highLabel).toBe("H₹120");
    expect(display.distanceText).toBe("16.7% below high");
    expect(display.recencyText).toBe("High last touched 25 Nov");
    expect(display.dotPct).toBe(50);
    expect(display.trackTitle).toBe("Low ₹80 · High ₹120 · width 50% · pos 50%");
    expect(display.rowTitle).toBe(
      "TEST · Test Corp · change +1.00% · 16.7% below high · position 50% · " +
      "H 5 days · 2026-11-25 · 3 touches · L 171 days · 2026-03-23 · 1 touches",
    );
  });

  test("USD row uses the descriptor symbol + grouping (legacy descriptor calls, once)", () => {
    const row = makeRow({ symbol: "US", currency: "USD", close: 1100, high52w: 1234, low52w: 1000, pos52w: 43 });
    const display = range52RowDisplay(row, "high", "2026-12-05");
    expect(display.lowLabel).toBe("L$1,000");
    expect(display.highLabel).toBe("H$1,234");
    expect(display.trackTitle).toContain("Low $1,000 · High $1,234");
  });

  test("unranged row: empty labels, null dot, n/a distance — legacy n/a branch inputs", () => {
    const row = makeRow({ symbol: "NONE", close: null, high52w: null, low52w: null, pos52w: null, highLastTouch: null });
    const display = range52RowDisplay(row, "high", "2026-12-05");
    expect(display).toMatchObject({ lowLabel: "", highLabel: "", dotPct: null, distanceText: "n/a", recencyText: "No dated high touch" });
    expect(display.trackTitle).toBe("Low ₹0 · High ₹0 · width n/a · pos n/a");
  });

  test("decorated entries carry the display computed for their side/as-of", () => {
    const row = makeRow({ symbol: "TEST", close: 100, high52w: 120, low52w: 80, pos52w: 50, highLastTouch: "2026-11-25" });
    const [entry] = range52SortEntries([row], "high", "2026-12-05");
    expect(entry!.display.lowLabel).toBe("L₹80");
    expect(entry!.display.recencyText).toBe("High last touched 25 Nov");
    const [lowEntry] = range52SortEntries([row], "low", "2026-12-05");
    expect(lowEntry!.display.distanceText).toBe("25.0% above low");
  });
});

describe("posBinIndex / filterByPosBin / posHistogram", () => {
  test("bins are left-inclusive with 100 folding into the last bin", () => {
    expect(posBinIndex(0)).toBe(0);
    expect(posBinIndex(9.99)).toBe(0);
    expect(posBinIndex(10)).toBe(1);
    expect(posBinIndex(50)).toBe(5);
    expect(posBinIndex(99.99)).toBe(9);
    expect(posBinIndex(100)).toBe(9);
  });

  test("unknown and out-of-range positions never land in a wrong bin", () => {
    expect(posBinIndex(null)).toBeNull();
    expect(posBinIndex(undefined)).toBeNull();
    expect(posBinIndex(Number.NaN)).toBeNull();
    expect(posBinIndex(-5)).toBe(0);
    expect(posBinIndex(140)).toBe(9);
  });

  test("posBinRange names percent bounds", () => {
    expect(posBinRange(0)).toEqual({ low: 0, high: 10 });
    expect(posBinRange(4)).toEqual({ low: 40, high: 50 });
    expect(posBinRange(9)).toEqual({ low: 90, high: 100 });
  });

  test("filterByPosBin keeps only the pinned bin; null keeps all rows", () => {
    const rows = [
      makeRow({ symbol: "LO", pos52w: 5 }),
      makeRow({ symbol: "MID", pos52w: 45 }),
      makeRow({ symbol: "EDGE", pos52w: 50 }),
      makeRow({ symbol: "HI", pos52w: 100 }),
    ];
    expect(filterByPosBin(rows, null).map((r) => r.symbol)).toEqual(["LO", "MID", "EDGE", "HI"]);
    expect(filterByPosBin(rows, 0).map((r) => r.symbol)).toEqual(["LO"]);
    expect(filterByPosBin(rows, 4).map((r) => r.symbol)).toEqual(["MID"]);
    expect(filterByPosBin(rows, 5).map((r) => r.symbol)).toEqual(["EDGE"]);
    expect(filterByPosBin(rows, 9).map((r) => r.symbol)).toEqual(["HI"]);
    expect(filterByPosBin(rows, 1)).toEqual([]);
  });

  test("posHistogram counts through the same binning (100 in the last bin)", () => {
    const rows = [
      makeRow({ symbol: "A", pos52w: 0 }),
      makeRow({ symbol: "B", pos52w: 9.99 }),
      makeRow({ symbol: "C", pos52w: 10 }),
      makeRow({ symbol: "D", pos52w: 100 }),
    ];
    const hist = posHistogram(rows);
    expect(hist.bins).toEqual([2, 1, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(hist.total).toBe(4);
    expect(posHistogram([])).toEqual({ bins: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], median: null, total: 0 });
  });
});

describe("gapChipText / gapChipTitle (fast-glance chip)", () => {
  test("high side reads '<gap>% to high' with a full below-level tooltip", () => {
    // 119.04 vs 120 = 0.8% below the high.
    const row = makeRow({ close: 119.04, high52w: 120 });
    expect(gapChipText(row, "high")).toBe("0.8% to high");
    expect(gapChipTitle(row, "high")).toBe("0.8% below 52-week high of ₹120");
  });

  test("a close above the high keeps the magnitude chip; the title carries direction", () => {
    const row = makeRow({ close: 124, high52w: 120 });
    expect(gapChipText(row, "high")).toBe("3.3% to high");
    expect(gapChipTitle(row, "high")).toBe("3.3% above 52-week high of ₹120");
  });

  test("at-level rows read 0.0% on both sides, never -0.0%", () => {
    expect(gapChipText(makeRow({ close: 120, high52w: 120 }), "high")).toBe("0.0% to high");
    expect(gapChipTitle(makeRow({ close: 120, high52w: 120 }), "high")).toBe(
      "0.0% at 52-week high of ₹120",
    );
    expect(gapChipText(makeRow({ close: 80, low52w: 80 }), "low")).toBe("0.0% above low");
    expect(gapChipTitle(makeRow({ close: 80, low52w: 80 }), "low")).toBe(
      "0.0% at 52-week low of ₹80",
    );
  });

  test("low side reads above/below the low by signed direction", () => {
    expect(gapChipText(makeRow(), "low")).toBe("25.0% above low");
    expect(gapChipTitle(makeRow(), "low")).toBe("25.0% above 52-week low of ₹80");
    const under = makeRow({ close: 76, low52w: 80 });
    expect(gapChipText(under, "low")).toBe("5.0% below low");
    expect(gapChipTitle(under, "low")).toBe("5.0% below 52-week low of ₹80");
  });

  test("missing distance reads n/a with an honest title", () => {
    const bare = makeRow({ close: null, high52w: null, low52w: null });
    expect(gapChipText(bare, "high")).toBe("n/a");
    expect(gapChipTitle(bare, "high")).toBe("No 52-week distance");
  });
});

describe("isAtLevelToday / filterAtLevelToday (snapshot-session badge + At-high preset)", () => {
  // Fake as-of far from any wall-clock today: passing proves the predicate
  // is as-of-relative, not IST-today-relative.
  const asOf = "2026-12-11";
  const rows = [
    makeRow({ symbol: "TODAY_FAR", close: 100, high52w: 120, highLastTouch: "2026-12-11" }),
    makeRow({ symbol: "GAP0_OLD", close: 120, high52w: 120, highLastTouch: "2026-01-01" }),
    makeRow({ symbol: "GAP004", close: 119.96, high52w: 120, highLastTouch: "2026-01-01" }),
    makeRow({ symbol: "YEST", close: 119, high52w: 120, highLastTouch: "2026-12-10" }),
    makeRow({ symbol: "OLD_FAR", close: 100, high52w: 120, highLastTouch: "2026-01-01" }),
    makeRow({ symbol: "NOTOUCH", close: 119, high52w: 120, highLastTouch: null }),
  ];

  test("touched on the as-of date OR gap rounds to 0.0%", () => {
    expect(rows.map((r) => [r.symbol, isNewHighToday(r, asOf)])).toEqual([
      ["TODAY_FAR", true],
      ["GAP0_OLD", true],
      ["GAP004", true],
      ["YEST", false],
      ["OLD_FAR", false],
      ["NOTOUCH", false],
    ]);
    expect(filterAtLevelToday(rows, "high", asOf).map((r) => r.symbol)).toEqual([
      "TODAY_FAR",
      "GAP0_OLD",
      "GAP004",
    ]);
  });

  test("without an as-of date only the 0.0% gap qualifies (days_ago ignored)", () => {
    const legacy = makeRow({
      symbol: "LEGACY",
      close: 100,
      high52w: 120,
      highDaysAgo: 0,
      highLastTouch: "2026-12-11",
    });
    expect(isAtLevelToday(legacy, "high", null)).toBe(false);
    expect(isAtLevelToday(makeRow({ close: 120, high52w: 120, highLastTouch: null }), "high", null)).toBe(true);
  });

  test("the reference is the supplied snapshot date, however old", () => {
    const row = makeRow({ close: 100, high52w: 120, highLastTouch: "2025-01-06" });
    expect(isAtLevelToday(row, "high", "2025-01-06")).toBe(true);
    expect(isAtLevelToday(row, "high", "2025-01-07")).toBe(false);
  });

  test("low side is the symmetric predicate on the low touch/gap", () => {
    const lowToday = makeRow({ close: 100, low52w: 80, lowLastTouch: "2026-12-11", highLastTouch: "2026-01-01" });
    expect(isAtLevelToday(lowToday, "low", asOf)).toBe(true);
    expect(isAtLevelToday(lowToday, "high", asOf)).toBe(false);
    expect(isAtLevelToday(makeRow({ close: 80, low52w: 80, lowLastTouch: "2026-01-01" }), "low", asOf)).toBe(true);
    expect(filterAtLevelToday([lowToday], "low", asOf).map((r) => r.symbol)).toEqual(["TEST"]);
  });

  test("badge title names the actual touch date for touch-driven rows", () => {
    expect(newHighBadgeTitle(rows[0]!, asOf)).toBe(
      "New high today · touched the 52-week high on 11 Dec (snapshot date)",
    );
    expect(newHighBadgeTitle(rows[1]!, asOf)).toBe("New high today · at the 52-week high (0.0% gap)");
  });

  test("row display precomputes gap chip + badge for the item", () => {
    const display = range52RowDisplay(
      makeRow({ close: 119.04, high52w: 120, highLastTouch: "2026-12-11" }),
      "high",
      asOf,
    );
    expect(display.gapText).toBe("0.8% to high");
    expect(display.gapTitle).toBe("0.8% below 52-week high of ₹120");
    expect(display.showNewHighBadge).toBe(true);
    expect(display.newHighBadgeTitle).toContain("11 Dec");
    const stale = range52RowDisplay(
      makeRow({ close: 100, high52w: 120, highLastTouch: "2026-01-01" }),
      "high",
      asOf,
    );
    expect(stale.showNewHighBadge).toBe(false);
  });
});

describe("sortRange52EntriesByMode (closest default vs recent)", () => {
  const rows = [
    makeRow({ symbol: "NEW_FAR", highLastTouch: "2026-12-11", close: 100, high52w: 120, low52w: 80 }),
    makeRow({ symbol: "NEWEST_OLD", highLastTouch: "2026-11-01", close: 119, high52w: 120, low52w: 80 }),
    makeRow({ symbol: "MID", highLastTouch: "2026-12-10", close: 115, high52w: 120, low52w: 80 }),
  ];

  test("closest sorts gap ascending regardless of touch date (high and low)", () => {
    expect(
      sortRange52EntriesByMode(range52SortEntries(rows, "high"), "closest").map((e) => e.symbol),
    ).toEqual(["NEWEST_OLD", "MID", "NEW_FAR"]);
    expect(
      sortRange52EntriesByMode(range52SortEntries(rows, "low"), "closest").map((e) => e.symbol),
    ).toEqual(["NEW_FAR", "MID", "NEWEST_OLD"]);
  });

  test("recent sorts touch date descending, distance as tiebreak", () => {
    expect(
      sortRange52EntriesByMode(range52SortEntries(rows, "high"), "recent").map((e) => e.symbol),
    ).toEqual(["NEW_FAR", "MID", "NEWEST_OLD"]);
  });

  test("labels name the selected side for the closest mode", () => {
    expect(range52SortLabel("closest", "high")).toBe("Closest to high");
    expect(range52SortLabel("closest", "low")).toBe("Closest to low");
    expect(range52SortLabel("recent", "high")).toBe("Most recently touched");
  });
});

describe("distance filter ≤3% (preset backing)", () => {
  test("the 3% threshold is inclusive and excludes unknown distances", () => {
    // Shipped distances keep the boundary exact (geometry floats would not).
    const rows = [
      makeRow({ symbol: "IN", to52wHighPct: -2.9 }),
      makeRow({ symbol: "EDGE", to52wHighPct: -3 }),
      makeRow({ symbol: "OUT", to52wHighPct: -3.1 }),
      makeRow({ symbol: "NONE", close: null, high52w: null, low52w: null }),
    ];
    expect(filterDistanceRows(rows, "3", "high").map((r) => r.symbol)).toEqual(["IN", "EDGE"]);
  });
});

describe("range52 timeline benchmark", () => {
  test("filters 2792 rows within budget", () => {
    const asOf = "2026-12-02";
    const rows = Array.from({ length: 2792 }, (_, i) => {
      const day = (i % 28) + 1;
      const iso = `2026-11-${String(day).padStart(2, "0")}`;
      return makeRow({ symbol: `S${i}`, highLastTouch: i % 5 === 0 ? null : iso });
    });
    const start = performance.now();
    const filtered = filterByTouchWindow(rows, "high", "last30", asOf);
    const buckets = touchDateBuckets(rows, "high", asOf);
    const sorted = sortByTouchThenDistance(rows, "high");
    const elapsed = performance.now() - start;
    // eslint-disable-next-line no-console
    console.log(`range52 timeline 2792 rows: filter=${filtered.length} buckets=${buckets.length} sorted=${sorted.length} elapsed=${elapsed.toFixed(2)}ms`);
    expect(elapsed).toBeLessThan(100);
  });
});
