// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type {
  PatternHitDTO,
  PatternMatrixResponse,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import type { MarketRow } from "@/types/marketScreener";
import type { PatternMatrixSectionState } from "@/pages/patterns/patternMatrix";
import {
  INTRADAY_MAX_ROWS,
  buildIntradayBoard,
  capIntradayBoard,
  countIntradayBoard,
  dayChangePercentile,
  evaluateIntradayCriteria,
  filterIntradayBoard,
  parseIntradayBoardSettings,
  resolvedDayChangePct,
  serializeIntradayBoardSettings,
  type IntradayCriterionId,
  type IntradayCriterionInput,
} from "./intradayBoardCriteria";
import {
  buildIntradayMatrixData,
  type IntradayTf,
} from "./intradayMatrix";

function makeHit(over: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: "AAA Ltd",
    timeframe: "5m",
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "forming",
    quality: "strong",
    confidence: 82,
    start_date: "2026-12-12T09:30:00+05:30",
    end_date: "2026-12-12T10:00:00+05:30",
    start_price: 98,
    end_price: 102,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...over,
  } as PatternHitDTO;
}

const PASS_INPUT: IntradayCriterionInput = {
  bestHit: makeHit(),
  dayChangePct: 2.3,
  has5m: true,
  has15m: true,
};

const crit = (input: IntradayCriterionInput, id: IntradayCriterionId) =>
  evaluateIntradayCriteria(input).find((c) => c.id === id)!;

const withHit = (over: Partial<PatternHitDTO>, input: IntradayCriterionInput = PASS_INPUT) => ({
  ...input,
  bestHit: makeHit(over),
});

describe("evaluateIntradayCriteria — fresh (bars_ago ≤ 5)", () => {
  it.each(["5m", "15m"] as const)("passes at 0 and 5 bars on the %s best hit", (tf) => {
    expect(crit(withHit({ timeframe: tf, bars_ago: 0 }), "fresh").passed).toBe(true);
    expect(crit(withHit({ timeframe: tf, bars_ago: 5 }), "fresh").passed).toBe(true);
    expect(crit(withHit({ timeframe: tf, bars_ago: 6 }), "fresh").passed).toBe(false);
  });

  it("fails closed on null, NaN, negative, and a missing hit", () => {
    expect(crit(withHit({ bars_ago: null }), "fresh").passed).toBe(false);
    expect(crit(withHit({ bars_ago: Number.NaN }), "fresh").passed).toBe(false);
    expect(crit(withHit({ bars_ago: -1 }), "fresh").passed).toBe(false);
    expect(crit({ ...PASS_INPUT, bestHit: null }, "fresh").passed).toBe(false);
  });

  it("chip detail carries the row's own figure", () => {
    expect(crit(withHit({ bars_ago: 2 }), "fresh").detail).toBe("Fresh 2b");
    expect(crit(withHit({ bars_ago: null }), "fresh").detail).toBe("Fresh —");
  });
});

describe("evaluateIntradayCriteria — score (confidence ≥ 70)", () => {
  it.each(["5m", "15m"] as const)("70 passes and 69 fails on the %s best hit", (tf) => {
    expect(crit(withHit({ timeframe: tf, confidence: 70 }), "score").passed).toBe(true);
    expect(crit(withHit({ timeframe: tf, confidence: 69.9 }), "score").passed).toBe(false);
    expect(crit(withHit({ timeframe: tf, confidence: 100 }), "score").passed).toBe(true);
  });

  it("fails closed on null confidence and a missing hit", () => {
    expect(crit(withHit({ confidence: null }), "score").passed).toBe(false);
    expect(crit({ ...PASS_INPUT, bestHit: null }, "score").passed).toBe(false);
    expect(crit(withHit({ confidence: 82.4 }), "score").detail).toBe("Score 82");
    expect(crit(withHit({ confidence: null }), "score").detail).toBe("Score —");
  });
});

describe("evaluateIntradayCriteria — bullish direction", () => {
  it.each(["5m", "15m"] as const)("only bullish passes on the %s best hit", (tf) => {
    expect(crit(withHit({ timeframe: tf, direction: "bullish" }), "bullish").passed).toBe(true);
    expect(crit(withHit({ timeframe: tf, direction: "bearish" }), "bullish").passed).toBe(false);
    expect(crit(withHit({ timeframe: tf, direction: "neutral" }), "bullish").passed).toBe(false);
  });

  it("fails closed on a missing hit; chip detail is the bullish label", () => {
    expect(crit({ ...PASS_INPUT, bestHit: null }, "bullish").passed).toBe(false);
    expect(crit(PASS_INPUT, "bullish").detail).toBe("Bullish ▲");
  });
});

