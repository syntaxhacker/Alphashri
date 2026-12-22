// @vitest-environment happy-dom
/**
 * ResultsSearch's 300ms debounce: typing is a high-frequency trigger and each
 * commit refetches results. Bursts must collapse into one commit, the pending
 * commit must survive blur/Enter (there is no flush that cancels it), and
 * unmounting clears the timer.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { PatternFilters } from "@/types/chartPatterns";
import { ResultsSearch } from "./ResultsSearch";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

type FiltersFixture = PatternFilters & { q?: string };

function makeFilters(overrides: Partial<FiltersFixture> = {}): PatternFilters {
  return {
    family: [],
    pattern_id: [],
    direction: [],
    status: [],
    quality: null,
    formed_within_bars: null,
    volume_confirmed: null,
    min_rr: null,
    symbol: null,
    min_base_days: null,
    max_range_pct: null,
    sort: "confidence",
    ...overrides,
  } as PatternFilters;
}

function renderHarness(setFilter: (key: string, value: unknown) => void) {
  return render(() => {
    const [filters] = createSignal(makeFilters());
    return <ResultsSearch filters={filters()} setFilter={setFilter} />;
  });
}

describe("ResultsSearch debounce", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("rapid typing commits once with the final trimmed query", async () => {
    const setFilter = vi.fn();
    renderHarness(setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.input(input, { target: { value: "b" } });
    fireEvent.input(input, { target: { value: "ba" } });
    fireEvent.input(input, { target: { value: " bank " } });

    await vi.advanceTimersByTimeAsync(299);
    expect(setFilter).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(setFilter).toHaveBeenCalledTimes(1);
    expect(setFilter).toHaveBeenCalledWith("q", "bank");
  });

  test("blur does not drop the pending commit", async () => {
    const setFilter = vi.fn();
    renderHarness(setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.focus(input);
    fireEvent.input(input, { target: { value: "bank" } });
    fireEvent.blur(input);

    await vi.advanceTimersByTimeAsync(300);
    expect(setFilter).toHaveBeenCalledTimes(1);
    expect(setFilter).toHaveBeenCalledWith("q", "bank");
  });

  test("Enter does not drop the pending commit", async () => {
    const setFilter = vi.fn();
    renderHarness(setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.input(input, { target: { value: "bank" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await vi.advanceTimersByTimeAsync(300);
    expect(setFilter).toHaveBeenCalledTimes(1);
    expect(setFilter).toHaveBeenCalledWith("q", "bank");
  });

  test("unmount clears the pending debounce timer (no commit after teardown)", async () => {
    const setFilter = vi.fn();
    const { unmount } = renderHarness(setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.input(input, { target: { value: "bank" } });
    unmount();

    await vi.advanceTimersByTimeAsync(1000);
    expect(setFilter).not.toHaveBeenCalled();
  });
});
