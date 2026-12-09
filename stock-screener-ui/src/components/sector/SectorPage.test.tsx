// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { SectorPage } from "./SectorPage";
import { SECTOR_SECTIONS } from "./SectorSectionNav";
import type { SectorItem } from "../../types/sector";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";
import { SymbolDockContext } from "../common/symbolDockContext";

const { mockFetchSectorPerformance, mockFetchHeatmapData, scrollIntoViewMock, dockOpen } = vi.hoisted(() => ({
  mockFetchSectorPerformance: vi.fn(),
  mockFetchHeatmapData: vi.fn(),
  scrollIntoViewMock: vi.fn(),
  dockOpen: vi.fn(),
}));

vi.mock("../../api/sector", () => ({
  fetchSectorPerformance: (...args: any[]) => mockFetchSectorPerformance(...args),
}));

vi.mock("../../api/heatmap", () => ({
  fetchHeatmapData: (...args: any[]) => mockFetchHeatmapData(...args),
}));

vi.mock("./RotationTab", () => ({
  RotationTab: ({ market }: { market: string }) => (
    <div data-testid="rotation-tab">RotationTab {market}</div>
  ),
}));

vi.mock("./SectorCorrelationTab", () => ({
  SectorCorrelationTab: () => <div data-testid="sector-correlation-tab">SectorCorrelationTab</div>,
}));

vi.mock("./history/SectorHistoryTab", () => ({
  SectorHistoryTab: ({ market }: { market: string }) => (
    <div data-testid="sector-history-tab">SectorHistoryTab {market}</div>
  ),
}));

vi.mock("./SectorTable", () => ({
  SectorTable: () => <div data-testid="sector-table">SectorTable</div>,
  getMovementBarValue: vi.fn(),
  getStrengthInfo: vi.fn(),
}));

vi.mock("./IntervalMoversTable", () => ({
  IntervalMoversTable: () => <div data-testid="interval-movers-table">IntervalMoversTable</div>,
}));

vi.mock("./SectorHelpers", async (importOriginal) => {
  const actual = await importOriginal();
  return actual;
});

// The real view paints to a canvas; this DOM double exposes one tile whose
// activation mirrors the component's keyboard proxy so page wiring is testable.
vi.mock("./SectorHeatmapView", () => ({
  sectorHeatmapDefaultSector: (sectors: { sector: string; stock_count: number }[]) => {
    let best: { sector: string; stock_count: number } | null = null;
    for (const sector of sectors) {
      if (!best || sector.stock_count > best.stock_count) best = sector;
    }
    return best?.sector ?? null;
  },
  SectorHeatmapView: (props: {
    onSymbolClick?: (symbol: string) => void;
    sectorFilter?: string | null;
    sectorPickerOpen?: boolean;
  }) => (
    <div
      data-testid="sector-heatmap-view"
      data-sector-filter={props.sectorFilter ?? ""}
      data-sector-picker={String(props.sectorPickerOpen ?? false)}
    >
      <button
        type="button"
        data-testid="sector-heatmap-tile"
        onClick={() => props.onSymbolClick?.("RELIANCE")}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          props.onSymbolClick?.("RELIANCE");
        }}
      >
        Open RELIANCE chart
      </button>
    </div>
  ),
}));

const mockSectors: SectorItem[] = [
  { sector: "IT", avg_change: 2.5, stock_count: 50, advances: 30, declines: 20, avg_rsi: 55, avg_adx: 26, top_movers: "TCS, INFY" },
  { sector: "Pharma", avg_change: -0.5, stock_count: 35, advances: 10, declines: 25, avg_rsi: 50, avg_adx: 20, top_movers: "SUNPHARMA" },
  { sector: "Banking", avg_change: -1.0, stock_count: 40, advances: 15, declines: 25, avg_rsi: 45, avg_adx: 12, top_movers: "HDFC" },
];

const mockResponse = {
  sectors: mockSectors,
  top_stock_movers: [],
  last_updated: new Date().toISOString(),
};

function renderWithDock() {
  return render(() => (
    <SymbolDockContext.Provider
      value={{
        open: dockOpen,
        preview: vi.fn(),
        endPreview: vi.fn(),
        close: vi.fn(),
        pinned: false,
        setOutlet: vi.fn(),
      }}
    >
      <SectorPage />
    </SymbolDockContext.Provider>
  ));
}

