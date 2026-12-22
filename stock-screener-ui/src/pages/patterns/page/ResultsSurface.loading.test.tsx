// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { PatternFilters } from "@/types/chartPatterns";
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

describe("ResultsSurface scan banner vs loading placeholder", () => {
  afterEach(() => cleanup());

  test("the banner returns when matrix loading settles without new rows", () => {
    const [matrixLoading, setMatrixLoading] = createSignal(true);
    render(() => (
      <ResultsSurface
        model={makeModel({
          scanActive: () => true,
          scanning: () => true,
          view: () => "matrix",
          matrixLoading,
          loading: () => true,
          hasRows: () => false,
          filteredLatest: () => [makePatternHit()],
        })}
        results={results()}
      />
    ));

    // While the placeholder owns the area it renders the progress as a block.
    expect(screen.getByTestId("patterns-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-scan-progress-slot")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("patterns-scan-progress")).toHaveLength(1);

    // Matrix load settles, rows unchanged: the placeholder leaves and the
    // banner (the scan summary above the surface) takes over.
    setMatrixLoading(false);
    expect(screen.queryByTestId("patterns-loading")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-scan-progress-slot")).toBeInTheDocument();
  });

  test("painted rows keep the results while loading: no placeholder", () => {
    render(() => (
      <ResultsSurface
        model={makeModel({
          scanActive: () => true,
          scanning: () => true,
          view: () => "matrix",
          matrixLoading: () => true,
          loading: () => true,
          hasRows: () => true,
          filteredLatest: () => [makePatternHit()],
        })}
        results={results()}
      />
    ));

    expect(screen.queryByTestId("patterns-loading")).not.toBeInTheDocument();
    expect(screen.getByTestId("results-slot")).toBeInTheDocument();
    // The banner is legitimate here: nothing else is showing the scan.
    expect(screen.getByTestId("patterns-scan-progress-slot")).toBeInTheDocument();
  });

  test("the banner still renders once rows are painted", () => {
    render(() => (
      <ResultsSurface
        model={makeModel({
          scanActive: () => true,
          scanning: () => true,
          view: () => "grid",
          hasRows: () => true,
          filteredLatest: () => [makePatternHit()],
        })}
        results={results()}
      />
    ));

    expect(screen.getByTestId("patterns-scan-progress-slot")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-loading")).not.toBeInTheDocument();
  });
});
