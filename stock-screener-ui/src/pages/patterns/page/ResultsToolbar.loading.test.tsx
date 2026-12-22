// @vitest-environment happy-dom
/**
 * Load-more pending state: while the appended page is in flight the control
 * reads "Loading…", is disabled (no re-trigger) and marks itself busy; once the
 * in-flight signal drops (completion or error) it returns to an enabled
 * "Load more".
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { PatternFilters } from "@/types/chartPatterns";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeStyle } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeStyle };
});

vi.mock("@/components/patterns/SymbolFilter", () => ({
  SymbolFilter: () => <div data-testid="symbol-filter" />,
}));
vi.mock("@/components/patterns/TimeframeSelect", () => ({
  TimeframeSelect: () => <div data-testid="timeframe-select" />,
}));
vi.mock("@/components/patterns/LookbackSelect", () => ({
  LookbackSelect: () => <div data-testid="lookback-select" />,
}));
vi.mock("@/components/patterns/ResultsSearch", () => ({
  ResultsSearch: () => <div data-testid="results-search" />,
}));
vi.mock("@/components/patterns/ReplayScanControl", () => ({
  ReplayScanControl: () => <div data-testid="replay-scan-control" />,
}));

import { ResultsToolbar, type ResultsToolbarProps } from "./ResultsToolbar";

function props(overrides: Partial<ResultsToolbarProps> = {}): ResultsToolbarProps {
  const noop = vi.fn();
  return {
    filters: () => ({} as PatternFilters),
    setFilter: noop,
    selectSymbols: noop,
    timeframes: () => [],
    timeframe: () => "1D",
    tfSelection: () => ["1D"],
    matrixAllTimeframes: () => false,
    setMatrixAllTimeframes: noop,
    setTimeframe: noop,
    lookbackBars: () => null,
    setLookbackBars: noop,
    scanReplay: noop,
    replayAsOf: () => null,
    view: () => "matrix",
    changeView: noop,
    universe: () => "nifty500",
    indexGroup: () => "all",
    changeIndexGroup: noop,
    activeFilterCount: () => 0,
    activeFilterGroups: () => [],
    openFilters: noop,
    copyCsv: noop,
    copySymbols: noop,
    resultCount: () => 0,
    rawResultCount: () => 0,
    scanning: () => false,
    emptyCustom: () => false,
    forceRefresh: noop,
    copyMsg: () => null,
    copyFailed: () => false,
    streaming: () => false,
    total: () => 0,
    ...overrides,
  };
}

const paged = (overrides: Partial<ResultsToolbarProps> = {}) =>
  props({
    rawResultCount: () => 200,
    total: () => 500,
    resultsOffset: () => 200,
    resultsHasMore: () => true,
    loadMore: vi.fn(),
    ...overrides,
  });

afterEach(cleanup);

describe("ResultsToolbar load-more pending state", () => {
  test("in flight: pending label, disabled, busy, and no re-trigger", () => {
    const loadMore = vi.fn();
    render(() => <ResultsToolbar {...paged({ streaming: () => true, loadMore })} />);

    const button = screen.getByTestId("patterns-load-more");
    expect(button).toHaveTextContent("Loading…");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");

    fireEvent.click(button);
    expect(loadMore).not.toHaveBeenCalled();
  });

  test("cleared: a finished or failed load returns to an enabled Load more", () => {
    const loadMore = vi.fn();
    const [streaming, setStreaming] = createSignal(true);
    render(() => <ResultsToolbar {...paged({ streaming, loadMore })} />);

    expect(screen.getByTestId("patterns-load-more")).toHaveTextContent("Loading…");

    // The store clears `streaming` on completion and on error alike.
    setStreaming(false);
    const button = screen.getByTestId("patterns-load-more");
    expect(button).toHaveTextContent("Load more");
    expect(button).not.toBeDisabled();
    expect(button).not.toHaveAttribute("aria-busy");

    fireEvent.click(button);
    expect(loadMore).toHaveBeenCalledTimes(1);
  });
});
