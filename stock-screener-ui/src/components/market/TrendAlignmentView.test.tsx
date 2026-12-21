// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { logoUrl, symbolLogoUrl } from "@/config/logos";
import { displaySymbol } from "@/config/tvSymbols";
import { VIZ_DOWN, VIZ_MUTED, VIZ_SCALE_PNL, VIZ_UP } from "@/ui/palette";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import {
  TREND_LOGO_LIMIT,
  TREND_LOGO_SIZE_LARGE,
  TREND_LOGO_SIZE_MIN,
  TREND_LOGO_SIZE_SMALL,
  TREND_ROW_LIMIT,
  TREND_ROW_MAX,
  TREND_VIEW_STORAGE_KEY,
  TrendAlignmentView,
  buildTrendOption,
  buildTrendScatterPoints,
  filterTrendRows,
  formatTrendChange,
  maState,
  normalizeTrendView,
  sortTrendRows,
  toAlignmentRow,
  trendCapOf,
  trendCountColor,
  trendDist200Pct,
  trendInitialXWindow,
  trendPointSize,
  withoutTrendInitialXWindow,
  type TrendAlignmentRow,
} from "./TrendAlignmentView";

const captured = vi.hoisted(() => ({
  option: null as any,
  clickHandler: null as ((params: any) => void) | null,
  actions: [] as any[],
}));
vi.mock("@/utils/loadEcharts", () => {
  const load = async () => ({
    init: () => ({
      setOption: (option: any) => {
        captured.option = option;
      },
      dispatchAction: (action: any) => {
        captured.actions.push(action);
      },
      on: (event: string, handler: (params: any) => void) => {
        if (event === "click") captured.clickHandler = handler;
      },
      off: () => {},
      resize: () => {},
      dispose: () => {},
    }),
  });
  return { loadEcharts: load, loadEchartsMini: load };
});

function row(symbol: string, overrides: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: symbol,
    sector: "IT",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
    marketCapCr: 1000,
    capTier: "mid",
    rsi: 50,
    adx: 20,
    sma20: null,
    sma50: null,
    sma200: null,
    perfW: null,
    perf1m: null,
    high52w: null,
    low52w: null,
    pos52w: null,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
    psRatio: null,
    fcfYield: null,
    revenue: null,
    netIncome: null,
    debtToEquity: null,
    currentRatio: null,
    grossMargin: null,
    operatingMargin: null,
    revYoy: null,
    epsYoy: null,
    volume: null,
    avgVolume: null,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: null,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    ...overrides,
  };
}

/** 3/3, two 2/3 (change breaks the tie), a 1/3 with a null MA, and 0/3. */
const ROWS: MarketRow[] = [
  row("AAA", { close: 130, sma20: 120, sma50: 110, sma200: 100, change: 2 }),
  row("BBB", { close: 105, sma20: 110, sma50: 100, sma200: 90, change: 3 }),
  row("FFF", { close: 200, sma20: 190, sma50: 195, sma200: 210, change: 0.5 }),
  row("DDD", { close: 100, sma20: null, sma50: 95, sma200: 110, change: -2 }),
  row("CCC", { close: 60, sma20: 70, sma50: 80, sma200: 90, change: -1 }),
  // No MA data at all: excluded from every view, including "All".
  row("EEE", { close: 100, sma20: null, sma50: null, sma200: null, change: 9 }),
];

function renderView(rows: MarketRow[], onSymbolClick?: (symbol: string) => void) {
  const props: VisRenderProps = { rows, onSymbolClick };
  renderWithProviders(() => <TrendAlignmentView {...props} />);
}

const clickView = (label: "Chart" | "Table") =>
  fireEvent.click(
    within(screen.getByTestId("trend-view-toggle")).getByRole("button", { name: label }),
  );

/** The pre-chart default: switch the persisted toggle to the table form. */
function renderTableView(rows: MarketRow[], onSymbolClick?: (symbol: string) => void) {
  renderView(rows, onSymbolClick);
  clickView("Table");
}

const chartPoints = () => captured.option.series[0].data as any[];

beforeEach(() => {
  captured.option = null;
  captured.clickHandler = null;
  captured.actions = [];
  localStorage.removeItem(TREND_VIEW_STORAGE_KEY);
});

const domRows = () => screen.getAllByTestId("trend-row");
const findRow = (symbol: string) =>
  domRows().find((item) => item.getAttribute("data-symbol") === symbol)!;
const dots = (symbol: string) => within(findRow(symbol)).getAllByTestId("trend-dot");