describe("evaluateIntradayCriteria — day band (+0.5% … +7.0%)", () => {
  it("edges are inclusive: +0.5 and +7.0 pass, just outside fails", () => {
    expect(crit({ ...PASS_INPUT, dayChangePct: 0.5 }, "dayBand").passed).toBe(true);
    expect(crit({ ...PASS_INPUT, dayChangePct: 7.0 }, "dayBand").passed).toBe(true);
    expect(crit({ ...PASS_INPUT, dayChangePct: 0.49 }, "dayBand").passed).toBe(false);
    expect(crit({ ...PASS_INPUT, dayChangePct: 7.01 }, "dayBand").passed).toBe(false);
    expect(crit({ ...PASS_INPUT, dayChangePct: 0 }, "dayBand").passed).toBe(false);
    expect(crit({ ...PASS_INPUT, dayChangePct: -2 }, "dayBand").passed).toBe(false);
  });

  it("fails closed on null/NaN day change", () => {
    expect(crit({ ...PASS_INPUT, dayChangePct: null }, "dayBand").passed).toBe(false);
    expect(crit({ ...PASS_INPUT, dayChangePct: Number.NaN }, "dayBand").passed).toBe(false);
    expect(crit({ ...PASS_INPUT, dayChangePct: null }, "dayBand").detail).toBe("Day —");
    expect(crit({ ...PASS_INPUT, dayChangePct: 2.26 }, "dayBand").detail).toBe("Day +2.3%");
  });
});

describe("evaluateIntradayCriteria — volume confirmed", () => {
  it.each(["5m", "15m"] as const)("true passes and false fails on the %s best hit", (tf) => {
    expect(crit(withHit({ timeframe: tf, volume_confirmed: true }), "volume").passed).toBe(true);
    expect(crit(withHit({ timeframe: tf, volume_confirmed: false }), "volume").passed).toBe(false);
  });

  it("fails closed on a missing hit", () => {
    expect(crit({ ...PASS_INPUT, bestHit: null }, "volume").passed).toBe(false);
    expect(crit(PASS_INPUT, "volume").detail).toBe("Vol confirmed");
  });
});

describe("evaluateIntradayCriteria — multi-TF presence", () => {
  it("both TFs pass; either one alone or neither fails", () => {
    expect(crit({ ...PASS_INPUT, has5m: true, has15m: true }, "multiTf").passed).toBe(true);
    expect(crit({ ...PASS_INPUT, has5m: true, has15m: false }, "multiTf").passed).toBe(false);
    expect(crit({ ...PASS_INPUT, has5m: false, has15m: true }, "multiTf").passed).toBe(false);
    expect(crit({ ...PASS_INPUT, has5m: false, has15m: false }, "multiTf").passed).toBe(false);
    expect(crit(PASS_INPUT, "multiTf").detail).toBe("5m+15m");
  });
});

