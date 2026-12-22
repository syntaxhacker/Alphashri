// @vitest-environment happy-dom
/**
 * Loading-state honesty on the results surfaces: a pending reload with nothing
 * painted is "unknown", never a zero count, and the painted surfaces receive
 * the loading flag. Painted rows keep their count during a reload.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { ResultsView, type ResultsViewModel } from "./ResultsView";

const narrowCtl = vi.hoisted(() => ({ narrow: false }));
vi.mock("@/components/patterns/narrowLayout", () => ({
  usePatternsNarrow: () => () => narrowCtl.narrow,
}));

vi.mock("@/components/patterns/PatternGrid", () => ({
  PatternGrid: () => <div data-testid="mock-grid" />,
}));
vi.mock("@/components/patterns/PatternNarrowResults", () => ({
  PatternNarrowResults: (props: { loading?: boolean }) => (
    <div data-testid="mock-narrow" data-loading={String(props.loading ?? false)} />
  ),
}));
vi.mock("@/components/patterns/PatternFullscreenView", () => ({
  PatternFullscreenView: () => null,
}));
vi.mock("@/components/patterns/PatternListView", () => ({
  PatternListView: (props: { loading?: boolean }) => (
    <div data-testid="mock-list" data-loading={String(props.loading ?? false)} />
  ),
}));
vi.mock("@/components/patterns/PatternSymbolMatrix", () => ({
  PatternSymbolMatrix: (props: { loading?: boolean }) => (
    <div data-testid="mock-matrix" data-loading={String(props.loading ?? false)} />
  ),
}));

const hit = {
  id: 1,
  symbol: "IRCON",
  timeframe: "1D",
  pattern_id: "falling_wedge",
} as never;

function makeModel(overrides: Partial<ResultsViewModel> = {}): ResultsViewModel {
  return {
    view: () => "list",
    filters: () => ({ sort: "confidence" }),
    openFromCard: vi.fn(),
    filteredMatrixRows: () => [],
    matrixVisibleTimeframes: () => [],
    openChartHit: vi.fn(),
    changeMembers: vi.fn(),
    fullscreen: () => null,
    setMatrixOrder: vi.fn(),
    setListOrder: vi.fn(),
    filteredLatest: () => [],
    openSymbolPinned: vi.fn(),
    showRefresh: () => false,
    isDesktop: () => true,
    activeTab: () => "scan",
    chartMaximized: () => false,
    chartViewProps: {},
    pinFullscreen: vi.fn(),
    stepChart: vi.fn(),
    activeIndex: () => -1,
    dockSequence: () => [],
    closeChart: vi.fn(),
    setChartMaximized: vi.fn(),
    changeFullscreenAsOf: vi.fn(),
    ...overrides,
  } as unknown as ResultsViewModel;
}

afterEach(() => {
  narrowCtl.narrow = false;
  cleanup();
});

describe("ResultsView loading honesty", () => {
  test("a pending first load announces loading, not a zero count", () => {
    render(() => <ResultsView model={makeModel({ showRefresh: () => true })} />);

    expect(screen.getByTestId("patterns-result-count-live")).toHaveTextContent(
      "Loading patterns…",
    );
    expect(screen.getByTestId("mock-list")).toHaveAttribute("data-loading", "true");
  });

  test("a settled empty result is announced as zero", () => {
    render(() => <ResultsView model={makeModel()} />);

    expect(screen.getByTestId("patterns-result-count-live")).toHaveTextContent(
      "0 patterns in view (list)",
    );
    expect(screen.getByTestId("mock-list")).toHaveAttribute("data-loading", "false");
  });

  test("painted rows during a pending reload keep their count and are not swapped for a loader", () => {
    render(() => (
      <ResultsView model={makeModel({ showRefresh: () => true, filteredLatest: () => [hit] })} />
    ));

    const count = screen.getByTestId("patterns-result-count-live");
    expect(count).toHaveTextContent("1 pattern in view (list, 1D)");
    // The count is plain text while the refresh chip announces, so the two
    // polite regions never stack.
    expect(count).not.toHaveAttribute("aria-live");
    expect(count).not.toHaveAttribute("role", "status");
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toBe(screen.getByTestId("patterns-refreshing"));
    expect(screen.getByTestId("patterns-refreshing")).toHaveTextContent(
      "Showing previous results",
    );
    // Painted rows are kept: the list stub never gets the loader flag.
    expect(screen.getByTestId("mock-list")).toHaveAttribute("data-loading", "false");
  });

  test("the narrow surface gets the same first-load signal", () => {
    narrowCtl.narrow = true;
    render(() => <ResultsView model={makeModel({ showRefresh: () => true })} />);

    expect(screen.getByTestId("mock-narrow")).toHaveAttribute("data-loading", "true");
  });

  test("the matrix surface gets the same first-load signal", () => {
    render(() => (
      <ResultsView model={makeModel({ view: () => "matrix", showRefresh: () => true })} />
    ));

    expect(screen.getByTestId("patterns-result-count-live")).toHaveTextContent(
      "Loading patterns…",
    );
    expect(screen.getByTestId("mock-matrix")).toHaveAttribute("data-loading", "true");
  });
});

describe("ResultsView one polite region per state", () => {
  test("refreshing with painted rows has exactly one status (the refresh chip)", () => {
    render(() => (
      <ResultsView model={makeModel({ showRefresh: () => true, filteredLatest: () => [hit] })} />
    ));

    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toBe(screen.getByTestId("patterns-refreshing"));
    // The count is plain text while the chip announces, so they never stack.
    expect(screen.getByTestId("patterns-result-count-live")).not.toHaveAttribute("aria-live");
  });

  test("scanning with nothing painted has exactly one status", () => {
    render(() => <ResultsView model={makeModel({ showRefresh: () => true })} />);

    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toBe(screen.getByTestId("patterns-refreshing"));
    expect(screen.getByTestId("patterns-refreshing")).toHaveTextContent("Refreshing");
    expect(screen.getByTestId("patterns-result-count-live")).toHaveTextContent(
      "Loading patterns…",
    );
    expect(screen.getByTestId("patterns-result-count-live")).not.toHaveAttribute("aria-live");
  });

  test("the lazy grid load keeps exactly one status", async () => {
    const [view, setView] = createSignal<"matrix" | "list" | "grid">("list");
    render(() => <ResultsView model={makeModel({ view })} />);
    expect(screen.getAllByRole("status")).toHaveLength(1);

    setView("grid");
    // The grid skeleton is opted out of announcing here: the count region is
    // the surface's one status, so the lazy chunk never stacks a second one.
    expect(screen.getAllByRole("status")).toHaveLength(1);

    await screen.findByTestId("mock-grid");
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  test("a settled surface hands announcements back to the count region", () => {
    render(() => <ResultsView model={makeModel({ filteredLatest: () => [hit] })} />);

    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toBe(screen.getByTestId("patterns-result-count-live"));
    expect(screen.getByTestId("patterns-result-count-live")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });
});
