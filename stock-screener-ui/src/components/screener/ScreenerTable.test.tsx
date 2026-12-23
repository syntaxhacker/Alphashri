// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import "@testing-library/jest-dom/vitest";
import { ScreenerTable } from "./ScreenerTable";
import { getColumnsForScreener } from "./columns";
import { UIProvider } from "@/ui";
import { SymbolDockContext, useSymbolDock } from "../common/symbolDockContext";
import type { Stock } from "../../types";
import type { ColumnDef } from "./columns";
import type { SavedConfigTransport } from "../../state/savedConfig";
import type { UseTablePrefsResult } from "../common/useTablePrefs";
import { toggleSymbolSelection } from "../../state";

type Sorting = Array<{ id: string; desc: boolean }>;

const prefsMock = vi.hoisted(() => ({
  ids: [] as string[],
  calls: [] as Sorting[],
  read: null as (() => Sorting) | null,
  write: null as ((next: Sorting) => void) | null,
  useReal: false,
  transport: null as SavedConfigTransport | null,
  realApi: null as UseTablePrefsResult | null,
}));

const selectionMock = vi.hoisted(() => ({
  symbols: [] as string[],
  notify: null as (() => void) | null,
}));

vi.mock("../common/useTablePrefs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../common/useTablePrefs")>();
  const { createSignal } = await import("solid-js");
  const [get, set] = createSignal<Sorting>([]);
  prefsMock.read = get;
  prefsMock.write = set;
  return {
    ...actual,
    useTablePrefs: (tableId: string) => {
      // Integration tests flip this flag to exercise the real persistence hook
      // against a fake transport; every other test keeps the lightweight mock.
      if (prefsMock.useReal && prefsMock.transport) {
        const api = actual.useTablePrefs(tableId, { deps: { transport: prefsMock.transport } });
        prefsMock.realApi = api;
        return api;
      }
      prefsMock.ids.push(tableId);
      return {
        prefs: () => ({ sorting: get(), order: [], hidden: [] }),
        setSorting: (next: Sorting) => {
          prefsMock.calls.push(next);
          set(next);
        },
        status: () => "ready",
        error: () => null,
        hydrated: () => true,
        setColumnPrefs: () => {},
        retry: () => {},
      };
    },
  };
});

vi.mock("../../state", () => ({
  get selectedSymbols() {
    return selectionMock.symbols;
  },
  toggleSymbolSelection: vi.fn(),
  clearSelectedSymbols: vi.fn(),
  setSelectedSymbols: vi.fn(),
  subscribeToSelection: vi.fn((cb: () => void) => {
    selectionMock.notify = cb;
    return () => {
      selectionMock.notify = null;
    };
  }),
}));

const mockStock: Stock = {
  symbol: "RELIANCE",
  score: 85,
  tv_price: 2450.5,
  upstox_price: 2451.0,
  broker_diff: 0.02,
  high_52w: 2600,
  to_52w_high: -5.76,
  recent_return_5d: 3.2,
  perf_w: 1.5,
  sector: "Energy",
  touched_52w: false,
  day_change: 1.25,
  rsi: 65.3,
  stoch_k: 72.1,
  gap_pct: 0.5,
  premarket_change: 0.8,
  impact_score: 2.5,
  market_cap_b: 185.3,
  volume_m: 12.45,
};

const mockColumns: ColumnDef[] = [
  { key: "symbol", label: "Symbol", type: "string", sortable: true },
  { key: "score", label: "Score", type: "badge", sortable: true },
  { key: "tv_price", label: "Price", type: "number", sortable: true },
  { key: "day_change", label: "Change", type: "number", sortable: true },
  { key: "sector", label: "Sector", type: "string", sortable: true },
];

const mockStocks: Stock[] = [
  mockStock,
  { ...mockStock, symbol: "TCS", score: 75, sector: "Technology" },
  { ...mockStock, symbol: "INFY", score: 90, touched_52w: true, sector: "Technology" },
];

