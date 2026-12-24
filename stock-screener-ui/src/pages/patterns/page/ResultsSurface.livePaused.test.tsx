// @vitest-environment happy-dom
/**
 * Live pane paused-state honesty: paused/disabled live-loop status stays
 * visible as a reason chip even while rows are painted, so a frozen feed
 * never reads as healthy. Waiting/healthy, empty, and non-live scopes show
 * no chip (the empty placeholder owns the zero-row paused copy).
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { LiveLoopStatus } from "@/state/chartPatterns";
import type { PatternFilters } from "@/types/chartPatterns";
import { ResultsSurface, type ResultsSurfaceModel } from "./ResultsSurface";

const BASE_FILTERS = { sort: "confidence" } as PatternFilters;

function makeModel(overrides: Partial<ResultsSurfaceModel> = {}): ResultsSurfaceModel {
  return {
    scanActive: () => false,
    job: () => null,
    scanning: () => false,
    universe: () => "live",
    timeframe: () => "5m",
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
    hasRows: () => true,
    filteredLatest: () => [],
    retryLoad: vi.fn(),
    retryMatrix: vi.fn(),
    liveStatus: () => null,
    ...overrides,
  };
}

const results = () => <div data-testid="results-slot" />;

describe("ResultsSurface live paused reason chip", () => {
  afterEach(() => cleanup());

  test("a paused live loop shows its headline and human reason beside painted rows", () => {
    render(() => (
      <ResultsSurface
        model={makeModel({
          liveStatus: () => ({
            enabled: true,
            seed_pause_reason: "api_budget_reserve",
            seeded_symbols: 120,
            total_symbols: 501,
          }),
        })}
        results={results()}
      />
    ));

    const chip = screen.getByTestId("patterns-live-paused");
    expect(chip).toHaveAttribute("role", "status");
    expect(chip).toHaveTextContent("Live seeding is waiting for API budget");
    expect(screen.getByTestId("patterns-live-paused-reason")).toHaveTextContent(
      "API budget reserve reached",
    );
    expect(chip).toHaveAttribute("title", expect.stringContaining("120 / 501 symbols seeded"));
    expect(screen.getByTestId("results-slot")).toBeInTheDocument();
  });

  test("a paused status arriving after mount appears reactively", () => {
    const [status, setStatus] = createSignal<LiveLoopStatus | null>(null);
    render(() => (
      <ResultsSurface model={makeModel({ liveStatus: status })} results={results()} />
    ));
    expect(screen.queryByTestId("patterns-live-paused")).not.toBeInTheDocument();

    setStatus({ enabled: true, seed_pause_reason: "api_budget_reserve" });
    const chip = screen.getByTestId("patterns-live-paused");
    expect(chip).toHaveTextContent("Live seeding is waiting for API budget");
    expect(screen.getByTestId("patterns-live-paused-reason")).toHaveTextContent(
      "API budget reserve reached",
    );
  });

  test("an unknown pause reason is humanized instead of hidden", () => {
    render(() => (
      <ResultsSurface
        model={makeModel({
          liveStatus: () => ({ enabled: true, seed_pause_reason: "some_new_limit" }),
        })}
        results={results()}
      />
    ));
    expect(screen.getByTestId("patterns-live-paused")).toHaveTextContent("Live seeding paused");
    expect(screen.getByTestId("patterns-live-paused-reason")).toHaveTextContent(
      "some new limit",
    );
  });

  test("a disabled live loop names the server kill switch", () => {
    render(() => (
      <ResultsSurface
        model={makeModel({ liveStatus: () => ({ enabled: false }) })}
        results={results()}
      />
    ));
    const chip = screen.getByTestId("patterns-live-paused");
    expect(chip).toHaveTextContent("Live Intraday is off");
    expect(screen.getByTestId("patterns-live-paused-reason")).toHaveTextContent(
      "disabled on this server",
    );
  });

  test("waiting, missing, empty-row, and non-live scopes show no paused chip", () => {
    const waiting = render(() => (
      <ResultsSurface
        model={makeModel({
          liveStatus: () => ({ enabled: true, seed_pause_reason: null }),
        })}
        results={results()}
      />
    ));
    expect(screen.queryByTestId("patterns-live-paused")).not.toBeInTheDocument();
    waiting.unmount();

    const missing = render(() => (
      <ResultsSurface model={makeModel({ liveStatus: () => null })} results={results()} />
    ));
    expect(screen.queryByTestId("patterns-live-paused")).not.toBeInTheDocument();
    missing.unmount();

    const noRows = render(() => (
      <ResultsSurface
        model={makeModel({
          hasRows: () => false,
          liveStatus: () => ({ enabled: true, seed_pause_reason: "api_budget_exhausted" }),
        })}
        results={results()}
      />
    ));
    // No rows: the empty placeholder owns the paused copy, not this banner.
    expect(screen.queryByTestId("patterns-live-paused")).not.toBeInTheDocument();
    noRows.unmount();

    render(() => (
      <ResultsSurface
        model={makeModel({
          universe: () => "nifty500",
          liveStatus: () => ({ enabled: true, seed_pause_reason: "api_budget_exhausted" }),
        })}
        results={results()}
      />
    ));
    expect(screen.queryByTestId("patterns-live-paused")).not.toBeInTheDocument();
  });
});
