import { describe, expect, it } from "vitest";
import type {
  PatternHitDTO,
  PatternMatrixResponse,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import type { MarketRow } from "@/types/marketScreener";
import { buildIntradayMatrixData, type IntradayMatrixData, type IntradayTf } from "./intradayMatrix";
import {
  INTRADAY_PATTERNS_MAX_ROWS,
  capIntradayPatternRows,
  countIntradayPatternRows,
  filterIntradayPatternRows,
  flattenIntradayHits,
  intradayPatternTimeLabel,
  parseIntradayPatternsSettings,
  serializeIntradayPatternsSettings,
} from "./intradayPatternRows";

function makeHit(over: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "LEAD",
    name: "Lead Ltd",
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

function payloadFor(tf: IntradayTf, rows: PatternMatrixRow[]): PatternMatrixResponse {
  return {
    universe: "nifty500",
    timeframes: [tf],
    rows,
    data_through: "2026-12-12T10:00:00+05:30",
  } as PatternMatrixResponse;
}

function dataFrom(
  sections: Partial<Record<IntradayTf, PatternMatrixRow[]>>,
  snapshotRows: MarketRow[] = [],
): IntradayMatrixData {
  return buildIntradayMatrixData({
    universe: "nifty500",
    sections: (Object.entries(sections) as [IntradayTf, PatternMatrixRow[]][]).map(
      ([tf, rows]) => ({
        timeframe: tf,
        data: payloadFor(tf, rows),
        error: null,
        loading: false,
      }),
    ),
    snapshotRows,
  });
}

/** Hand-merged symbol: builder inputs that `buildIntradayMatrixData` cannot produce. */
function mergedWith(
  symbol: string,
  byTfHits: Partial<Record<IntradayTf, PatternHitDTO | null>>,
  over: Record<string, unknown> = {},
) {
  const section = (hit: PatternHitDTO | null) => ({
    present: hit !== null,
    row: null,
    cell: null,
    latestHit: hit,
    hits: hit ? [hit] : [],
  });
  return {
    symbol,
    name: null,
    ltp: null,
    dayChangePct: null,
    hitCount: 0,
    byTf: { "5m": section(byTfHits["5m"] ?? null), "15m": section(byTfHits["15m"] ?? null) },
    has5m: (byTfHits["5m"] ?? null) !== null,
    has15m: (byTfHits["15m"] ?? null) !== null,
    bestHit: byTfHits["5m"] ?? byTfHits["15m"] ?? null,
    bestTf: byTfHits["5m"] ? "5m" : byTfHits["15m"] ? "15m" : null,
    snapshot: null,
    ...over,
  };
}

const asData = (symbols: unknown[]): IntradayMatrixData =>
  ({ symbols } as unknown as IntradayMatrixData);

describe("flattenIntradayHits — merge across TFs", () => {
  it("All unions both TFs: a both-TF symbol yields one row per TF with both symbolTfs", () => {
    const data = dataFrom({
      "5m": [matrixRow("BOTH", "5m", { confidence: 90, pattern_name: "Flag" })],
      "15m": [
        matrixRow("BOTH", "15m", { confidence: 80, pattern_name: "Flag" }),
        matrixRow("ONLY15", "15m", { confidence: 70 }),
      ],
    });
    const all = flattenIntradayHits(data, "all");
    expect(all.map((r) => `${r.symbol}-${r.tf}`)).toEqual(["BOTH-5m", "BOTH-15m", "ONLY15-15m"]);
    expect(all[0]?.symbolTfs).toEqual(["5m", "15m"]);
    expect(all[1]?.symbolTfs).toEqual(["5m", "15m"]);
    expect(all[2]?.symbolTfs).toEqual(["15m"]);

    expect(flattenIntradayHits(data, "5m").map((r) => r.tf)).toEqual(["5m"]);
    expect(flattenIntradayHits(data, "15m").map((r) => r.symbol)).toEqual(["BOTH", "ONLY15"]);
    expect(countIntradayPatternRows(all)).toEqual({ all: 3, "5m": 1, "15m": 2 });
    expect(filterIntradayPatternRows(all, "5m")).toHaveLength(1);
  });

  it("dedupes symbol+pattern+TF to the rank winner, but keeps the same pattern on the other TF", () => {
    const worse = mergedWith("DUPE", {
      "5m": makeHit({ id: 1, symbol: "DUPE", confidence: 60, bars_ago: 9 }),
    });
    const better = mergedWith("DUPE", {
      "5m": makeHit({ id: 2, symbol: "DUPE", confidence: 60, bars_ago: 1 }),
      "15m": makeHit({ id: 3, symbol: "DUPE", timeframe: "15m", confidence: 60, bars_ago: 1 }),
    });
    const rows = flattenIntradayHits(asData([worse, better]), "all");
    expect(rows.map((r) => `${r.symbol}-${r.tf}-#${r.hit.id}`)).toEqual([
      "DUPE-5m-#2",
      "DUPE-15m-#3",
    ]);
  });

  it("TF chip comes from the source section, never from hit.timeframe", () => {
    const lyingHit = makeHit({ symbol: "SRC", timeframe: "15m", confidence: 88 });
    const rows = flattenIntradayHits(
      asData([mergedWith("SRC", { "5m": lyingHit })]),
      "all",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tf).toBe("5m");
    expect(rows[0]?.key).toBe("SRC-5m");
  });

  it("skips symbols whose cell has no slim hit to show", () => {
    const bareRow = matrixRow("BARE", "5m", {}, { hits: [], best: null });
    bareRow.timeframes["5m"]!.best_id = null;
    const rows = flattenIntradayHits(dataFrom({ "5m": [bareRow] }), "all");
    expect(rows).toEqual([]);
  });
});

describe("flattenIntradayHits — sort and cap", () => {
  it("sorts confidence desc, then bars_ago asc, then symbol asc; nulls last", () => {
    const data = dataFrom({
      "5m": [
        matrixRow("ZZZ", "5m", { confidence: 80, bars_ago: 5 }),
        matrixRow("AAA", "5m", { confidence: 80, bars_ago: 5 }),
        matrixRow("MID", "5m", { confidence: 80, bars_ago: 1 }),
        matrixRow("TOP", "5m", { confidence: 95, bars_ago: 30 }),
        matrixRow("NONE", "5m", { confidence: null, bars_ago: 0 }),
        matrixRow("NOBARS", "5m", { confidence: 80, bars_ago: null }),
      ],
    });
    const rows = flattenIntradayHits(data, "all");
    expect(rows.map((r) => r.symbol)).toEqual(["TOP", "MID", "AAA", "ZZZ", "NOBARS", "NONE"]);
    expect(rows[5]?.confidence).toBeNull();
    expect(rows[5]?.scoreLabel).toBe("—");
    expect(rows[4]?.barsAgo).toBeNull();
  });

  it("caps at 60 by default and honours an explicit limit", () => {
    const many = Array.from({ length: 75 }, (_, i) =>
      mergedWith(`S${String(i).padStart(3, "0")}`, {
        "5m": makeHit({ id: i + 1, symbol: `S${String(i).padStart(3, "0")}`, confidence: 100 - i }),
      }),
    );
    const rows = flattenIntradayHits(asData(many), "all");
    expect(rows).toHaveLength(75);
    expect(capIntradayPatternRows(rows)).toHaveLength(INTRADAY_PATTERNS_MAX_ROWS);
    expect(capIntradayPatternRows(rows).at(-1)?.symbol).toBe("S059");
    expect(capIntradayPatternRows(rows, 3)).toHaveLength(3);
    expect(capIntradayPatternRows(rows, 0)).toEqual([]);
    expect(capIntradayPatternRows(rows, -1)).toEqual([]);
  });
});

describe("flattenIntradayHits — row field fallbacks", () => {
  it("joins company name and exchange from the snapshot when the matrix names neither", () => {
    const snapshot = {
      symbol: "JOIN",
      name: "Join Snapshot Co",
      exchange: "NSE",
    } as MarketRow;
    const data = dataFrom(
      {
        "5m": [
          matrixRow(
            "JOIN",
            "5m",
            { name: "Hit Name Co" },
            { name: null as unknown as string },
          ),
        ],
      },
      [snapshot],
    );
    const [row] = flattenIntradayHits(data, "all");
    expect(row?.name).toBe("Join Snapshot Co");
    expect(row?.exchange).toBe("NSE");
  });

  it("falls pattern name back to pattern_id, then a dash; direction glyphs follow the shared helper", () => {
    const rows = flattenIntradayHits(
      asData([
        mergedWith("PID", {
          "5m": makeHit({ symbol: "PID", pattern_name: "", pattern_id: "bull_flag", direction: "bearish" }),
        }),
        mergedWith("DNK", {
          "5m": makeHit({ symbol: "DNK", pattern_name: "", pattern_id: "", direction: "sideways" }),
        }),
      ]),
      "all",
    );
    const pid = rows.find((r) => r.symbol === "PID");
    const dnk = rows.find((r) => r.symbol === "DNK");
    expect(pid?.patternName).toBe("bull_flag");
    expect(pid?.patternId).toBe("bull_flag");
    expect(pid?.directionGlyph).toBe("▼");
    expect(pid?.directionLabel).toBe("Bearish");
    expect(dnk?.patternName).toBe("—");
    expect(dnk?.directionGlyph).toBe("◆");
    expect(dnk?.directionLabel).toBe("Unknown");
  });
});

describe("intradayPatternTimeLabel", () => {
  it("formats a timestamped end_date as HH:MM IST regardless of offset spelling", () => {
    expect(intradayPatternTimeLabel({ end_date: "2026-12-12T04:30:00Z", bars_ago: 2 })).toBe("10:00");
    expect(intradayPatternTimeLabel({ end_date: "2026-12-12T09:20:00", bars_ago: 6 })).toBe("09:20");
    expect(intradayPatternTimeLabel({ end_date: "2026-12-12T10:00:00+05:30", bars_ago: 0 })).toBe("10:00");
  });

  it("falls back to the bars-ago label when the stamp has no usable clock time", () => {
    expect(intradayPatternTimeLabel({ end_date: "not-a-date", bars_ago: 2 })).toBe("2b ago");
    expect(intradayPatternTimeLabel({ end_date: "2026-12-12", bars_ago: 3 })).toBe("3b ago");
    expect(intradayPatternTimeLabel({ end_date: "", bars_ago: 0 })).toBe("0b ago");
  });

  it("renders a dash when neither stamp nor bars are usable — never a fabricated time", () => {
    expect(intradayPatternTimeLabel({ end_date: "2026-12-12", bars_ago: null })).toBe("—");
    expect(intradayPatternTimeLabel({ end_date: "", bars_ago: -1 })).toBe("—");
    expect(intradayPatternTimeLabel({ end_date: "", bars_ago: 1.5 })).toBe("—");
    expect(intradayPatternTimeLabel({ end_date: "", bars_ago: Number.NaN })).toBe("—");
  });
});

describe("intraday patterns settings", () => {
  it("round-trips the persisted filter and drops anything else", () => {
    expect(serializeIntradayPatternsSettings({ filter: "15m" })).toEqual({ filter: "15m" });
    expect(parseIntradayPatternsSettings({ filter: "15m" })).toEqual({ filter: "15m" });
    expect(parseIntradayPatternsSettings({ filter: "both" })).toEqual({});
    expect(parseIntradayPatternsSettings({ filter: 5 })).toEqual({});
    expect(parseIntradayPatternsSettings(null)).toEqual({});
    expect(parseIntradayPatternsSettings("5m")).toEqual({});
  });
});