const defaultProps = {
  stocks: mockStocks,
  columns: mockColumns,
  touchedSymbols: new Set(["INFY"]),
  onSymbolClick: vi.fn(),
  onSymbolHover: vi.fn(),
};

describe("ScreenerTable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    selectionMock.symbols = [];
    selectionMock.notify = null;
  });

  it("reflects a store selection notification in the row checkboxes", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));

    const box = () =>
      screen.getByTestId("sel-checkbox-RELIANCE-wrapper").querySelector('[data-part="checkbox-box"]')!;
    expect(box()).toHaveTextContent("");

    selectionMock.symbols = ["RELIANCE"];
    selectionMock.notify?.();

    // The @/ui checkbox draws its mark as an SVG part, not a text glyph.
    expect(box().querySelector('[data-part="checkbox-mark"]')).not.toBeNull();
  });

  it("renders all stocks as rows", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    expect(screen.getByTestId("stock-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("stock-row-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("stock-row-INFY")).toBeInTheDocument();
  });

  it("opens replay options from the row action without triggering the row click", () => {
    const onReplayOptions = vi.fn();
    const onSymbolClick = vi.fn();
    render(() => (
      <UIProvider>
        <ScreenerTable
          {...defaultProps}
          onSymbolClick={onSymbolClick}
          onReplayOptions={onReplayOptions}
        />
      </UIProvider>
    ));

    fireEvent.click(screen.getByTestId("replay-options-RELIANCE"));

    expect(onReplayOptions).toHaveBeenCalledWith("RELIANCE");
    expect(onSymbolClick).not.toHaveBeenCalled();
  });

  it("renders header text for each column", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    mockColumns.forEach((col) => {
      expect(screen.getByText(col.label)).toBeInTheDocument();
    });
  });

  it("calls onSymbolClick when stock row is clicked", async () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    fireEvent.click(screen.getByTestId("stock-row-TCS"));
    expect(defaultProps.onSymbolClick).toHaveBeenCalledWith("TCS");
  });

  it("symbol text opens the in-app handler once; ↗ opens TradingView without calling it", async () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));

    const text = screen.getByTestId("symbol-link-RELIANCE");
    expect(text.tagName).toBe("BUTTON");
    // The text is the only in-app affordance here: at the default symbol
    // column width a second chart icon would steal its pointer target.
    expect(screen.queryByTestId("symbol-chart-RELIANCE")).toBeNull();
    await fireEvent.click(text);
    expect(defaultProps.onSymbolClick).toHaveBeenCalledTimes(1);
    expect(defaultProps.onSymbolClick).toHaveBeenCalledWith("RELIANCE");

    const external = screen.getByTestId("symbol-tv-RELIANCE");
    expect(external).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NSE%3ARELIANCE",
    );
    expect(external).toHaveAttribute("target", "_blank");
    expect(external).toHaveAttribute("rel", "noopener noreferrer");
    expect(external).toHaveAccessibleName("Open RELIANCE on TradingView");
    await fireEvent.click(external);
    expect(defaultProps.onSymbolClick).toHaveBeenCalledTimes(1);
  });

  it("does not render copy-all-symbols button when stocks array is empty", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} stocks={[]} />
      </UIProvider>
    ));
    expect(screen.queryByTestId("copy-all-symbols-btn")).not.toBeInTheDocument();
  });

  it("renders correct number of columns in header", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    const ths = document.querySelectorAll("thead tr th");
    expect(ths.length).toBe(mockColumns.length + 1);
  });

  it("renders correct number of body rows", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    const rows = document.querySelectorAll("tbody tr");
    expect(rows.length).toBe(mockStocks.length);
  });

  it("keeps the dense table in a single horizontal scrollport with full column widths", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    const wrapper = screen.getByTestId("screener-table-scroll-wrapper");
    // The wrapper is structural only: it bounds the height. The table's own
    // scrollport owns both axes, so the vertical scrollbar and the sideways
    // hint sit at the visible edge instead of 100px+ offscreen.
    expect(wrapper).toHaveClass("flex-1");
    expect(wrapper).toHaveClass("min-h-0");
    expect(wrapper).toHaveClass("overflow-hidden");
    expect(wrapper).not.toHaveAttribute("role");
    expect(wrapper).not.toHaveAttribute("tabindex");
    expect(wrapper).not.toHaveAttribute("data-scroll");
    expect(within(wrapper).getByTestId("screener-table")).toBeInTheDocument();

    const inner = wrapper.firstElementChild as HTMLElement;
    expect(inner).toHaveClass("flex-1");
    expect(inner).toHaveClass("min-h-0");
    expect(inner.style.minWidth).toBe("");

    // fillContainer removes the 65vh content cap, so the scrollport height comes
    // from the flex ancestors and rows scroll inside it instead of growing.
    const container = wrapper.querySelector<HTMLElement>(".paper-tanstack-container")!;
    expect(container.style.flex).toBe("1 1 0%");
    expect(container.style.maxHeight).toBe("");
    const scrollport = wrapper.querySelector<HTMLElement>(".paper-tanstack-scroll")!;
    expect(scrollport.style.minHeight).toBe("0px");
    expect(scrollport.style.overflow).toBe("auto");

    // Screener-standard density (same as MarketScreenerPanel): dense metrics
    // land on the table element and the header sticks.
    const table = within(wrapper).getByTestId("screener-table") as HTMLElement;
    expect(table.style.getPropertyValue("--tbl-row-h")).toBe("18px");
    expect(table.style.getPropertyValue("--tbl-cell-pad")).toBe("1px 6px");
    expect(table.querySelector("thead th")!.style.position).toBe("sticky");
    // The table itself carries the full width; the outer wrapper no longer
    // forces a second, wider scroll box around the scrollport.
    expect(Number.parseInt(table.style.minWidth, 10)).toBeGreaterThanOrEqual(720);
    const ths = table.querySelectorAll("thead th");
    expect(ths[1].style.textAlign).toBe("left");
    expect(ths[2].style.textAlign).toBe("center");
    expect(ths[3].style.textAlign).toBe("right");
    expect(ths[4].style.textAlign).toBe("right");
    expect(ths[5].style.textAlign).toBe("left");

    // No column is dropped or clipped away to make the table fit 390px.
    expect(document.querySelectorAll("thead tr th").length).toBe(mockColumns.length + 1);
    expect(screen.getByTestId("number-cell-RELIANCE-tv_price")).toHaveTextContent("2.5K");
  });

  it("scrolls the focused horizontal scrollport itself with arrow keys", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    const scrollport = document.querySelector<HTMLElement>(".paper-tanstack-scroll")!;
    // happy-dom has no layout; give the region a real overflow so the shared
    // arrow handler has something to scroll.
    Object.defineProperty(scrollport, "scrollWidth", { configurable: true, value: 1000 });
    Object.defineProperty(scrollport, "clientWidth", { configurable: true, value: 500 });
    scrollport.scrollLeft = 10;
    fireEvent.keyDown(scrollport, { key: "ArrowRight" });
    expect(scrollport.scrollLeft).toBe(90);
    fireEvent.keyDown(scrollport, { key: "ArrowLeft" });
    expect(scrollport.scrollLeft).toBe(10);
  });

  it("keeps row selection usable from inside the mobile scroll wrapper", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    const wrapper = screen.getByTestId("screener-table-scroll-wrapper");
    fireEvent.click(within(wrapper).getByTestId("sel-checkbox-RELIANCE"));
    expect(toggleSymbolSelection).toHaveBeenCalledWith("RELIANCE");
  });

  it("handles empty stocks array gracefully", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} stocks={[]} />
      </UIProvider>
    ));
    expect(screen.queryByTestId("stock-row-RELIANCE")).not.toBeInTheDocument();
  });

  it("handles single stock", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} stocks={[mockStock]} />
      </UIProvider>
    ));
    expect(screen.getByTestId("stock-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("stock-row-TCS")).not.toBeInTheDocument();
  });
});

