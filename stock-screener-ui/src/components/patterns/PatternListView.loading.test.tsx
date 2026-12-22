// @vitest-environment happy-dom
/**
 * PatternListView loading: an empty list that is loading shows the table's one
 * surface-level loader (and aria-busy) instead of a dishonest "No data"; a
 * settled empty list keeps the empty state; painted rows are never replaced by
 * the loader.
 */
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { PatternListView } from "./PatternListView";

const HIT = {
  id: 1,
  symbol: "IRCON",
  name: "IRCON International Ltd.",
  timeframe: "1D",
  pattern_id: "falling_wedge",
  pattern_name: "Falling Wedge",
  family: "reversal",
  direction: "bullish",
  status: "confirmed",
  quality: "strong",
  confidence: 78.4,
  start_date: "2026-04-26",
  end_date: "2026-09-26",
  start_price: 100,
  end_price: 112.6,
  breakout_level: 112.6,
  target: 129.6,
  stop: 102.5,
  rr: 1.7,
  bars_ago: 2,
  last_close: 115.2,
  day_change_pct: 2.5,
  to_52w_high: 13.36,
  volume_confirmed: true,
  trendlines: [],
  notes: "",
} as unknown as PatternHitDTO;

afterEach(cleanup);

describe("PatternListView loading", () => {
  test("an empty list that is loading shows one surface-level loader, not 'No data'", () => {
    render(() => <PatternListView hits={[]} loading onSelect={vi.fn()} />);

    expect(screen.getByTestId("table-loading-state")).toBeInTheDocument();
    expect(screen.queryByText("No data")).toBeNull();
    expect(screen.getByTestId("patterns-list")).toHaveAttribute("aria-busy", "true");
  });

  test("an empty settled list keeps the honest empty state", () => {
    render(() => <PatternListView hits={[]} onSelect={vi.fn()} />);

    expect(screen.queryByTestId("table-loading-state")).toBeNull();
    expect(screen.getByText("No data")).toBeInTheDocument();
  });

  test("flipping loading under painted rows never swaps rows for the loader; aria-busy follows", () => {
    const [loading, setLoading] = createSignal(true);
    render(() => <PatternListView hits={[HIT]} loading={loading()} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-list");
    const row = screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1");
    expect(table).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByTestId("table-loading-state")).toBeNull();

    setLoading(false);
    expect(table).not.toHaveAttribute("aria-busy");
    expect(screen.queryByTestId("table-loading-state")).toBeNull();
    // Same DOM node: the flip never remounts the row (no lost focus/jump).
    expect(screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1")).toBe(row);

    setLoading(true);
    expect(table).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByTestId("table-loading-state")).toBeNull();
    expect(screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1")).toBe(row);
  });
});