describe("evaluateIntradayCriteria — all-pass baseline", () => {
  it("the pass input passes all six", () => {
    const results = evaluateIntradayCriteria(PASS_INPUT);
    expect(results.map((c) => c.id)).toEqual([
      "fresh",
      "score",
      "bullish",
      "dayBand",
      "volume",
      "multiTf",
    ]);
    expect(results.every((c) => c.passed)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Board assembly over merged matrix data                              */
/* ------------------------------------------------------------------ */

function matrixRow(
  symbol: string,
  tf: IntradayTf,
  hitOver: Partial<PatternHitDTO> = {},
  rowOver: Partial<PatternMatrixRow> = {},
): PatternMatrixRow {
  const hit = makeHit({ id: tf === "5m" ? 11 : 12, symbol, timeframe: tf, ...hitOver });
  return {
    symbol,
    name: `${symbol} Ltd`,
    ltp: 100,
    day_change_pct: 2.3,
    timeframes: {
      [tf]: {
        direction: hit.direction,
        status: hit.status,
        count: 1,
        confidence: hit.confidence,
        patterns: [hit.pattern_id],
        best_id: hit.id,
      },
    },
    hits: [hit],
    best: hit,
    hit_count: 1,
    ...rowOver,
  } as PatternMatrixRow;
}

function sectionFor(
  tf: IntradayTf,
  rows: PatternMatrixRow[],
  extra: Partial<PatternMatrixResponse> = {},
): PatternMatrixSectionState {
  return {
    timeframe: tf,
    loading: false,
    error: null,
    data: {
      universe: "nifty500",
      timeframes: [tf],
      rows,
      data_through: "2026-12-12T10:00:00+05:30",
      ...extra,
    } as PatternMatrixResponse,
  };
}

function snapshotRow(symbol: string, over: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: `${symbol} Snapshot Ltd`,
    sector: "Energy",
    exchange: "NSE",
    close: 100,
    change: 3.1,
    ...over,
  } as MarketRow;
}

describe("resolvedDayChangePct — matrix first, snapshot fallback", () => {
  it("matrix day_change_pct wins over the snapshot change", () => {
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [
        sectionFor("5m", [matrixRow("AAA", "5m", {}, { day_change_pct: 8 })]),
        sectionFor("15m", []),
      ],
      snapshotRows: [snapshotRow("AAA", { change: 2 })],
    });
    const merged = data.bySymbol.get("AAA")!;
    // 8% is outside the band even though the snapshot's +2% is inside.
    expect(resolvedDayChangePct(merged)).toBe(8);
  });

  it("falls back to snapshot change when the matrix value is null", () => {
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [
        sectionFor("5m", [matrixRow("AAA", "5m", {}, { day_change_pct: null })]),
        sectionFor("15m", []),
      ],
      snapshotRows: [snapshotRow("AAA", { change: 2 })],
    });
    expect(resolvedDayChangePct(data.bySymbol.get("AAA")!)).toBe(2);
  });

  it("stays null when both sources are missing or the snapshot row is absent", () => {
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [
        sectionFor("5m", [matrixRow("AAA", "5m", {}, { day_change_pct: null })]),
        sectionFor("15m", []),
      ],
      snapshotRows: [],
    });
    expect(resolvedDayChangePct(data.bySymbol.get("AAA")!)).toBeNull();
  });
});

describe("buildIntradayBoard", () => {
  it("dedupes the same symbol across both TFs into one candidate", () => {
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [
        sectionFor("5m", [matrixRow("AAA", "5m", { confidence: 82, volume_confirmed: true })]),
        sectionFor("15m", [matrixRow("AAA", "15m", { confidence: 75, volume_confirmed: false })]),
      ],
      snapshotRows: [snapshotRow("AAA")],
    });
    const board = buildIntradayBoard(data);
    expect(board.map((c) => c.symbol)).toEqual(["AAA"]);
    expect(board[0]?.passedCount).toBe(6);
    expect(board[0]?.bestConfidence).toBe(82);
    expect(board[0]?.bestTf).toBe("5m");
    expect(board[0]?.has5m).toBe(true);
    expect(board[0]?.has15m).toBe(true);
  });

  it("exactly 4 of 6 joins the board; exactly 3 does not (single-TF, multiTf fails)", () => {
    // FOUR: fresh+score+bullish+dayBand pass; volume and multiTf fail.
    const four = matrixRow("FOUR", "5m", { volume_confirmed: false });
    // THREE: score+bullish+dayBand pass; fresh, volume, multiTf fail.
    const three = matrixRow("THREE", "5m", { bars_ago: 9, volume_confirmed: false });
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [sectionFor("5m", [four, three]), sectionFor("15m", [])],
    });
    const board = buildIntradayBoard(data);
    expect(board.map((c) => c.symbol)).toEqual(["FOUR"]);
    expect(board[0]?.passedCount).toBe(4);
  });

  it("sorts by confidence desc, then hit count, then day rank, then symbol", () => {
    const rows5m = [
      matrixRow("LOW", "5m", { confidence: 71 }, { day_change_pct: 6, hit_count: 9 }),
      matrixRow("TOPB", "5m", { confidence: 90 }, { day_change_pct: 1, hit_count: 2 }),
      matrixRow("TOPA", "5m", { confidence: 90 }, { day_change_pct: 1, hit_count: 5 }),
    ];
    const rows15m = [
      matrixRow("TOPA", "15m", { confidence: 80 }),
      matrixRow("TOPB", "15m", { confidence: 80 }),
      matrixRow("LOW", "15m", { confidence: 80 }),
    ];
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [sectionFor("5m", rows5m), sectionFor("15m", rows15m)],
    });
    const board = buildIntradayBoard(data);
    // TOPA/TOPB tie on confidence 90 (best hits are the 5m ones); TOPA has more hits.
    expect(board.map((c) => c.symbol)).toEqual(["TOPA", "TOPB", "LOW"]);
    expect(board[0]?.dayChangeRank).not.toBeNull();
  });

  it("rangePos is gated to base hits only", () => {
    const base = matrixRow("BASE", "5m", {
      pattern_id: "consolidation",
      base_days: 40,
      range_pos: 62,
    });
    const nonBase = matrixRow("NONB", "5m", { range_pos: 88 });
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [sectionFor("5m", [base, nonBase]), sectionFor("15m", [])],
    });
    const board = buildIntradayBoard(data);
    expect(board.find((c) => c.symbol === "BASE")?.rangePos).toBe(62);
    expect(board.find((c) => c.symbol === "NONB")?.rangePos).toBeNull();
  });

  it("a candidate whose best hit is bearish can still pass on the other five", () => {
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [
        sectionFor("5m", [matrixRow("AAA", "5m", { direction: "bearish" })]),
        sectionFor("15m", [matrixRow("AAA", "15m", { direction: "bearish" })]),
      ],
    });
    const board = buildIntradayBoard(data);
    expect(board).toHaveLength(1);
    expect(board[0]?.passedCount).toBe(5);
    expect(board[0]?.criteria.find((c) => c.id === "bullish")?.passed).toBe(false);
  });
});