function normColor(value: string): string {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{6})$/.exec(text);
  if (!hex) return text;
  const n = Number.parseInt(hex[1], 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

afterEach(cleanup);

describe("TrendAlignmentView", () => {
  test("renders correct dot states, labels and 1D changes including a null MA", () => {
    renderTableView(ROWS);

    expect(domRows()).toHaveLength(5);
    expect(screen.queryByText("EEE")).not.toBeInTheDocument();

    expect(dots("AAA").map((dot) => dot.dataset.state)).toEqual(["above", "above", "above"]);
    dots("AAA").forEach((dot) =>
      expect(normColor(dot.style.backgroundColor)).toBe(normColor(VIZ_UP)),
    );
    expect(within(findRow("AAA")).getByTestId("trend-count")).toHaveTextContent("3/3");
    expect(within(findRow("AAA")).getByTestId("trend-change")).toHaveTextContent("+2.00%");

    expect(dots("BBB").map((dot) => dot.dataset.state)).toEqual(["below", "above", "above"]);
    expect(normColor(dots("BBB")[0].style.backgroundColor)).toBe(normColor(VIZ_DOWN));
    expect(within(findRow("BBB")).getByTestId("trend-count")).toHaveTextContent("2/3");

    expect(dots("FFF").map((dot) => dot.dataset.state)).toEqual(["above", "above", "below"]);
    expect(within(findRow("FFF")).getByTestId("trend-count")).toHaveTextContent("2/3");

    expect(dots("DDD").map((dot) => dot.dataset.state)).toEqual(["null", "above", "below"]);
    expect(normColor(dots("DDD")[0].style.backgroundColor)).toBe(normColor(VIZ_MUTED));
    expect(within(findRow("DDD")).getByTestId("trend-count")).toHaveTextContent("1/3");

    expect(dots("CCC").map((dot) => dot.dataset.state)).toEqual(["below", "below", "below"]);
    expect(within(findRow("CCC")).getByTestId("trend-count")).toHaveTextContent("0/3");
    expect(within(findRow("CCC")).getByTestId("trend-change")).toHaveTextContent("-1.00%");
  });

  test("sorts by alignment count desc, then 1D change desc", () => {
    renderTableView(ROWS);
    expect(domRows().map((item) => item.getAttribute("data-symbol"))).toEqual([
      "AAA",
      "BBB",
      "FFF",
      "DDD",
      "CCC",
    ]);
  });

  test("filter chips change the visible rows and the showing counter", () => {
    renderTableView(ROWS);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("showing 5 of 5");

    fireEvent.click(screen.getByTestId("trend-filter-3/3"));
    expect(domRows().map((item) => item.getAttribute("data-symbol"))).toEqual(["AAA"]);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("showing 1 of 1");
    expect(screen.getByTestId("trend-showing").getAttribute("title") ?? "").toContain(
      "Showing 1 of 1",
    );
    expect(screen.getByTestId("trend-filter-3/3")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByTestId("trend-filter-2+"));
    expect(domRows().map((item) => item.getAttribute("data-symbol"))).toEqual(["AAA", "BBB", "FFF"]);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("showing 3 of 3");

    fireEvent.click(screen.getByTestId("trend-filter-below200"));
    expect(domRows().map((item) => item.getAttribute("data-symbol"))).toEqual(["FFF", "DDD", "CCC"]);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("showing 3 of 3");

    fireEvent.click(screen.getByTestId("trend-filter-all"));
    expect(domRows()).toHaveLength(5);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("showing 5 of 5");
  });

  test("under a chip filter the footer total is the filtered count, cap still 150", () => {
    const many = [
      ...Array.from({ length: 160 }, (_, index) =>
        row(`T${String(index).padStart(3, "0")}`, {
          close: 100,
          sma20: 90,
          sma50: 80,
          sma200: 70,
          change: index,
        }),
      ),
      ...Array.from({ length: 40 }, (_, index) =>
        row(`Z${String(index).padStart(3, "0")}`, {
          close: 60,
          sma20: 70,
          sma50: 80,
          sma200: 90,
          change: index,
        }),
      ),
    ];
    renderTableView(many);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("showing 150 of 200");

    fireEvent.click(screen.getByTestId("trend-filter-3/3"));
    expect(domRows()).toHaveLength(150);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("showing 150 of 160");
    expect(screen.getByTestId("trend-showing").getAttribute("title") ?? "").toContain(
      "Showing 150 of 160",
    );
  });

  test("breadth rail, filter counts and tier groups summarise the alignment distribution", () => {
    renderTableView(ROWS);

    expect(screen.getByTestId("trend-rail")).toHaveTextContent("3/3");
    expect(screen.getByTestId("trend-rail")).toHaveTextContent("1 · 20%");
    expect(screen.getByTestId("trend-rail")).toHaveTextContent("40%");
    expect(screen.getByTestId("trend-filter-all")).toHaveTextContent("All · 5");
    expect(screen.getByTestId("trend-filter-3/3")).toHaveTextContent("3/3 · 1");
    expect(screen.getByTestId("trend-group-3")).toHaveTextContent("full alignment");
    expect(screen.getByTestId("trend-group-2")).toHaveTextContent("majority above");
    expect(screen.getByTestId("trend-group-0")).toHaveTextContent("none above");
  });

  test("clicking a row calls onSymbolClick with its symbol", () => {
    const onClick = vi.fn();
    renderTableView(ROWS, onClick);
    fireEvent.click(findRow("DDD"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith("DDD");
  });

  test("a prefixed raw symbol displays bare but reaches the click handler unchanged", () => {
    const onClick = vi.fn();
    renderTableView([row("NSE:RELIANCE", { close: 120, sma20: 110, sma50: 100, sma200: 90 })], onClick);
    const button = findRow("NSE:RELIANCE");
    expect(button).toHaveAttribute("data-symbol", "NSE:RELIANCE");
    const symbol = within(button).getByTestId("trend-symbol");
    expect(symbol).toHaveTextContent("RELIANCE");
    expect(symbol).not.toHaveTextContent("NSE:RELIANCE");
    expect(symbol).toHaveAttribute("title", "RELIANCE");

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith("NSE:RELIANCE");
  });

  test("a row with a valid logoid renders the stored-logo URL, not the symbol endpoint", () => {
    renderTableView([
      row("AAPL", { close: 130, sma20: 120, sma50: 110, sma200: 100, logoid: "apple" }),
      row("NSE:RELIANCE", {
        close: 120,
        sma20: 110,
        sma50: 100,
        sma200: 90,
        logoid: "reliance-industries",
      }),
    ]);

    const aaplImg = findRow("AAPL").querySelector('[data-testid="symbol-avatar"] img');
    expect(aaplImg?.getAttribute("src")).toBe(logoUrl("apple"));
    expect(aaplImg?.getAttribute("src")).not.toBe(symbolLogoUrl(displaySymbol("AAPL")));

    const relianceImg = findRow("NSE:RELIANCE").querySelector('[data-testid="symbol-avatar"] img');
    expect(relianceImg?.getAttribute("src")).toBe(logoUrl("reliance-industries"));
    expect(relianceImg?.getAttribute("src")).not.toBe(
      symbolLogoUrl(displaySymbol("NSE:RELIANCE")),
    );
  });

  test("a row without a logoid falls back to the symbol logo endpoint", () => {
    renderTableView([
      row("AAA", { close: 130, sma20: 120, sma50: 110, sma200: 100, logoid: null }),
      // logoid absent entirely (legacy payloads omit the optional field).
      row("NSE:TCS", { close: 120, sma20: 110, sma50: 100, sma200: 90 }),
    ]);

    expect(findRow("AAA").querySelector('[data-testid="symbol-avatar"] img')?.getAttribute("src")).toBe(
      symbolLogoUrl(displaySymbol("AAA")),
    );
    expect(
      findRow("NSE:TCS").querySelector('[data-testid="symbol-avatar"] img')?.getAttribute("src"),
    ).toBe(symbolLogoUrl(displaySymbol("NSE:TCS")));
  });

  test("row buttons expose a keyboard focus ring like the other vis lists", () => {
    renderTableView(ROWS);
    expect(findRow("AAA")).toHaveClass("focus-visible:outline-none", "focus-visible:ring-1");
  });

  test("shows the empty state when no row carries moving-average data", () => {
    renderView([row("NO_MA"), row("ALSO_NO_MA", { close: null })]);
    expect(screen.getByTestId("trend-empty")).toHaveTextContent("No moving-average data.");
    expect(screen.getByTestId("trend-empty")).toHaveClass("flex-none", "py-6");
    expect(screen.getByTestId("trend-empty")).not.toHaveClass("flex-1", "min-h-0");
    expect(screen.queryAllByTestId("trend-row")).toHaveLength(0);
  });

  test("an empty input also shows the empty state", () => {
    renderView([]);
    expect(screen.getByTestId("trend-empty")).toHaveTextContent("No moving-average data.");
  });

  test("a filter with no matches also uses the collapsed empty state", () => {
    renderView([row("TWO_OF_THREE", { close: 100, sma20: 90, sma50: 110, sma200: 95 })]);
    fireEvent.click(screen.getByTestId("trend-filter-3/3"));
    const empty = screen.getByTestId("trend-empty-filter");
    expect(empty).toHaveTextContent("No stocks match this filter.");
    expect(empty).toHaveClass("flex-none", "py-6");
    expect(empty).not.toHaveClass("flex-1", "min-h-0");
  });

  test("limits the scrollable list to 150 rows and reports the total", () => {
    const many = Array.from({ length: 160 }, (_, index) =>
      row(`S${String(index).padStart(3, "0")}`, {
        close: 100,
        sma20: 90,
        sma50: 80,
        sma200: 70,
        change: index,
      }),
    );
    renderTableView(many);
    expect(TREND_ROW_LIMIT).toBe(150);
    expect(domRows()).toHaveLength(150);
    const count = screen.getByTestId("trend-showing");
    expect(count).toHaveTextContent("showing 150 of 160");
    expect(count.textContent?.toLowerCase()).not.toContain("load more");
    expect(count.getAttribute("title") ?? "").toContain("visible cap 150");
    expect(screen.getByTestId("trend-load-more")).toBeInTheDocument();
    expect(screen.getByTestId("trend-scroll")).toHaveClass("overflow-y-auto");
  });

  test("toolbar never clips the filters and the count sits in its own band", () => {
    renderTableView(ROWS);
    const toolbar = screen.getByTestId("trend-toolbar");
    expect(toolbar).not.toHaveClass("overflow-hidden");
    expect(toolbar).toHaveClass("flex-wrap");
    expect(screen.getByTestId("trend-filters")).toHaveClass("overflow-x-auto");

    const count = screen.getByTestId("trend-showing");
    expect(count).toBeInTheDocument();
    expect(count.closest("[data-testid='trend-footer']")).not.toBeNull();
  });

  test("the scroll container is full width and never sets its own intrinsic width", () => {
    renderTableView(ROWS);
    const scroller = screen.getByTestId("trend-scroll");
    expect(scroller).toHaveClass("w-full");
    expect(scroller).toHaveClass("min-w-0");
    expect(scroller).toHaveClass("flex-1");
    expect(scroller).toHaveClass("overflow-y-auto");
    // An intrinsic width or a min-content track is what collapsed the 390px
    // panel to an ~80px strip in the original defect.
    expect(scroller.className).not.toMatch(/(^|\s)w-\[/);
    expect(scroller).not.toHaveClass("min-w-max");
    expect(scroller).toHaveClass("overflow-x-auto");

    const view = screen.getByTestId("trend-alignment-view");
    expect(view).toHaveClass("w-full");
    expect(view).toHaveClass("min-w-0");
    expect(screen.getByTestId("trend-head")).toHaveClass("w-full");
    expect(domRows().every((item) => item.classList.contains("w-full") && item.classList.contains("min-w-0"))).toBe(true);
  });

  test("the symbol cell is bounded instead of a nowrap cell with unbounded width", () => {
    renderTableView(ROWS);
    const symbol = within(findRow("AAA")).getByTestId("trend-symbol");
    expect(symbol).toHaveClass("min-w-0");
    expect(symbol).toHaveClass("flex-1");
    expect(symbol).toHaveClass("truncate");
    expect(symbol.className).not.toMatch(/(^|\s)w-\[/);
    expect(symbol).not.toHaveClass("min-w-max");

    // Fixed columns must not be squeezed by a greedy symbol cell.
    for (const testid of ["trend-count", "trend-change"]) {
      const cell = within(findRow("AAA")).getByTestId(testid);
      expect(cell).toHaveClass("shrink-0");
    }
  });

  test("Load more renders its complete label and no ancestor clips it without a scroll cue", () => {
    const many = Array.from({ length: 160 }, (_, index) =>
      row(`S${String(index).padStart(3, "0")}`, {
        close: 100,
        sma20: 90,
        sma50: 80,
        sma200: 70,
        change: index,
      }),
    );
    renderTableView(many);
    const loadMore = screen.getByTestId("trend-load-more");
    expect(loadMore).toHaveTextContent("Load more");
    expect(loadMore.textContent).toBe("Load more");
    expect(loadMore).toHaveClass("shrink-0");
    expect(loadMore).toHaveClass("whitespace-nowrap");

    const view = screen.getByTestId("trend-alignment-view");
    let node: HTMLElement | null = loadMore;
    while (node && node !== view.parentElement) {
      const clipped = node.classList.contains("overflow-hidden");
      const scrollable = node.classList.contains("overflow-x-auto");
      expect(clipped && !scrollable, `${node.tagName}.${node.className} clips Load more`).toBe(false);
      node = node.parentElement;
    }
  });

  test("Load more raises the cap by 150 and disappears at the 600 ceiling", () => {
    const many = Array.from({ length: 700 }, (_, index) =>
      row(`S${String(index).padStart(3, "0")}`, {
        close: 100,
        sma20: 90,
        sma50: 80,
        sma200: 70,
        change: index,
      }),
    );
    renderTableView(many);

    expect(TREND_ROW_MAX).toBe(600);
    expect(domRows()).toHaveLength(150);
    const count = screen.getByTestId("trend-showing");
    expect(count).toHaveTextContent("showing 150 of 700");
    expect(count.textContent?.toLowerCase()).not.toContain("load more");
    expect(count.getAttribute("title") ?? "").toContain("visible cap 150");
    const loadMore = screen.getByTestId("trend-load-more");
    expect(loadMore).toBeInTheDocument();

    for (const total of [300, 450, 600]) {
      fireEvent.click(loadMore);
      expect(domRows()).toHaveLength(total);
      expect(count).toHaveTextContent(`showing ${total} of 700`);
      expect(count.textContent?.toLowerCase()).not.toContain("load more");
      expect(count.getAttribute("title") ?? "").toContain(`visible cap ${total}`);
    }
    expect(screen.queryByTestId("trend-load-more")).not.toBeInTheDocument();
    expect(count.textContent?.toLowerCase()).not.toContain("load more");
  });

  test("changing a filter resets the incremental reveal cap", () => {
    const many = Array.from({ length: 400 }, (_, index) =>
      row(`S${String(index).padStart(3, "0")}`, {
        close: 100,
        sma20: 90,
        sma50: 80,
        sma200: 70,
        change: index,
      }),
    );
    renderTableView(many);
    fireEvent.click(screen.getByTestId("trend-load-more"));
    expect(domRows()).toHaveLength(300);

    fireEvent.click(screen.getByTestId("trend-filter-all"));
    expect(domRows()).toHaveLength(150);
  });

  test("rows with a missing symbol or a null entry are dropped instead of crashing the tie-break sort", () => {
    const onClick = vi.fn();
    renderTableView(
      [
        row(null as unknown as string, { close: 120, sma20: 110, sma50: 100, sma200: 90, change: 2 }),
        null as unknown as MarketRow,
        row("AAA", { close: 120, sma20: 110, sma50: 100, sma200: 90, change: 2 }),
      ],
      onClick,
    );
    expect(domRows().map((item) => item.getAttribute("data-symbol"))).toEqual(["AAA"]);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("showing 1 of 1");
    fireEvent.click(findRow("AAA"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith("AAA");
  });

  test("a NaN day change renders a dash while the MA dots still show, and a null close has no alignment", () => {
    renderTableView([
      row("NAN", { close: 120, sma20: 110, sma50: 100, sma200: 90, change: Number.NaN }),
      row("NOCLOSE", { close: null, sma20: 110, sma50: 100, sma200: 90, change: 5 }),
    ]);
    expect(domRows().map((item) => item.getAttribute("data-symbol"))).toEqual(["NAN"]);
    expect(within(findRow("NAN")).getByTestId("trend-change")).toHaveTextContent("—");
    expect(dots("NAN").map((dot) => dot.dataset.state)).toEqual(["above", "above", "above"]);
    expect(document.body.textContent).not.toContain("NaN");
  });

  test("row buttons contain no <p> elements", () => {
    renderTableView(ROWS);
    const view = screen.getByTestId("trend-alignment-view");
    expect(domRows().length).toBeGreaterThan(0);
    expect(view.querySelectorAll("button p")).toHaveLength(0);
  });

  test("legend wraps and hides the sort hint below sm", () => {
    renderTableView(ROWS);
    const legend = screen.getByTestId("trend-legend");
    expect(legend).toHaveClass("flex-wrap");
    expect(legend).toHaveClass("gap-2");

    const hint = within(legend).getByText("sorted by alignment, then 1D");
    expect(hint).toHaveClass("hidden");
    expect(hint).toHaveClass("sm:block");
    expect(hint).toHaveAttribute("title", "sorted by alignment, then 1D");
  });
});

describe("TrendAlignmentView — chart form (default)", () => {
  test("defaults to the chart scatter with dist-vs-SMA200 x and 1D-change y", async () => {
    renderView(ROWS);

    expect(screen.getByTestId("trend-chart-canvas")).toBeInTheDocument();
    expect(screen.queryAllByTestId("trend-row")).toHaveLength(0);
    const toggle = screen.getByTestId("trend-view-toggle");
    expect(toggle).toHaveAttribute("aria-label", "Trend alignment view");
    expect(within(toggle).getByRole("button", { name: "Chart" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(toggle).getByRole("button", { name: "Table" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const points = chartPoints();
    expect(points.map((p) => p.sym)).toEqual(["AAA", "BBB", "FFF", "DDD", "CCC"]);
    expect(points.map((p) => p.value[0])).toEqual([
      30, // AAA: (130-100)/100
      expect.closeTo(16.6667, 3),
      expect.closeTo(-4.7619, 3),
      expect.closeTo(-9.0909, 3),
      expect.closeTo(-33.3333, 3),
    ]);
    expect(points.map((p) => p.value[1])).toEqual([2, 3, 0.5, -2, -1]);
    expect(captured.option.xAxis).toMatchObject({ name: "Close vs SMA200 %", min: -35, max: 30 });
    expect(captured.option.yAxis).toMatchObject({ name: "1D change %", min: -2, max: 3 });
    // Five points is below the percentile-window floor: both X zooms seed at the full extent.
    const xZooms = (captured.option.dataZoom as any[]).filter(
      (zoom) => zoom.type === "slider" || zoom.xAxisIndex === 0,
    );
    expect(xZooms).toHaveLength(2);
    for (const zoom of xZooms) {
      expect(zoom).toMatchObject({ startValue: -35, endValue: 30 });
    }
    expect(captured.option.series[0].clip).toBe(false);
    expect(captured.option.series[1].clip).toBe(false);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("plotted 5 of 5 filtered");
    expect(screen.queryByTestId("trend-chart-excluded")).not.toBeInTheDocument();
  });

  test("chart renders no symbol label chips and series labels stay off", async () => {
    renderView(ROWS);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    expect(screen.getByTestId("trend-chart-canvas")).toBeInTheDocument();
    expect(screen.queryAllByTestId("trend-chart-label")).toHaveLength(0);
    expect(screen.queryByTestId("trend-chart-labels")).not.toBeInTheDocument();
    expect(captured.option.series[0].label).toEqual({ show: false });
    expect(captured.option.series[1].label).toEqual({ show: false });
    // Tooltip still identifies the point on hover (symbol is not a plotted label).
    const tip = captured.option.tooltip.formatter({ data: chartPoints()[0] });
    expect(tip).toContain("AAA");
  });

  test("point colour encodes the alignment count and size encodes √cap", async () => {
    renderView(ROWS);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const bySym = new Map(chartPoints().map((p) => [p.sym, p]));
    expect(bySym.get("AAA").itemStyle.color).toBe(VIZ_UP);
    expect(bySym.get("BBB").itemStyle.color).toBe(VIZ_SCALE_PNL[6]);
    expect(bySym.get("DDD").itemStyle.color).toBe(VIZ_SCALE_PNL[2]);
    expect(bySym.get("CCC").itemStyle.color).toBe(VIZ_DOWN);
    // ROWS share marketCapCr 1000 in the fixture helper, so sizes are uniform.
    expect(new Set(chartPoints().map((p) => p.symbolSize)).size).toBe(1);
  });

  test("clicking a plotted point and Reset view dispatch through the chart instance", async () => {
    const onClick = vi.fn();
    renderView(ROWS, onClick);
    await vi.waitFor(() => expect(captured.clickHandler).toBeTruthy());
    captured.clickHandler!({ data: chartPoints()[0] });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith("AAA");

    fireEvent.click(screen.getByTestId("trend-chart-zoom-reset"));
    expect(captured.actions).toContainEqual({ type: "restore" });
  });

  test("filter chips apply to the chart identically and the tooltip reads count + MA states", async () => {
    renderView(ROWS);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());

    const bbb = chartPoints().find((p) => p.sym === "BBB");
    const tip = captured.option.tooltip.formatter({ data: bbb });
    expect(tip).toContain("BBB");
    expect(tip).toContain("2/3 above");
    expect(tip).toContain("20D below");
    expect(tip).toContain("50D above");
    expect(tip).toContain("200D above");
    expect(tip).toContain("vs SMA200 +16.67%");
    expect(tip).toContain("1D +3.00%");

    fireEvent.click(screen.getByTestId("trend-filter-3/3"));
    await vi.waitFor(() => expect(chartPoints()).toHaveLength(1));
    expect(chartPoints().map((p) => p.sym)).toEqual(["AAA"]);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("plotted 1 of 1 filtered");
  });

  test("rows missing close/SMA200/change are excluded from the chart and counted in the footer", async () => {
    renderView([
      row("OK", { close: 110, sma20: 105, sma50: 100, sma200: 100, change: 1 }),
      row("NAN", { close: 110, sma20: 105, sma50: 100, sma200: 100, change: Number.NaN }),
      row("NO200", { close: 110, sma20: 105, sma50: 100, sma200: null, change: 1 }),
    ]);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    expect(chartPoints().map((p) => p.sym)).toEqual(["OK"]);
    expect(screen.getByTestId("trend-showing")).toHaveTextContent("plotted 1 of 3 filtered");
    expect(screen.getByTestId("trend-chart-excluded")).toHaveTextContent(
      "excluded 2 · missing close/SMA200/1D change",
    );
  });

  test("chart shows its own empty state when every filtered row lacks a chart leg", async () => {
    renderView([
      row("ONLY20", { close: 110, sma20: 105, sma50: null, sma200: null, change: 1 }),
    ]);
    expect(screen.getByTestId("trend-chart-empty")).toHaveTextContent(
      "No stocks with close, SMA200 and 1D change for this filter.",
    );
    expect(screen.getByTestId("trend-chart-empty")).toHaveClass("flex-1");
    expect(screen.queryByTestId("trend-chart-canvas")).not.toBeInTheDocument();
    expect(screen.getByTestId("trend-chart-excluded")).toHaveTextContent("excluded 1");
  });

  test("toggling to Table renders the rows and persists; toggling back returns to the chart", async () => {
    renderView(ROWS);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());

    clickView("Table");
    expect(domRows()).toHaveLength(5);
    expect(localStorage.getItem(TREND_VIEW_STORAGE_KEY)).toBe("table");
    expect(screen.queryByTestId("trend-chart-canvas")).not.toBeInTheDocument();

    clickView("Chart");
    expect(screen.getByTestId("trend-chart-canvas")).toBeInTheDocument();
    expect(screen.queryAllByTestId("trend-row")).toHaveLength(0);
    expect(localStorage.getItem(TREND_VIEW_STORAGE_KEY)).toBe("chart");
  });

  test("a persisted Table preference is the initial form on the next mount", () => {
    localStorage.setItem(TREND_VIEW_STORAGE_KEY, "table");
    renderView(ROWS);
    expect(domRows()).toHaveLength(5);
    expect(
      within(screen.getByTestId("trend-view-toggle")).getByRole("button", { name: "Table" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  test("an unrecognised persisted preference falls back to the chart", () => {
    localStorage.setItem(TREND_VIEW_STORAGE_KEY, "bogus");
    renderView(ROWS);
    expect(screen.getByTestId("trend-chart-canvas")).toBeInTheDocument();
    expect(screen.queryAllByTestId("trend-row")).toHaveLength(0);
  });
});

describe("trend chart builders", () => {
  test("trendDist200Pct computes the signed distance and rejects unusable legs", () => {
    expect(trendDist200Pct(110, 100)).toBe(10);
    expect(trendDist200Pct(100, 100)).toBe(0);
    expect(trendDist200Pct(90, 100)).toBe(-10);
    expect(trendDist200Pct(null, 100)).toBeNull();
    expect(trendDist200Pct(100, null)).toBeNull();
    expect(trendDist200Pct(100, 0)).toBeNull();
    expect(trendDist200Pct(100, -50)).toBeNull();
    expect(trendDist200Pct(Number.NaN, 100)).toBeNull();
  });

  test("trendCapOf prefers marketCapCr and converts USD billions only as a fallback", () => {
    expect(trendCapOf(row("X", { marketCapCr: 5000, marketCapUsdB: 2 }))).toBe(5000);
    expect(trendCapOf(row("X", { marketCapCr: null, marketCapUsdB: 2 }))).toBe(16_600);
    expect(trendCapOf(row("X", { marketCapCr: null, marketCapUsdB: null }))).toBeNull();
    expect(trendCapOf(row("X", { marketCapCr: 0 }))).toBeNull();
  });

  test("count colour and √cap size follow the tier/palette contract", () => {
    expect(trendCountColor(3)).toBe(VIZ_UP);
    expect(trendCountColor(2)).toBe(VIZ_SCALE_PNL[6]);
    expect(trendCountColor(1)).toBe(VIZ_SCALE_PNL[2]);
    expect(trendCountColor(0)).toBe(VIZ_DOWN);
    expect(trendPointSize(1000, 1000)).toBe(26);
    expect(trendPointSize(250, 1000)).toBe(16.5);
    expect(trendPointSize(null, 1000)).toBe(10);
    expect(trendPointSize(0, 1000)).toBe(10);
  });

  test("one mega-cap cannot pin every bubble: the radius peak is capped", () => {
    const seed = (symbol: string, cap: number) =>
      toAlignmentRow(row(symbol, { close: 110, sma200: 100, change: 1, marketCapCr: cap }));
    const rows = Array.from({ length: 10 }, (_, index) => seed(`C${index}`, index + 1));
    const normal = buildTrendScatterPoints(rows);
    // No domination: the peak is the plain maximum cap.
    expect(normal.sizeCapped).toBe(false);
    expect(normal.sizePeak).toBe(10);

    const dominated = buildTrendScatterPoints([...rows, seed("BIG", 1_000_000)]);
    expect(dominated.sizeCapped).toBe(true);
    expect(dominated.sizePeak).toBe(10);
    // The true cap stays on the point; only the drawn radius is clamped.
    expect(dominated.points.find((point) => point.sym === "BIG")!.cap).toBe(1_000_000);
    expect(dominated.points.find((point) => point.sym === "C0")!.symbolSize).toBe(
      trendPointSize(1, 10),
    );
    expect(trendPointSize(1, 10)).toBeGreaterThan(trendPointSize(1, 1_000_000));
  });

  test("buildTrendScatterPoints excludes null legs and carries no symbol label fields", () => {
    const rows = [
      ...Array.from({ length: 15 }, (_, i) =>
        toAlignmentRow(
          row(`C${i}`, {
            close: 110,
            sma20: 105,
            sma50: 100,
            sma200: 100,
            change: 1,
            marketCapCr: 1000 * (i + 1),
          }),
        ),
      ),
      toAlignmentRow(row("NO200", { close: 110, sma20: 105, sma50: 100, sma200: null, change: 1 })),
      toAlignmentRow(
        row("ZERO200", { close: 110, sma20: 105, sma50: 100, sma200: 0, change: 1 }),
      ),
    ];
    const built = buildTrendScatterPoints(rows);
    expect(built.points).toHaveLength(15);
    expect(built.excludedCount).toBe(2);
    expect(built.points.find((p) => p.sym === "C14")?.symbolSize).toBe(26);
    // No DOM-chip / series-label payload: points are logo-or-circle only.
    for (const point of built.points) {
      expect(point).not.toHaveProperty("labelled");
      expect(point).not.toHaveProperty("labelText");
      expect(point).not.toHaveProperty("labelDy");
      expect(point).not.toHaveProperty("labelDx");
      expect(point).not.toHaveProperty("labelColor");
      expect(point).not.toHaveProperty("displayX");
      expect(point).not.toHaveProperty("displayY");
    }
    const option = buildTrendOption(built.points);
    for (const series of option.series as any[]) {
      expect(series.label?.show).toBe(false);
      expect(series.label?.formatter).toBeUndefined();
    }
  });

  test("logo overlay caps at TREND_LOGO_LIMIT with RSI×ADX rank tiers", () => {
    const rows = Array.from({ length: TREND_LOGO_LIMIT + 5 }, (_, i) =>
      toAlignmentRow(
        row(`L${String(i).padStart(3, "0")}`, {
          close: 110,
          sma20: 105,
          sma50: 100,
          sma200: 100,
          change: 1,
          marketCapCr: 1000 * (i + 1),
          logoid: `logo-${i}`,
        }),
      ),
    );
    const { points } = buildTrendScatterPoints(rows);
    const option = buildTrendOption(points);
    const logos = option.series[1].data as any[];
    expect(logos).toHaveLength(TREND_LOGO_LIMIT);
    expect(logos[0].symbolSize).toBe(TREND_LOGO_SIZE_LARGE);
    expect(logos[40].symbolSize).toBe(TREND_LOGO_SIZE_SMALL);
    expect(logos[150].symbolSize).toBe(TREND_LOGO_SIZE_MIN);
    expect(logos[0].symbol).toMatch(/^image:\/\//);
    const narrow = buildTrendOption(points, true);
    expect((narrow.series[1].data as any[])[0].symbolSize).toBe(14);
  });

  test("trendInitialXWindow clamps to the p2–p98 bulk, always spans 0, and falls back to the full range for small n", () => {
    const bulk = Array.from({ length: 96 }, (_, i) => -12 + (i * 24) / 95);
    const window = trendInitialXWindow([-70, -60, ...bulk, 60, 80], [-70, 80]);
    expect(window).toEqual([-15, 15]);
    expect(window[0]).toBeLessThanOrEqual(0);
    expect(window[1]).toBeGreaterThanOrEqual(0);
    // Outliers sit outside the initial window (the axis/full extent still reaches them).
    expect(window[0]).toBeGreaterThan(-60);
    expect(window[1]).toBeLessThan(60);

    // One-sided distributions still touch 0.
    const positive = trendInitialXWindow(
      Array.from({ length: 100 }, (_, i) => 5 + i * 0.25),
      [0, 30],
    );
    expect(positive[0]).toBeLessThanOrEqual(0);
    const negative = trendInitialXWindow(
      Array.from({ length: 100 }, (_, i) => -5 - i * 0.25),
      [-30, 0],
    );
    expect(negative[1]).toBeGreaterThanOrEqual(0);

    // Minimum-width guard: a tight cluster still opens at ±5%.
    const tight = trendInitialXWindow(
      Array.from({ length: 50 }, (_, i) => -2 + (i * 4) / 49),
      [-5, 5],
    );
    expect(tight).toEqual([-5, 5]);

    // Small-n and empty inputs fall back to the full snapped extent.
    expect(trendInitialXWindow([-30, 0, 40], [-30, 40])).toEqual([-30, 40]);
    expect(trendInitialXWindow(Array.from({ length: 19 }, (_, i) => i - 9), [-10, 10])).toEqual([
      -10, 10,
    ]);
    expect(trendInitialXWindow([], [-5, 5])).toEqual([-5, 5]);
    expect(trendInitialXWindow([Number.NaN, Number.POSITIVE_INFINITY], [-5, 5])).toEqual([-5, 5]);
  });

  test("buildTrendOption seeds both X dataZooms with the percentile window while the axis and data keep the outliers", () => {
    const rows = [
      ...Array.from({ length: 96 }, (_, i) => {
        const dist = -12 + (i * 24) / 95;
        return toAlignmentRow(
          row(`B${String(i).padStart(2, "0")}`, {
            close: 100 + dist,
            sma20: 90,
            sma50: 90,
            sma200: 100,
            change: 1,
          }),
        );
      }),
      ...[-70, -60, 60, 80].map((dist, i) =>
        toAlignmentRow(
          row(`OUT${i}`, { close: 100 + dist, sma20: 90, sma50: 90, sma200: 100, change: 1 }),
        ),
      ),
    ];
    const { points } = buildTrendScatterPoints(rows);
    expect(points).toHaveLength(100);
    expect(points.map((p) => p.dist200)).toEqual(expect.arrayContaining([-70, 80]));

    const option = buildTrendOption(points);
    // Full axis extent is untouched, so the slider can still reveal the outliers.
    expect(option.xAxis).toMatchObject({ min: -70, max: 80 });
    const zooms = option.dataZoom as any[];
    const xZooms = zooms.filter((zoom) => zoom.type === "slider" || zoom.xAxisIndex === 0);
    expect(xZooms).toHaveLength(2);
    for (const zoom of xZooms) {
      expect(zoom).toMatchObject({ startValue: -15, endValue: 15 });
    }
    // Y zoom is unchanged: no seeded window.
    const yZoom = zooms.find((zoom) => zoom.yAxisIndex === 0);
    expect(yZoom?.startValue).toBeUndefined();
    expect(yZoom?.endValue).toBeUndefined();
  });

  test("withoutTrendInitialXWindow strips only the X seed so poll merges preserve the live window", () => {
    const { points } = buildTrendScatterPoints(ROWS.map(toAlignmentRow));
    const option = buildTrendOption(points);
    const stripped = withoutTrendInitialXWindow(option) as any;
    const zooms = stripped.dataZoom as any[];
    const xZooms = zooms.filter((zoom) => zoom.type === "slider" || zoom.xAxisIndex === 0);
    expect(xZooms).toHaveLength(2);
    for (const zoom of xZooms) {
      expect(zoom.startValue).toBeUndefined();
      expect(zoom.endValue).toBeUndefined();
      expect(zoom.xAxisIndex).toBe(0);
    }
    // The Y zoom object and the rest of the option pass through untouched,
    // and the original (initial) option keeps its seed for Reset view.
    expect(zooms[1]).toBe((option.dataZoom as any[])[1]);
    expect(stripped.xAxis).toBe(option.xAxis);
    expect((option.dataZoom as any[])[0].startValue).toBe(-35);
  });

  test("normalizeTrendView only honours the literal table choice", () => {
    expect(normalizeTrendView("table")).toBe("table");
    expect(normalizeTrendView("chart")).toBe("chart");
    expect(normalizeTrendView("bogus")).toBe("chart");
    expect(normalizeTrendView(null)).toBe("chart");
    expect(normalizeTrendView(undefined)).toBe("chart");
  });
});

describe("trend alignment helpers", () => {
  const aligned = (
    symbol: string,
    count: number,
    change: number | null,
    logoid: string | null = null,
  ): TrendAlignmentRow => ({
    symbol,
    name: symbol,
    logoid,
    change,
    count,
    label: `${count}/3`,
    states: ["above", "below", "below"],
    hasData: true,
    close: 100,
    sma200: 100,
    dist200: 0,
    cap: null,
  });

  test("maState treats null/non-finite operands as no data and equality as below", () => {
    expect(maState(100, 90)).toBe("above");
    expect(maState(90, 100)).toBe("below");
    expect(maState(100, 100)).toBe("below");
    expect(maState(100, null)).toBe("null");
    expect(maState(null, 100)).toBe("null");
    expect(maState(Number.NaN, 100)).toBe("null");
  });

  test("toAlignmentRow counts above MAs, keeps nulls muted and flags empty rows", () => {
    const withNull = toAlignmentRow(
      row("X", { close: 100, sma20: null, sma50: 90, sma200: 110, change: Number.NaN }),
    );
    expect(withNull.states).toEqual(["null", "above", "below"]);
    expect(withNull.count).toBe(1);
    expect(withNull.label).toBe("1/3");
    expect(withNull.hasData).toBe(true);
    expect(withNull.change).toBeNull();
    expect(toAlignmentRow(row("Y", {})).hasData).toBe(false);
  });

  test("toAlignmentRow preserves logoid and maps absent/non-string logoids to null", () => {
    expect(toAlignmentRow(row("X", { logoid: "apple" })).logoid).toBe("apple");
    expect(toAlignmentRow(row("X", { logoid: null })).logoid).toBeNull();
    expect(toAlignmentRow(row("X", {})).logoid).toBeNull();
    expect(toAlignmentRow(row("X", { logoid: 123 as unknown as string })).logoid).toBeNull();
    expect(toAlignmentRow(null as unknown as MarketRow).logoid).toBeNull();
  });

  test("pure sort/filter helpers agree with the rendered result", () => {
    const rows = [aligned("LOW", 0, 5), aligned("MID", 2, 1), aligned("TOP", 2, 3)];
    expect(sortTrendRows(rows).map((item) => item.symbol)).toEqual(["TOP", "MID", "LOW"]);
    expect(filterTrendRows(rows, "3/3")).toEqual([]);
    expect(filterTrendRows(rows, "2+").map((item) => item.symbol)).toEqual(["MID", "TOP"]);
    expect(filterTrendRows(rows, "below200")).toHaveLength(3);
  });

  test("sort and row builders survive a missing symbol or row instead of reading localeCompare on null", () => {
    const rows = [
      aligned(null as unknown as string, 2, 1),
      aligned("AAA", 2, 1),
    ];
    expect(() => sortTrendRows(rows)).not.toThrow();
    expect(sortTrendRows(rows).map((item) => item.symbol)).toEqual([null, "AAA"]);
    expect(toAlignmentRow(null as unknown as MarketRow).hasData).toBe(false);
    expect(toAlignmentRow(null as unknown as MarketRow).symbol).toBe("");
  });

  test("change formatting has no -0.00% and dashes for missing quotes", () => {
    expect(formatTrendChange(null)).toBe("—");
    expect(formatTrendChange(-0.0001)).toBe("0.00%");
    expect(formatTrendChange(-1.25)).toBe("-1.25%");
    expect(formatTrendChange(1.25)).toBe("+1.25%");
  });
});
