// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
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
  TimeframeSelect: (props: any) => (
    <button
      type="button"
      data-testid="timeframe-select"
      data-allow-all={String(!!props.allowAll)}
      data-value={((props.value ?? []) as string[]).join(",")}
      onClick={() =>
        props.onChange?.(((props.value ?? []) as string[]).includes("all") ? ["5m"] : ["all"])
      }
    />
  ),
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

function props(): ResultsToolbarProps {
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
  };
}

describe("ResultsToolbar narrow layout", () => {
  afterEach(() => cleanup());

  test("keeps both control rows on one reachable scroll line", () => {
    render(() => <ResultsToolbar {...props()} />);
    const region = screen.getByTestId("patterns-results-toolbar-scroll-region");
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region.className).toContain("overflow-x-auto");
    expect(region).toContainElement(screen.getByTestId("patterns-results-toolbar"));
    expect(region).toContainElement(screen.getByTestId("patterns-results-view-toolbar"));
    const line = region.firstElementChild as HTMLElement;
    expect(line.className).toContain("w-max");
    expect(line.className).toContain("flex-nowrap");
  });

  test("shows a narrow-only sideways cue without hiding the controls", () => {
    render(() => <ResultsToolbar {...props()} />);
    const cue = screen.getByTestId("patterns-results-toolbar-scroll-cue");
    expect(cue).toHaveTextContent("Scroll sideways →");
    expect(cue.className).toContain("md:hidden");
    expect(screen.getByTestId("patterns-open-filters")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-view-toggle")).toBeInTheDocument();
  });

  test("wraps every control on a phone with no sideways cue", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      render(() => <ResultsToolbar {...props()} />);
      expect(screen.queryByTestId("patterns-results-toolbar-scroll-region")).toBeNull();
      expect(screen.queryByTestId("patterns-results-toolbar-scroll-cue")).toBeNull();
      expect(screen.getByTestId("patterns-results-toolbar").parentElement?.className).toContain(
        "flex-col",
      );
      for (const id of ["symbol-filter", "timeframe-select", "lookback-select", "patterns-open-filters", "patterns-view-toggle"]) {
        expect(screen.getByTestId(id)).toBeInTheDocument();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("groups the phone toolbar into three multi-control rows", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      render(() => <ResultsToolbar {...props()} />);

      const scope = screen.getByTestId("patterns-toolbar-row-scope");
      expect(within(scope).getByTestId("symbol-filter")).toBeInTheDocument();
      expect(within(scope).getByTestId("patterns-overflow")).toBeInTheDocument();
      expect(within(scope).queryByTestId("patterns-open-filters")).toBeNull();

      const scan = screen.getByTestId("patterns-results-toolbar");
      expect(within(scan).getByTestId("timeframe-select")).toBeInTheDocument();
      expect(within(scan).getByTestId("lookback-select")).toBeInTheDocument();
      expect(within(scan).getByTestId("replay-scan-control")).toBeInTheDocument();

      const results = screen.getByTestId("patterns-results-view-toolbar");
      expect(within(results).getByTestId("results-search")).toBeInTheDocument();
      expect(within(results).getByTestId("patterns-view-toggle")).toBeInTheDocument();
      expect(within(results).getByTestId("patterns-open-filters")).toBeInTheDocument();

      // No row is allowed to strand a single control on its own line.
      for (const row of [scope, scan, results]) {
        expect(row.children.length).toBeGreaterThanOrEqual(2);
      }
      // The symbol search owns the free space instead of a fixed 116px cell,
      // so its placeholder is not clipped to "Search sym".
      expect((scope.firstElementChild as HTMLElement).className).toContain("flex-1");
      expect((scope.firstElementChild as HTMLElement).className).toContain("min-w-0");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("overflow menu target carries the accessible name for its fallback trigger button", () => {
    render(() => <ResultsToolbar {...props()} />);
    // In the real UI, MenuTarget wraps the icon in a fallback <button> when it
    // cannot adopt the ActionIcon child; that wrapper must not be nameless.
    // The @/ui mock swaps MenuTarget for a div and drops aria-label, so pin
    // the forwarded target identity here and the trigger's name; the real
    // fallback button's name is verified by the AX re-probe.
    expect(screen.getByTestId("patterns-overflow-target")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "More actions" })).toHaveLength(1);
    // The trigger must be a bare native <button> (MenuTarget enriches it
    // deterministically); an ActionIcon component child is what made the
    // live DOM fall back to a second wrapper button around it.
    const trigger = screen.getByTestId("patterns-overflow");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.className).toContain("w-[30px]");
  });
});

describe("ResultsToolbar matrix All timeframes scoping", () => {
  afterEach(() => cleanup());

  test("in matrix view the selector offers All and selecting it sets only the matrix flag", () => {
    const setMatrixAllTimeframes = vi.fn();
    const setSelected = vi.fn();
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "matrix"}
        matrixAllTimeframes={() => false}
        setMatrixAllTimeframes={setMatrixAllTimeframes}
        setSelectedTimeframes={setSelected}
      />
    ));
    const select = screen.getByTestId("timeframe-select");
    expect(select).toHaveAttribute("data-allow-all", "true");
    expect(select).toHaveAttribute("data-value", "1D");
    fireEvent.click(select);
    expect(setMatrixAllTimeframes).toHaveBeenCalledWith(true);
    expect(setSelected).not.toHaveBeenCalled();
  });

  test("outside matrix view All is not offered and the concrete selection is passed through", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "list"}
        matrixAllTimeframes={() => true}
        setMatrixAllTimeframes={vi.fn()}
      />
    ));
    const select = screen.getByTestId("timeframe-select");
    expect(select).toHaveAttribute("data-allow-all", "false");
    // List/Grid keep the single primary selection even while matrix remembers All.
    expect(select).toHaveAttribute("data-value", "1D");
  });

  test("leaving All in matrix view clears the flag and applies the concrete selection", () => {
    const setMatrixAllTimeframes = vi.fn();
    const setSelected = vi.fn();
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "matrix"}
        matrixAllTimeframes={() => true}
        setMatrixAllTimeframes={setMatrixAllTimeframes}
        setSelectedTimeframes={setSelected}
      />
    ));
    const select = screen.getByTestId("timeframe-select");
    expect(select).toHaveAttribute("data-value", "all");
    fireEvent.click(select);
    expect(setMatrixAllTimeframes).toHaveBeenCalledWith(false);
    expect(setSelected).toHaveBeenCalledWith(["5m"]);
  });
});