describe("dayChangePercentile", () => {
  it("ranks by position among the sorted day changes", () => {
    const sorted = [0, 1, 2, 3, 4];
    expect(dayChangePercentile(sorted, 0)).toBe(0);
    expect(dayChangePercentile(sorted, 4)).toBe(100);
    expect(dayChangePercentile(sorted, 2)).toBeCloseTo(50, 10);
    expect(dayChangePercentile([2], 2)).toBe(100);
    expect(dayChangePercentile([], 2)).toBeNull();
    expect(dayChangePercentile(sorted, null)).toBeNull();
  });
});

describe("filter / count / cap", () => {
  it("counts TF presence over the board and filters without touching criteria", () => {
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [
        sectionFor("5m", [
          matrixRow("BOTH", "5m"),
          matrixRow("ONLY5", "5m", { volume_confirmed: false, bars_ago: 9, confidence: 60 }),
        ]),
        sectionFor("15m", [
          matrixRow("BOTH", "15m"),
          matrixRow("ONLY15", "15m", { volume_confirmed: false, bars_ago: 9, confidence: 60 }),
        ]),
      ],
    });
    // ONLY5/ONLY15 pass only score-off... they fail fresh+score+volume; bullish+dayBand = 2 → off board.
    const board = buildIntradayBoard(data);
    expect(board.map((c) => c.symbol)).toEqual(["BOTH"]);
    expect(countIntradayBoard(board)).toEqual({ all: 1, "5m": 1, "15m": 1, both: 1 });
    expect(filterIntradayBoard(board, "both").map((c) => c.symbol)).toEqual(["BOTH"]);
    expect(filterIntradayBoard(board, "all")).toHaveLength(1);
  });

  it("caps at 60 by default and respects an explicit limit", () => {
    const rows = Array.from({ length: 70 }, (_, i) =>
      matrixRow(`S${String(i).padStart(2, "0")}`, "5m", { confidence: 90 }),
    );
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [sectionFor("5m", rows), sectionFor("15m", [])],
    });
    const board = buildIntradayBoard(data);
    expect(board).toHaveLength(70);
    expect(capIntradayBoard(board)).toHaveLength(INTRADAY_MAX_ROWS);
    expect(capIntradayBoard(board, 3)).toHaveLength(3);
    expect(capIntradayBoard(board, -1)).toHaveLength(0);
  });
});

describe("settings parser", () => {
  it("accepts only known TF filter ids", () => {
    expect(parseIntradayBoardSettings({ filter: "both" })).toEqual({ filter: "both" });
    expect(parseIntradayBoardSettings({ filter: "5m" })).toEqual({ filter: "5m" });
    expect(parseIntradayBoardSettings({ filter: "bogus" })).toEqual({});
    expect(parseIntradayBoardSettings({ filter: 3 })).toEqual({});
    expect(parseIntradayBoardSettings(null)).toEqual({});
  });

  it("serializes to a one-key patch that parses back", () => {
    const patch = serializeIntradayBoardSettings({ filter: "15m" });
    expect(patch).toEqual({ filter: "15m" });
    expect(parseIntradayBoardSettings(patch)).toEqual({ filter: "15m" });
  });
});
