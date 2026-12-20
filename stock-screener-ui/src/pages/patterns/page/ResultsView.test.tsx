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

  test("dock shell is a named, programmatically focusable region with a focus-visible-only ring", async () => {
    const pinFullscreen = vi.fn();
    render(() => <ResultsView model={makeModel({ pinFullscreen })} />);

    const shell = await screen.findByTestId("patterns-chart-dock-shell");
    // Focus is moved here by the page, so the focused box must carry a role
    // and an accessible name instead of being an anonymous div.
    expect(shell).toHaveAttribute("role", "region");
    expect(shell).toHaveAttribute("aria-label", "Pattern chart");
    expect(screen.getByRole("region", { name: "Pattern chart" })).toBe(shell);
    expect(shell).toHaveAttribute("tabindex", "-1");
    // Keyboard opens land here via focus(); a mouse open must not flash a ring.
    expect(shell.className).toContain("focus-visible:outline-2");
    expect(shell.className).toContain("focus-visible:outline-fin-primary");
    shell.focus();
    expect(document.activeElement).toBe(shell);
    // The pin control lives in the chart toolbar; the shell must not pin on
    // a mouse press (the old dead handler).
    fireEvent.mouseDown(shell);
    expect(pinFullscreen).not.toHaveBeenCalled();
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

describe("ResultsView grid dock state", () => {
  afterEach(() => cleanup());

  test("grid scroll region reports dock-open so its container can react", async () => {
    const [fullscreen, setFullscreen] = createSignal<{ hit: unknown } | null>(null);
    render(() => (
      <ResultsView model={makeModel({ fullscreen })} />
    ));
    const region = await screen.findByTestId("patterns-grid-scroll-region");
    expect(region).toHaveAttribute("data-dock-open", "false");

    setFullscreen({ hit: hitFixture("AAA") });
    await waitFor(() => expect(region).toHaveAttribute("data-dock-open", "true"));
  });
});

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

  test("position label Indian-formats both counts at 1000+", async () => {
    const hits = Array.from({ length: 1005 }, (_, i) => hitFixture(`S${i}`));
    const [seq] = createSignal(hits);
    const [active, setActive] = createSignal(hits[1000]);
    render(() => (
      <ResultsView
        model={makeModel({
          fullscreen: () => ({ hit: active(), pinned: false }),
          dockSequence: seq,
          activeIndex: () => seq().findIndex((hit) => hit === active()),
        })}
      />
    ));

    expect(await screen.findByTestId("patterns-chart-position")).toHaveTextContent("1,001 / 1,005");

    setActive(hits[0]);
    expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("1 / 1,005");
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

describe("ResultsView result-count live region", () => {
  afterEach(() => cleanup());

  test("announces the visible pattern count politely and updates as results change", async () => {
    const [latest, setLatest] = createSignal<Array<never>>([]);
    render(() => <ResultsView model={makeModel({ filteredLatest: latest })} />);

    const live = await screen.findByTestId("patterns-result-count-live");
    expect(live).toHaveAttribute("role", "status");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveAttribute("aria-atomic", "true");
    expect(live).toHaveClass("sr-only");
    expect(live).toHaveTextContent("0 patterns in view");

    setLatest([{ id: 1 } as never, { id: 2 } as never]);
    await waitFor(() => expect(live).toHaveTextContent("2 patterns in view"));
  });

  test("matrix view announces symbols with patterns", async () => {
    render(() => (
      <ResultsView
        model={makeModel({
          view: () => "matrix",
          filteredMatrixRows: () => [{ symbol: "IRCON", best: null } as never],
        })}
      />
    ));
    expect(await screen.findByTestId("patterns-result-count-live")).toHaveTextContent(
      "1 symbol with patterns",
    );
  });

  test("search narrowing announces the filtered count, and clearing restores it", async () => {
    const hit = (id: number, symbol: string) =>
      ({ id, symbol, timeframe: "1D" }) as never;
    const [latest, setLatest] = createSignal<Array<never>>([
      hit(1, "IRCON"),
      hit(2, "TCS"),
      hit(3, "INFY"),
    ]);
    const [tf] = createSignal("1D");
    render(() => (
      <ResultsView model={makeModel({ filteredLatest: latest, timeframe: tf })} />
    ));
    const live = await screen.findByTestId("patterns-result-count-live");
    expect(live).toHaveTextContent("3 patterns in view (grid, 1D)");

    // Search commits q=TCS and the feed reloads narrowed to one hit.
    setLatest([hit(2, "TCS")]);
    await waitFor(() => expect(live).toHaveTextContent("1 pattern in view (grid, 1D)"));

    setLatest([hit(1, "IRCON"), hit(2, "TCS"), hit(3, "INFY")]);
    await waitFor(() => expect(live).toHaveTextContent("3 patterns in view (grid, 1D)"));
  });

  test("timeframe switch mutates the announcement even when the count is unchanged", async () => {
    const hits = [
      { id: 1, symbol: "IRCON", timeframe: "1D" },
      { id: 2, symbol: "TCS", timeframe: "1D" },
      { id: 3, symbol: "INFY", timeframe: "1D" },
    ] as never[];
    const [tf, setTf] = createSignal("1D");
    const [visible, setVisible] = createSignal<string[]>(["1D"]);
    render(() => (
      <ResultsView
        model={makeModel({
          filteredLatest: () => hits,
          timeframe: tf,
          matrixVisibleTimeframes: visible,
        })}
      />
    ));
    const live = await screen.findByTestId("patterns-result-count-live");
    expect(live).toHaveTextContent("3 patterns in view (grid, 1D)");

    // Widening the TF selection (keyboard pick) mutates at the same count.
    setVisible(["1D", "15m"]);
    await waitFor(() => expect(live).toHaveTextContent("3 patterns in view (grid, 1D + 15m)"));

    setTf("15m");
    setVisible(["15m"]);
    await waitFor(() => expect(live).toHaveTextContent("3 patterns in view (grid, 15m)"));
  });

  test("view switch mutates the announcement at the same count", async () => {
    const hits = [
      { id: 1, symbol: "IRCON", timeframe: "1D" },
      { id: 2, symbol: "TCS", timeframe: "1D" },
    ] as never[];
    const rows = [
      { symbol: "IRCON", best: null },
      { symbol: "TCS", best: null },
    ] as never[];
    const [view, setView] = createSignal<"grid" | "list" | "matrix">("grid");
    render(() => (
      <ResultsView
        model={makeModel({
          view,
          timeframe: () => "1D",
          filteredLatest: () => hits,
          filteredMatrixRows: () => rows,
          matrixVisibleTimeframes: () => ["1D"],
        })}
      />
    ));
    const live = await screen.findByTestId("patterns-result-count-live");
    expect(live).toHaveTextContent("2 patterns in view (grid, 1D)");

    setView("list");
    await waitFor(() => expect(live).toHaveTextContent("2 patterns in view (list, 1D)"));

    setView("matrix");
    await waitFor(() => expect(live).toHaveTextContent("2 symbols with patterns (1D)"));
  });

  test("matrix timeframe selection is part of the announcement", async () => {
    const rows = [
      { symbol: "IRCON", best: null },
      { symbol: "TCS", best: null },
    ] as never[];
    const [tfs, setTfs] = createSignal<string[]>(["1D"]);
    render(() => (
      <ResultsView
        model={makeModel({
          view: () => "matrix",
          filteredMatrixRows: () => rows,
          matrixVisibleTimeframes: tfs,
        })}
      />
    ));
    const live = await screen.findByTestId("patterns-result-count-live");
    expect(live).toHaveTextContent("2 symbols with patterns (1D)");

    setTfs(["5m", "1D"]);
    await waitFor(() => expect(live).toHaveTextContent("2 symbols with patterns (5m + 1D)"));
  });

  test("all-timeframes announces the displayed union of symbols, respecting search narrowing", async () => {
    const row = (symbol: string, hitCount: number) =>
      ({ symbol, name: symbol, hits: [], best: null, hit_count: hitCount }) as never;
    const section = (timeframe: string, rows: unknown[], count: number) =>
      ({ timeframe, label: timeframe, rows, count, loading: false, error: null }) as never;
    const [sections, setSections] = createSignal<Array<never>>([
      section("5m", [row("AAA", 2)], 2),
      section("1D", [row("AAA", 1), row("BBB", 1)], 2),
    ]);
    render(() => (
      <ResultsView
        model={makeModel({
          matrixAllActive: () => true,
          matrixAllSections: sections,
        })}
      />
    ));
    const live = await screen.findByTestId("patterns-result-count-live");
    // Σ section counts would announce 4; the surface paints 2 union rows.
    expect(live).toHaveTextContent("2 symbols with patterns across all timeframes");

    // Search narrows every section to BBB only.
    setSections([section("5m", [], 0), section("1D", [row("BBB", 1)], 1)]);
    await waitFor(() =>
      expect(live).toHaveTextContent("1 symbol with patterns across all timeframes"),
    );

    // Restrictive gate with an empty feed empties every section.
    setSections([section("5m", [], 0), section("1D", [], 0)]);
    await waitFor(() =>
      expect(live).toHaveTextContent("0 symbols with patterns across all timeframes"),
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

describe("ResultsView live quick status chips", () => {
  afterEach(() => cleanup());

  const liveModel = (overrides: Partial<ResultsViewModel> = {}) =>
    makeModel({
      universe: () => "live",
      setFilter: vi.fn(),
      filters: () => ({ sort: "confidence", status: [] }) as never,
      ...overrides,
    });

  test("live scope shows All/Confirmed/Forming/Failed with All active by default", () => {
    render(() => <ResultsView model={liveModel()} />);
    const row = screen.getByTestId("patterns-live-status-chips");
    for (const id of ["all", "confirmed", "forming", "failed"]) {
      expect(screen.getByTestId(`patterns-live-status-chip-${id}`)).toBeInTheDocument();
    }
    expect(row).toHaveTextContent("All");
    expect(row).toHaveTextContent("Confirmed");
    expect(row).toHaveTextContent("Forming");
    expect(row).toHaveTextContent("Failed");
    const all = screen.getByTestId("patterns-live-status-chip-all");
    expect(all).toHaveAttribute("aria-pressed", "true");
    expect(all.className).toContain("bg-fin-primary/12");
    expect(screen.getByTestId("patterns-live-status-chip-confirmed")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  test("clicking a chip sets filters.status through the page setFilter action", () => {
    const setFilter = vi.fn();
    render(() => <ResultsView model={liveModel({ setFilter })} />);
    fireEvent.click(screen.getByTestId("patterns-live-status-chip-confirmed"));
    fireEvent.click(screen.getByTestId("patterns-live-status-chip-forming"));
    fireEvent.click(screen.getByTestId("patterns-live-status-chip-failed"));
    fireEvent.click(screen.getByTestId("patterns-live-status-chip-all"));
    expect(setFilter).toHaveBeenNthCalledWith(1, "status", ["confirmed"]);
    expect(setFilter).toHaveBeenNthCalledWith(2, "status", ["forming"]);
    expect(setFilter).toHaveBeenNthCalledWith(3, "status", ["failed"]);
    expect(setFilter).toHaveBeenNthCalledWith(4, "status", []);
  });

  test("the active chip follows filters.status", () => {
    render(() => (
      <ResultsView
        model={liveModel({ filters: () => ({ sort: "confidence", status: ["forming"] }) as never })}
      />
    ));
    expect(screen.getByTestId("patterns-live-status-chip-forming")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("patterns-live-status-chip-forming").className).toContain(
      "bg-fin-primary/12",
    );
    expect(screen.getByTestId("patterns-live-status-chip-all")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByTestId("patterns-live-status-chip-confirmed")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  test("non-live scope and missing universe keep the chips hidden", () => {
    render(() => <ResultsView model={liveModel({ universe: () => "nifty50" })} />);
    expect(screen.queryByTestId("patterns-live-status-chips")).not.toBeInTheDocument();
    cleanup();
    render(() => <ResultsView model={makeModel()} />);
    expect(screen.queryByTestId("patterns-live-status-chips")).not.toBeInTheDocument();
  });
});
