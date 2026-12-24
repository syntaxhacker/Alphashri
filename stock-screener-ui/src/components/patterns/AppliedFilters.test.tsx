// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import type { PatternDef, PatternFilters } from "@/types/chartPatterns";
import { AppliedFilters, buildAppliedFilterChips, pluralGroupLabel } from "./AppliedFilters";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const PATTERNS: PatternDef[] = [
  { pattern_id: "double_bottom", name: "Double Bottom", family: "reversal", direction: "bullish", description: "" },
];

function makeFilters(overrides: Partial<PatternFilters> = {}): PatternFilters {
  return { ...DEFAULT_PATTERN_FILTERS, ...overrides };
}

afterEach(() => cleanup());

describe("buildAppliedFilterChips", () => {
  test("returns nothing when no filters are applied", () => {
    expect(
      buildAppliedFilterChips(makeFilters({ min_avg_volume_10d: null }), PATTERNS),
    ).toEqual([]);
  });

  test("renders pattern ids as readable names", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ pattern_id: ["double_bottom"], min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toHaveLength(1);
    expect(chips[0].group).toBe("Pattern");
    expect(chips[0].label).toBe("Double Bottom");
  });

  test("omits symbols (scope shown inline) but chips the search query", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ symbols: ["BSE"], q: "foo", min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toEqual([
      expect.objectContaining({
        id: "q:foo",
        group: "Search",
        label: '"foo"',
        key: "q",
        nextValue: "",
      }),
    ]);
  });

  test("whitespace-only q builds no search chip", () => {
    expect(
      buildAppliedFilterChips(makeFilters({ q: "   ", min_avg_volume_10d: null }), PATTERNS),
    ).toEqual([]);
  });

  test("numeric chip values use Indian grouping for integers, raw decimals verbatim", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({
        formed_within_bars: 1500,
        min_rr: 1.5,
        min_base_days: 1250,
        min_avg_volume_10d: 1500,
      }),
      PATTERNS,
    );
    expect(chips.find((c) => c.id === "formed_within_bars")?.label).toBe("within 1,500 bars");
    expect(chips.find((c) => c.id === "min_rr")?.label).toBe("≥ 1.5");
    expect(chips.find((c) => c.id === "min_base_days")?.label).toBe("≥ 1,250d");
    expect(chips.find((c) => c.id === "min_avg_volume_10d")?.label).toBe("10d vol ≥ 1,500K");
  });

  test("carries the next value for each active value", () => {
    const chips = buildAppliedFilterChips(makeFilters({ direction: ["bullish", "bearish"] }), PATTERNS);
    const bullish = chips.find((c) => c.id === "direction:bullish");
    expect(bullish?.nextValue).toEqual(["bearish"]);
  });

  test("builds family / status chips with readable labels and drop-one nextValue", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({
        family: ["reversal", "continuation"],
        status: ["confirmed"],
        min_avg_volume_10d: null,
      }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "family:reversal", group: "Family", label: "Reversal", key: "family" },
      { id: "family:continuation", group: "Family", label: "Continuation", key: "family" },
      { id: "status:confirmed", group: "Status", label: "Confirmed", key: "status" },
    ]);
    expect(chips[0].nextValue).toEqual(["continuation"]);
    expect(chips[2].nextValue).toEqual([]);
  });

  test("builds setup-state chips with readable labels and drop-one nextValue", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ display_statuses: ["armed", "breakout"], min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "display_statuses:armed", group: "Setup", label: "Armed", key: "display_statuses" },
      {
        id: "display_statuses:breakout",
        group: "Setup",
        label: "Breakout",
        key: "display_statuses",
      },
    ]);
    expect(chips[0].nextValue).toEqual(["breakout"]);
    expect(chips[1].nextValue).toEqual(["armed"]);
  });

  test("falls back to title case for unknown family and pattern ids", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({
        family: ["mystery_family"],
        pattern_id: ["mystery_pattern"],
        min_avg_volume_10d: null,
      }),
      PATTERNS,
    );
    expect(chips.find((c) => c.id === "family:mystery_family")?.label).toBe("Mystery Family");
    expect(chips.find((c) => c.id === "pattern_id:mystery_pattern")?.label).toBe(
      "Mystery Pattern",
    );
  });

  test("builds scalar chips for quality / formed / volume / R:R / symbol / base / range", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({
        quality: "textbook",
        formed_within_bars: 5,
        volume_confirmed: true,
        min_rr: 1.5,
        symbol: "RELIANCE",
        min_base_days: 90,
        max_range_pct: 20,
        min_avg_volume_10d: null,
      }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "quality:textbook", group: "Quality", label: "Textbook", nextValue: null },
      { id: "formed_within_bars", group: "Formed", label: "within 5 bars", nextValue: null },
      { id: "volume_confirmed", group: "Volume", label: "Confirmed", nextValue: null },
      { id: "min_rr", group: "R:R", label: "≥ 1.5", nextValue: null },
      { id: "symbol:RELIANCE", group: "Symbol", label: "RELIANCE", nextValue: null },
      { id: "min_base_days", group: "Base", label: "≥ 90d", nextValue: null },
      { id: "max_range_pct", group: "Range", label: "≤ 20%", nextValue: null },
    ]);
  });

  test("labels an explicit volume-false chip as Unconfirmed", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ volume_confirmed: false, min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toMatchObject([{ id: "volume_confirmed", label: "Unconfirmed" }]);
  });

  test("builds a sort chip that resets to confidence, omitted for the default", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ sort: "newest", min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "sort:newest", group: "Sort", label: "Latest formed", nextValue: "confidence" },
    ]);
    expect(
      buildAppliedFilterChips(makeFilters({ sort: "confidence", min_avg_volume_10d: null }), PATTERNS),
    ).toEqual([]);
  });

  test("builds a 52W gap chip that resets to null", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ max_52w_gap: 3, min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "max_52w_gap", group: "52W", label: "gap ≤ 3%", nextValue: null },
    ]);
    const chip = chips.find((c) => c.id === "max_52w_gap");
    expect(chip?.key).toBe("max_52w_gap");
  });

  test("builds an In order sequence chip with a terse gap/bars suffix", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({
        sequence: true,
        sequence_gap_days: 5,
        sequence_max_bars: 3,
        min_avg_volume_10d: null,
      }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      {
        id: "sequence",
        group: "Sequence",
        label: "In order · gap 5d · last ≤ 3 bars",
        key: "sequence",
        nextValue: false,
      },
    ]);
  });

  test("labels a bare sequence chip without suffix and omits it when off", () => {
    expect(
      buildAppliedFilterChips(
        makeFilters({ sequence: true, sequence_gap_days: null, min_avg_volume_10d: null }),
        PATTERNS,
      ),
    ).toMatchObject([{ id: "sequence", label: "In order", nextValue: false }]);
    expect(
      buildAppliedFilterChips(
        makeFilters({ sequence: false, sequence_gap_days: 5, min_avg_volume_10d: null }),
        PATTERNS,
      ),
    ).toEqual([]);
  });

  test("builds a rows-per-symbol chip for a non-default history", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ history: 3, min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      {
        id: "history",
        group: "History",
        label: "3 per symbol",
        key: "history",
        nextValue: 1,
      },
    ]);
  });

  test("does not chip the default rows-per-symbol", () => {
    expect(
      buildAppliedFilterChips(makeFilters({ history: 1, min_avg_volume_10d: null }), PATTERNS),
    ).toEqual([]);
  });

  test("builds a range-pos chip that resets to null", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ min_range_pos: 80, min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "min_range_pos", group: "Range", label: "pos ≥ 80%", nextValue: null },
    ]);
    const chip = chips.find((c) => c.id === "min_range_pos");
    expect(chip?.key).toBe("min_range_pos");
  });

  test("builds score and breakout chips that reset to null", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ min_confidence: 70, min_breakout_score: 60, min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "min_confidence", group: "Score", label: "≥ 70", nextValue: null },
      { id: "min_breakout_score", group: "Breakout", label: "≥ 60", nextValue: null },
    ]);
    expect(chips.find((c) => c.id === "min_confidence")?.key).toBe("min_confidence");
    expect(chips.find((c) => c.id === "min_breakout_score")?.key).toBe("min_breakout_score");
  });

  test("labels the range_pos sort chip as Near breakout", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ sort: "range_pos", min_avg_volume_10d: null }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "sort:range_pos", group: "Sort", label: "Near breakout", nextValue: "confidence" },
    ]);
  });

  test("builds volume scan chips that reset to null", () => {
    const chips = buildAppliedFilterChips(
      makeFilters({ min_rel_volume: 1.5, min_volume_m: 5, min_avg_volume_10d: 250 }),
      PATTERNS,
    );
    expect(chips).toMatchObject([
      { id: "min_rel_volume", group: "Volume", label: "rel vol ≥ 1.5", nextValue: null },
      { id: "min_volume_m", group: "Volume", label: "vol ≥ 5M", nextValue: null },
      { id: "min_avg_volume_10d", group: "Volume", label: "10d vol ≥ 250K", nextValue: null },
    ]);
    expect(chips.find((c) => c.id === "min_rel_volume")?.key).toBe("min_rel_volume");
    expect(chips.find((c) => c.id === "min_volume_m")?.key).toBe("min_volume_m");
    expect(chips.find((c) => c.id === "min_avg_volume_10d")?.key).toBe("min_avg_volume_10d");
  });

  test("omits the default-on 10d avg volume floor from the chip row", () => {
    // The 10d floor is a system default, not a user choice: rendering it made
    // the chip row disagree with the Filters badge count.
    expect(buildAppliedFilterChips(makeFilters(), PATTERNS)).toEqual([]);
  });
});