describe("ScreenerTable dock activation", () => {
  const dockOpen = vi.fn();
  const dockValue = {
    open: dockOpen,
    close: vi.fn(),
    preview: vi.fn(),
    endPreview: vi.fn(),
    pinned: false,
    setOutlet: vi.fn(),
  };

  // The parent (useScreenerState) hands the dock's `open` to the table. Wiring
  // it through the real context proves the text/row paths reach the app dock.
  function DockHarness() {
    const dock = useSymbolDock();
    return <ScreenerTable {...defaultProps} onSymbolClick={dock.open} />;
  }

  const renderWithDock = () =>
    render(() => (
      <UIProvider>
        <SymbolDockContext.Provider value={dockValue}>
          <DockHarness />
        </SymbolDockContext.Provider>
      </UIProvider>
    ));

  beforeEach(() => {
    dockOpen.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it("symbol text calls dock.open", async () => {
    renderWithDock();

    await fireEvent.click(screen.getByTestId("symbol-link-RELIANCE"));

    expect(dockOpen).toHaveBeenCalledTimes(1);
    expect(dockOpen).toHaveBeenCalledWith("RELIANCE");
  });

  it("row click and Enter/Space activation all call dock.open", async () => {
    renderWithDock();
    const row = screen.getByTestId("stock-row-TCS");
    expect(row).toHaveAttribute("tabindex", "0");

    await fireEvent.click(row);
    expect(dockOpen).toHaveBeenCalledWith("TCS");

    dockOpen.mockClear();
    await fireEvent.keyDown(row, { key: "Enter" });
    expect(dockOpen).toHaveBeenCalledTimes(1);
    expect(dockOpen).toHaveBeenCalledWith("TCS");

    dockOpen.mockClear();
    await fireEvent.keyDown(row, { key: " " });
    expect(dockOpen).toHaveBeenCalledTimes(1);
    expect(dockOpen).toHaveBeenCalledWith("TCS");
  });
});

describe("ScreenerTable market-tick updates", () => {
  const tickColumns: ColumnDef[] = [
    { key: "symbol", label: "Symbol", type: "string", sortable: true },
    {
      key: "day_change",
      label: "Change",
      type: "number",
      sortable: true,
      format: (value: number) => ({
        value: `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`,
        className: value >= 0 ? "success" : "error",
      }),
    },
  ];

  it("shows the FINAL value after 120 rapid market ticks (no stale intermediate renders)", async () => {
    const [stocks, setStocks] = createSignal<Stock[]>([{ ...mockStock, day_change: 1.0 }]);
    render(() => (
      <UIProvider>
        <ScreenerTable
          stocks={stocks()}
          columns={tickColumns}
          touchedSymbols={new Set()}
          onSymbolClick={vi.fn()}
          onSymbolHover={vi.fn()}
        />
      </UIProvider>
    ));
    expect(screen.getByTestId("stock-row-RELIANCE")).toHaveTextContent("+1.00%");
    for (let i = 1; i <= 120; i++) {
      setStocks([{ ...mockStock, day_change: 1.0 + i / 100 }]);
    }
    await waitFor(() => {
      expect(screen.getByTestId("stock-row-RELIANCE")).toHaveTextContent("+2.20%");
    });
    expect(screen.getByTestId("stock-row-RELIANCE")).not.toHaveTextContent("+1.00%");
  });
});

describe("ScreenerTable approach badges", () => {
  const badgeProps = {
    columns: mockColumns,
    touchedSymbols: new Set<string>(),
    onSymbolClick: vi.fn(),
    onSymbolHover: vi.fn(),
  };

  afterEach(() => {
    cleanup();
  });

  it("shows FRESH badge for fresh approaches", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable
          {...badgeProps}
          stocks={[{ ...mockStock, approach_type: "fresh" as const }]}
        />
      </UIProvider>
    ));
    const badge = screen.getByTestId("approach-badge-RELIANCE");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent("FRESH");
  });

  it("shows RETEST badge for retests", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable
          {...badgeProps}
          stocks={[{ ...mockStock, symbol: "ZIMLAB", approach_type: "retest" as const }]}
        />
      </UIProvider>
    ));
    const badge = screen.getByTestId("approach-badge-ZIMLAB");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent("RETEST");
  });

  it("shows no badge without approach_type", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...badgeProps} stocks={[mockStock]} />
      </UIProvider>
    ));
    expect(screen.queryByTestId("approach-badge-RELIANCE")).not.toBeInTheDocument();
  });
});

