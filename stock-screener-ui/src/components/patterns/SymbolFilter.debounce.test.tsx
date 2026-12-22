// @vitest-environment happy-dom
/**
 * SymbolFilter's 250ms debounce: typing is a high-frequency trigger and each
 * committed term costs a symbol-search request, so bursts collapse into one
 * search for the final term, and unmounting clears the pending timer.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import type { PatternFilters } from "@/types/chartPatterns";

const searchSymbols = vi.fn();
vi.mock("@/api/symbols", () => ({
  searchSymbols: (...args: unknown[]) => searchSymbols(...args),
}));

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

import { SymbolFilter } from "./SymbolFilter";

function makeFilters(overrides: Partial<PatternFilters & { symbols?: string[] }> = {}): PatternFilters {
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

function renderFilter() {
  render(() => <SymbolFilter filters={makeFilters()} setFilter={vi.fn()} />);
  return within(screen.getByTestId("patterns-symbol-filter")).getByRole("combobox");
}

describe("SymbolFilter debounce", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    searchSymbols.mockResolvedValue([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("rapid keystrokes fire one search for the final term, not the intermediates", async () => {
    const combo = renderFilter();
    fireEvent.focus(combo);
    fireEvent.input(combo, { target: { value: "r" } });
    fireEvent.input(combo, { target: { value: "re" } });
    fireEvent.input(combo, { target: { value: "rel" } });

    await vi.advanceTimersByTimeAsync(249);
    expect(searchSymbols).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(searchSymbols).toHaveBeenCalledTimes(1);
    expect(searchSymbols).toHaveBeenCalledWith("rel", 20);
  });

  test("unmount clears the pending debounce timer (no search after teardown)", async () => {
    const { unmount } = render(() => (
      <SymbolFilter filters={makeFilters()} setFilter={vi.fn()} />
    ));
    const combo = within(screen.getByTestId("patterns-symbol-filter")).getByRole("combobox");
    fireEvent.focus(combo);
    fireEvent.input(combo, { target: { value: "reli" } });

    unmount();
    await vi.advanceTimersByTimeAsync(1000);
    expect(searchSymbols).not.toHaveBeenCalled();
  });
});
