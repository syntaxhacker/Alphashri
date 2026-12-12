// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import type { PatternHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import {
  buildTfColumnsUnion,
  PatternTfColumnsMatrix,
  TF_COLUMNS_ROW_CAP,
  type PatternTfColumnsSection,
} from "./PatternTfColumnsMatrix";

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

function makeRow(symbol: string, hits: PatternHitDTO[], name: string | null = `${symbol} Corp`): PatternMatrixRow {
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

function section(timeframe: string, rows: PatternMatrixRow[], extra: Partial<PatternTfColumnsSection> = {}): PatternTfColumnsSection {
  return { timeframe, label: timeframe, rows, count: rows.length, loading: false, error: null, ...extra };
}

describe("PatternTfColumnsMatrix", () => {
  afterEach(() => cleanup());

  test("union order is first-appearance across sections then rows", () => {
    const sections = [
      section("5m", [makeRow("BBB", [makeHit({ symbol: "BBB" })]), makeRow("AAA", [makeHit({ symbol: "AAA" })])]),
      section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })]), makeRow("CCC", [makeHit({ symbol: "CCC", timeframe: "1D" })])]),
    ];
    expect(buildTfColumnsUnion(sections).map((r) => r.symbol)).toEqual(["BBB", "AAA", "CCC"]);
  });

  test("renders TF column headers and stacked chips per symbol×TF cell, empty cells dashed", () => {
    const hitA5 = makeHit({ id: 11, symbol: "AAA", timeframe: "5m", pattern_name: "Double Bottom" });
    const hitA5b = makeHit({ id: 12, symbol: "AAA", timeframe: "5m", pattern_name: "Falling Wedge", direction: "bearish" });
    const hitA1d = makeHit({ id: 13, symbol: "AAA", timeframe: "1D", pattern_name: "Head and Shoulders" });
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [makeRow("AAA", [hitA5, hitA5b])]),
          section("1D", [makeRow("AAA", [hitA1d])]),
          section("15m", []),
        ]}
        onSelect={vi.fn()}
      />
    ));

    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveTextContent("5m");
    expect(screen.getByTestId("patterns-tfcol-1D")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcol-15m")).toBeInTheDocument();
    // One matrix, no stacked section headers.
    expect(screen.queryAllByTestId(/^patterns-matrix-all-section-/)).toHaveLength(0);

    const cell5m = screen.getByTestId("patterns-tfcell-AAA-5m");
    // Multi-hit cell stacks 2 chips.
    expect(within(cell5m).getAllByRole("button")).toHaveLength(2);
    expect(cell5m).toHaveTextContent("Double Bottom");
    expect(cell5m).toHaveTextContent("Falling Wedge");
    // Direction glyph + sr-only label, full name in title/aria.
    expect(within(cell5m).getAllByRole("button")[0]).toHaveAttribute("aria-label", expect.stringContaining("Double Bottom"));
    expect(screen.getByTestId("patterns-tfcell-AAA-15m")).toHaveTextContent("·");
    expect(within(screen.getByTestId("patterns-tfcell-AAA-15m")).queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByTestId("patterns-tfcol-row-AAA")).toHaveTextContent("AAA Corp");
  });

  test("every row renders a symbol avatar (logo img or initials fallback) in the symbol cell", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA" })]), makeRow("BBB", [makeHit({ symbol: "BBB" })], null)]),
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    for (const symbol of ["AAA", "BBB"]) {
      const rowEl = screen.getByTestId(`patterns-tfcol-row-${symbol}`);
      const avatar = within(rowEl).getByTestId("symbol-avatar");
      expect(avatar).toHaveAttribute("data-symbol", symbol);
      const img = avatar.querySelector("img");
      const isLogoOrFallback = (img !== null && img.getAttribute("alt") === symbol) || avatar.getAttribute("data-fallback") === "initials";
      expect(isLogoOrFallback).toBe(true);
    }
    // Row name carried by the union reaches the avatar title (PatternListView pattern).
    expect(within(screen.getByTestId("patterns-tfcol-row-AAA")).getByTestId("symbol-avatar")).toHaveAttribute("title", "AAA Corp");
  });

  test("clicking a chip selects that hit with its column timeframe", () => {
    const onSelect = vi.fn();
    const hit1d = makeHit({ id: 21, symbol: "AAA", timeframe: "1D", pattern_name: "Cup and Handle" });
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", [makeRow("AAA", [makeHit({ id: 20 })])]), section("1D", [makeRow("AAA", [hit1d])])]}
        onSelect={onSelect}
      />
    ));
    fireEvent.click(within(screen.getByTestId("patterns-tfcell-AAA-1D")).getByRole("button"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBe(hit1d);
    expect(onSelect.mock.calls[0][0].timeframe).toBe("1D");
  });

  test("errored column shows dash cells, failed header title, and keeps error+retry surface", () => {
    const onRetrySection = vi.fn();
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [], { error: "5m boom" }),
          section("1D", [makeRow("AAA", [makeHit({ timeframe: "1D" })])]),
        ]}
        onSelect={vi.fn()}
        onRetrySection={onRetrySection}
      />
    ));
    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveAttribute("title", expect.stringContaining("failed"));
    expect(screen.getByTestId("patterns-tfcell-AAA-5m")).toHaveTextContent("—");
    expect(screen.getByTestId("patterns-matrix-all-error-5m")).toHaveTextContent("Patterns could not be loaded. Try again.");
    fireEvent.click(screen.getByTestId("patterns-matrix-all-retry-5m"));
    expect(onRetrySection).toHaveBeenCalledWith("5m");
    // Healthy column still renders its chip.
    expect(within(screen.getByTestId("patterns-tfcell-AAA-1D")).getByRole("button")).toBeInTheDocument();
  });

  test("empty union renders existing empty copy, not a blank matrix; loading renders skeleton", () => {
    const { unmount } = render(() => (
      <PatternTfColumnsMatrix sections={[section("5m", []), section("1D", [])]} onSelect={vi.fn()} />
    ));
    expect(screen.getByTestId("patterns-matrix-all-empty")).toHaveTextContent("No patterns match the current filters.");
    expect(screen.queryByTestId("patterns-tfcol-5m")).not.toBeInTheDocument();
    unmount();

    render(() => (
      <PatternTfColumnsMatrix sections={[section("5m", [], { loading: true })]} onSelect={vi.fn()} />
    ));
    expect(screen.getByTestId("patterns-matrix-all-loading")).toBeInTheDocument();
  });

  test("all sections failed renders errors only, no matrix table", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", [], { error: "boom5" }), section("1D", [], { error: "boom1d" })]}
        onSelect={vi.fn()}
        onRetrySection={vi.fn()}
      />
    ));
    expect(screen.getByTestId("patterns-matrix-all-errors")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-matrix-all-error-5m")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcol-5m")).not.toBeInTheDocument();
  });

  test("mounted rows are capped at the window and Show more extends it", () => {
    const rows = Array.from({ length: TF_COLUMNS_ROW_CAP + 5 }, (_, i) =>
      makeRow(`S${i}`, [makeHit({ id: 100 + i, symbol: `S${i}` })]),
    );
    render(() => <PatternTfColumnsMatrix sections={[section("5m", rows)]} onSelect={vi.fn()} />);
    expect(screen.queryAllByTestId(/^patterns-tfcol-row-/)).toHaveLength(TF_COLUMNS_ROW_CAP);
    fireEvent.click(screen.getByTestId("patterns-tfcol-show-more"));
    expect(screen.queryAllByTestId(/^patterns-tfcol-row-/)).toHaveLength(TF_COLUMNS_ROW_CAP + 5);
  });
});