describe("ScreenerTable column kit", () => {
  it("renders numeric cells mono/tabular right and badges centred", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable
          stocks={[mockStock]}
          columns={getColumnsForScreener("buyer_interest_enhanced")}
          touchedSymbols={new Set()}
          onSymbolClick={vi.fn()}
          onSymbolHover={vi.fn()}
        />
      </UIProvider>
    ));
    const row = screen.getByTestId("stock-row-RELIANCE");
    const headers = [...document.querySelectorAll("thead th")].map((th) => th.textContent!.trim());
    const cells = [...row.querySelectorAll("td")];

    for (const name of ["Day Change", "Volume (M)", "Return 5D"]) {
      const index = headers.indexOf(name);
      expect(index, `${name} header exists`).toBeGreaterThan(-1);
      expect(cells[index].style.textAlign, `${name} header`).toBe("right");
      const value = cells[index].firstElementChild as HTMLElement;
      expect(value.className, name).toContain("font-mono");
      expect(value.className, name).toContain("tabular-nums");
      expect(value.className, name).toContain("text-right");
    }

    const touchedIndex = headers.indexOf("Touched");
    expect(cells[touchedIndex].style.textAlign).toBe("center");
    expect(cells[touchedIndex].textContent).toBe("No");

    const sectorIndex = headers.indexOf("Sector");
    expect(cells[sectorIndex].style.textAlign).toBe("left");
    expect(cells[sectorIndex].textContent).toBe("Energy");
  });
});

