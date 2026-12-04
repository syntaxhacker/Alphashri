// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { VIZ_SCALE_PNL } from "@/ui/palette";
import type { MarketRow } from "@/types/marketScreener";
import type { Week52BulkResponse } from "@/api/levels";
import { Range52View, dotOffsetPct, formatPct, pnlScaleColor } from "./Range52View";

const bulkMock = vi.hoisted(() => ({
  response: null as Week52BulkResponse | null,
  error: null as Error | null,
}));

vi.mock("@/api/levels", () => ({
  fetchWeek52Bulk: vi.fn(async () => {
    if (bulkMock.error) throw bulkMock.error;
    return bulkMock.response ?? { as_of: null, source_hash: null, rows: {} };
  }),
}));

const captured = vi.hoisted(() => ({
  option: null as any,
  clickHandler: null as ((params: any) => void) | null,
}));

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: (option: any) => {
        captured.option = option;
      },
      on: (event: string, handler: (params: any) => void) => {
        if (event === "click") captured.clickHandler = handler;
      },
      resize: () => {},
      dispose: () => {},
    }),
  }),
}));

function row(symbol: string, overrides: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: `${symbol} Full Name`,
    sector: "Technology",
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
    high52w: 120,
    low52w: 80,
    pos52w: 50,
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
    volume: 1000,
    avgVolume: 1000,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: -16.666666666666664,
    from52wLowPct: 25,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    ...overrides,
  };
}

const ROWS: MarketRow[] = [
  row("AAA", {
    low52w: 100,
    high52w: 200,
    close: 150,
    pos52w: 50,
    to52wHighPct: -25,
    change: 2,
  }),
  row("BBB", {
    low52w: 50,
    high52w: 100,
    close: 98,
    pos52w: 96,
    to52wHighPct: -2,
    change: -1,
  }),
  row("CCC", {
    low52w: 80,
    high52w: 120,
    close: 124,
    pos52w: 100,
    to52wHighPct: ((124 - 120) / 120) * 100,
    change: 4,
  }),
  row("NUL", {
    low52w: null,
    high52w: null,
    close: null,
    pos52w: null,
    to52wHighPct: null,
    change: null,
  }),
];

const TOUCH_BULK: Week52BulkResponse = {
  as_of: "2026-12-02",
  source_hash: "hash-1",
  rows: {
    AAA: {
      high: 200,
      low: 100,
      close: 150,
      days_ago: 5,
      low_days_ago: 171,
      high_touches: 3,
      low_touches: 1,
      high_last_touch: "2026-11-25",
      low_last_touch: "2026-03-23",
    },
    BBB: {
      high: 100,
      low: 50,
      close: 98,
      days_ago: 20,
      low_days_ago: 12,
      high_touches: 2,
      low_touches: 4,
      high_last_touch: "2026-10-15",
      low_last_touch: "2026-11-18",
    },
    CCC: {
      high: 120,
      low: 80,
      close: 124,
      days_ago: 400,
      low_days_ago: 50,
      high_touches: 1,
      low_touches: 2,
      high_last_touch: "2025-10-29",
      low_last_touch: "2026-10-13",
    },
  },
};

const rowKeys = () =>
  Array.from(screen.getByTestId("range52-list").querySelectorAll("[data-row-key]"))
    .map((node) => node.getAttribute("data-row-key") ?? "")
    .map((key) => key.slice(key.indexOf("-") + 1));

function clickSegment(testId: string, value: string) {
  const selector = screen.getByTestId(testId);
  const button = selector.querySelector(`button[data-value="${value}"]`);
  if (!button) throw new Error(`No ${testId} option for ${value}`);
  fireEvent.click(button);
}

function setScrollMetrics(el: HTMLElement, scrollWidth: number, clientWidth: number, scrollLeft = 0) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
  Object.defineProperty(el, "scrollLeft", { configurable: true, writable: true, value: scrollLeft });
  window.dispatchEvent(new Event("resize"));
}

async function renderView(rows: MarketRow[], onSymbolClick = vi.fn()) {
  renderWithProviders(() => <Range52View rows={rows} onSymbolClick={onSymbolClick} />);
  await waitFor(() => expect(screen.getByTestId("range52-view")).toBeInTheDocument());
  return onSymbolClick;
}

