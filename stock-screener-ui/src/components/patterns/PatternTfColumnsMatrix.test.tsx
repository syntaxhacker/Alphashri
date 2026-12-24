// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import type { PatternHitDTO, PatternMatrixHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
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

function makeRow(symbol: string, hits: PatternMatrixHitDTO[], name: string | null = `${symbol} Corp`): PatternMatrixRow {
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
    // The trailing spacer column absorbs leftover table width; it is not a TF.
    const spacer = screen.getByTestId("patterns-tfcolumns-scroll").querySelector('thead th[aria-hidden="true"]');
    expect(spacer).not.toBeNull();
    expect(spacer!.className).toContain("w-full");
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
    // Chip title appends the canonical display-status label, not raw status.
    expect(within(cell5m).getAllByRole("button")[0]).toHaveAttribute("title", "Double Bottom — CONFIRMED");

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
    const loading = screen.getByTestId("patterns-matrix-all-loading");
    expect(loading).toBeInTheDocument();
    expect(within(loading).getByTestId("patterns-matrix-loading-skeleton")).toBeInTheDocument();
    // The single-chart skeleton is not the matrix's loading shape.
    expect(screen.queryByTestId("patterns-chart-loading")).not.toBeInTheDocument();
  });

  test("restrictive empty renders subcopy and a working Clear-all inside the empty surface", () => {
    const onClearAllFilters = vi.fn();
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", []), section("1D", [])]}
        onSelect={vi.fn()}
        restrictiveEmpty
        onClearAllFilters={onClearAllFilters}
      />
    ));
    const empty = screen.getByTestId("patterns-matrix-all-empty");
    expect(empty).toHaveTextContent("No patterns match the current filters.");
    expect(empty).toHaveTextContent("Filters are hiding every timeframe.");
    // Scan stays in the toolbar: no duplicate Scan CTA in the empty surface.
    expect(within(empty).queryByRole("button", { name: /scan/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("patterns-matrix-all-empty-clear-all"));
    expect(onClearAllFilters).toHaveBeenCalledTimes(1);
  });

  test("empty union without restrictive filters keeps the bare copy and no Clear-all", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", []), section("1D", [])]}
        onSelect={vi.fn()}
        onClearAllFilters={vi.fn()}
      />
    ));
    const empty = screen.getByTestId("patterns-matrix-all-empty");
    expect(empty).toHaveTextContent("No patterns match the current filters.");
    expect(empty).not.toHaveTextContent("Filters are hiding every timeframe.");
    expect(screen.queryByTestId("patterns-matrix-all-empty-clear-all")).not.toBeInTheDocument();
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

  test("single error strip is labelled with its timeframe and bulk retry retries only that timeframe", () => {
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
    expect(screen.getByTestId("patterns-matrix-all-error-5m")).toHaveTextContent(
      "5m — Patterns could not be loaded. Try again.",
    );
    const bulk = screen.getByTestId("patterns-tfcolumns-retry-failed");
    expect(bulk).toHaveTextContent("Retry failed timeframes (1)");
    fireEvent.click(bulk);
    expect(onRetrySection.mock.calls.map((c) => c[0])).toEqual(["5m"]);
  });

  test("bulk retry calls retrySection for each failed timeframe only (healthy TFs untouched)", () => {
    const onRetrySection = vi.fn();
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("1m", [], { error: "1m boom" }),
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })])]),
          section("1M", [], { error: "1M boom" }),
        ]}
        onSelect={vi.fn()}
        onRetrySection={onRetrySection}
      />
    ));
    expect(screen.getByTestId("patterns-matrix-all-error-1M")).toHaveTextContent(
      "1M — Patterns could not be loaded. Try again.",
    );
    expect(screen.getByTestId("patterns-matrix-all-error-1m")).toHaveTextContent(
      "1m — Patterns could not be loaded. Try again.",
    );
    const bulk = screen.getByTestId("patterns-tfcolumns-retry-failed");
    expect(bulk).toHaveTextContent("Retry failed timeframes (2)");
    fireEvent.click(bulk);
    expect(onRetrySection.mock.calls.map((c) => c[0]).sort()).toEqual(["1M", "1m"]);
    // Per-section retries coexist with the bulk button.
    expect(screen.getByTestId("patterns-matrix-all-retry-1m")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-matrix-all-retry-1M")).toBeInTheDocument();
  });

  test("bulk retry prefers onRetryFailedSections when provided", () => {
    const onRetrySection = vi.fn();
    const onRetryFailedSections = vi.fn();
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [], { error: "boom" }),
          section("1D", [makeRow("AAA", [makeHit({ timeframe: "1D" })])]),
        ]}
        onSelect={vi.fn()}
        onRetrySection={onRetrySection}
        onRetryFailedSections={onRetryFailedSections}
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-tfcolumns-retry-failed"));
    expect(onRetryFailedSections).toHaveBeenCalledTimes(1);
    expect(onRetrySection).not.toHaveBeenCalled();
  });

  test("all-error surface shows legend, labelled rows and bulk retry, but no empty-TF toggle", () => {
    const onRetrySection = vi.fn();
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", [], { error: "boom5" }), section("1D", [], { error: "boom1d" })]}
        onSelect={vi.fn()}
        onRetrySection={onRetrySection}
      />
    ));
    expect(screen.getByTestId("patterns-tfcolumns-legend")).toHaveTextContent("Bullish");
    expect(screen.getByTestId("patterns-matrix-all-error-5m")).toHaveTextContent(
      "5m — Patterns could not be loaded. Try again.",
    );
    expect(screen.getByTestId("patterns-matrix-all-error-1D")).toHaveTextContent(
      "1D — Patterns could not be loaded. Try again.",
    );
    const bulk = screen.getByTestId("patterns-tfcolumns-retry-failed");
    expect(bulk).toHaveTextContent("Retry failed timeframes (2)");
    // Nothing is hidden in the all-error surface, so no toggle (correct absence).
    expect(screen.queryByTestId("patterns-tfcolumns-toggle-empty")).not.toBeInTheDocument();
    fireEvent.click(bulk);
    expect(onRetrySection.mock.calls.map((c) => c[0]).sort()).toEqual(["1D", "5m"]);
  });

  test("loading column header shows an ellipsis count instead of 0", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("15m", [], { loading: true }),
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    const header = screen.getByTestId("patterns-tfcol-15m");
    expect(header).toHaveTextContent("15m · …");
    expect(header.textContent).not.toContain("· 0");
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

  test("chips carry a freshness dot per bucket, canonical status in title, and a dashed failed border", () => {
    const cases = [
      { symbol: "AAA", name: "Fresh Pattern", overrides: { bars_ago: 1, status: "confirmed" as const }, bucket: "fresh", statusLabel: "CONFIRMED", failed: false },
      { symbol: "BBB", name: "Recent Pattern", overrides: { bars_ago: 5, status: "confirmed" as const }, bucket: "recent", statusLabel: "CONFIRMED", failed: false },
      { symbol: "CCC", name: "Stale Pattern", overrides: { bars_ago: 30, status: "confirmed" as const }, bucket: "stale", statusLabel: "CONFIRMED", failed: false },
      { symbol: "DDD", name: "Unknown Pattern", overrides: { bars_ago: Number.NaN, status: "confirmed" as const }, bucket: "unknown", statusLabel: "CONFIRMED", failed: false },
      { symbol: "EEE", name: "Forming Pattern", overrides: { bars_ago: 0, status: "forming" as const }, bucket: "fresh", statusLabel: "FORMING", failed: false },
      { symbol: "FFF", name: "Failed Pattern", overrides: { bars_ago: 1, status: "failed" as const }, bucket: "failed", statusLabel: "FAILED", failed: true },
    ];
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section(
            "5m",
            cases.map((c, i) =>
              makeRow(c.symbol, [makeHit({ id: 50 + i, symbol: c.symbol, timeframe: "5m", pattern_name: c.name, ...c.overrides })]),
            ),
          ),
        ]}
        onSelect={vi.fn()}
      />
    ));
    for (const c of cases) {
      const chip = within(screen.getByTestId(`patterns-tfcell-${c.symbol}-5m`)).getByRole("button");
      // Freshness dot (shared PatternFreshnessDot) present with the bucket.
      const dot = chip.querySelector(`[data-freshness="${c.bucket}"]`);
      expect(dot, `${c.symbol} dot`).not.toBeNull();
      expect(dot!.querySelector("span[aria-hidden='true']")).not.toBeNull();
      // Canonical status label rides the title, status data attr, and sr-only text.
      expect(chip).toHaveAttribute("title", `${c.name} — ${c.statusLabel}`);
      expect(chip).toHaveAttribute("data-status", c.overrides.status);
      expect([...chip.querySelectorAll(".sr-only")].map((el) => el.textContent)).toContain(
        c.statusLabel,
      );
      if (c.failed) {
        expect(chip).toHaveAttribute("data-failed", "true");
        // Failed bucket dot is the themed muted ink, and the chip border is
        // the error-token dashed cue, distinct from stale.
        const dotStyle = dot!.querySelector("span[aria-hidden='true']")!.getAttribute("style") ?? "";
        expect(dotStyle).toContain("var(--color-fin-text-muted)");
        expect(dotStyle).not.toContain("#9b9b9b");
        const chipStyle = chip.getAttribute("style") ?? "";
        expect(chipStyle).toMatch(/dashed/);
        expect(chipStyle).toContain("var(--ui-badge-negative-wash)");
        expect(chipStyle).toContain("var(--ui-badge-negative-main)");
      } else if (c.overrides.status === "forming") {
        expect(chip).not.toHaveAttribute("data-failed");
        expect(chip.getAttribute("style") ?? "").not.toMatch(/dashed/);
        expect(chip.getAttribute("style") ?? "").toContain("var(--ui-badge-info-wash)");
      } else {
        expect(chip).not.toHaveAttribute("data-failed");
        expect(chip.getAttribute("style") ?? "").not.toMatch(/dashed/);
        expect(chip.getAttribute("style") ?? "").toContain("var(--ui-badge-positive-wash)");
      }
    }
  });

  test("legend explains counts, divider and freshness dots; divider header titles intraday follow", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    const legend = screen.getByTestId("patterns-tfcolumns-legend");
    expect(legend).toHaveTextContent("N = symbols with a hit on that TF");
    expect(legend).toHaveTextContent("│ Daily | Intraday");
    expect(legend).toHaveTextContent("● fresh");
    expect(legend).toHaveTextContent("● recent");
    expect(legend).toHaveTextContent("● stale");
    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveAttribute("title", "Intraday timeframes follow");
    expect(screen.getByTestId("patterns-tfcol-1D")).not.toHaveAttribute("title", "Intraday timeframes follow");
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

  // Display columns are [1D, 5m]; union rows are AAA, CCC, BBB. AAA-5m stacks
  // two chips; CCC-5m and BBB-1D are empty cells (no chip to land on).
  function renderArrowGrid() {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("5m", [
            makeRow("AAA", [
              makeHit({ id: 31, symbol: "AAA", timeframe: "5m", pattern_name: "Double Bottom" }),
              makeHit({ id: 32, symbol: "AAA", timeframe: "5m", pattern_name: "Falling Wedge" }),
            ]),
            makeRow("BBB", [makeHit({ id: 33, symbol: "BBB", timeframe: "5m", pattern_name: "Flag" })]),
          ]),
          section("1D", [
            makeRow("AAA", [makeHit({ id: 34, symbol: "AAA", timeframe: "1D", pattern_name: "Cup and Handle" })]),
            makeRow("CCC", [makeHit({ id: 35, symbol: "CCC", timeframe: "1D", pattern_name: "Rectangle" })]),
          ]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    const chip = (symbol: string, tf: string, index = 0) =>
      within(screen.getByTestId(`patterns-tfcell-${symbol}-${tf}`)).getAllByRole("button")[index];
    return { chip };
  }

  test("arrow keys move chip focus by column and row, skipping empty cells", () => {
    const { chip } = renderArrowGrid();
    chip("AAA", "1D").focus();
    expect(document.activeElement).toBe(chip("AAA", "1D"));

    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(chip("AAA", "5m", 0));

    // Down walks the stacked chips in the cell before crossing rows.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(chip("AAA", "5m", 1));

    // Down from the last chip in the cell skips CCC's empty 5m cell to BBB.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(chip("BBB", "5m", 0));

    // Up skips the same empty cell and lands on AAA-5m's last (nearest) chip.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(chip("AAA", "5m", 1));

    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(chip("AAA", "5m", 0));

    // Left preserves the stack position, clamped to the target cell's chips.
    fireEvent.keyDown(chip("AAA", "5m", 1), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(chip("AAA", "1D", 0));

    // Down in the 1D column: CCC has a chip, BBB's 1D cell is empty (stays).
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(chip("CCC", "1D", 0));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(chip("CCC", "1D", 0));
  });

  test("Home/End jump to the first/last chip in the row; non-chip focus and modifiers are ignored", () => {
    const { chip } = renderArrowGrid();
    chip("AAA", "5m", 1).focus();

    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(chip("AAA", "1D", 0));

    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(chip("AAA", "5m", 1));

    // Ctrl+Arrow is not grid navigation (browser/OS chords stay untouched).
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft", ctrlKey: true });
    expect(document.activeElement).toBe(chip("AAA", "5m", 1));

    // Focus on the scroll region itself: arrows keep their scroll meaning.
    const region = screen.getByTestId("patterns-tfcolumns-scroll");
    region.focus();
    fireEvent.keyDown(region, { key: "ArrowRight" });
    expect(document.activeElement).toBe(region);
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

  test("cell overflow caps at 4 chips plus a non-clickable +N naming the hidden patterns", () => {
    const onSelect = vi.fn();
    const names = ["Alpha Pattern", "Bravo Pattern", "Charlie Pattern", "Delta Pattern", "Echo Pattern", "Foxtrot Pattern"];
    const hits = names.map((pattern_name, i) => makeHit({ id: 400 + i, symbol: "AAA", timeframe: "5m", pattern_name }));
    render(() => <PatternTfColumnsMatrix sections={[section("5m", [makeRow("AAA", hits)])]} onSelect={onSelect} />);
    const cell = screen.getByTestId("patterns-tfcell-AAA-5m");
    const chips = within(cell).getAllByRole("button");
    expect(chips).toHaveLength(4);
    expect(chips.map((chip) => chip.textContent)).toEqual(expect.arrayContaining(names.slice(0, 4).map((n) => expect.stringContaining(n))));
    // Visible chips keep their canonical title/aria under the cap.
    expect(chips[3]).toHaveAttribute("title", "Delta Pattern — CONFIRMED");
    expect(chips[3]).toHaveAttribute("aria-label", expect.stringContaining("Delta Pattern"));
    // Hidden patterns are capped out of the visible text.
    expect(cell.textContent).not.toContain("Echo Pattern");
    expect(cell.textContent).not.toContain("Foxtrot Pattern");
    const overflow = within(cell).getByText("+2");
    expect(overflow.tagName).toBe("SPAN");
    expect(overflow).toHaveAttribute("title", expect.stringContaining("+2 more"));
    expect(overflow).toHaveAttribute("title", expect.stringContaining("Echo Pattern"));
    expect(overflow).toHaveAttribute("title", expect.stringContaining("Foxtrot Pattern"));
    expect(overflow).toHaveAttribute("aria-label", expect.stringContaining("+2 more"));
    expect(overflow).toHaveAttribute("aria-label", expect.stringContaining("Echo Pattern"));
    fireEvent.click(overflow);
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("loading-but-empty section stays visible with ellipsis header and loading cells while other sections render", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("15m", [], { loading: true }),
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
          section("1D", [
            makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })]),
            makeRow("BBB", [makeHit({ symbol: "BBB", timeframe: "1D" })]),
          ]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    // Hide-empty must not hide the loading column (and no other column is empty).
    const header = screen.getByTestId("patterns-tfcol-15m");
    expect(header).toHaveTextContent("15m · …");
    expect(header.textContent).not.toContain("· 0");
    expect(screen.queryByTestId("patterns-tfcolumns-toggle-empty")).not.toBeInTheDocument();
    // Loading cells show the ellipsis placeholder, not the settled empty dot,
    // and must not claim "no pattern" while the hits are still pending.
    const loadingCell = screen.getByTestId("patterns-tfcell-AAA-15m");
    expect(loadingCell).toHaveTextContent("…");
    expect(loadingCell.textContent).not.toContain("no pattern on this timeframe");
    // Loading is announced once by the column header; the cell is visual only.
    expect(loadingCell.querySelector('[aria-hidden="true"]')).toHaveTextContent("…");
    expect(header).toHaveTextContent("15m loading");
    // Settled empty cells keep the dot + no-pattern sr text.
    const emptyCell = screen.getByTestId("patterns-tfcell-BBB-5m");
    expect(emptyCell).toHaveTextContent("·");
    expect(emptyCell).toHaveTextContent("no pattern on this timeframe");
    // Populated sections render normally alongside the loading column.
    expect(within(screen.getByTestId("patterns-tfcell-AAA-5m")).getByRole("button")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcol-1D")).toHaveTextContent("1D · 2");
  });

  test("activeSymbol highlights only the matching row (data-active + tinted background); no active symbol highlights none", () => {
    const sections = [
      section("5m", [
        makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })]),
        makeRow("BBB", [makeHit({ symbol: "BBB", timeframe: "5m" })]),
      ]),
    ];
    const { unmount } = render(() => <PatternTfColumnsMatrix sections={sections} onSelect={vi.fn()} activeSymbol="BBB" />);
    const activeRow = screen.getByTestId("patterns-tfcol-row-BBB");
    expect(activeRow).toHaveAttribute("data-active", "true");
    const activeStyle = activeRow.getAttribute("style") ?? "";
    expect(activeStyle).toMatch(/background/);
    expect(activeStyle).toContain("var(--color-fin-state-selected-subtle)");
    // The pinned symbol cell is opaque, so it paints the page surface under
    // the same themed wash instead of staying surface-grey while the row highlights.
    const pinnedSymbol = activeRow.querySelector("td")!;
    const pinnedStyle = pinnedSymbol.getAttribute("style") ?? "";
    expect(pinnedStyle).toContain("var(--color-fin-bg)");
    expect(pinnedStyle).toContain(
      "linear-gradient(var(--color-fin-state-selected-subtle), var(--color-fin-state-selected-subtle))",
    );
    const inactiveRow = screen.getByTestId("patterns-tfcol-row-AAA");
    expect(inactiveRow).not.toHaveAttribute("data-active");
    expect(inactiveRow.getAttribute("style") ?? "").not.toContain("state-selected-subtle");
    unmount();

    render(() => <PatternTfColumnsMatrix sections={sections} onSelect={vi.fn()} activeSymbol={null} />);
    expect(screen.queryAllByTestId(/^patterns-tfcol-row-/).every((row) => !row.hasAttribute("data-active"))).toBe(true);
  });

  test("all-daily visible set marks no divider anywhere", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("1D", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D" })])]),
          section("1W", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1W" })])]),
          section("1M", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1M" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.getByTestId("patterns-tfcol-row-AAA")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-tf-group-start]")).toHaveLength(0);
    for (const tf of ["1M", "1W", "1D"]) {
      expect(screen.getByTestId(`patterns-tfcol-${tf}`)).not.toHaveAttribute("title", "Intraday timeframes follow");
      expect(screen.getByTestId(`patterns-tfcell-AAA-${tf}`)).not.toHaveAttribute("data-tf-group-start");
    }
  });

  test("intraday-only set renders without a divider marker or crash", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("1m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1m" })])]),
          section("5m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "5m" })])]),
          section("15m", [makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "15m" })])]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.getByTestId("patterns-tfcol-row-AAA")).toBeInTheDocument();
    for (const tf of ["15m", "5m", "1m"]) {
      expect(screen.getByTestId(`patterns-tfcol-${tf}`)).toBeInTheDocument();
      expect(screen.getByTestId(`patterns-tfcol-${tf}`)).not.toHaveAttribute("title", "Intraday timeframes follow");
    }
    expect(document.querySelectorAll("[data-tf-group-start]")).toHaveLength(0);
  });

  test("Show more clicked twice extends the window twice, updates the count, and disappears at the end", () => {
    const total = TF_COLUMNS_ROW_CAP * 2 + 10;
    const rows = Array.from({ length: total }, (_, i) => makeRow(`S${i}`, [makeHit({ id: 200 + i, symbol: `S${i}` })]));
    render(() => <PatternTfColumnsMatrix sections={[section("5m", rows)]} onSelect={vi.fn()} />);
    expect(screen.queryAllByTestId(/^patterns-tfcol-row-/)).toHaveLength(TF_COLUMNS_ROW_CAP);
    expect(screen.getByTestId("patterns-tfcol-show-more")).toHaveTextContent(`Show more rows (${total - TF_COLUMNS_ROW_CAP} more)`);
    expect(screen.getByText(`${TF_COLUMNS_ROW_CAP} of ${total} symbols`)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("patterns-tfcol-show-more"));
    expect(screen.queryAllByTestId(/^patterns-tfcol-row-/)).toHaveLength(TF_COLUMNS_ROW_CAP * 2);
    expect(screen.getByTestId("patterns-tfcol-show-more")).toHaveTextContent("Show more rows (10 more)");
    expect(screen.getByText(`${TF_COLUMNS_ROW_CAP * 2} of ${total} symbols`)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("patterns-tfcol-show-more"));
    expect(screen.queryAllByTestId(/^patterns-tfcol-row-/)).toHaveLength(total);
    expect(screen.queryByTestId("patterns-tfcol-show-more")).not.toBeInTheDocument();
    expect(screen.queryByText(`${total} of ${total} symbols`)).not.toBeInTheDocument();
  });

  test("TF column width stays capped with one populated timeframe: chip stack caps at 10rem and a full-width spacer absorbs leftover width", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("1D", [
            makeRow("AAA", [makeHit({ symbol: "AAA", timeframe: "1D", pattern_name: "Ascending Channel" })]),
          ]),
        ]}
        onSelect={vi.fn()}
      />
    ));
    const table = screen.getByTestId("patterns-tfcolumns-scroll").querySelector("table")!;
    const headers = within(table).getAllByRole("columnheader");
    // Symbol column keeps a readable floor and the spacer takes the rest, so
    // the single populated TF column cannot stretch to the table width.
    expect(headers[0].className).toContain("min-w-32");
    expect(headers[1]).toHaveAttribute("data-testid", "patterns-tfcol-1D");
    // Every TF column is capped to the same 10rem band (header and cells), so
    // an 11-TF matrix reads as an even grid instead of content-ragged columns.
    for (const header of headers.slice(1, -1)) {
      expect(header.className).toContain("min-w-40");
      expect(header.className).toContain("max-w-40");
    }
    const spacer = table.querySelector('thead th[aria-hidden="true"]');
    expect(spacer).not.toBeNull();
    expect(spacer!.className).toContain("w-full");

    // Header and body rows stay column-aligned: the spacer is the same last
    // column in both, and the TF header lines up with its body cell.
    const row = screen.getByTestId("patterns-tfcol-row-AAA");
    const cells = [...row.children];
    for (const cell of cells.slice(1, -1)) {
      expect(cell.className).toContain("min-w-40");
      expect(cell.className).toContain("max-w-40");
    }
    expect(cells[cells.length - 1]).toHaveAttribute("aria-hidden", "true");
    expect(cells).toHaveLength(headers.length + 1);
    expect(cells.indexOf(screen.getByTestId("patterns-tfcell-AAA-1D"))).toBe(
      headers.indexOf(screen.getByTestId("patterns-tfcol-1D")),
    );

    // The chip column is capped instead of centering the chip in a wide cell.
    const stack = within(screen.getByTestId("patterns-tfcell-AAA-1D")).getByRole("button").parentElement!;
    expect(stack.className).toContain("w-full");
    expect(stack.className).toContain("max-w-40");
  });

  test("dash marks only an errored column: a healthy row is chips/dots, exactly one dash", () => {
    render(() => (
      <PatternTfColumnsMatrix
        sections={[
          section("1D", [
            makeRow("AAA", [makeHit({ id: 71, symbol: "AAA", timeframe: "1D", pattern_name: "Cup and Handle" })]),
          ]),
          // 5m is populated for another symbol, so its column stays visible;
          // AAA has no 5m hit and reads as the settled empty dot.
          section("5m", [makeRow("BBB", [makeHit({ id: 72, symbol: "BBB", timeframe: "5m" })])]),
          section("15m", [], { error: "15m boom" }),
        ]}
        onSelect={vi.fn()}
        onRetrySection={vi.fn()}
      />
    ));

    const row = screen.getByTestId("patterns-tfcol-row-AAA");
    expect(within(screen.getByTestId("patterns-tfcell-AAA-1D")).getByRole("button")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcell-AAA-5m")).toHaveTextContent("·");
    expect(screen.getByTestId("patterns-tfcell-AAA-15m")).toHaveTextContent("—");
    // Exactly the errored column's dash - no healthy cell may render one.
    const dashCells = ["1D", "5m", "15m"].filter(
      (tf) => screen.getByTestId(`patterns-tfcell-AAA-${tf}`).textContent?.trim() === "—",
    );
    expect(dashCells).toEqual(["15m"]);
    expect(row).toBeInTheDocument();
  });
});