describe("ScreenerTable persisted sorting", () => {
  const rowSymbols = () =>
    [...document.querySelectorAll('tbody tr[data-testid^="stock-row-"]')].map((el) =>
      el.getAttribute("data-testid")!.replace("stock-row-", ""),
    );

  beforeEach(() => {
    prefsMock.ids.length = 0;
    prefsMock.calls.length = 0;
    prefsMock.write?.([]);
  });

  it("falls back to screener.${testId} when no tableId is given", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} testId="screener-table-approaching" />
      </UIProvider>
    ));
    expect(prefsMock.ids).toEqual(["screener.screener-table-approaching"]);
  });

  it("uses an explicit tableId", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} tableId="screener.52w_high.approaching" />
      </UIProvider>
    ));
    expect(prefsMock.ids).toEqual(["screener.52w_high.approaching"]);
  });

  it("calls setSorting with the new array and reorders rows on a header click", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    expect(rowSymbols()).toEqual(["RELIANCE", "TCS", "INFY"]);
    fireEvent.click(screen.getByText("Symbol"));
    expect(prefsMock.calls[0]).toEqual([{ id: "symbol", desc: false }]);
    expect(rowSymbols()).toEqual(["INFY", "RELIANCE", "TCS"]);
  });

  it("renders a saved sort on mount: first row and aria-sort", () => {
    prefsMock.write?.([{ id: "score", desc: true }]);
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    expect(rowSymbols()[0]).toBe("INFY");
    expect(screen.getByText("Score").closest("th")).toHaveAttribute("aria-sort", "descending");
  });

  it("remounts prefs when tableId changes in place (profile switch)", () => {
    const [tableId, setTableId] = createSignal("screener.52w_high.approaching");
    prefsMock.write?.([{ id: "score", desc: true }]);
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} tableId={tableId()} />
      </UIProvider>
    ));
    expect(rowSymbols()[0]).toBe("INFY");

    prefsMock.write?.([{ id: "symbol", desc: true }]);
    setTableId("screener.trending.approaching");
    expect(prefsMock.ids).toContain("screener.trending.approaching");
    expect(rowSymbols()[0]).toBe("TCS");
  });
});

