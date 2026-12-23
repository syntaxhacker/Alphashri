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
      data-fallback-timeframe={props.fallbackTimeframe ?? ""}
      data-primary-timeframe={props.primaryTimeframe ?? ""}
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
  // Forward `disabled` as a data attr: dropping it would make the live-scope
  // gating assertion below unobservable.
  ReplayScanControl: (p: { disabled?: boolean }) => (
    <div data-testid="replay-scan-control" data-disabled={String(p.disabled ?? false)} />
  ),
}));

import { ResultsToolbar, type ResultsToolbarProps } from "./ResultsToolbar";
import type { TFSpec } from "@/types/chartPatterns";

const spec = (id: string): TFSpec =>
  ({ id, label: id, minutes: 0, native: true, source_tf: null, max_lookback_days: 0, min_bars: 0 }) as TFSpec;

function props(overrides: Partial<ResultsToolbarProps> = {}): ResultsToolbarProps {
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
    ...overrides,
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

  test("names the index group select, which only exists for the indices universe", () => {
    render(() => <ResultsToolbar {...props({ universe: () => "indices" })} />);
    const group = screen.getByTestId("patterns-index-group");
    expect(within(group).getByRole("combobox")).toHaveAttribute("aria-label", "Index group");
    cleanup();

    render(() => <ResultsToolbar {...props()} />);
    expect(screen.queryByTestId("patterns-index-group")).toBeNull();
  });

  test("shows a sideways cue at every width without hiding the controls", () => {
    render(() => <ResultsToolbar {...props()} />);
    const cue = screen.getByTestId("patterns-results-toolbar-scroll-cue");
    expect(cue).toHaveTextContent("Scroll sideways →");
    // The toolbar scrollport is the desktop layout too, so its cue may not be
    // narrow-only (the region itself drops the cue once it stops overflowing).
    expect(cue.className).not.toContain("md:hidden");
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

  test("replay scan control is disabled in the live scope and enabled elsewhere", () => {
    render(() => <ResultsToolbar {...props({ universe: () => "live" })} />);
    expect(screen.getByTestId("replay-scan-control")).toHaveAttribute("data-disabled", "true");
  });

  test("replay scan control is disabled for a hand-crafted upper-case live universe", () => {
    // Toolbar universe is the raw id; the shared helper also matches the
    // upper-case form a hand-edited ?universe=LIVE URL would carry.
    render(() => <ResultsToolbar {...props({ universe: () => "LIVE" })} />);
    expect(screen.getByTestId("replay-scan-control")).toHaveAttribute("data-disabled", "true");
  });

  test("replay scan control stays enabled in a scannable scope", () => {
    render(() => <ResultsToolbar {...props()} />);
    expect(screen.getByTestId("replay-scan-control")).toHaveAttribute("data-disabled", "false");
  });

  test("live delay hint shows next to the timeframe selector in live scope", () => {
    render(() => (
      <ResultsToolbar {...props({ universe: () => "live", timeframe: () => "5m" })} />
    ));
    const hint = screen.getByTestId("patterns-live-delay-hint");
    expect(hint).toHaveTextContent("~1–2 min delay");
    expect(hint).toHaveAttribute("title", "~1–2 min delay");
  });

  test("live delay hint maps 1D to confirms-at-close", () => {
    render(() => (
      <ResultsToolbar {...props({ universe: () => "live", timeframe: () => "1D" })} />
    ));
    expect(screen.getByTestId("patterns-live-delay-hint")).toHaveTextContent("confirms at close");
  });

  test("no live delay hint outside the live scope", () => {
    render(() => <ResultsToolbar {...props({ timeframe: () => "5m" })} />);
    expect(screen.queryByTestId("patterns-live-delay-hint")).not.toBeInTheDocument();
  });

  test("all-timeframes bypass is not offered in the live scope", () => {
    render(() => <ResultsToolbar {...props({ universe: () => "live" })} />);
    expect(screen.getByTestId("timeframe-select")).toHaveAttribute("data-allow-all", "false");
  });

  test("all-timeframes bypass is offered in a scannable scope", () => {
    render(() => <ResultsToolbar {...props()} />);
    expect(screen.getByTestId("timeframe-select")).toHaveAttribute("data-allow-all", "true");
  });

  test("320px: the scan row wraps instead of clipping Replay, and the results search keeps a typeable floor", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      render(() => <ResultsToolbar {...props()} />);

      // TF (120) + Bars (108) + Replay (104) minimums exceed a 320px line:
      // the row must wrap (Replay drops to its own line) rather than clip
      // under the page's overflow-hidden shell.
      const scanRow = screen.getByTestId("patterns-results-toolbar");
      expect(scanRow.className).toContain("flex-wrap");
      expect(scanRow.className).not.toContain("flex-nowrap");

      // The results search cell must not collapse beside the view toggle +
      // Filters: a 96px floor forces Filters onto the next line at 320px.
      const resultsRow = screen.getByTestId("patterns-results-view-toolbar");
      expect(resultsRow.className).toContain("flex-wrap");
      expect((resultsRow.firstElementChild as HTMLElement).className).toContain("min-w-24");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("overflow menu target carries the accessible name for its fallback trigger button", () => {
    render(() => <ResultsToolbar {...props()} />);
    // The wrapper carries no aria-label of its own (R12: the native trigger
    // button below owns "More actions" — a wrapper label duplicated it on the
    // fallback button MenuTarget renders in the real UI).
    expect(screen.getByTestId("patterns-overflow-target")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-overflow-target")).not.toHaveAttribute("aria-label");
    expect(screen.getAllByRole("button", { name: "More actions" })).toHaveLength(1);
    // The trigger must be a bare native <button> (MenuTarget enriches it
    // deterministically); an ActionIcon component child is what made the
    // live DOM fall back to a second wrapper button around it.
    const trigger = screen.getByTestId("patterns-overflow");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.className).toContain("w-[30px]");
  });
});

describe("ResultsToolbar count formatting", () => {
  afterEach(() => cleanup());

  test("groups the loading-more counts and the Filters button count (en-IN)", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        streaming={() => true}
        rawResultCount={() => 1234}
        total={() => 12345}
        activeFilterCount={() => 1234}
      />
    ));
    expect(screen.getByTestId("patterns-streaming")).toHaveTextContent(
      "loading more… 1,234 of 12,345",
    );
    expect(screen.queryByTestId("patterns-showing-count")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-open-filters")).toHaveTextContent("Filters (1,234)");
  });

  test("settled paginated results keep a persistent Showing count with grouped numbers", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        streaming={() => false}
        rawResultCount={() => 1234}
        total={() => 12345}
      />
    ));
    expect(screen.getByTestId("patterns-showing-count")).toHaveTextContent(
      "Showing 1,234 of 12,345",
    );
    expect(screen.queryByTestId("patterns-streaming")).not.toBeInTheDocument();
  });

  test("settled full load shows no Showing count", () => {
    render(() => (
      <ResultsToolbar {...props()} streaming={() => false} rawResultCount={() => 971} total={() => 971} />
    ));
    expect(screen.queryByTestId("patterns-showing-count")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-streaming")).not.toBeInTheDocument();
  });

  test("All mode suppresses the feed-based Showing count (headers/live region carry All counts)", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        streaming={() => false}
        matrixAllTimeframes={() => true}
        rawResultCount={() => 0}
        total={() => 42}
      />
    ));
    // "Showing 0 of 42" would describe the gated primary feed, contradicting
    // the TF-columns gate/headers: hidden while All is active.
    expect(screen.queryByTestId("patterns-showing-count")).not.toBeInTheDocument();
  });

  test("formats the replay as-of stamp via the canonical IST stamp helper", () => {
    render(() => <ResultsToolbar {...props()} replayAsOf={() => "2026-09-30T14:30"} />);
    expect(screen.getByTestId("patterns-scan-asof")).toHaveTextContent("as of 30 Sep, 14:30");
  });
});

