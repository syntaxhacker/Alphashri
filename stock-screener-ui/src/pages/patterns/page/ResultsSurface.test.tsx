// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { PatternFilters } from "@/types/chartPatterns";
import { SCAN_PROGRESS_BANNER_HEIGHT_PX } from "@/components/patterns/ScanProgress";
import { makePatternHit } from "@/components/patterns/patternTestFixtures";
import { ResultsSurface, type ResultsSurfaceModel } from "./ResultsSurface";

const BASE_FILTERS = { sort: "confidence" } as PatternFilters;

function makeModel(overrides: Partial<ResultsSurfaceModel> = {}): ResultsSurfaceModel {
  return {
    scanActive: () => false,
    job: () => null,
    scanning: () => false,
    universe: () => "nifty500",
    timeframe: () => "15m",
    emptyCustom: () => false,
    activeChips: () => [],
    setFilter: vi.fn(),
    resetFilters: vi.fn(),
    scan: vi.fn(),
    refresh: vi.fn(),
    patterns: () => [],
    filters: () => BASE_FILTERS,
    error: () => null,
    matrixError: () => null,
    view: () => "grid",
    matrixLoading: () => false,
    loading: () => false,
    hasRows: () => false,
    filteredLatest: () => [],
    retryLoad: vi.fn(),
    retryMatrix: vi.fn(),
    ...overrides,
  };
}

const results = () => <div data-testid="results-slot" />;

describe("ResultsSurface scan slot", () => {
  afterEach(() => cleanup());

  test("no slot when idle with no rows: no banner can paint", () => {
    render(() => <ResultsSurface model={makeModel()} results={results()} />);
    expect(screen.queryByTestId("patterns-scan-progress-slot")).not.toBeInTheDocument();
  });

  test("no slot while scanning before any hits paint", () => {
    render(() => (
      <ResultsSurface
        model={makeModel({ scanActive: () => true, scanning: () => true })}
        results={results()}
      />
    ));
    expect(screen.queryByTestId("patterns-scan-progress-slot")).not.toBeInTheDocument();
  });

  test("slot and banner mount together once hits are painted", () => {
    render(() => (
      <ResultsSurface
        model={makeModel({
          scanActive: () => true,
          scanning: () => true,
          hasRows: () => true,
          filteredLatest: () => [makePatternHit()],
        })}
        results={results()}
      />
    ));
    const slot = screen.getByTestId("patterns-scan-progress-slot");
    expect(slot.style.minHeight).toBe(`${SCAN_PROGRESS_BANNER_HEIGHT_PX}px`);
    expect(slot).toContainElement(screen.getByTestId("patterns-scan-progress"));
  });
});

describe("ResultsSurface applied chips row", () => {
  afterEach(() => cleanup());

  test("collapses to zero when no chips are active", () => {
    render(() => <ResultsSurface model={makeModel()} results={results()} />);
    expect(screen.queryByTestId("patterns-applied-filters")).not.toBeInTheDocument();
  });

  test("mounts when chips are active", () => {
    const filters = { ...BASE_FILTERS, direction: ["bullish"] } as PatternFilters;
    render(() => (
      <ResultsSurface
        model={makeModel({
          filters: () => filters,
          activeChips: () => [
            { id: "direction:bullish", group: "Direction", label: "Bullish", key: "direction", nextValue: [] },
          ],
        })}
        results={results()}
      />
    ));
    expect(screen.getByTestId("patterns-applied-filters")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-applied-filter-direction:bullish")).toBeInTheDocument();
  });
});

describe("ResultsSurface results-error banner over rows", () => {
  afterEach(() => cleanup());

  test.each(["grid", "list"] as const)(
    "%s view offers the same Retry as the no-rows error state",
    (view) => {
      const retryLoad = vi.fn();
      render(() => (
        <ResultsSurface
          model={makeModel({
            view: () => view,
            hasRows: () => true,
            error: () => "boom",
            retryLoad,
          })}
          results={results()}
        />
      ));
      expect(screen.getByTestId("patterns-error-banner")).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("patterns-error-retry"));
      expect(retryLoad).toHaveBeenCalledTimes(1);
    },
  );

  test("matrix view keeps its matrix retry and also retries the results load", () => {
    const retryLoad = vi.fn();
    const retryMatrix = vi.fn();
    render(() => (
      <ResultsSurface
        model={makeModel({
          view: () => "matrix",
          hasRows: () => true,
          error: () => "boom",
          matrixError: () => "matrix boom",
          retryLoad,
          retryMatrix,
        })}
        results={results()}
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-error-retry"));
    expect(retryLoad).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("patterns-matrix-error-retry"));
    expect(retryMatrix).toHaveBeenCalledTimes(1);
  });
});