describe("ScreenerTable controlled sorting with the real useTablePrefs", () => {
  const rowSymbols = () =>
    [...document.querySelectorAll('tbody tr[data-testid^="stock-row-"]')].map((el) =>
      el.getAttribute("data-testid")!.replace("stock-row-", ""),
    );
  const changeHeader = () => screen.getByText("Change").closest("th") as HTMLElement;

  // Distinct numeric values so a re-sort is observable in the DOM.
  const stocks: Stock[] = [
    { ...mockStock, symbol: "AAA", score: 10, day_change: 5 },
    { ...mockStock, symbol: "BBB", score: 30, day_change: -2 },
    { ...mockStock, symbol: "CCC", score: 20, day_change: 9 },
  ];
  const columns: ColumnDef[] = [
    { key: "symbol", label: "Symbol", type: "string", sortable: true },
    { key: "score", label: "Score", type: "badge", sortable: true },
    { key: "day_change", label: "Change", type: "number", sortable: true },
  ];

  function fakeTransport(status: 200 | 404) {
    const get = vi.fn(async (scope: string) => {
      if (status === 404) {
        throw Object.assign(new Error("not found"), { status: 404, code: "not_found" });
      }
      return {
        scope,
        version: 1,
        saved: false,
        updated_at: null,
        config: { sorting: [], order: [], hidden: [] },
      };
    });
    const put = vi.fn(async (scope: string, config: Record<string, unknown>) => ({
      scope,
      version: 1,
      saved: true,
      updated_at: "rev-1",
      config,
    }));
    const del = vi.fn(async (scope: string) => ({ scope, deleted: true }));
    return { transport: { get, put, del } as SavedConfigTransport, get, put, del };
  }

  function renderReal(tableId: string) {
    render(() => (
      <UIProvider>
        <ScreenerTable
          stocks={stocks}
          columns={columns}
          touchedSymbols={new Set()}
          onSymbolClick={vi.fn()}
          onSymbolHover={vi.fn()}
          tableId={tableId}
        />
      </UIProvider>
    ));
  }

  beforeEach(() => {
    prefsMock.useReal = false;
    prefsMock.transport = null;
    prefsMock.realApi = null;
  });

  afterEach(() => {
    cleanup();
    prefsMock.useReal = false;
    prefsMock.transport = null;
    prefsMock.realApi = null;
  });

  it("404 (disabled): a header click reorders rows and flips aria-sort synchronously, with no PUT", async () => {
    const fake = fakeTransport(404);
    prefsMock.transport = fake.transport;
    prefsMock.useReal = true;
    renderReal("integration-real-disabled");
    await waitFor(() => expect(prefsMock.realApi?.hydrated()).toBe(true));
    expect(prefsMock.realApi?.status()).toBe("disabled");

    expect(rowSymbols()).toEqual(["AAA", "BBB", "CCC"]);
    expect(changeHeader()).toHaveAttribute("aria-sort", "none");

    fireEvent.click(screen.getByText("Change"));

    // Same tick: no timer advanced, no await. The controlled `sorting` prop
    // follows prefs() because scheduleSave published the value synchronously.
    expect(rowSymbols()).toEqual(["CCC", "AAA", "BBB"]);
    expect(changeHeader()).toHaveAttribute("aria-sort", "descending");
    expect(fake.put).not.toHaveBeenCalled();
  });

  it("200 (hydrated): a header click also reorders rows and flips aria-sort synchronously", async () => {
    const fake = fakeTransport(200);
    prefsMock.transport = fake.transport;
    prefsMock.useReal = true;
    renderReal("integration-real-ready");
    await waitFor(() => expect(prefsMock.realApi?.hydrated()).toBe(true));
    expect(prefsMock.realApi?.status()).toBe("ready");

    expect(rowSymbols()).toEqual(["AAA", "BBB", "CCC"]);
    expect(changeHeader()).toHaveAttribute("aria-sort", "none");

    fireEvent.click(screen.getByText("Change"));

    expect(rowSymbols()).toEqual(["CCC", "AAA", "BBB"]);
    expect(changeHeader()).toHaveAttribute("aria-sort", "descending");
  });
});

