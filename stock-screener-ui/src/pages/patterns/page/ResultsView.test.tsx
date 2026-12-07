// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { ResultsView, type ResultsViewModel } from "./ResultsView";

vi.mock("@/components/patterns/narrowLayout", () => ({
  usePatternsNarrow: () => () => false,
}));

vi.mock("@/components/patterns/PatternGrid", () => ({ PatternGrid: () => null }));
vi.mock("@/components/patterns/PatternListView", () => ({ PatternListView: () => null }));
vi.mock("@/components/patterns/PatternSymbolMatrix", () => ({ PatternSymbolMatrix: () => null }));
vi.mock("@/components/patterns/PatternNarrowResults", () => ({ PatternNarrowResults: () => null }));

// Only the dock rail matters here: the real view's expand control is the focus
// target, and the modal it swaps with is owned by the page overlay.
vi.mock("@/components/patterns/PatternFullscreenView", () => ({
  PatternFullscreenView: (props: { docked?: boolean; onMaximize?: () => void }) =>
    props.docked ? (
      <button type="button" data-testid="patterns-chart-expand" onClick={props.onMaximize}>
        Expand
      </button>
    ) : null,
}));

function makeModel(overrides: Partial<ResultsViewModel> = {}): ResultsViewModel {
  return {
    view: () => "grid",
    filters: () => ({ sort: "confidence" }),
    openFromCard: vi.fn(),
    filteredMatrixRows: () => [],
    matrixVisibleTimeframes: () => [],
    openChartHit: vi.fn(),
    changeMembers: vi.fn(),
    fullscreen: () => ({ hit: null }),
    setMatrixOrder: vi.fn(),
    setListOrder: vi.fn(),
    filteredLatest: () => [],
    requestSymbolPreview: vi.fn(),
    endSymbolPreview: vi.fn(),
    openSymbolPinned: vi.fn(),
    showRefresh: () => false,
    isDesktop: () => true,
    activeTab: () => "scan",
    chartMaximized: () => false,
    chartViewProps: {},
    pinFullscreen: vi.fn(),
    cancelPreviewClose: vi.fn(),
    stepChart: vi.fn(),
    activeIndex: () => -1,
    dockSequence: () => [],
    closeChart: vi.fn(),
    setChartMaximized: vi.fn(),
    changeFullscreenAsOf: vi.fn(),
    ...overrides,
  } as unknown as ResultsViewModel;
}

describe("ResultsView dock focus return", () => {
  afterEach(() => cleanup());

  test("collapsing the maximized chart focuses the remounted dock expand control", async () => {
    const [maximized, setMaximized] = createSignal(false);
    render(() => (
      <ResultsView
        model={makeModel({ chartMaximized: maximized, setChartMaximized: setMaximized })}
      />
    ));

    const docked = await screen.findByTestId("patterns-chart-expand");
    // Mount must not steal focus; only the true→false transition does.
    expect(document.activeElement).not.toBe(docked);

    fireEvent.click(docked);
    expect(screen.queryByTestId("patterns-chart-expand")).toBeNull();

    setMaximized(false);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("patterns-chart-expand")),
    );
  });
});
