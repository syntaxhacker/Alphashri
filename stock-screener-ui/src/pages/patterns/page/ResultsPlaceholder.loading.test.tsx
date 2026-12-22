// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { ResultsPlaceholder, type ResultsPlaceholderModel } from "./ResultsPlaceholder";
import type { ViewMode } from "./types";

function makeModel(overrides: Partial<ResultsPlaceholderModel> = {}): ResultsPlaceholderModel {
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
    ...overrides,
  };
}

describe("ResultsPlaceholder loading states", () => {
  afterEach(() => cleanup());

  test("loading announces one polite status, marks busy and never paints empty copy", () => {
    render(() => <ResultsPlaceholder model={makeModel({ view: () => "list" })} loading />);

    const loadingBox = screen.getByTestId("patterns-loading");
    expect(loadingBox).toHaveAttribute("role", "status");
    expect(loadingBox).toHaveAttribute("aria-live", "polite");
    expect(loadingBox).toHaveAttribute("aria-atomic", "true");
    expect(loadingBox).toHaveAttribute("aria-busy", "true");
    // The wrapper is the only live region: the grid skeleton nested under it
    // must not announce a second time.
    expect(screen.getAllByRole("status")).toHaveLength(1);
    // Loading is not empty: the zero-result copy must not appear mid-request.
    expect(screen.queryByTestId("patterns-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty-detail")).not.toBeInTheDocument();
  });

  test("a running scan owns the announcement: the static label stays silent", () => {
    render(() => (
      <ResultsPlaceholder
        model={makeModel({ scanActive: () => true, scanning: () => true })}
        loading
      />
    ));

    expect(screen.getByTestId("patterns-loading")).not.toHaveAttribute("role");
    // ScanProgress renders the single polite live summary for the scan.
    expect(screen.getByTestId("patterns-scan-progress-live")).toHaveAttribute("role", "status");
  });

  test("a view switch while loading swaps the skeleton to the promised surface", () => {
    const [view, setView] = createSignal<ViewMode>("grid");
    render(() => <ResultsPlaceholder model={makeModel({ view })} loading />);

    expect(screen.getByTestId("patterns-skeleton-grid")).toBeInTheDocument();

    setView("matrix");
    expect(screen.getByTestId("patterns-skeleton-matrix")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-skeleton-grid")).not.toBeInTheDocument();

    setView("list");
    expect(screen.getByTestId("patterns-skeleton-list")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-skeleton-matrix")).not.toBeInTheDocument();
  });

  test("the settled empty state is distinct from loading", () => {
    render(() => <ResultsPlaceholder model={makeModel()} loading={false} />);

    expect(screen.queryByTestId("patterns-loading")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-empty")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "No results yet for nifty500 · 15m — run a scan.",
    );
  });
});
