// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { PatternFilters, PatternSummary } from "@/types/chartPatterns";
import { ApiError } from "@/api/apiError";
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

describe("ResultsSurface degraded backend states", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const degraded = (code: string, retryAfterMs: number | null, message: string) =>
    new ApiError(message, 503, retryAfterMs, "server", code);

  test("a structured 503 names the dependency and holds Retry for Retry-After", async () => {
    vi.useFakeTimers();
    const retryLoad = vi.fn();
    render(() => (
      <ResultsSurface
        model={makeModel({
          error: () => "The database is unavailable right now.",
          apiError: () =>
            degraded("database_unavailable", 5_000, "The database is unavailable right now."),
          retryLoad,
        })}
        results={results()}
      />
    ));
    // No rows: the notice owns the surface instead of the zero-result copy.
    expect(screen.getByTestId("patterns-error-state")).toBeInTheDocument();
    const notice = screen.getByTestId("patterns-error");
    expect(notice).toHaveTextContent("Database unavailable");
    expect(notice).not.toHaveTextContent("database_unavailable");
    const retry = screen.getByTestId("patterns-error-retry");
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent("Retry in 5s");

    await vi.advanceTimersByTimeAsync(5_000);
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    expect(retryLoad).toHaveBeenCalledTimes(1);
  });

  test("an SSE tradingview_unavailable error over painted rows keeps rows and the retry", () => {
    const retryLoad = vi.fn();
    render(() => (
      <ResultsSurface
        model={makeModel({
          hasRows: () => true,
          filteredLatest: () => [makePatternHit()],
          error: () => "TradingView data source is unavailable.",
          apiError: () =>
            degraded("tradingview_unavailable", 60_000, "TradingView data source is unavailable."),
          retryLoad,
        })}
        results={results()}
      />
    ));
    expect(screen.getByTestId("patterns-error-banner")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-error")).toHaveTextContent("TradingView unavailable");
    expect(screen.getByTestId("patterns-error-retry")).toBeDisabled();
  });

  test("a structured matrix 503 names the dependency and honours Retry-After", async () => {
    vi.useFakeTimers();
    const retryMatrix = vi.fn();
    render(() => (
      <ResultsSurface
        model={makeModel({
          view: () => "matrix",
          matrixError: () => "Database unavailable right now — retry shortly",
          matrixApiError: () =>
            degraded("database_unavailable", 5_000, "Database unavailable right now."),
          retryMatrix,
        })}
        results={results()}
      />
    ));
    expect(screen.getByTestId("patterns-matrix-error-state")).toBeInTheDocument();
    const notice = screen.getByTestId("patterns-matrix-error");
    expect(notice).toHaveTextContent("Database unavailable");
    expect(notice).not.toHaveTextContent("database_unavailable");
    const retry = screen.getByTestId("patterns-matrix-error-retry");
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent("Retry in 5s");

    await vi.advanceTimersByTimeAsync(5_000);
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    expect(retryMatrix).toHaveBeenCalledTimes(1);
  });

  test("an unknown failure keeps the fixed Patterns copy (no raw detail)", () => {
    render(() => (
      <ResultsSurface
        model={makeModel({
          error: () => "boom",
          apiError: () => new ApiError("boom", 500, null, "server", "internal_error"),
        })}
        results={results()}
      />
    ));
    expect(screen.getByTestId("patterns-error")).toHaveTextContent(
      "Patterns could not be loaded. Try again.",
    );
  });

  test("a 503 upstox_credential_missing offers the connection hint, never the raw detail", () => {
    render(() => (
      <ResultsSurface
        model={makeModel({
          error: () => "Upstox isn't connected, so live market data can't load.",
          apiError: () =>
            new ApiError(
              "Upstox isn't connected, so live market data can't load.",
              503,
              null,
              "credential_missing",
              "upstox_credential_missing",
            ),
        })}
        results={results()}
      />
    ));
    const notice = screen.getByTestId("patterns-error");
    expect(notice).toHaveTextContent("Connect Upstox in Settings → Brokers");
    expect(notice).not.toHaveTextContent("live market data can't load");
    expect(notice).not.toHaveTextContent("upstox_credential_missing");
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

describe("ResultsSurface no-scan vs filtered-out empty state", () => {
  afterEach(() => cleanup());

  const chips = () => [
    { id: "direction:bullish", group: "Direction", label: "Bullish", key: "direction", nextValue: [] },
  ];
  const summary = (scanned: number, lastScanAt: string | null): PatternSummary => ({
    scanned,
    patterns: 0,
    in_view: 0,
    confirmed: 0,
    forming: 0,
    bullish: 0,
    bearish: 0,
    data_through: null,
    last_scan_at: lastScanAt,
  });

  test("unscanned scope with active filters offers Scan + Reset filters, not filter blame", () => {
    const model = makeModel({
      universe: () => "ALL EQUITY TRADEABLE",
      timeframe: () => "5m",
      summary: () => summary(0, null),
      restrictiveFilters: () => true,
      activeChips: chips,
    });
    render(() => <ResultsSurface model={model} results={results()} />);
    expect(screen.getByTestId("patterns-applied-filters")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No scan yet");
    expect(screen.getByTestId("patterns-empty")).not.toHaveTextContent("No matches for 1 filter");
    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "No results yet for ALL EQUITY TRADEABLE · 5m — run a scan.",
    );
    fireEvent.click(screen.getByTestId("patterns-empty-scan"));
    expect(model.scan).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("patterns-empty-reset-filters"));
    expect(model.resetFilters).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("results-slot")).not.toBeInTheDocument();
  });

  test("scanned scope with active filters keeps Clear filters and no scan CTA", () => {
    const model = makeModel({
      summary: () => summary(500, "2026-12-24T10:00:00+05:30"),
      restrictiveFilters: () => true,
      activeChips: chips,
    });
    render(() => <ResultsSurface model={model} results={results()} />);
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No matches for 1 filter");
    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "No patterns match the active filters in the current results.",
    );
    fireEvent.click(screen.getByTestId("patterns-empty-clear-filters"));
    expect(model.resetFilters).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("patterns-empty-scan")).not.toBeInTheDocument();
  });
});
