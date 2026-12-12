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

  test("union order is first-appearance across (reversed display) sections then rows", () => {
    // The component passes its reversed display sections here, so symbols
    // with higher-timeframe hits surface first.
    const sections = [
      section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })]), makeRow("CCC", [makeHit({ symbol: "CCC", timeframe: "1D" })])]),
      section("5m", [makeRow("BBB", [makeHit({ symbol: "BBB" })]), makeRow("AAA", [makeHit({ symbol: "AAA" })])]),
    ];
    expect(buildTfColumnsUnion(sections).map((r) => r.symbol)).toEqual(["AAA", "CCC", "BBB"]);
  });

  test("columns render in reverse registry order (1M first, 1m last) after the sticky Symbol column", () => {
    const row = (tf: string) => makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: tf })]);
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("1m", [row("1m")]),
          section("5m", [row("5m")]),
          section("1D", [row("1D")]),
          section("1W", [row("1W")]),
          section("1M", [row("1M")]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    const headers = screen.getAllByRole("columnheader");
    expect(headers[0]).toHaveTextContent("Symbol");
    expect(headers.slice(1).map((h) => h.getAttribute("data-testid"))).toEqual([
      "patterns-tfcol-1M",
      "patterns-tfcol-1W",
      "patterns-tfcol-1D",
      "patterns-tfcol-5m",
      "patterns-tfcol-1m",
    ]);
  });

  test("union rows follow reversed sections (higher-timeframe symbols first) and cells still map by timeframe key", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [makeRow("BBB", [makeHit({ symbol: "BBB" })]), makeRow("AAA", [makeHit({ symbol: "AAA" })])]),
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })]), makeRow("CCC", [makeHit({ symbol: "CCC", timeframe: "1D" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.queryAllByTestId(/^patterns-tfcol-row-/).map((el) => el.getAttribute("data-testid"))).toEqual([
      "patterns-tfcol-row-AAA",
      "patterns-tfcol-row-CCC",
      "patterns-tfcol-row-BBB",
    ]);
    // Data mapping by timeframe key is unchanged by the display reversal.
    expect(within(screen.getByTestId("patterns-tfcell-AAA-1D")).getByRole("button")).toBeInTheDocument();
    expect(within(screen.getByTestId("patterns-tfcell-BBB-5m")).getByRole("button")).toBeInTheDocument();
  });

  test("error strip order follows the reversed columns", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("1m", [], { error: "1m boom" }),
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA" })])]),
          section("1M", [], { error: "1M boom" }),
        ]}
        onSelect={vi.fn()}
        onRetrySection={vi.fn()}
      />
    ));
    expect(
      [...document.querySelectorAll('[data-testid^="patterns-matrix-all-error-"]')].map((el) =>
        el.getAttribute("data-testid"),
      ),
    ).toEqual(["patterns-matrix-all-error-1M", "patterns-matrix-all-error-1m"]);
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
    // 15m has zero hits across the union: hidden by default, toggle reveals it.
    expect(screen.queryByTestId("patterns-tfcol-15m")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcolumns-toggle-empty")).toHaveTextContent("Show empty TFs (1)");
    // One matrix, no stacked section headers.
    expect(screen.queryAllByTestId(/^patterns-matrix-all-section-/)).toHaveLength(0);

    const cell5m = screen.getByTestId("patterns-tfcell-AAA-5m");
    // Multi-hit cell stacks 2 chips.
    expect(within(cell5m).getAllByRole("button")).toHaveLength(2);
    expect(cell5m).toHaveTextContent("Double Bottom");
    expect(cell5m).toHaveTextContent("Falling Wedge");
    // Direction glyph + sr-only label, full name in title/aria.
    expect(within(cell5m).getAllByRole("button")[0]).toHaveAttribute("aria-label", expect.stringContaining("Double Bottom"));

    fireEvent.click(screen.getByTestId("patterns-tfcolumns-toggle-empty"));
    expect(screen.getByTestId("patterns-tfcol-15m")).toBeInTheDocument();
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

  test("visible headers carry the per-TF symbol-with-hits count", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
          section("1D", [
            makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })]),
            makeRow("BBB", [makeHit({ symbol: "BBB", timeframe: "1D" })]),
          ]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.getByTestId("patterns-tfcol-1D")).toHaveTextContent("1D · 2");
    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveTextContent("5m · 1");
  });

  test("zero-hit TF column is absent by default; toggle reveals it, chip click still works, toggle re-hides", () => {
    const onSelect = vi.fn();
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("15m", []),
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })])]),
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
        ]}
        onSelect={onSelect}
      />
    ));
    expect(screen.queryByTestId("patterns-tfcol-15m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcell-AAA-15m")).not.toBeInTheDocument();
    const toggle = screen.getByTestId("patterns-tfcolumns-toggle-empty");
    expect(toggle).toHaveTextContent("Show empty TFs (1)");
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(toggle);
    expect(screen.getByTestId("patterns-tfcol-15m")).toBeInTheDocument();
    expect(toggle).toHaveTextContent("Hide empty TFs");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    // The revealed empty column shows the dash cell (no chip to click there);
    // a populated chip still selects after the toggle.
    expect(screen.getByTestId("patterns-tfcell-AAA-15m")).toHaveTextContent("·");
    fireEvent.click(within(screen.getByTestId("patterns-tfcell-AAA-5m")).getByRole("button"));
    expect(onSelect).toHaveBeenCalledTimes(1);

    fireEvent.click(toggle);
    expect(screen.queryByTestId("patterns-tfcol-15m")).not.toBeInTheDocument();
  });

  test("no toggle when every column is populated; legend explains glyphs and the empty dot", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.queryByTestId("patterns-tfcolumns-toggle-empty")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcolumns-legend")).toHaveTextContent("Bullish");
    expect(screen.getByTestId("patterns-tfcolumns-legend")).toHaveTextContent("no pattern on that timeframe");
  });

  test("daily/intraday divider lands on the first intraday column (header and cells)", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })])]),
          section("1W", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1W" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    // Reversed visible order is 1W, 1D, 5m — divider on 5m only.
    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveAttribute("data-tf-group-start", "true");
    expect(screen.getByTestId("patterns-tfcol-5m").className).toContain("border-l-2");
    expect(screen.getByTestId("patterns-tfcol-1D")).not.toHaveAttribute("data-tf-group-start");
    expect(screen.getByTestId("patterns-tfcell-AAA-5m")).toHaveAttribute("data-tf-group-start", "true");
    expect(screen.getByTestId("patterns-tfcell-AAA-1D")).not.toHaveAttribute("data-tf-group-start");
  });

  test("divider moves to the first visible intraday column when daily columns are hidden", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("15m", []),
          section("1D", []),
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.getByTestId("patterns-tfcolumns-toggle-empty")).toHaveTextContent("Show empty TFs (2)");
    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveAttribute("data-tf-group-start", "true");
    expect(screen.getByTestId("patterns-tfcell-AAA-5m")).toHaveAttribute("data-tf-group-start", "true");
  });

  test("errored column stays visible by default and carries no hit count", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [], { error: "boom" }),
          section("1D", [makeRow("AAA", [makeHit({ timeframe: "1D" })])]),
        ]}
        onSelect={vi.fn()}
        onRetrySection={vi.fn()}
      />
    ));
    const header = screen.getByTestId("patterns-tfcol-5m");
    expect(header).toBeInTheDocument();
    expect(header).toHaveTextContent("5m");
    expect(header.textContent).not.toContain("· 0");
    expect(screen.queryByTestId("patterns-tfcolumns-toggle-empty")).not.toBeInTheDocument();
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
