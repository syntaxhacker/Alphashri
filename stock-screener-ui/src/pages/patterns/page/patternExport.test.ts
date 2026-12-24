import { describe, expect, test } from "vitest";
import type { PatternHitDTO, PatternMatrixHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import { selectPatternExportHits, type PatternExportState } from "./patternExport";

function hit(id: number, symbol: string): PatternHitDTO {
  return {
    id,
    symbol,
    name: symbol,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 70,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 110,
    bars_ago: 1,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
  };
}

function matrixHit(id: number, symbol: string, timeframe: string): PatternMatrixHitDTO {
  const { trendlines: _trendlines, notes: _notes, ...slim } = hit(id, symbol);
  return { ...slim, timeframe };
}

function matrixRow(symbol: string, hits: PatternMatrixHitDTO[]): PatternMatrixRow {
  return {
    symbol,
    name: symbol,
    ltp: 100,
    day_change_pct: 1,
    timeframes: {},
    hits,
    best: hits[0] ?? null,
    hit_count: hits.length,
  };
}

function state(overrides: Partial<PatternExportState> = {}): PatternExportState {
  return {
    matrixAllActive: false,
    view: "list",
    matrixAllSections: [],
    filteredLatest: [hit(1, "FEED")],
    filteredMatrixRows: [],
    listOrder: null,
    matrixOrder: null,
    gridOrder: null,
    ...overrides,
  };
}

describe("selectPatternExportHits", () => {
  test("list view prefers the sorted rendered order over the unfiltered feed order", () => {
    const sorted = [hit(2, "SORTED_FIRST"), hit(1, "SORTED_SECOND")];
    const rows = selectPatternExportHits(
      state({ filteredLatest: [hit(1, "FEED_ORDER")], listOrder: sorted }),
    );
    expect(rows).toEqual(sorted);
  });

  test("falls back to the filtered page rows before the table emits an order", () => {
    const feed = [hit(1, "FEED")];
    expect(selectPatternExportHits(state({ filteredLatest: feed }))).toEqual(feed);
  });

  test("matrix view exports the matrix table's visible filtered+sorted rows", () => {
    const visible = [
      matrixRow("AAA", [matrixHit(2, "AAA", "1D")]),
      matrixRow("BBB", [matrixHit(3, "BBB", "1D")]),
    ];
    const rows = selectPatternExportHits(
      state({
        view: "matrix",
        filteredMatrixRows: [matrixRow("UNSORTED", [matrixHit(9, "UNSORTED", "1D")])],
        matrixOrder: visible,
      }),
    );
    expect(rows.map((row) => row.symbol)).toEqual(["AAA", "BBB"]);
  });

  test("grid view exports the locally filtered/sorted cards", () => {
    const gridOrder = [hit(2, "LIVE"), hit(1, "AGED")];
    const rows = selectPatternExportHits(
      state({
        view: "grid",
        filteredLatest: [hit(1, "AGED"), hit(2, "LIVE"), hit(3, "HIDDEN")],
        gridOrder,
      }),
    );
    expect(rows).toEqual(gridOrder);
  });

  test("all-timeframes flattens rendered sections in registry order", () => {
    const sections = [
      { rows: [matrixRow("AAA", [matrixHit(1, "AAA", "1D")])] },
      { rows: [matrixRow("BBB", [matrixHit(2, "BBB", "15m"), matrixHit(3, "BBB", "15m")])] },
    ];
    const rows = selectPatternExportHits(
      state({ matrixAllActive: true, matrixAllSections: sections, view: "grid" }),
    );
    expect(rows.map((row) => row.id)).toEqual([1, 2, 3]);
  });
});
