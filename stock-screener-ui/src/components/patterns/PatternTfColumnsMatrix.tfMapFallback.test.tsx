// @vitest-environment happy-dom
/**
 * TF-columns cells must never go blank while the backend's per-TF cell map has
 * an entry: the slim `hits` list can be narrower than `timeframes` (cap,
 * filtering, history), and the map is the authoritative cell.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@solidjs/testing-library";
import type {
  PatternMatrixCell,
  PatternMatrixHitDTO,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import {
  PatternTfColumnsMatrix,
  type PatternTfColumnsSection,
} from "./PatternTfColumnsMatrix";

function makeHit(overrides: Partial<PatternMatrixHitDTO> = {}): PatternMatrixHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: "AAA Corp",
    timeframe: "15m",
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-01-01",
    end_date: "2026-02-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 3,
    volume_confirmed: true,
    range_pos: null,
    to_52w_high: null,
    trigger_upper: null,
    trigger_lower: null,
    pct_to_trigger: null,
    display_status: null,
    ...overrides,
  };
}

function makeCell(overrides: Partial<PatternMatrixCell> = {}): PatternMatrixCell {
  return {
    direction: "bullish",
    status: "confirmed",
    count: 2,
    confidence: 77,
    patterns: ["Falling Wedge"],
    best_id: 42,
    ...overrides,
  };
}

function makeRow(overrides: Partial<PatternMatrixRow> = {}): PatternMatrixRow {
  return {
    symbol: "AAA",
    name: "AAA Corp",
    ltp: 100,
    day_change_pct: 1,
    timeframes: {},
    hits: [],
    best: null,
    hit_count: 0,
    ...overrides,
  };
}

function section(timeframe: string, rows: PatternMatrixRow[]): PatternTfColumnsSection {
  return { timeframe, label: timeframe, rows, count: rows.length, loading: false, error: null };
}

describe("PatternTfColumnsMatrix cell-map fallback", () => {
  afterEach(() => cleanup());

  test("a row with a TF cell but no matching hit still paints the cell's best hit", () => {
    const hit15m = makeHit({ id: 42, timeframe: "15m" });
    const row = makeRow({
      hits: [hit15m],
      best: hit15m,
      timeframes: { "1D": makeCell({ best_id: 42 }) },
    });
    render(() => (
      <PatternTfColumnsMatrix sections={[section("1D", [row])]} onSelect={vi.fn()} />
    ));

    expect(
      within(screen.getByTestId("patterns-tfcell-AAA-1D")).getByRole("button"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcol-1D")).toHaveTextContent("1D · 1");
  });

  test("a cell with no resolvable hit renders from direction/status/count", () => {
    const row = makeRow({
      timeframes: {
        "1D": makeCell({
          best_id: null,
          direction: "bearish",
          status: "forming",
          count: 4,
          confidence: 61,
          patterns: ["Head & Shoulders"],
        }),
      },
    });
    render(() => (
      <PatternTfColumnsMatrix sections={[section("1D", [row])]} onSelect={vi.fn()} />
    ));

    const cell = screen.getByTestId("patterns-tfcell-AAA-1D");
    expect(within(cell).getByRole("button")).toBeInTheDocument();
    expect(cell).toHaveTextContent("Head & Shoulders");
  });

  test("best_id resolves against row.best when the hit is not in hits", () => {
    const best = makeHit({ id: 9, timeframe: "5m", pattern_name: "W Pattern" });
    const row = makeRow({
      hits: [makeHit({ id: 7, timeframe: "5m" })],
      best,
      timeframes: { "1D": makeCell({ best_id: 9 }) },
    });
    render(() => (
      <PatternTfColumnsMatrix sections={[section("1D", [row])]} onSelect={vi.fn()} />
    ));

    expect(
      within(screen.getByTestId("patterns-tfcell-AAA-1D")).getByRole("button"),
    ).toHaveTextContent("W Pattern");
  });

  test("an exact hit still wins over the cell fallback", () => {
    const hit1d = makeHit({ id: 5, timeframe: "1D", pattern_name: "Cup & Handle" });
    const row = makeRow({
      hits: [hit1d],
      best: hit1d,
      timeframes: { "1D": makeCell({ best_id: 42 }) },
    });
    render(() => (
      <PatternTfColumnsMatrix sections={[section("1D", [row])]} onSelect={vi.fn()} />
    ));

    const chips = within(screen.getByTestId("patterns-tfcell-AAA-1D")).getAllByRole("button");
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent("Cup & Handle");
  });
});
