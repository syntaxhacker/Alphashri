// @vitest-environment happy-dom
/**
 * Narrow results loading: a pending first load renders one honest status (and
 * aria-busy on the region) instead of an empty list; painted rows are never
 * replaced, and a settled empty list shows no fake loading state.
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
import { PatternNarrowResults } from "./PatternNarrowResults";

const HIT: PatternHitDTO = {
  id: 987654,
  symbol: "ZZPRO",
  name: "Zzprobe Distinctive Co Ltd",
  timeframe: "15m",
  pattern_id: "consolidation",
  pattern_name: "Consolidation",
  family: "continuation",
  direction: "bearish",
  status: "forming",
  quality: "textbook",
  confidence: 87.346,
  start_date: "2026-01-15",
  end_date: "2026-09-26T04:05:00Z",
  start_price: 1111.111,
  end_price: 2222.222,
  bars_ago: 3,
  volume_confirmed: true,
  base_days: 97,
  range_pos: 68.4,
  last_close: 2345.6789,
  day_change_pct: -3.4567,
  trendlines: [],
  notes: "",
};

afterEach(cleanup);

describe("PatternNarrowResults loading", () => {
  test("an empty list that is loading shows one status and marks the region busy", () => {
    render(() => <PatternNarrowResults hits={[]} loading onSelect={vi.fn()} />);

    const region = screen.getByTestId("patterns-narrow-results");
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("patterns-narrow-loading")).toHaveTextContent(
      "Loading patterns…",
    );
  });

  test("flipping loading under painted rows never swaps the row for a loader; aria-busy tracks the flag", () => {
    const [loading, setLoading] = createSignal(true);
    render(() => (
      <PatternNarrowResults hits={[HIT]} loading={loading()} onSelect={vi.fn()} />
    ));
    const region = screen.getByTestId("patterns-narrow-results");
    const row = screen.getByTestId("patterns-narrow-result-ZZPRO-consolidation-987654");
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByTestId("patterns-narrow-loading")).toBeNull();

    setLoading(false);
    expect(region).not.toHaveAttribute("aria-busy");
    expect(screen.queryByTestId("patterns-narrow-loading")).toBeNull();
    // Same DOM node: the flip never remounts the row (no lost focus/jump).
    expect(screen.getByTestId("patterns-narrow-result-ZZPRO-consolidation-987654")).toBe(row);

    setLoading(true);
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByTestId("patterns-narrow-loading")).toBeNull();
    expect(screen.getByTestId("patterns-narrow-result-ZZPRO-consolidation-987654")).toBe(row);
  });

  test("a settled empty list shows no loading state and no fabricated text", () => {
    render(() => <PatternNarrowResults hits={[]} onSelect={vi.fn()} />);

    const region = screen.getByTestId("patterns-narrow-results");
    expect(screen.queryByTestId("patterns-narrow-loading")).toBeNull();
    expect(region).not.toHaveAttribute("aria-busy");
    // Exact settled-empty text: silence, not a lingering "Loading…" or a fake row.
    expect(region.textContent).toBe("");
  });
});
