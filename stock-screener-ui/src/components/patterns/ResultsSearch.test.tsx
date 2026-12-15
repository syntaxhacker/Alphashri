// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor, fireEvent } from "@solidjs/testing-library";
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

function renderHarness(initialFilters: PatternFilters, setFilter: (key: string, value: unknown) => void) {
  let echo!: (f: PatternFilters) => void;
  const result = render(() => {
    const [filters, setFilters] = createSignal(initialFilters);
    echo = setFilters;
    return <ResultsSearch filters={filters()} setFilter={setFilter} />;
  });
  return { ...result, echo: (f: PatternFilters) => echo(f) };
}

describe("ResultsSearch", () => {
  afterEach(() => cleanup());

  test("typing commits a debounced filters.q once", async () => {
    const setFilter = vi.fn();
    renderHarness(makeFilters(), setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.input(input, { target: { value: "bank" } });

    await waitFor(() => expect(setFilter).toHaveBeenCalledWith("q", "bank"));
    expect(setFilter).toHaveBeenCalledTimes(1);
  });

  test("search input aria-label carries the / focus hint, placeholder unchanged", () => {
    renderHarness(makeFilters(), vi.fn());
    const input = screen.getByTestId("patterns-results-search");
    expect(input).toHaveAttribute("placeholder", "Search results…");
    expect(input).toHaveAttribute("aria-label", "Search results… (press / to focus)");
  });

  test("clear button appears only with text and clears the committed query", async () => {
    const setFilter = vi.fn();
    const { echo } = renderHarness(makeFilters(), setFilter);
    const input = screen.getByTestId("patterns-results-search");
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();

    fireEvent.input(input, { target: { value: "bank" } });
    await waitFor(() => expect(setFilter).toHaveBeenCalledWith("q", "bank"));
    // The real store echoes the commit back into filters.q.
    echo(makeFilters({ q: "bank" }));

    fireEvent.click(screen.getByTestId("patterns-results-search-clear"));
    expect(input).toHaveValue("");
    await waitFor(() => expect(setFilter).toHaveBeenCalledWith("q", ""));
  });

  test("renders the current value", () => {
    renderHarness(makeFilters({ q: "infy" }), vi.fn());
    expect(screen.getByTestId("patterns-results-search")).toHaveValue("infy");
  });

  test("keeps characters typed after a commit when the parent echoes q back", async () => {
    const setFilter = vi.fn();
    const { echo } = renderHarness(makeFilters(), setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.input(input, { target: { value: "bank" } });
    await waitFor(() => expect(setFilter).toHaveBeenCalledWith("q", "bank"));

    fireEvent.input(input, { target: { value: "banks" } });
    expect(input).toHaveValue("banks");

    // The late echo of our own commit (filters.q === "bank") must NOT clobber it.
    echo(makeFilters({ q: "bank" }));
    expect(input).toHaveValue("banks");
    await waitFor(() => expect(setFilter).toHaveBeenCalledWith("q", "banks"));
  });

  test("typing during a streaming external update does not lose text", async () => {
    const setFilter = vi.fn();
    const { echo } = renderHarness(makeFilters(), setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.focus(input);
    fireEvent.input(input, { target: { value: "ban" } });
    // Streaming recreates the filters object with the stale pre-commit q.
    echo(makeFilters({ q: "" }));
    expect(input).toHaveValue("ban");

    fireEvent.input(input, { target: { value: "bank" } });
    echo(makeFilters({ q: "" }));
    expect(input).toHaveValue("bank");

    await waitFor(() => expect(setFilter).toHaveBeenCalledWith("q", "bank"));
    expect(setFilter).toHaveBeenCalledTimes(1);
  });

  test("an external reset while focused applies only after blur", async () => {
    const setFilter = vi.fn();
    const { echo } = renderHarness(makeFilters({ q: "bank" }), setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.focus(input);
    echo(makeFilters({ q: "" }));
    expect(input).toHaveValue("bank");

    fireEvent.blur(input);
    await waitFor(() => expect(input).toHaveValue(""));
    // The deferred reset must settle as "" — never re-commit the stale text.
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(setFilter).not.toHaveBeenCalledWith("q", "bank");
  });

  test("Clear-all style reset after a committed search does not re-commit the old query", async () => {
    const setFilter = vi.fn();
    const { echo } = renderHarness(makeFilters(), setFilter);
    const input = screen.getByTestId("patterns-results-search");

    // Live sequence: user types, the debounced commit lands, box stays focused.
    fireEvent.focus(input);
    fireEvent.input(input, { target: { value: "bank" } });
    await waitFor(() => expect(setFilter).toHaveBeenCalledWith("q", "bank"));
    echo(makeFilters({ q: "bank" }));

    // Clear-all: store resets q to "" while the box is still focused.
    echo(makeFilters({ q: "" }));
    fireEvent.blur(input);
    await waitFor(() => expect(input).toHaveValue(""));
    await new Promise((resolve) => setTimeout(resolve, 450));
    // Exactly one commit ever: the user's typing. The reset must not bounce.
    expect(setFilter).toHaveBeenCalledTimes(1);
    expect(setFilter).toHaveBeenCalledWith("q", "bank");
  });

  test("an external q reset (Clear all) is not re-committed by the stale debounced value", async () => {
    const setFilter = vi.fn();
    const { echo } = renderHarness(makeFilters({ q: "bank" }), setFilter);
    const input = screen.getByTestId("patterns-results-search");
    expect(input).toHaveValue("bank");

    echo(makeFilters({ q: "" }));
    await waitFor(() => expect(input).toHaveValue(""));
    // Longer than the debounce: the reset must not bounce back to "bank".
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(setFilter).not.toHaveBeenCalled();
  });

  test("propagates an external q reset (Clear filters) to the input", () => {
    const { echo } = renderHarness(makeFilters({ q: "bank" }), vi.fn());
    const input = screen.getByTestId("patterns-results-search");
    expect(input).toHaveValue("bank");

    echo(makeFilters({ q: "" }));
    expect(input).toHaveValue("");
  });

  test("does not commit on mount or when filters.q already matches", async () => {
    const setFilter = vi.fn();
    const { echo } = renderHarness(makeFilters({ q: "bank" }), setFilter);
    // Longer than the 300ms debounce: an unchanged query must never re-commit.
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(setFilter).not.toHaveBeenCalled();

    echo(makeFilters({ q: "bank" }));
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(setFilter).not.toHaveBeenCalled();
  });

  test("spaces-only typing commits nothing (whitespace is no query)", async () => {
    const setFilter = vi.fn();
    renderHarness(makeFilters(), setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.input(input, { target: { value: "   " } });
    // Longer than the 300ms debounce: a spaces-only query must never commit.
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(setFilter).not.toHaveBeenCalled();
  });

  test("padded typing commits the trimmed query once", async () => {
    const setFilter = vi.fn();
    renderHarness(makeFilters(), setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.input(input, { target: { value: "  bank  " } });
    await waitFor(() => expect(setFilter).toHaveBeenCalledWith("q", "bank"));
    expect(setFilter).toHaveBeenCalledTimes(1);
  });

  test("parent echo of a commit does not trigger a second commit", async () => {
    const setFilter = vi.fn();
    const { echo } = renderHarness(makeFilters(), setFilter);
    const input = screen.getByTestId("patterns-results-search");

    fireEvent.input(input, { target: { value: "bank" } });
    await waitFor(() => expect(setFilter).toHaveBeenCalledWith("q", "bank"));

    // Late store echo of our own commit must not re-commit.
    echo(makeFilters({ q: "bank" }));
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(setFilter).toHaveBeenCalledTimes(1);
  });
});