describe("ScreenerTable resize coalescing", () => {
  type Frame = { id: number; cb: FrameRequestCallback };
  let frames: Frame[];
  let nextFrameId: number;
  let resizeCallbacks: ResizeObserverCallback[];

  const flushFrame = () => {
    const pending = frames;
    frames = [];
    for (const frame of pending) frame.cb(0);
  };

  const fireResize = (times: number) => {
    // The table's own observer is created before its children's, so the first
    // callback is the one that sizes the columns.
    for (let i = 0; i < times; i += 1) resizeCallbacks[0]([], {} as ResizeObserver);
  };

  beforeEach(() => {
    frames = [];
    nextFrameId = 1;
    resizeCallbacks = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      frames.push({ id, cb });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCallbacks.push(cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("coalesces a resize burst into one measurement per frame", () => {
    render(() => (
      <UIProvider>
        <ScreenerTable {...defaultProps} />
      </UIProvider>
    ));
    const scrollport = document.querySelector<HTMLElement>(".paper-tanstack-scroll")!;
    // Settle mount-time frames (the table's own scroll measurement) before
    // counting, so only reads caused by resize events are attributed.
    flushFrame();
    let reads = 0;
    Object.defineProperty(scrollport, "clientWidth", {
      configurable: true,
      get() {
        reads += 1;
        return 800;
      },
    });
    expect(resizeCallbacks.length).toBeGreaterThan(0);

    fireResize(5);
    // A resize event storm must not re-allocate the columns per event; the
    // measurement waits for the frame.
    expect(reads).toBe(0);
    flushFrame();
    expect(reads).toBe(1);

    fireResize(5);
    flushFrame();
    expect(reads).toBe(2);
  });
});

describe("ScreenerTable per-symbol copy", () => {
  const dockOpen = vi.fn();
  const dockValue = {
    open: dockOpen,
    close: vi.fn(),
    preview: vi.fn(),
    endPreview: vi.fn(),
    pinned: false,
    setOutlet: vi.fn(),
  };

  function renderTable(stocks: Stock[] = mockStocks) {
    return render(() => (
      <UIProvider>
        <SymbolDockContext.Provider value={dockValue}>
          <ScreenerTable {...defaultProps} stocks={stocks} onSymbolClick={dockOpen} />
        </SymbolDockContext.Provider>
      </UIProvider>
    ));
  }

  beforeEach(() => {
    dockOpen.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps copy-all and the symbol affordances, with a 24px per-symbol copy action", () => {
    renderTable();

    const copy = screen.getByTestId("copy-symbol-btn-RELIANCE");
    expect(copy).toHaveAccessibleName("Copy RELIANCE");
    // No inline 16px squish: the xs ActionIcon step's 24px square is the hit area.
    expect(copy.style.width).toBe("");
    expect(copy.style.height).toBe("");
    expect(copy.className).toContain("w-[24px]");
    expect(screen.getByTestId("copy-all-symbols-btn")).toBeInTheDocument();
    expect(screen.getByTestId("symbol-link-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("symbol-tv-RELIANCE")).toBeInTheDocument();
  });

  it("keeps narrow cell text at the 12px floor on the dense padding rhythm", () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes("899"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
      onchange: null,
    })) as unknown as typeof window.matchMedia;
    try {
      renderTable();
      const css = document.querySelector("style")?.textContent ?? "";
      expect(css).toContain("font-size: 12px");
      expect(css).not.toContain("font-size: 11px");
      expect(css).toContain("padding: 1px 6px");
    } finally {
      window.matchMedia = original;
    }
  });

  it("copies the displayed ticker without opening the dock or the row", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    renderTable([{ ...mockStock, symbol: "NSE:RELIANCE" }]);

    await fireEvent.click(screen.getByTestId("copy-symbol-btn-NSE:RELIANCE"));

    expect(writeText).toHaveBeenCalledWith("RELIANCE");
    expect(dockOpen).not.toHaveBeenCalled();
    expect(screen.getByTestId("stock-row-NSE:RELIANCE")).toBeInTheDocument();
  });
});
