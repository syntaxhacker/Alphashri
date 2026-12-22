// @vitest-environment happy-dom
/**
 * Matrix loading honesty: the first load paints a matrix-shaped skeleton (not
 * the single-chart one) with one busy status, and a loading column announces
 * itself once in its header instead of repeating per empty cell.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@solidjs/testing-library";
import type { PatternHitDTO, PatternMatrixHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import { PatternTfColumnsMatrix, type PatternTfColumnsSection } from "./PatternTfColumnsMatrix";

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: "AAA Corp",
    timeframe: "5m",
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
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

function makeRow(
  symbol: string,
  hits: PatternMatrixHitDTO[],
  name: string | null = `${symbol} Corp`,
): PatternMatrixRow {
  return {
    symbol,
    name,
    ltp: 100,
    day_change_pct: 1,
    timeframes: {},
    hits,
    best: hits[0] ?? null,
    hit_count: hits.length,
  };
}

function section(
  timeframe: string,
  rows: PatternMatrixRow[],
  extra: Partial<PatternTfColumnsSection> = {},
): PatternTfColumnsSection {
  return { timeframe, label: timeframe, rows, count: rows.length, loading: false, error: null, ...extra };
}

afterEach(cleanup);

describe("PatternTfColumnsMatrix loading", () => {
  test("the first load is a busy matrix skeleton, never the chart skeleton", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", [], { loading: true }), section("1D", [], { loading: true })]}
        onSelect={vi.fn()}
      />
    ));

    const loading = screen.getByTestId("patterns-matrix-all-loading");
    expect(loading).toHaveAttribute("role", "status");
    expect(loading).toHaveAttribute("aria-busy", "true");
    expect(loading).toHaveAccessibleName("Loading pattern matrix");
    expect(within(loading).getByTestId("patterns-matrix-loading-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-chart-loading")).not.toBeInTheDocument();
  });

  test("a loading column is announced once in its header, not in every empty cell", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [makeRow("AAA", [])], { loading: true }),
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));

    const header = screen.getByTestId("patterns-tfcol-5m");
    expect(header).toHaveTextContent("5m · …");
    expect(within(header).getByText("5m loading")).toBeInTheDocument();

    const cell = screen.getByTestId("patterns-tfcell-AAA-5m");
    expect(cell).toHaveTextContent("…");
    // The old per-cell sr-only copy would repeat once per row × loading column.
    expect(screen.queryByText("loading patterns on this timeframe")).toBeNull();
  });

  test("a settled column keeps the dot and the real count", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [makeRow("BBB", [makeHit({ symbol: "BBB" })])]),
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));

    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveTextContent("5m · 1");
    // AAA has no 5m row: a settled miss reads as the neutral dot.
    expect(screen.getByTestId("patterns-tfcell-AAA-5m")).toHaveTextContent("·");
    expect(screen.queryByText("5m loading")).toBeNull();
  });
});
