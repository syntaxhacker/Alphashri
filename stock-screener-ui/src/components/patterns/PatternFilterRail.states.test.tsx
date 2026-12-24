// @vitest-environment happy-dom
/**
 * Filter-rail empty/unknown states: silent unknown counts during load/error
 * never read as a fake zero, and an empty pattern gallery names the cause with
 * a recovery control instead of rendering blank.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { PatternFilters } from "@/types/chartPatterns";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import { PatternFilterRail, type PatternFilterRailProps } from "./PatternFilterRail";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

function makeProps(overrides: Partial<PatternFilterRailProps> = {}): PatternFilterRailProps {
  return {
    patterns: [
      {
        pattern_id: "falling_wedge",
        name: "Falling Wedge",
        family: "reversal",
        direction: "bullish",
        description: "",
      },
    ],
    results: [],
    filters: { ...DEFAULT_PATTERN_FILTERS } as PatternFilters,
    setFilter: vi.fn(),
    resetFilters: vi.fn(),
    applyFilters: vi.fn(),
    ...overrides,
  };
}

describe("PatternFilterRail empty and unknown states", () => {
  afterEach(() => cleanup());

  test("no summary and no results shows unknown counts, never fake zeros", () => {
    render(() => <PatternFilterRail {...makeProps({ summary: null, results: [] })} />);
    expect(screen.getByTestId("patterns-filter-pattern-falling_wedge")).toHaveTextContent(
      "Falling Wedge (—)",
    );
    expect(screen.getByTestId("patterns-filter-pattern-falling_wedge")).not.toHaveTextContent(
      "(0)",
    );
  });

  test("a search with no catalog matches names the query and offers Clear search", () => {
    render(() => <PatternFilterRail {...makeProps({ results: [] })} />);
    const search = screen.getByTestId("patterns-filter-search");
    fireEvent.input(search, { target: { value: "zzzz-no-such-pattern" } });

    const empty = screen.getByTestId("patterns-filter-empty");
    expect(empty).toHaveTextContent('No patterns match "zzzz-no-such-pattern".');
    expect(screen.queryAllByTestId(/^patterns-filter-pattern-/)).toHaveLength(0);

    fireEvent.click(screen.getByTestId("patterns-filter-search-clear-empty"));
    expect(screen.queryByTestId("patterns-filter-empty")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^patterns-filter-pattern-/).length).toBeGreaterThan(0);
  });

  test("Hide 0 with no populated patterns explains the filter and offers Show all", () => {
    render(() => (
      <PatternFilterRail
        {...makeProps({
          results: [],
          summary: {
            scanned: 0,
            patterns: 0,
            in_view: 0,
            confirmed: 0,
            bullish: 0,
            bearish: 0,
            data_through: null,
            pattern_counts: {},
            family_counts: {},
          },
        })}
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-filter-hide-zero"));

    const empty = screen.getByTestId("patterns-filter-empty");
    expect(empty).toHaveTextContent("No patterns have results yet.");
    fireEvent.click(screen.getByTestId("patterns-filter-hide-zero-clear"));
    expect(screen.queryByTestId("patterns-filter-empty")).not.toBeInTheDocument();
  });

  test("summary-present zero counts stay a truthful (0), distinct from unknown (—)", () => {
    const { unmount } = render(() => (
      <PatternFilterRail {...makeProps({ results: [] })} />
    ));
    expect(screen.getByTestId("patterns-filter-pattern-falling_wedge")).toHaveTextContent(
      "Falling Wedge (—)",
    );
    unmount();

    render(() => (
      <PatternFilterRail
        {...makeProps({
          results: [],
          summary: {
            scanned: 0,
            patterns: 0,
            in_view: 0,
            confirmed: 0,
            bullish: 0,
            bearish: 0,
            data_through: null,
            pattern_counts: {},
            family_counts: {},
          },
        })}
      />
    ));
    expect(screen.getByTestId("patterns-filter-pattern-falling_wedge")).toHaveTextContent(
      "Falling Wedge (0)",
    );
  });
});