describe("ResultsToolbar results window", () => {
  afterEach(() => cleanup());

  test("Showing count follows the loaded window, not just results().length", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        streaming={() => false}
        rawResultCount={() => 200}
        total={() => 500}
        resultsOffset={() => 400}
      />
    ));
    // 400 server rows are loaded; the last page holds 200 of them.
    expect(screen.getByTestId("patterns-showing-count")).toHaveTextContent(
      "Showing 400 of 500",
    );
  });

  test("renders the page count and Load more, and Load more calls back", () => {
    const loadMore = vi.fn();
    render(() => (
      <ResultsToolbar
        {...props()}
        streaming={() => false}
        rawResultCount={() => 200}
        total={() => 500}
        resultsOffset={() => 200}
        resultsHasMore={() => true}
        loadMore={loadMore}
      />
    ));
    expect(screen.getByTestId("patterns-page-count")).toHaveTextContent("Page 1 of 3");
    fireEvent.click(screen.getByTestId("patterns-load-more"));
    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  test("the page count advances with the offset", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        streaming={() => false}
        rawResultCount={() => 200}
        total={() => 500}
        resultsOffset={() => 400}
        resultsHasMore={() => true}
        loadMore={() => {}}
      />
    ));
    expect(screen.getByTestId("patterns-page-count")).toHaveTextContent("Page 2 of 3");
  });

  test("Load more is hidden when the server reported no more rows", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        streaming={() => false}
        rawResultCount={() => 500}
        total={() => 500}
        resultsOffset={() => 500}
        resultsHasMore={() => false}
        loadMore={() => {}}
      />
    ));
    expect(screen.queryByTestId("patterns-load-more")).not.toBeInTheDocument();
    // The page count stays: it is navigation context, not a paging action.
    expect(screen.getByTestId("patterns-page-count")).toHaveTextContent("Page 3 of 3");
  });

  test("paging controls stay absent when paging is not wired", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        streaming={() => false}
        rawResultCount={() => 200}
        total={() => 500}
        resultsOffset={() => 200}
      />
    ));
    expect(screen.queryByTestId("patterns-results-paging")).not.toBeInTheDocument();
  });

  test("a streaming append keeps the window label suppressed until flush settles", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        streaming={() => true}
        rawResultCount={() => 220}
        total={() => 500}
        resultsOffset={() => 200}
      />
    ));
    expect(screen.queryByTestId("patterns-showing-count")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-streaming")).toHaveTextContent(
      "loading more… 220 of 500",
    );
  });
});