async function renderWithTouch(onSymbolClick = vi.fn()) {
  bulkMock.response = TOUCH_BULK;
  const callback = await renderView(ROWS, onSymbolClick);
  await waitFor(() =>
    expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 02 Dec"),
  );
  return callback;
}

beforeEach(() => {
  bulkMock.response = null;
  bulkMock.error = null;
  captured.option = null;
  captured.clickHandler = null;
});

afterEach(cleanup);

describe("Range52View range lab", () => {
  test("default All keeps all rows and the rail stays proportional", async () => {
    await renderWithTouch();

    expect(rowKeys()).toEqual(["AAA", "BBB", "CCC", "NUL"]);
    expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 4 of 4");
    expect(screen.getByTestId("range52-touch-count")).toHaveTextContent("3 with touch · 1 n/a");
    const selected = screen
      .getByTestId("range52-touch-selector")
      .querySelector('button[aria-pressed="true"]');
    expect(selected).toHaveTextContent("All");
    expect(dotOffsetPct(ROWS[0]!)).toBe(50);
    expect(dotOffsetPct(ROWS[1]!)).toBe(96);
    expect(screen.getByTestId("range52-dot-AAA")).toHaveAttribute("data-dot-pct", "50.000");
    expect(screen.getByTestId("range52-dot-AAA")).toHaveStyle({ left: "50.000%" });
    expect(screen.getByTestId("range52-dot-CCC")).toHaveAttribute("data-dot-pct", "110.000");
    expect(screen.getByTestId("range52-dot-CCC")).toHaveStyle({ left: "100.000%" });
    expect(screen.getByTestId("range52-touch-AAA")).toHaveTextContent(
      "H 5d · 2026-11-25 / L 171d · 2026-03-23",
    );
    expect(screen.getByTestId("range52-touched-AAA")).toHaveTextContent("5d");
  });

  test("an empty bulk snapshot keeps the default view populated", async () => {
    bulkMock.response = { as_of: null, source_hash: null, rows: {} };
    await renderView(ROWS);
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 4 of 4"));

    expect(rowKeys()).toEqual(["BBB", "CCC", "AAA", "NUL"]);
    expect(screen.getByTestId("range52-touch-count")).toHaveTextContent("0 with touch · 4 n/a");
    const selected = screen
      .getByTestId("range52-touch-selector")
      .querySelector('button[aria-pressed="true"]');
    expect(selected).toHaveTextContent("All");
  });

  test("the High/Low side switch re-sorts by distance and re-measures known touch", async () => {
    await renderWithTouch();
    expect(rowKeys()).toEqual(["AAA", "BBB", "CCC", "NUL"]);

    clickSegment("range52-side-selector", "low");

    expect(rowKeys()).toEqual(["BBB", "CCC", "AAA", "NUL"]);
    expect(screen.getByTestId("range52-header")).toHaveTextContent("To low");
    expect(screen.getByTestId("range52-touch-count")).toHaveTextContent("3 with touch · 1 n/a");
  });

  test("low-side known/unknown is measured independently of high touch", async () => {
    bulkMock.response = {
      as_of: "2026-12-02",
      source_hash: "partial",
      rows: {
        HIONLY: { high: 120, low: 80, close: 100, days_ago: 4, low_days_ago: null },
        LOONLY: { high: 120, low: 80, close: 100, days_ago: null, low_days_ago: 7 },
      },
    };
    await renderView([
      row("HIONLY", { close: 100, high52w: 120, low52w: 80 }),
      row("LOONLY", { close: 100, high52w: 120, low52w: 80 }),
      row("NONE", { close: 100, high52w: 120, low52w: 80 }),
    ]);

    await waitFor(() => expect(screen.getByTestId("range52-touch-count")).toHaveTextContent("1 with touch · 2 n/a"));
    clickSegment("range52-side-selector", "low");
    await waitFor(() => expect(screen.getByTestId("range52-touch-count")).toHaveTextContent("1 with touch · 2 n/a"));
    clickSegment("range52-touch-selector", "all");
    expect(rowKeys()).toContain("LOONLY");
  });

  test("distance presets filter inclusively on the selected side", async () => {
    await renderView(ROWS);
    const nearness = screen.getByTestId("range52-nearness-select").querySelector("select") as HTMLSelectElement;
    fireEvent.input(nearness, { target: { value: "2" } });
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));

    fireEvent.input(nearness, { target: { value: "10" } });
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 2 of 2"));

    cleanup();
    await renderView([
      row("LOWA", { close: 100, high52w: 200, low52w: 99 }),
      row("LOWB", { close: 100, high52w: 101, low52w: 50 }),
    ]);
    clickSegment("range52-side-selector", "low");
    const nearness2 = screen.getByTestId("range52-nearness-select").querySelector("select") as HTMLSelectElement;
    fireEvent.input(nearness2, { target: { value: "2" } });
    await waitFor(() => expect(rowKeys()).toEqual(["LOWA"]));
  });

  test("bulk values merge by symbol and missing rows fall back to MarketRow range", async () => {
    bulkMock.response = {
      as_of: "2026-12-02",
      source_hash: "hash-2",
      rows: {
        AAA: {
          high: 210,
          low: 90,
          close: 189,
          days_ago: 7,
          low_days_ago: 90,
          high_touches: 4,
          low_touches: 2,
          high_last_touch: "2026-11-23",
          low_last_touch: "2026-08-29",
        },
      },
    };
    await renderView([ROWS[0]!, row("ZZZ", { high52w: 100, low52w: 80, close: 90 })]);

    await waitFor(() =>
      expect(screen.getByTestId("range52-row-AAA")).toHaveTextContent("10.0%"),
    );
    expect(screen.getByTestId("range52-dot-AAA")).toHaveAttribute("data-dot-pct", "82.500");
    expect(screen.getByTestId("range52-touch-AAA")).toHaveTextContent(
      "H 7d · 2026-11-23 / L 90d · 2026-08-29",
    );
    expect(screen.getByTestId("range52-row-ZZZ")).toHaveTextContent("10.0%");
    expect(screen.getByTestId("range52-touch-ZZZ")).toHaveTextContent("H n/a · n/a / L n/a · n/a");
  });

  test("a failed bulk fetch leaves the range list intact with touch n/a", async () => {
    bulkMock.error = new Error("network down");
    await renderView([ROWS[0]!, ROWS[1]!]);

    expect(screen.getByTestId("range52-row-AAA")).toBeInTheDocument();
    expect(screen.getByTestId("range52-dot-AAA")).toBeInTheDocument();
    expect(screen.getByTestId("range52-touch-AAA")).toHaveTextContent("H n/a · n/a");
    expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · n/a");
    expect(screen.getByTestId("range52-touch-count")).toHaveTextContent("0 with touch · 2 n/a");
    expect(screen.queryByTestId("range52-empty")).not.toBeInTheDocument();
    expect(screen.getByTestId("range52-freshness-warning")).toBeInTheDocument();
  });

  test("range→quadrant switches to the ECharts scatter with side colour and click identity", async () => {
    const onSymbolClick = await renderWithTouch();

    fireEvent.click(screen.getByTestId("range52-map-toggle"));
    await waitFor(() => expect(captured.option).toBeTruthy());

    expect(captured.option.series[0].data.map((point: any) => point.sym)).toEqual(["BBB"]);
    captured.clickHandler?.({ data: { symbol: "AAA" } });
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");

    clickSegment("range52-side-selector", "low");
    await waitFor(() => expect(captured.option.xAxis.name).toBe("To low %"));
  });

  test("both modes keep a row click on onSymbolClick and the raw symbol identity", async () => {
    const onSymbolClick = await renderWithTouch();
    fireEvent.click(screen.getByTestId("range52-row-AAA"));
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");

    const prefixed = row("NSE:RELIANCE", {
      close: 110,
      high52w: 120,
      low52w: 80,
      to52wHighPct: -8.33,
    });
    cleanup();
    const click2 = await renderView([prefixed]);
    const button = screen.getByTestId("range52-row-NSE:RELIANCE");
    expect(button).toHaveAttribute("data-row-key", "0-NSE:RELIANCE");
    const label = within(button).getByText("RELIANCE");
    expect(label).toHaveAttribute("title", "RELIANCE · NSE:RELIANCE Full Name");
    expect(button.textContent).not.toContain("NSE:RELIANCE");
    fireEvent.click(button);
    expect(click2).toHaveBeenCalledWith("NSE:RELIANCE");
  });

  test("empty, loading and filter-with-no-match states stay collapsed and informative", async () => {
    const { unmount } = renderWithProviders(() => <Range52View rows={[]} />);
    const empty = screen.getByTestId("range52-empty");
    expect(empty).toHaveTextContent("No 52-week data in the current filter.");
    expect(empty).toHaveClass("flex-none", "py-6");
    unmount();

    await renderView([ROWS[2]!]);
    const nearness3 = screen.getByTestId("range52-nearness-select").querySelector("select") as HTMLSelectElement;
    fireEvent.input(nearness3, { target: { value: "0.5" } });
    await waitFor(() => expect(screen.getByTestId("range52-empty")).toHaveTextContent(
      "No 52-week data in the current filter.",
    ));
  });

  test("the toolbar wraps and the timeline rail scrolls instead of clipping", async () => {
    await renderView(ROWS);

    const toolbar = screen.getByTestId("range52-toolbar");
    expect(toolbar).toHaveClass("flex-wrap");
    expect(toolbar).not.toHaveClass("flex-nowrap");
    expect(toolbar).not.toHaveClass("overflow-hidden");

    const touch = screen.getByTestId("range52-touch-selector");
    expect(touch.className).toContain("overflow-x-auto");
    expect(touch.querySelectorAll("button[data-value]")).toHaveLength(7);

    setScrollMetrics(touch, 300, 160, 100);
    expect(screen.getByTestId("range52-touch-scroll")).toHaveAttribute(
      "aria-label",
      "Scroll touch timeline",
    );
    expect(screen.getByTestId("range52-touch-scroll-left")).toHaveAttribute(
      "aria-label",
      "Scroll touch timeline left",
    );
    expect(screen.getByTestId("range52-nearness-select")).toBeInTheDocument();
    expect(screen.getByTestId("range52-map-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("range52-side-selector").querySelectorAll("button")).toHaveLength(2);
  });

  test("the count discloses hidden rows and Load more keeps its ceiling", async () => {
    const many = Array.from({ length: 400 }, (_, index) =>
      row(`S${index}`, {
        symbol: `S${index}`,
        low52w: 100,
        high52w: 200,
        close: 200 - (index % 150),
        pos52w: 100 - (index % 150) / 2,
        to52wHighPct: -(index % 150),
      }),
    );
    await renderView(many);

    const count = screen.getByTestId("range52-count");
    expect(count).toHaveTextContent("showing 150 of 400");
    expect(count.getAttribute("title") ?? "").toContain("visible cap 150");
    expect(rowKeys()).toHaveLength(150);

    fireEvent.click(screen.getByTestId("range52-load-more"));
    expect(count).toHaveTextContent("showing 300 of 400");
    fireEvent.click(screen.getByTestId("range52-load-more"));
    expect(count).toHaveTextContent("showing 400 of 400");
    expect(screen.queryByTestId("range52-load-more")).not.toBeInTheDocument();
  });

  test("31: dot colour follows the P&L ramp, not the inverted RdBu scale", async () => {
    expect(pnlScaleColor(-5, 5)).toBe(VIZ_SCALE_PNL[0]);
    expect(pnlScaleColor(0, 5)).toBe(VIZ_SCALE_PNL[4]);
    expect(pnlScaleColor(5, 5)).toBe(VIZ_SCALE_PNL[8]);
    await renderView(ROWS);
    expect(screen.getByTestId("range52-dot-AAA")).toHaveAttribute(
      "data-dot-color",
      pnlScaleColor(2, 4),
    );
    expect(screen.getByTestId("range52-dot-BBB")).toHaveAttribute(
      "data-dot-color",
      pnlScaleColor(-1, 4),
    );
  });

  test("percentage formatting never prints -0.0%", () => {
    for (const value of [-0.04, -0.001, 0, -0, 0.04]) {
      expect(formatPct(value)).toBe("0.0%");
    }
    expect(formatPct(-0.44)).toBe("-0.4%");
    expect(formatPct(-0.04, 0)).toBe("0%");
    expect(formatPct(-0.016, 2)).toBe("-0.02%");
  });

  test("today empty state offers a clickable suggestion", async () => {
    await renderWithTouch();
    clickSegment("range52-touch-selector", "today");
    const empty = screen.getByTestId("range52-empty");
    expect(empty).toHaveTextContent("No highs touched today");
    const suggestion = screen.getByTestId("range52-empty-suggestion");
    expect(suggestion).toHaveTextContent("5 sessions ago");
    fireEvent.click(suggestion);
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    expect(rowKeys()).toEqual(["AAA"]);
  });

  test("undated touches are noted", async () => {
    await renderWithTouch();
    expect(screen.getByTestId("range52-undated-note")).toHaveTextContent("1 undated");
  });

  test("untouched window filters to rows without a dated touch", async () => {
    await renderWithTouch();
    clickSegment("range52-touch-selector", "untouched");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    expect(rowKeys()).toEqual(["NUL"]);
  });

  test("30d+ window filters to rows not touched in 30+ sessions", async () => {
    await renderWithTouch();
    clickSegment("range52-touch-selector", "30d+");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    expect(rowKeys()).toEqual(["CCC"]);
  });

  test("30d+ window sorts nearest first by distance", async () => {
    bulkMock.response = TOUCH_BULK;
    const extra = row("DDD", { close: 118, high52w: 120, low52w: 80, pos52w: 90, to52wHighPct: -1.67 });
    // make DDD a 30d+ high touch
    (TOUCH_BULK.rows as any).DDD = { high: 120, low: 80, close: 118, days_ago: 35, low_days_ago: 10, high_touches: 1, low_touches: 1, high_last_touch: "2026-10-28", low_last_touch: "2026-11-20" };
    await renderView([...ROWS, extra]);
    await waitFor(() => expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 02 Dec"));
    clickSegment("range52-side-selector", "high");
    clickSegment("range52-touch-selector", "30d+");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 2 of 2"));
    // BBB? no. CCC distance 0? actually CCC close 124 high 120 -> above high distance 3.33; DDD distance 1.67 -> nearest first
    expect(rowKeys()).toEqual(["DDD", "CCC"]);
    delete (TOUCH_BULK.rows as any).DDD;
  });

  test("map toggle switches to quadrant", async () => {
    await renderWithTouch();
    fireEvent.click(screen.getByTestId("range52-map-toggle"));
    await waitFor(() => expect(screen.getByTestId("range52-quadrant")).toBeInTheDocument());
  });

  test("regression: bulk without dated touches ignores Today and renders range rows", async () => {
    bulkMock.response = {
      as_of: "2026-12-04",
      source_hash: "no-dates",
      rows: {
        AAA: { high: 200, low: 100, close: 150, days_ago: null, low_days_ago: null },
      },
    };
    const many = Array.from({ length: 15 }, (_, index) =>
      row(`S${index}`, {
        symbol: `S${index}`,
        low52w: 100,
        high52w: 200,
        close: 200 - (index % 10),
        pos52w: 50,
        to52wHighPct: -(index % 10),
      }),
    );
    await renderView(many);
    await waitFor(() => expect(screen.getByTestId("range52-freshness-warning")).toBeInTheDocument());
    clickSegment("range52-touch-selector", "today");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 15 of 15"));
    expect(screen.getByTestId("range52-list")).toBeInTheDocument();
    expect(screen.queryByTestId("range52-empty")).not.toBeInTheDocument();
  });

  test("regression: a 360ONE-like row (days_ago=0, older high price date) appears in Today", async () => {
    bulkMock.response = {
      as_of: "2026-12-04",
      source_hash: "360one",
      rows: {
        "360ONE": {
          high: 100,
          low: 80,
          close: 99,
          days_ago: 0,
          low_days_ago: 5,
          high_touches: 1,
          low_touches: 1,
          high_last_touch: "2026-12-01",
          low_last_touch: "2026-11-25",
        },
      },
    };
    await renderView([row("360ONE", { close: 99, high52w: 100, low52w: 80 })]);
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    clickSegment("range52-touch-selector", "today");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    expect(rowKeys()).toEqual(["360ONE"]);
    expect(screen.getByTestId("range52-high-set-360ONE")).toHaveTextContent("High set 01 Dec");
  });
});