// Resize-capable matchMedia stub for the heatmap's 900px query.
function stubNarrowMatchMedia(initialNarrow: boolean) {
  let narrow = initialNarrow;
  const listeners = new Set<{ query: string; fn: (event: { matches: boolean }) => void }>();
  const matchesFor = (query: string) => (query.includes("max-width: 900px") ? narrow : false);
  window.matchMedia = ((query: string) => ({
    get matches() {
      return matchesFor(query);
    },
    media: query,
    onchange: null,
    addListener: (fn: (event: { matches: boolean }) => void) => listeners.add({ query, fn }),
    removeListener: (fn: (event: { matches: boolean }) => void) => {
      for (const entry of listeners) if (entry.fn === fn) listeners.delete(entry);
    },
    addEventListener: (_type: string, fn: (event: { matches: boolean }) => void) =>
      listeners.add({ query, fn }),
    removeEventListener: (_type: string, fn: (event: { matches: boolean }) => void) => {
      for (const entry of listeners) if (entry.fn === fn) listeners.delete(entry);
    },
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return {
    setNarrow: (value: boolean) => {
      if (value === narrow) return;
      narrow = value;
      for (const entry of listeners) entry.fn({ matches: matchesFor(entry.query) });
    },
  };
}

class IntersectionObserverStub {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  takeRecords = vi.fn(() => []);
  constructor(_callback: IntersectionObserverCallback, _options?: IntersectionObserverInit) {}
}

describe("SectorPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dockOpen.mockClear();
    mockFetchHeatmapData.mockImplementation(async (...args: any[]) => ({
      stocks: [
        {
          symbol: "TCS",
          name: "TCS",
          sector: args[2] ?? "IT",
          market_cap: 1,
          pe_ratio: 1,
          pb_ratio: 1,
          dividend_yield: null,
          perf_1y: 1,
          roe: 1,
          high_52w: 1,
          low_52w: 1,
          price: 1,
          change_pct: 1,
        },
      ],
      count: 1,
      cached: false,
    }));
    setupBrowserMocks();
    Object.defineProperty(window, "IntersectionObserver", {
      configurable: true,
      writable: true,
      value: IntersectionObserverStub,
    });
    Object.defineProperty(globalThis, "IntersectionObserver", {
      configurable: true,
      writable: true,
      value: IntersectionObserverStub,
    });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoViewMock,
    });
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (window as any).__E2E_MOCK_MARKET_OPEN__;
    window.history.replaceState({}, "", "/");
  });

  it("copies the display symbol from a decorated top-stock row without opening its chart", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    mockFetchSectorPerformance.mockResolvedValue({
      ...mockResponse,
      top_stock_movers: [{ symbol: "NSE:RELIANCE", change: 2.5 }],
    });

    renderWithDock();
    const link = await screen.findByTestId("sector-top-stock-NSE:RELIANCE");
    expect(link).toHaveTextContent("RELIANCE");
    const copy = screen.getByTestId("copy-symbol-RELIANCE");
    expect(copy).toHaveAttribute("aria-label", "Copy RELIANCE");

    await fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("RELIANCE");
    expect(dockOpen).not.toHaveBeenCalled();
  });

  it("shows loading state during initial fetch", async () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);
    await waitFor(() => {
      expect(screen.getByText("Fetching sector performance")).toBeInTheDocument();
    });
    expect(screen.getByTestId("sector-overview-loading")).toHaveAttribute("role", "status");
  });

  it("shows error state on fetch failure with Retry button", async () => {
    mockFetchSectorPerformance.mockRejectedValue(new Error("evidence fixture: upstream 500"));
    render(() => <SectorPage />);
    await waitFor(() => {
      expect(screen.getByText("Sector data is unavailable right now. Try again.")).toBeInTheDocument();
    });
    expect(screen.queryByText(/evidence fixture/)).not.toBeInTheDocument();
    expect(screen.getByText("Retry")).toBeInTheDocument();
    expect(screen.getByTestId("sector-overview-error")).toHaveAttribute("role", "alert");
  });

  it("shows empty state when response has no sectors", async () => {
    mockFetchSectorPerformance.mockResolvedValue({
      sectors: [],
      top_stock_movers: [],
      last_updated: null,
    });
    render(() => <SectorPage />);
    await waitFor(() => {
      expect(
        screen.getByText("No sector data available for this market. Try another market or refresh."),
      ).toBeInTheDocument();
    });
    expect(screen.getByTestId("sector-overview-empty")).toHaveAttribute("role", "status");
  });

  it("renders Top Sector card with sector name", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => {
      expect(screen.getByText("Top Sector")).toBeInTheDocument();
    });
    expect(screen.getByText("IT")).toBeInTheDocument();
  });

  it("keeps the top sector name whole at 390 and shows the matching change", async () => {
    mockFetchSectorPerformance.mockResolvedValue({
      ...mockResponse,
      sectors: [{ ...mockSectors[0], sector: "Technology", avg_change: 4.05 }, ...mockSectors.slice(1)],
    });
    render(() => <SectorPage />);
    const name = (await screen.findByTestId("sector-top-summary-name")) as HTMLElement;
    expect(name).toHaveTextContent("Technology");
    expect(name).toHaveAttribute("title", "Technology");
    // One row per group at 390: the name truncates with its full value in the
    // title instead of wrapping the row into more lines.
    expect(name.className).toContain("max-[639px]:truncate");
    expect(name.className).not.toMatch(/(?:^|\s)hidden(?:\s|$)/);

    // Both ends of the strip expose the same fields; the top change used to be
    // hidden below sm while the weakest change stayed visible.
    expect(screen.getByTestId("sector-top-summary-change")).toHaveTextContent(
      "Avg Change: +4.05%",
    );
    expect(screen.getByTestId("sector-bottom-summary-change")).toHaveTextContent(
      "Avg Change: -1.00%",
    );
    expect(screen.getByTestId("sector-top-summary-change").className).not.toMatch(/\bhidden\b/);
  });

  it("renders Top Sector card with avg change value", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => {
      const hints = screen.getAllByText(/Avg Change:/);
      expect(hints.length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getByTestId("sector-top-summary-change")).toHaveTextContent("Avg Change: +2.50%");
  });

  it("renders Weakest Sector card with sector name", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => {
      expect(screen.getByText("Weakest Sector")).toBeInTheDocument();
    });
    expect(screen.getByText("Banking")).toBeInTheDocument();
  });

  it("renders Weakest Sector card with avg change value", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => {
      expect(screen.getByTestId("sector-bottom-summary-change")).toHaveTextContent("Avg Change: -1.00%");
    });
  });

  it("renders Market Breadth with UP and DOWN badges", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => {
      expect(screen.getByText("55 UP")).toBeInTheDocument();
    });
    expect(screen.getByText("70 DOWN")).toBeInTheDocument();
  });

  it("keeps all three summary groups readable without clipping at 390", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    const strip = await screen.findByTestId("sector-summary-strip");
    // Phone width stacks one group per row (three rows); wider screens keep
    // the inline strip. Seven wrapped lines was the old break-words result.
    expect(strip).toHaveClass("grid");
    expect(strip).toHaveClass("grid-cols-[minmax(0,1fr)]");
    expect(strip.className).toContain("sm:flex-wrap");
    expect(strip.className).not.toMatch(/\boverflow-hidden\b/);
    for (const label of ["Top Sector", "Market Breadth", "Weakest Sector"]) {
      expect(within(strip).getByText(label)).toBeVisible();
      expect(within(strip).getByText(label).className).not.toMatch(/\bhidden\b/);
    }
    const bar = screen.getByTestId("sector-context-bar");
    expect(bar.className).not.toMatch(/\boverflow-hidden\b/);
  });

  it("anchors the view toggle to the first summary row at 390", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await screen.findByTestId("sector-summary-strip");

    const bar = screen.getByTestId("sector-context-bar");
    expect(bar.className).toContain("items-start");
    expect(screen.getByTestId("sector-dashboard-view-toggle").parentElement).toBe(bar);
    for (const id of ["sector-top-summary", "sector-breadth-summary", "sector-bottom-summary"]) {
      expect(screen.getByTestId(id)).toHaveClass("flex-nowrap");
    }
  });

  it("keeps Refresh in the header row at 390 instead of wrapping under the title", async () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);
    const header = screen.getByTestId("sector-header");
    expect(header.className).not.toMatch(/\boverflow-hidden\b/);
    expect(header.className).toContain("flex-nowrap");
    expect(within(header).getByTestId("sector-refresh-btn")).toHaveClass("shrink-0");
    // The title yields width (truncating) instead of pushing Refresh down.
    expect(screen.getByText("Sector Dashboard").className).toContain("truncate");
  });

  it("renders page title and description", () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);
    expect(screen.getByText("Sector Dashboard")).toBeInTheDocument();
    expect(screen.getByText("Real-time sector performance and technical strength.")).toBeInTheDocument();
  });

  it("renders market selector segmented control", () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);
    expect(screen.getByTestId("sector-market-selector")).toBeInTheDocument();
  });

  it("renders refresh button", () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);
    expect(screen.getByTestId("sector-refresh-btn")).toBeInTheDocument();
  });

  it("forces a cache-bypassing refresh when Refresh is clicked", async () => {
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);

    await waitFor(() => expect(screen.getByTestId("sector-heatmap-view")).toBeInTheDocument());
    mockFetchSectorPerformance.mockClear();

    fireEvent.click(screen.getByTestId("sector-refresh-btn"));

    await waitFor(() => {
      expect(mockFetchSectorPerformance).toHaveBeenCalledWith("india", expect.anything(), true);
    });
  });

  it("fetches sector performance once on mount and not on section navigation", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => expect(screen.getByTestId("sector-heatmap-view")).toBeInTheDocument());
    expect(mockFetchSectorPerformance).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("sector-nav-rotation"));
    await waitFor(() => expect(screen.getByTestId("rotation-tab")).toBeInTheDocument());
    expect(mockFetchSectorPerformance).toHaveBeenCalledTimes(1);
  });

  it("aborts the in-flight request when the market selector changes", async () => {
    const signals: AbortSignal[] = [];
    mockFetchSectorPerformance.mockImplementation((_market: string, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    render(() => <SectorPage />);
    await waitFor(() => expect(signals).toHaveLength(1));

    const selector = screen.getByTestId("sector-market-selector");
    fireEvent.click(within(selector).getByRole("button", { name: "US" }));

    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[0].aborted).toBe(true);
    expect(mockFetchSectorPerformance.mock.calls.map((call) => call[0])).toEqual(["india", "america"]);
  });

  it("collapses sparse side-panel bodies instead of leaving large blank cards", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => expect(screen.getByTestId("sector-alerts-card")).toBeInTheDocument());

    for (const cardId of ["sector-alerts-card", "sector-interval-movers-card"]) {
      const card = screen.getByTestId(cardId);
      expect(card.className).not.toMatch(/\bh-full\b/);
      // Empty panels render their message directly: a scrollport with nothing
      // in it was still reserving the card body.
      expect(card.querySelector<HTMLElement>(".overflow-auto")).toBeNull();
    }
    const topStocks = screen.getByTestId("sector-top-stocks-card");
    const scroller = topStocks.querySelector<HTMLElement>(".overflow-auto");
    expect(scroller, "top stocks has no scroll area").not.toBeNull();
    expect(scroller).toHaveClass("min-h-0");
    expect(scroller!.className).toMatch(/max-h-\[/);

    // The card stack itself must not stretch to the height of the taller grid
    // sibling, which left the collapsed cards floating in blank space.
    expect(screen.getByTestId("sector-alerts-card").parentElement).toHaveClass("self-start");
  });

  it("shows the MOVE scale so the bars have a readable range", async () => {
    window.history.replaceState({}, "", "/sector?dash=table");
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => expect(screen.getByText("Sector Performance")).toBeInTheDocument());
    const scale = screen.getByTestId("sector-move-scale");
    expect(scale).toHaveTextContent("MOVE −3% · 0 · +3%");
    expect(scale.className).not.toMatch(/\bhidden\b|sm:inline/);
  });

  it("switches from the default visual overview to the dense table and back", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);

    expect(await screen.findByTestId("sector-heatmap-view")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-table-container")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Table"));
    expect(await screen.findByTestId("sector-table-container")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-heatmap-view")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Visual"));
    expect(await screen.findByTestId("sector-heatmap-view")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-table-container")).not.toBeInTheDocument();
  });

  it("defaults to the visual overview with no performance table", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);

    expect(await screen.findByTestId("sector-heatmap-view")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-table-container")).not.toBeInTheDocument();
    expect(screen.queryByText("Sector Performance")).not.toBeInTheDocument();
  });

  it("renders the dense performance table for ?dash=table and no heatmap", async () => {
    window.history.replaceState({}, "", "/sector?dash=table");
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);

    expect(await screen.findByTestId("sector-table-container")).toBeInTheDocument();
    expect(screen.getByTestId("sector-table")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-heatmap-view")).not.toBeInTheDocument();
  });

  it("keeps the visual overview for old ?dash=visual links", async () => {
    window.history.replaceState({}, "", "/sector?dash=visual");
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);

    expect(await screen.findByTestId("sector-heatmap-view")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-table-container")).not.toBeInTheDocument();
  });

  it("writes dash=table for Table and removes it for Visual, persisting through a remount", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await screen.findByTestId("sector-heatmap-view");
    expect(new URLSearchParams(window.location.search).get("dash")).toBeNull();

    fireEvent.click(screen.getByText("Table"));
    await screen.findByTestId("sector-table-container");
    expect(new URLSearchParams(window.location.search).get("dash")).toBe("table");

    fireEvent.click(screen.getByText("Visual"));
    await screen.findByTestId("sector-heatmap-view");
    expect(new URLSearchParams(window.location.search).get("dash")).toBeNull();
    expect(window.location.search).not.toContain("dash=");

    cleanup();
    render(() => <SectorPage />);
    expect(await screen.findByTestId("sector-heatmap-view")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-table-container")).not.toBeInTheDocument();
  });

  it("restores table mode from ?dash=table after a refresh", async () => {
    window.history.replaceState({}, "", "/sector?dash=table");
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await screen.findByTestId("sector-table-container");

    cleanup();
    render(() => <SectorPage />);
    expect(await screen.findByTestId("sector-table-container")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-heatmap-view")).not.toBeInTheDocument();
  });

  it("puts the heatmap first and splits alerts/movers and top stocks into the visual grid", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);

    const layout = await screen.findByTestId("sector-visual-layout");
    const panel = screen.getByTestId("sector-heatmap-panel");
    expect(layout.firstElementChild).toBe(panel);
    expect(within(panel).getByTestId("sector-heatmap-context")).toBeInTheDocument();

    const grid = screen.getByTestId("sector-visual-grid");
    expect(within(grid).getByTestId("sector-alerts-card")).toBeInTheDocument();
    expect(within(grid).getByTestId("sector-interval-movers-card")).toBeInTheDocument();
    expect(within(grid).getByTestId("sector-top-stocks-card")).toBeInTheDocument();
    expect(screen.getByTestId("sector-summary-strip")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-table-container")).not.toBeInTheDocument();
    expect(screen.queryByText("Sector Performance")).not.toBeInTheDocument();
  });

  it("stacks the visual overview in one column at 390 with no fixed page width", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);

    const grid = await screen.findByTestId("sector-visual-grid");
    expect(grid).toHaveClass("grid-cols-[minmax(0,1fr)]");
    expect(grid).toHaveClass("lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]");

    const layout = screen.getByTestId("sector-visual-layout");
    const page = screen.getByTestId("sector-analysis-view");
    for (const node of [grid, layout, page]) {
      expect(node.className).not.toMatch(/(^|\s)(w|min-w|max-w)-\[\d+px\]/);
      expect((node as HTMLElement).style.width).toBe("");
    }
  });

  it("opens the app-wide dock from a visual heatmap tile by click and Enter", async () => {
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    renderWithDock();
    const tile = await screen.findByTestId("sector-heatmap-tile");

    fireEvent.click(tile);
    expect(dockOpen).toHaveBeenCalledWith("RELIANCE", "chart", "india");

    fireEvent.keyDown(tile, { key: "Enter" });
    expect(dockOpen).toHaveBeenCalledTimes(2);
    expect(dockOpen).toHaveBeenLastCalledWith("RELIANCE", "chart", "india");

    fireEvent.keyDown(tile, { key: " " });
    expect(dockOpen).toHaveBeenCalledTimes(3);
    expect(dockOpen).toHaveBeenLastCalledWith("RELIANCE", "chart", "india");
  });

  it("renders Top Gainers as dock buttons, not raw /chart anchors", async () => {
    mockFetchSectorPerformance.mockResolvedValue({
      ...mockResponse,
      top_stock_movers: [{ symbol: "RELIANCE", change: 1.2 }],
    });
    renderWithDock();
    const button = await screen.findByTestId("sector-top-stock-RELIANCE");
    expect(button.tagName).toBe("BUTTON");
    expect(document.querySelector('a[href="/chart/RELIANCE"]')).toBeNull();

    fireEvent.click(button);
    expect(dockOpen).toHaveBeenCalledWith("RELIANCE", "chart", "india");
  });

  it("activates a decorated Top Gainer chart link with Space", async () => {
    mockFetchSectorPerformance.mockResolvedValue({
      ...mockResponse,
      top_stock_movers: [{ symbol: "NSE:RELIANCE", change: 1.2 }],
    });
    renderWithDock();
    const link = await screen.findByTestId("sector-top-stock-NSE:RELIANCE");
    expect(link.tagName).toBe("A");
    expect(link).toHaveAttribute("href", "/chart/RELIANCE");
    const click = vi.spyOn(link, "click").mockImplementation(() => {});
    fireEvent.keyDown(link, { key: " " });
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("stacks four sections in order with no tab bar", () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);

    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.queryByText("Live Dashboard")).not.toBeInTheDocument();
    const sections = Array.from(document.querySelectorAll("[data-section]")).map((node) =>
      node.getAttribute("data-section"),
    );
    expect(sections).toEqual(SECTOR_SECTIONS.map((section) => section.id));
    for (const section of SECTOR_SECTIONS) {
      const wrapper = screen.getByTestId(`sector-section-${section.id}`);
      expect(wrapper).toHaveAttribute("tabindex", "-1");
      expect(wrapper).toHaveAttribute("aria-label", section.label);
    }
  });

  it("renders a single horizontally scrolling anchor rail under the toolbar", () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);

    const nav = screen.getByRole("navigation", { name: "Sector sections" });
    expect(nav).toHaveAttribute("data-testid", "sector-section-nav");
    expect(nav).toHaveClass("overflow-x-auto");
    expect(nav).toHaveClass("flex-nowrap");
    expect(nav).toHaveClass("sticky");
    for (const section of SECTOR_SECTIONS) {
      const link = screen.getByTestId(`sector-nav-${section.id}`);
      expect(link).toHaveAttribute("href", `#${section.id}`);
      expect(link).toHaveTextContent(section.label);
      expect(link.tagName).toBe("A");
    }
  });

  it("force-mounts the anchor target, scrolls, writes the hash and focuses the section", async () => {
    window.history.replaceState({}, "", "/sector?market=america");
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);

    expect(screen.queryByTestId("rotation-tab")).not.toBeInTheDocument();
    expect(screen.getByTestId("sector-section-rotation-skeleton")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("sector-nav-rotation"));

    expect(scrollIntoViewMock).toHaveBeenCalled();
    expect(screen.getByTestId("rotation-tab")).toBeInTheDocument();
    expect(window.location.hash).toBe("#rotation");
    expect(window.location.search).toContain("market=america");
    expect(window.location.search).not.toContain("tab=");
    expect(document.activeElement).toBe(screen.getByTestId("sector-section-rotation"));
  });

  it("falls back to scrolling the nested page when scrollIntoView is a no-op", () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);

    const root = screen.getByTestId("sector-tab-content") as HTMLElement & { scrollTo: () => void };
    const target = screen.getByTestId("sector-section-rotation");
    const scrollTo = vi.fn();
    root.scrollTo = scrollTo;
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({ top: 200 } as DOMRect);

    fireEvent.click(screen.getByTestId("sector-nav-rotation"));

    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: "auto", block: "start" });
    expect(scrollTo).toHaveBeenCalledWith({ top: 152, behavior: "auto" });
  });

  it("mounts the remaining sections after the first user scroll", async () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);

    expect(screen.queryByTestId("rotation-tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-correlation-tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-history-tab")).not.toBeInTheDocument();

    fireEvent.scroll(screen.getByTestId("sector-tab-content"));

    expect(screen.getByTestId("rotation-tab")).toBeInTheDocument();
    expect(screen.getByTestId("sector-correlation-tab")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("sector-history-tab")).toBeInTheDocument());
  });

  it("maps a legacy ?tab=rotation link to #rotation and removes the query param", () => {
    window.history.replaceState({}, "", "/sector?tab=rotation&market=america");
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);

    expect(window.location.hash).toBe("#rotation");
    expect(window.location.search).toContain("market=america");
    expect(window.location.search).not.toContain("tab=");
    expect(screen.getByTestId("rotation-tab")).toBeInTheDocument();
    expect(screen.getByTestId("sector-nav-rotation")).toHaveAttribute("aria-current", "location");
  });

  it("maps legacy dashboard and unknown tab values to #overview", () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    window.history.replaceState({}, "", "/?tab=dashboard");
    render(() => <SectorPage />);
    expect(window.location.hash).toBe("#overview");
    expect(window.location.search).not.toContain("tab=");
    cleanup();

    window.history.replaceState({}, "", "/?tab=nonsense");
    render(() => <SectorPage />);
    expect(window.location.hash).toBe("#overview");
    expect(window.location.search).not.toContain("tab=");
    expect(screen.getByTestId("sector-nav-overview")).toHaveAttribute("aria-current", "location");
  });

  it("deep-links a history hash, mounts the lazy chunk and scrolls it into view", async () => {
    window.history.replaceState({}, "", "/sector#history");
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);

    const target = screen.getByTestId("sector-section-history");

    expect(await screen.findByTestId("sector-history-tab")).toBeInTheDocument();
    expect(screen.getByText("SectorHistoryTab india")).toBeInTheDocument();
    expect(document.activeElement).toBe(target);
    expect(screen.getByTestId("sector-nav-history")).toHaveAttribute(
      "aria-current",
      "location",
    );
    // The section is actually scrolled, not merely focused in the DOM.
    expect(scrollIntoViewMock).toHaveBeenCalledWith({
      behavior: "auto",
      block: "start",
    });
  });

  it("settles Correlation after a lazy Rotation expands above it", async () => {
    window.history.replaceState({}, "", "/sector#history");
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);

    const layout = { scrollTop: 0, rotationHeight: 700 };
    const root = screen.getByTestId("sector-tab-content") as HTMLElement;
    const overview = screen.getByTestId("sector-section-overview");
    const rotation = screen.getByTestId("sector-section-rotation");
    const correlation = screen.getByTestId("sector-section-correlation");
    const history = screen.getByTestId("sector-section-history");
    const mobile = { width: 390, height: 844, x: 0, y: 0 } as DOMRect;
    const rect = (top: number): DOMRect =>
      ({ ...mobile, top, bottom: top + 1000, left: 0, right: 390 }) as DOMRect;

    root.scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      layout.scrollTop = Math.max(0, top ?? 0);
    }) as unknown as typeof root.scrollTo;
    Object.defineProperty(root, "scrollTop", {
      configurable: true,
      get: () => layout.scrollTop,
      set: (value: number) => {
        layout.scrollTop = value;
      },
    });
    const restores = [
      vi.spyOn(root, "getBoundingClientRect").mockImplementation(() => rect(0)),
      vi.spyOn(overview, "getBoundingClientRect").mockImplementation(() => rect(-layout.scrollTop)),
      vi.spyOn(rotation, "getBoundingClientRect").mockImplementation(() => rect(700 - layout.scrollTop)),
      vi.spyOn(correlation, "getBoundingClientRect").mockImplementation(() =>
        rect(700 + layout.rotationHeight - layout.scrollTop),
      ),
      vi.spyOn(history, "getBoundingClientRect").mockImplementation(() =>
        rect(700 + layout.rotationHeight + 1000 - layout.scrollTop),
      ),
    ];

    try {
      // Let the initial History settle reach the sticky offset.
      await waitFor(() => {
        const top = history.getBoundingClientRect().top - root.getBoundingClientRect().top;
        expect(Math.round(top)).toBe(48);
      });

      fireEvent.click(screen.getByTestId("sector-nav-correlation"));
      // The mocked RotationTab lazy body expands after the click, moving the
      // Correlation target down by 1,700px.
      layout.rotationHeight = 2400;

      await waitFor(
        () => {
          const top = correlation.getBoundingClientRect().top - root.getBoundingClientRect().top;
          expect(Math.round(top)).toBe(48);
        },
        { timeout: 3000 },
      );
      expect(screen.getByTestId("sector-nav-correlation")).toHaveAttribute(
        "aria-current",
        "location",
      );
      expect(document.activeElement).toBe(correlation);
    } finally {
      for (const restore of restores) restore.mockRestore();
    }
  });

  it("makes the focusable region the sole horizontal scroller with a sideways cue", async () => {
    window.history.replaceState({}, "", "/sector?dash=table");
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => expect(screen.getByText("Sector Performance")).toBeInTheDocument());
    const region = screen.getByTestId("sector-table-container");
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("aria-label", "Sector performance table, scroll sideways for all columns");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveAttribute("data-scroll", "horizontal");
    expect(region).toHaveClass("overflow-x-auto");
    const scrollStyle = screen.getByTestId("sector-table-scroll-style").textContent ?? "";
    expect(scrollStyle).toContain('[data-testid="sector-table-container"] .paper-tanstack-container');
    expect(scrollStyle).toContain("overflow: visible");
    const cue = screen.getByTestId("sector-table-scroll-cue");
    expect(cue).toHaveTextContent("Scroll sideways");
  });

  it("scrolls the focused table region itself with arrow keys", async () => {
    window.history.replaceState({}, "", "/sector?dash=table");
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);
    await waitFor(() => expect(screen.getByText("Sector Performance")).toBeInTheDocument());
    const region = screen.getByTestId("sector-table-container") as HTMLElement;
    region.scrollLeft = 10;
    fireEvent.keyDown(region, { key: "ArrowRight" });
    expect(region.scrollLeft).toBe(90);
    fireEvent.keyDown(region, { key: "ArrowLeft" });
    expect(region.scrollLeft).toBe(10);
  });

  it("scrolling the page instead of #app-main, with no nested vertical clip", () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);

    const root = screen.getByTestId("sector-analysis-view");
    for (const cls of ["h-full", "min-h-0", "flex", "flex-col", "overflow-hidden"]) {
      expect(root).toHaveClass(cls);
    }
    const page = screen.getByTestId("sector-tab-content");
    expect(page).toHaveClass("flex-1");
    expect(page).toHaveClass("min-h-0");
    expect(page).toHaveClass("overflow-y-auto");
    expect(page).toHaveClass("overflow-x-hidden");
    expect(page.className).not.toMatch(/\boverflow-hidden\b/);
  });

  it("does not render the legacy Historical Cycles tab", () => {
    mockFetchSectorPerformance.mockReturnValue(new Promise(() => {}));
    render(() => <SectorPage />);
    expect(screen.queryByText("Historical Cycles")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-analysis-frame")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-iframe")).not.toBeInTheDocument();
  });

  it("narrow Stocks entry applies the largest-sector default through the real filter, and explicit All opens the picker state", async () => {
    stubNarrowMatchMedia(true);
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);

    // The sparse-panel swap remounts the heatmap subtree on loading flips,
    // so every assertion re-queries instead of holding a stale node.
    const viewNow = () => screen.getByTestId("sector-heatmap-view");
    const selectNow = () =>
      screen.getByTestId("sector-heatmap-sector-filter").querySelector("select") as HTMLSelectElement;
    await screen.findByTestId("sector-heatmap-view");
    fireEvent.click(within(screen.getByTestId("sector-heatmap-controls")).getByText("Stocks"));

    // mockSectors largest is IT (50); the real filter state carries it, so
    // the header select (rendered above the mocked view) shows IT too.
    await waitFor(() => expect(viewNow().getAttribute("data-sector-filter")).toBe("IT"));
    expect(viewNow().getAttribute("data-sector-picker")).toBe("false");
    await waitFor(() => expect(selectNow().value).toBe("IT"));

    // Explicit All while narrow-stock: picker state survives the sparse
    // panel remount the loading flip causes in the real tree.
    fireEvent.input(selectNow(), { target: { value: "" } });
    await waitFor(() => expect(viewNow().getAttribute("data-sector-picker")).toBe("true"));
    expect(viewNow().getAttribute("data-sector-filter")).toBe("");
  });

  it("desktop Stocks with All stays unfiltered; shrinking to narrow applies the default and growing back keeps it", async () => {
    const media = stubNarrowMatchMedia(false);
    mockFetchSectorPerformance.mockResolvedValue(mockResponse);
    render(() => <SectorPage />);

    const viewNow = () => screen.getByTestId("sector-heatmap-view");
    await screen.findByTestId("sector-heatmap-view");
    fireEvent.click(within(screen.getByTestId("sector-heatmap-controls")).getByText("Stocks"));

    await waitFor(() => expect(mockFetchHeatmapData).toHaveBeenCalled());
    expect(viewNow().getAttribute("data-sector-filter")).toBe("");
    expect(viewNow().getAttribute("data-sector-picker")).toBe("false");

    media.setNarrow(true);
    await waitFor(() => expect(viewNow().getAttribute("data-sector-filter")).toBe("IT"));

    media.setNarrow(false);
    await waitFor(() => expect(viewNow().getAttribute("data-sector-filter")).toBe("IT"));
    expect(viewNow().getAttribute("data-sector-picker")).toBe("false");
  });
});