describe("ResultsToolbar multi-timeframe hint", () => {
  afterEach(() => cleanup());

  test("a multi-concrete selection shows the primary-only hint in every view", () => {
    for (const view of ["list", "grid", "matrix"] as const) {
      render(() => (
        <ResultsToolbar {...props()} view={() => view} tfSelection={() => ["15m", "1D"]} />
      ));
      expect(screen.getByTestId("patterns-multi-tf-hint")).toHaveTextContent("List/Grid: 1D only");
      cleanup();
    }
  });

  test("the hint and the forwarded primary name the store primary, not the first ticked TF", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "list"}
        timeframe={() => "15m"}
        tfSelection={() => ["15m", "1D"]}
      />
    ));
    expect(screen.getByTestId("patterns-multi-tf-hint")).toHaveTextContent("List/Grid: 15m only");
    expect(screen.getByTestId("timeframe-select")).toHaveAttribute("data-primary-timeframe", "15m");
  });

  test("the all sentinel and unknown ids do not count toward the concrete multi-selection", () => {
    render(() => (
      <ResultsToolbar {...props()} view={() => "list"} tfSelection={() => ["all", "1D"]} />
    ));
    expect(screen.queryByTestId("patterns-multi-tf-hint")).not.toBeInTheDocument();

    cleanup();
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "list"}
        timeframes={() => [spec("1D"), spec("15m")]}
        tfSelection={() => ["1D", "bogus"]}
      />
    ));
    expect(screen.queryByTestId("patterns-multi-tf-hint")).not.toBeInTheDocument();
  });

  test("All active suppresses the hint even with a multi-concrete selection underneath", () => {
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "list"}
        matrixAllTimeframes={() => true}
        tfSelection={() => ["15m", "1D"]}
      />
    ));
    expect(screen.queryByTestId("patterns-multi-tf-hint")).not.toBeInTheDocument();
  });
});

