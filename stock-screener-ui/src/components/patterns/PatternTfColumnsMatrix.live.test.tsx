// @vitest-environment happy-dom
/**
 * Live overlay on the All-timeframes matrix: a fresh live detection badges its
 * symbol × TF cell over the batch value, dedupes to one badge per cell, and
 * drops at the 5-minute boundary. Batch chips are never replaced.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen, within } from "@solidjs/testing-library";
import type { PatternHitDTO, PatternMatrixHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import {
  LIVE_HIT_TTL_MS,
  formatLiveHitTime,
  liveCellKey,
  type LiveHitEntry,
} from "@/pages/patterns/patternMatrix";
import { PatternTfColumnsMatrix, type PatternTfColumnsSection } from "./PatternTfColumnsMatrix";

// 13:00 IST.
const NOW = Date.UTC(2026, 5, 15, 7, 30, 0);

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

function section(timeframe: string, rows: PatternMatrixRow[]): PatternTfColumnsSection {
  return { timeframe, label: timeframe, rows, count: rows.length, loading: false, error: null };
}

function liveEntry(hit: PatternHitDTO, at: number): LiveHitEntry {
  return { key: liveCellKey(hit.symbol, hit.timeframe), hit, at };
}

describe("PatternTfColumnsMatrix live overlay", () => {
  afterEach(() => cleanup());

  test("a fresh live hit badges its cell and keeps the batch chip as the base", () => {
    const batch = makeHit({ id: 1, pattern_name: "Double Bottom" });
    const live = makeHit({ id: 2, pattern_name: "Bull Flag" });
    const at = NOW - 60_000;
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", [makeRow("AAA", [batch])])]}
        onSelect={vi.fn()}
        liveHits={[liveEntry(live, at)]}
        liveNow={NOW}
      />
    ));
    const cell = screen.getByTestId("patterns-tfcell-AAA-5m");
    expect(cell).toHaveAttribute("data-live", "true");
    const badge = within(cell).getByTestId("patterns-tflive-AAA-5m");
    expect(badge).toHaveTextContent(`LIVE ${formatLiveHitTime(at)}`);
    expect(badge).toHaveAttribute("data-live-at", String(at));
    expect(badge).toHaveAttribute("title", expect.stringContaining("Bull Flag"));
    // The batch value stays the base: its chip is still rendered and clickable.
    expect(within(cell).getByRole("button")).toHaveTextContent("Double Bottom");
    // No layout shift: the badge is out of flow; the pulse is opacity-only and
    // opts out under reduced motion.
    expect(badge.className).toContain("absolute");
    expect(badge.className).toContain("pointer-events-none");
    const dot = badge.querySelector(".animate-pulse");
    expect(dot).not.toBeNull();
    expect(dot!.className).toContain("motion-reduce:animate-none");
    // The badge never enters the tab order.
    expect(within(cell).getAllByRole("button")).toHaveLength(1);
  });

  test("ages out at the 5-minute boundary while the batch value stays", () => {
    const batch = makeHit({ id: 1, pattern_name: "Double Bottom" });
    const live = makeHit({ id: 2, pattern_name: "Bull Flag" });
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", [makeRow("AAA", [batch])])]}
        onSelect={vi.fn()}
        liveHits={[liveEntry(live, NOW - LIVE_HIT_TTL_MS)]}
        liveNow={NOW}
      />
    ));
    const cell = screen.getByTestId("patterns-tfcell-AAA-5m");
    expect(within(cell).queryByTestId("patterns-tflive-AAA-5m")).not.toBeInTheDocument();
    expect(cell).not.toHaveAttribute("data-live");
    expect(within(cell).getByRole("button")).toHaveTextContent("Double Bottom");
  });

  test("one badge per cell even when the overlay carries duplicate entries", () => {
    const older = makeHit({ id: 2, pattern_name: "Bull Flag" });
    const newer = makeHit({ id: 3, pattern_name: "Cup and Handle" });
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", [makeRow("AAA", [makeHit()])])]}
        onSelect={vi.fn()}
        liveHits={[liveEntry(older, NOW - 120_000), liveEntry(newer, NOW - 30_000)]}
        liveNow={NOW}
      />
    ));
    const cell = screen.getByTestId("patterns-tfcell-AAA-5m");
    const badges = within(cell).getAllByTestId("patterns-tflive-AAA-5m");
    expect(badges).toHaveLength(1);
    // Last write wins in the cell map: the freshest detection is the one shown.
    expect(badges[0]).toHaveTextContent(`LIVE ${formatLiveHitTime(NOW - 30_000)}`);
  });

  test("badges a live-only cell that has no batch chip", () => {
    const row = makeRow("AAA", [makeHit({ id: 1, timeframe: "1D" })]);
    // Another symbol keeps the 5m column visible (empty TFs are hidden).
    const anchor = makeRow("BBB", [makeHit({ id: 9, symbol: "BBB", timeframe: "5m" })]);
    const live = makeHit({ id: 2, pattern_name: "Bull Flag" });
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", [row, anchor])]}
        onSelect={vi.fn()}
        liveHits={[liveEntry(live, NOW - 1_000)]}
        liveNow={NOW}
      />
    ));
    const cell = screen.getByTestId("patterns-tfcell-AAA-5m");
    expect(within(cell).queryAllByRole("button")).toHaveLength(0);
    expect(within(cell).getByTestId("patterns-tflive-AAA-5m")).toHaveTextContent("Bull Flag");
  });

  test("an overlay arriving after mount badges its cell, and expiry removes it", () => {
    const [liveHits, setLiveHits] = createSignal<LiveHitEntry[]>([]);
    const [liveNow, setLiveNow] = createSignal(NOW);
    render(() => (
      <PatternTfColumnsMatrix
        sections={[section("5m", [makeRow("AAA", [makeHit({ id: 1 })])])]}
        onSelect={vi.fn()}
        liveHits={liveHits()}
        liveNow={liveNow()}
      />
    ));
    const cell = screen.getByTestId("patterns-tfcell-AAA-5m");
    expect(cell).not.toHaveAttribute("data-live");

    setLiveHits([liveEntry(makeHit({ id: 2, pattern_name: "Bull Flag" }), NOW - 1_000)]);
    expect(cell).toHaveAttribute("data-live");
    expect(within(cell).getByTestId("patterns-tflive-AAA-5m")).toHaveTextContent("Bull Flag");

    // Freshness window passes: the badge drops, the batch chip stays.
    setLiveNow(NOW + LIVE_HIT_TTL_MS);
    expect(cell).not.toHaveAttribute("data-live");
    expect(within(cell).queryByTestId("patterns-tflive-AAA-5m")).not.toBeInTheDocument();
    expect(within(cell).getByRole("button")).toHaveTextContent("Double Bottom");
  });
});
