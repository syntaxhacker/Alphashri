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
  PatternFullscreenView: (props: {
    docked?: boolean;
    onMaximize?: () => void;
    onPin?: () => void;
    pinned?: boolean;
    positionLabel?: string;
  }) =>
    props.docked ? (
      <>
        <button type="button" data-testid="patterns-chart-expand" onClick={props.onMaximize}>
          Expand
        </button>
        {props.positionLabel ? (
          <span data-testid="patterns-chart-position">{props.positionLabel}</span>
        ) : null}
        <button
          type="button"
          data-testid="patterns-chart-pin"
          aria-label={props.pinned ? "Chart pinned" : "Pin chart"}
          aria-pressed={props.pinned ?? false}
          onClick={props.onPin}
        >
          Pin
        </button>
      </>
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

function hitFixture(symbol: string) {
  return {
    id: symbol.charCodeAt(0),
    symbol,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    start_date: "2026-09-01",
    end_date: "2026-09-26",
  } as never;
}

describe("ResultsView chart stepper and pin", () => {
  afterEach(() => cleanup());

  test("stepper denominator stays frozen while results stream in", async () => {
    const hits = [hitFixture("AAA"), hitFixture("BBB"), hitFixture("CCC")];
    const [seq, setSeq] = createSignal(hits);
    const [active, setActive] = createSignal(hits[0]);
    render(() => (
      <ResultsView
        model={makeModel({
          fullscreen: () => ({ hit: active(), pinned: false }),
          dockSequence: seq,
          activeIndex: () => seq().findIndex((hit) => hit === active()),
        })}
      />
    ));

    expect(await screen.findByTestId("patterns-chart-position")).toHaveTextContent("1 / 3");

    setSeq([...hits, hitFixture("DDD"), hitFixture("EEE")]);
    expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("1 / 3");

    setActive(hits[1]);
    expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("2 / 3");
  });

  test("dock pin button calls pinFullscreen and reflects the pinned state", async () => {
    const [pinned, setPinned] = createSignal(false);
    const pinFullscreen = vi.fn(() => setPinned(true));
    render(() => (
      <ResultsView
        model={makeModel({
          fullscreen: () => ({ hit: hitFixture("AAA"), pinned: pinned() }),
          pinFullscreen,
        })}
      />
    ));

    const pin = await screen.findByTestId("patterns-chart-pin");
    expect(pin).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(pin);
    expect(pinFullscreen).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByTestId("patterns-chart-pin")).toHaveAttribute("aria-pressed", "true"),
    );
  });
});

describe("ResultsView refresh honesty", () => {
  afterEach(() => cleanup());

  const painted = () => [{ id: 1, symbol: "IRCON" } as never];

  test("painted results during a pending reload are labelled as previous results", () => {
    render(() => (
      <ResultsView
        model={makeModel({
          showRefresh: () => true,
          filteredLatest: painted,
        })}
      />
    ));

    const chip = screen.getByTestId("patterns-refreshing");
    expect(chip).toHaveTextContent("Showing previous results");
    expect(chip).toHaveAttribute("role", "status");
    expect(chip).toHaveAttribute("aria-live", "polite");
  });

  test("painted matrix rows during a pending reload are labelled as previous results", () => {
    render(() => (
      <ResultsView
        model={makeModel({
          showRefresh: () => true,
          view: () => "matrix",
          filteredMatrixRows: () => [{ symbol: "IRCON", best: null } as never],
        })}
      />
    ));

    expect(screen.getByTestId("patterns-refreshing")).toHaveTextContent(
      "Showing previous results",
    );
  });

  test("a first load with nothing painted keeps the plain refreshing copy", () => {
    render(() => (
      <ResultsView model={makeModel({ showRefresh: () => true })} />
    ));

    const chip = screen.getByTestId("patterns-refreshing");
    expect(chip).toHaveTextContent("Refreshing");
    expect(chip).not.toHaveTextContent("Showing previous results");
  });
});