describe("ResultsToolbar All timeframes from any view", () => {
  afterEach(() => cleanup());

  test("in matrix view the selector offers All and selecting it sets only the matrix flag", () => {
    const setMatrixAllTimeframes = vi.fn();
    const setSelected = vi.fn();
    const changeView = vi.fn();
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "matrix"}
        changeView={changeView}
        matrixAllTimeframes={() => false}
        setMatrixAllTimeframes={setMatrixAllTimeframes}
        setSelectedTimeframes={setSelected}
      />
    ));
    const select = screen.getByTestId("timeframe-select");
    expect(select).toHaveAttribute("data-allow-all", "true");
    // Toggling All back off restores the primary timeframe, not the default.
    expect(select).toHaveAttribute("data-fallback-timeframe", "1D");
    expect(select).toHaveAttribute("data-value", "1D");
    fireEvent.click(select);
    expect(setMatrixAllTimeframes).toHaveBeenCalledWith(true);
    expect(changeView).not.toHaveBeenCalled();
    expect(setSelected).not.toHaveBeenCalled();
  });

  test("in List view All is offered and selecting it sets All in place without switching view", () => {
    const setMatrixAllTimeframes = vi.fn();
    const setSelected = vi.fn();
    const changeView = vi.fn();
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "list"}
        changeView={changeView}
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
    expect(changeView).not.toHaveBeenCalled();
    expect(setSelected).not.toHaveBeenCalled();
  });

  test("in Grid view All is offered and selecting it sets All in place without switching view", () => {
    const setMatrixAllTimeframes = vi.fn();
    const setSelected = vi.fn();
    const changeView = vi.fn();
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "grid"}
        changeView={changeView}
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
    expect(changeView).not.toHaveBeenCalled();
    expect(setSelected).not.toHaveBeenCalled();
  });

  test("All already active in List view shows the All value and a concrete pick exits All in place", () => {
    const setMatrixAllTimeframes = vi.fn();
    const setSelected = vi.fn();
    const changeView = vi.fn();
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "list"}
        changeView={changeView}
        matrixAllTimeframes={() => true}
        setMatrixAllTimeframes={setMatrixAllTimeframes}
        setSelectedTimeframes={setSelected}
      />
    ));
    const select = screen.getByTestId("timeframe-select");
    expect(select).toHaveAttribute("data-value", "all");
    fireEvent.click(select);
    expect(setMatrixAllTimeframes).toHaveBeenCalledWith(false);
    expect(changeView).not.toHaveBeenCalled();
    expect(setSelected).toHaveBeenCalledWith(["5m"]);
  });

  test("leaving All in matrix view clears the flag and applies the concrete selection", () => {
    const setMatrixAllTimeframes = vi.fn();
    const setSelected = vi.fn();
    const changeView = vi.fn();
    render(() => (
      <ResultsToolbar
        {...props()}
        view={() => "matrix"}
        changeView={changeView}
        matrixAllTimeframes={() => true}
        setMatrixAllTimeframes={setMatrixAllTimeframes}
        setSelectedTimeframes={setSelected}
      />
    ));
    const select = screen.getByTestId("timeframe-select");
    expect(select).toHaveAttribute("data-value", "all");
    fireEvent.click(select);
    expect(setMatrixAllTimeframes).toHaveBeenCalledWith(false);
    expect(changeView).not.toHaveBeenCalled();
    expect(setSelected).toHaveBeenCalledWith(["5m"]);
  });
});
