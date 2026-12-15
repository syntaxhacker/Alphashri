// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import type { PatternDef, PatternFilters } from "@/types/chartPatterns";
import { AppliedFilters, buildAppliedFilterChips } from "./AppliedFilters";

const PATTERNS: PatternDef[] = [
  { pattern_id: "double_bottom", name: "Double Bottom", family: "reversal", direction: "bullish", description: "" },
];

function makeFilters(overrides: Partial<PatternFilters> = {}): PatternFilters {
  return { ...DEFAULT_PATTERN_FILTERS, ...overrides };
}

afterEach(() => cleanup());

describe("AppliedFilters date chips", () => {
  test("builds Date chips for from_date/to_date that reset to null", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({
        from_date: "2026-06-01",
        to_date: "2026-09-30T14:30",
        min_avg_volume_10d: null,
      }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "from_date", group: "Date", label: "formed ≥ 01 Jun 2026", nextValue: null },
      { id: "to_date", group: "Date", label: "formed ≤ 30 Sep, 14:30", nextValue: null },
    ]);
    expect(chips[0].key).toBe("from_date");
    expect(chips[1].key).toBe("to_date");
  });

  test("omits date chips when unset", () => {
    expect(
      buildAppliedFilterChips(makeFilters({ min_avg_volume_10d: null }), PATTERNS),
    ).toEqual([]);
  });

  test("groups the date chips under one Dates label", () => {
    render(() =>       <AppliedFilters
        filters={makeFilters({ from_date: "2026-06-01", to_date: "2026-09-30T14:30" })}
        patterns={PATTERNS}
        setFilter={vi.fn()}
        resetFilters={vi.fn()}
      />);
    expect(screen.getByText("Dates")).toBeInTheDocument();
    expect(screen.getByText("formed ≥ 01 Jun 2026")).toBeInTheDocument();
    expect(screen.getByText("formed ≤ 30 Sep, 14:30")).toBeInTheDocument();
  });

  test("annotated backend date strings pass through verbatim", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ from_date: "2026-10-01 (delayed)", min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "from_date", group: "Date", label: "formed ≥ 2026-10-01 (delayed)", nextValue: null },
    ]);
  });

  test("removing a date chip resets it to null", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ from_date: "2026-06-01", to_date: "2026-09-30T14:30" })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-from_date").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("from_date", null);
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-to_date").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("to_date", null);
  });
});