describe("AppliedFilters", () => {
  test("keeps a fixed-height placeholder row when no filters are applied", () => {
    const { container } = render(() =>       <AppliedFilters filters={makeFilters({ min_avg_volume_10d: null })} patterns={PATTERNS} setFilter={vi.fn()} resetFilters={vi.fn()} />,
    );
    const row = screen.getByTestId("patterns-applied-filters");
    expect(row).toBeInTheDocument();
    expect(row).toHaveClass("h-6");
    expect(container).not.toBeEmptyDOMElement();
  });

  test("shows a chip per applied filter", () => {
    render(() =>       <AppliedFilters
        filters={makeFilters({ direction: ["bullish"], quality: "strong", min_rr: 2 })}
        patterns={PATTERNS}
        setFilter={vi.fn()}
        resetFilters={vi.fn()}
      />);
    expect(screen.getByText("Direction: Bullish")).toBeInTheDocument();
    expect(screen.getByText("Quality: Strong")).toBeInTheDocument();
    expect(screen.getByText("R:R: ≥ 2")).toBeInTheDocument();
  });

  test("removing an array chip drops only that value", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ direction: ["bullish", "bearish"] })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    const chip = screen.getByTestId("patterns-applied-filter-direction:bullish");
    fireEvent.click(chip.querySelector("[data-testid$='-remove']") as Element);
    expect(setFilter).toHaveBeenCalledWith("direction", ["bearish"]);
  });

  test("removing a scalar chip clears it", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ quality: "strong" })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    const chip = screen.getByTestId("patterns-applied-filter-quality:strong");
    fireEvent.click(chip.querySelector("[data-testid$='-remove']") as Element);
    expect(setFilter).toHaveBeenCalledWith("quality", null);
  });

  test("Clear all resets every filter", () => {
    const resetFilters = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ status: ["failed"] })}
        patterns={PATTERNS}
        setFilter={vi.fn()}
        resetFilters={resetFilters}
      />);
    fireEvent.click(screen.getByTestId("patterns-applied-clear-all"));
    expect(resetFilters).toHaveBeenCalledTimes(1);
  });

  test("shows one chip per active filter across all groups (within the visible cap)", () => {
    render(() =>       <AppliedFilters
        filters={makeFilters({
          family: ["reversal"],
          pattern_id: ["double_bottom"],
          direction: ["bullish"],
          status: ["confirmed"],
          quality: "strong",
          formed_within_bars: 5,
        })}
        patterns={PATTERNS}
        setFilter={vi.fn()}
        resetFilters={vi.fn()}
      />);
    for (const text of [
      "Family: Reversal",
      "Pattern: Double Bottom",
      "Direction: Bullish",
      "Status: Confirmed",
      "Quality: Strong",
      "Formed: within 5 bars",
    ]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
  });

  test("group boxes keep their content width so the chip lane scrolls instead of squeezing", () => {
    render(() => (
      <AppliedFilters
        filters={makeFilters({
          family: ["reversal", "continuation"],
          pattern_id: ["double_bottom"],
          direction: ["bullish", "bearish"],
        })}
        patterns={PATTERNS}
        setFilter={vi.fn()}
        resetFilters={vi.fn()}
      />
    ));
    // A shrunk group paints its label/chips over the next group; the lane's
    // overflow-x scroller (with its chevron) is the documented owner instead.
    expect(screen.getByTestId("patterns-applied-group-family").className).toContain(
      "shrink-0",
    );
    expect(screen.getByTestId("patterns-applied-group-direction").className).toContain(
      "shrink-0",
    );
  });

  test("collapses to a +N overflow chip beyond the visible cap", () => {
    render(() =>       <AppliedFilters
        filters={makeFilters({
          family: ["reversal"],
          pattern_id: ["double_bottom"],
          direction: ["bullish"],
          status: ["confirmed"],
          quality: "strong",
          formed_within_bars: 5,
          volume_confirmed: true,
        })}
        patterns={PATTERNS}
        setFilter={vi.fn()}
        resetFilters={vi.fn()}
      />);
    expect(screen.getByTestId("patterns-applied-overflow")).toHaveTextContent("+1");
    expect(screen.queryByText("Volume: Confirmed")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("patterns-applied-overflow"));
    expect(screen.getByText("Volume: Confirmed")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-applied-overflow")).not.toBeInTheDocument();
  });

  test("removing family / pattern / status chips drops only that value", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({
          family: ["reversal", "continuation"],
          pattern_id: ["double_bottom"],
          status: ["confirmed", "forming"],
        })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-family:reversal").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("family", ["continuation"]);
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-pattern_id:double_bottom").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("pattern_id", []);
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-status:confirmed").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("status", ["forming"]);
  });

  test("removing a setup-state chip drops only that value", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ display_statuses: ["armed", "breakout"] })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-display_statuses:armed").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("display_statuses", ["breakout"]);
  });

  test.each([
    ["formed_within_bars", "patterns-applied-filter-formed_within_bars", "formed_within_bars", null],
    ["volume", "patterns-applied-filter-volume_confirmed", "volume_confirmed", null],
    ["min_rr", "patterns-applied-filter-min_rr", "min_rr", null],
    ["symbol", "patterns-applied-filter-symbol:RELIANCE", "symbol", null],
    ["min_base_days", "patterns-applied-filter-min_base_days", "min_base_days", null],
    ["max_range_pct", "patterns-applied-filter-max_range_pct", "max_range_pct", null],
  ])("removing the %s chip clears it", (_name, testId, key, next) => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({
          formed_within_bars: 5,
          volume_confirmed: true,
          min_rr: 2,
          symbol: "RELIANCE",
          min_base_days: 90,
          max_range_pct: 20,
          max_52w_gap: 3,
        })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    fireEvent.click(
      screen.getByTestId(testId).querySelector("[data-testid$='-remove']") as Element,
    );
    expect(setFilter).toHaveBeenCalledWith(key, next);
  });

  test("removing the sort chip resets to confidence", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ sort: "newest" })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-sort:newest").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("sort", "confidence");
  });

  test("renders the search chip with the query verbatim and removes it to an empty q", () => {
    const setFilter = vi.fn();
    render(() => (
      <AppliedFilters
        filters={makeFilters({ q: "bank nifty" })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />
    ));
    expect(screen.getByText('Search: "bank nifty"')).toBeInTheDocument();
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-q:bank nifty").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("q", "");
  });

  test("removing the In order chip toggles sequence off", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ sequence: true, sequence_gap_days: 5 })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    expect(screen.getByText("Sequence: In order · gap 5d")).toBeInTheDocument();
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-sequence").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("sequence", false);
  });

  test("removing the range-pos chip clears it", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ min_range_pos: 80 })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    expect(screen.getByText("Range: pos ≥ 80%")).toBeInTheDocument();
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-min_range_pos").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("min_range_pos", null);
  });

  test("shows and removes the score and breakout chips", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ min_confidence: 70, min_breakout_score: 60 })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    expect(screen.getByText("Score: ≥ 70")).toBeInTheDocument();
    expect(screen.getByText("Breakout: ≥ 60")).toBeInTheDocument();
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-min_confidence").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("min_confidence", null);
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-min_breakout_score").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("min_breakout_score", null);
  });

  test("removing the range_pos sort chip resets to confidence", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ sort: "range_pos" })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    expect(screen.getByText("Sort: Near breakout")).toBeInTheDocument();
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-sort:range_pos").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("sort", "confidence");
  });

  test("pluralises group labels instead of appending s", () => {
    expect(pluralGroupLabel("Family")).toBe("Families");
    expect(pluralGroupLabel("Status")).toBe("Statuses");
    expect(pluralGroupLabel("Quality")).toBe("Qualities");
    expect(pluralGroupLabel("Search")).toBe("Searches");
    expect(pluralGroupLabel("Volume")).toBe("Volumes");
    expect(pluralGroupLabel("Widget")).toBe("Widgets");

    render(() =>       <AppliedFilters
        filters={makeFilters({ family: ["reversal", "continuation"], status: ["confirmed", "forming"] })}
        patterns={PATTERNS}
        setFilter={vi.fn()}
        resetFilters={vi.fn()}
      />);
    expect(screen.getByText("Families")).toBeInTheDocument();
    expect(screen.getByText("Statuses")).toBeInTheDocument();
    expect(screen.queryByText("Familys")).not.toBeInTheDocument();
    expect(screen.queryByText("Statuss")).not.toBeInTheDocument();
  });

  test("removing the history chip resets rows per symbol to 1", () => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ history: 5 })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    fireEvent.click(
      screen.getByTestId("patterns-applied-filter-history").querySelector(
        "[data-testid$='-remove']",
      ) as Element,
    );
    expect(setFilter).toHaveBeenCalledWith("history", 1);
  });

  test("groups the volume chips under one label (no repeated prefix)", () => {
    render(() =>       <AppliedFilters
        filters={makeFilters({ min_rel_volume: 1.5, min_volume_m: 5 })}
        patterns={PATTERNS}
        setFilter={vi.fn()}
        resetFilters={vi.fn()}
      />);
    const group = screen.getByTestId("patterns-applied-group-volume");
    expect(within(group).getByText("Volumes")).toBeInTheDocument();
    expect(within(group).getByText("rel vol ≥ 1.5")).toBeInTheDocument();
    expect(within(group).getByText("vol ≥ 5M")).toBeInTheDocument();
  });

  test("does not render the default 10d avg volume floor as a removable chip", () => {
    render(() =>       <AppliedFilters
        filters={makeFilters()}
        patterns={PATTERNS}
        setFilter={vi.fn()}
        resetFilters={vi.fn()}
      />);
    expect(screen.queryByTestId("patterns-applied-filter-min_avg_volume_10d")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-applied-filters")).toHaveClass("h-6");
  });

  test.each([
    ["min_rel_volume", "patterns-applied-filter-min_rel_volume", "min_rel_volume", null],
    ["min_volume_m", "patterns-applied-filter-min_volume_m", "min_volume_m", null],
    ["min_avg_volume_10d", "patterns-applied-filter-min_avg_volume_10d", "min_avg_volume_10d", null],
  ])("removing the %s chip clears it", (_name, testId, key, next) => {
    const setFilter = vi.fn();
    render(() =>       <AppliedFilters
        filters={makeFilters({ min_rel_volume: 1.5, min_volume_m: 5, min_avg_volume_10d: 250 })}
        patterns={PATTERNS}
        setFilter={setFilter}
        resetFilters={vi.fn()}
      />);
    fireEvent.click(
      screen.getByTestId(testId).querySelector("[data-testid$='-remove']") as Element,
    );
    expect(setFilter).toHaveBeenCalledWith(key, next);
  });
});
