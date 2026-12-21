// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { VIZ_SCALE_PNL } from "@/ui/palette";
import type { MarketRow } from "@/types/marketScreener";
import type { Week52BulkResponse } from "@/api/levels";
import { symbolLogoUrl } from "@/config/logos";
import { Range52View, dotOffsetPct, formatPct, pnlScaleColor } from "./Range52View";

const bulkMock = vi.hoisted(() => ({
  response: null as Week52BulkResponse | null,
  error: null as Error | null,
  promise: null as Promise<Week52BulkResponse> | null,
}));

vi.mock("@/api/levels", () => ({
  fetchWeek52Bulk: vi.fn(async () => {
    if (bulkMock.promise) return bulkMock.promise;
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
    // Shipped distances stay null so geometry-driven fixtures recompute
    // from close/high/low (shipped-first would override those overrides);
    // rows on the shipped path (ROWS, bulk merge) set them explicitly.
    to52wHighPct: null,
    from52wLowPct: null,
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

function selectSort(value: string) {
  const select = screen.getByTestId("range52-sort-select").querySelector("select") as HTMLSelectElement;
  fireEvent.input(select, { target: { value } });
}

function clickSegment(testId: string, value: string) {
  const selector = screen.getByTestId(testId);
  const button = selector.querySelector(`button[data-value="${value}"]`);
  if (!button) throw new Error(`No ${testId} option for ${value}`);
  fireEvent.click(button);
}

function setListMetrics(el: HTMLElement, scrollHeight: number, clientHeight: number, scrollTop = 0) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: scrollTop });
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
    expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 2 Dec"),
  );
  return callback;
}

beforeEach(() => {
  bulkMock.response = null;
  bulkMock.error = null;
  bulkMock.promise = null;
  captured.option = null;
  captured.clickHandler = null;
});

afterEach(cleanup);

describe("Range52View range lab", () => {
  test("default All keeps all rows and the rail stays proportional", async () => {
    await renderWithTouch();

    // Session default sort is closest-to-high first (BBB 2%, CCC 3.3%, AAA 25%, NUL n/a).
    expect(rowKeys()).toEqual(["BBB", "CCC", "AAA", "NUL"]);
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
    expect(screen.getByTestId("range52-recency-AAA")).toHaveTextContent("High last touched 25 Nov");
    expect(screen.getByTestId("range52-distance-AAA")).toHaveTextContent("25.0% below high");
    // Closest sort is one flat group (no date buckets interleaving the gap order).
    expect(screen.getByTestId("range52-group-header-closest")).toHaveTextContent(
      "Closest to high first · 4 stocks",
    );
    expect(screen.queryByTestId("range52-group-header-undated")).not.toBeInTheDocument();
  });

  test("one extreme change caps the dot-colour scale; printed changes stay exact", async () => {
    const rows = Array.from({ length: 10 }, (_, index) =>
      row(`R${index}`, { change: index + 1 }),
    );
    // No domination: no note, and the extent stays the plain maximum.
    await renderView(rows);
    expect(screen.queryByTestId("range52-dot-scale-note")).not.toBeInTheDocument();
    cleanup();

    await renderView([...rows, row("BIG", { change: 1000 })]);
    expect(await screen.findByTestId("range52-dot-scale-note")).toHaveTextContent(
      "dot colour capped at ±10.00%",
    );
    // The row text keeps the exact change even where the dot colour clamps.
    expect(screen.getByTestId("range52-distance-BIG")).toBeInTheDocument();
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

  test("verifier: list header shares the row columns (px-4 + 120px symbol cell); touch count hides below sm instead of orphan-wrapping", async () => {
    await renderView(ROWS);
    const header = screen.getByTestId("range52-header");
    expect(header.className).toContain("px-4");
    const symbolCell = [...header.querySelectorAll("span")].find((el) => el.textContent === "Symbol");
    // 120px = avatar 16 + gap 8 + symbol 96; the row gap (8) after it lands
    // "Low → high" exactly on the track start, like the px-4 edge alignment.
    expect(symbolCell?.className).toContain("w-30");
    const touchCount = screen.getByTestId("range52-touch-count");
    expect(touchCount.className).toContain("hidden");
    expect(touchCount.className).toContain("sm:block");
    // 390px: the rail takes its OWN full-width line (basis-full) with overflow
    // clipped to that box, so it can scroll internally instead of squeezing
    // beside — and covering — the "as of …" note. sm+ restores the inline rail.
    const railBox = screen.getByTestId("range52-touch-selector").closest(".basis-full");
    expect(railBox).not.toBeNull();
    expect(railBox?.className).toContain("overflow-hidden");
    expect(railBox?.className).toContain("sm:basis-0");
    expect(railBox?.className).toContain("sm:overflow-visible");
    expect(railBox?.querySelector('[data-testid="range52-asof-note"]')).toBeNull();
  });

  test("the High/Low side switch re-sorts by distance and re-measures known touch", async () => {
    await renderWithTouch();
    // Default closest-to-high: BBB 2%, CCC 3.3%, AAA 25%, NUL n/a.
    expect(rowKeys()).toEqual(["BBB", "CCC", "AAA", "NUL"]);

    clickSegment("range52-side-selector", "low");

    // Closest-to-low (shared default): AAA 50%, CCC 55%, BBB 96%, NUL n/a.
    expect(rowKeys()).toEqual(["AAA", "CCC", "BBB", "NUL"]);
    expect(screen.getByTestId("range52-header")).toHaveTextContent("Distance to low");
    expect(screen.getByTestId("range52-touch-count")).toHaveTextContent("3 with touch · 1 n/a");
  });

  test("low-side known/unknown is measured independently of high touch", async () => {
    bulkMock.response = {
      as_of: "2026-12-02",
      source_hash: "partial",
      rows: {
        HIONLY: { high: 120, low: 80, close: 100, days_ago: 4, low_days_ago: null, high_last_touch: "2026-11-28", low_last_touch: null },
        LOONLY: { high: 120, low: 80, close: 100, days_ago: null, low_days_ago: 7, high_last_touch: null, low_last_touch: "2026-11-25" },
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
    // Bulk ships no distance here, so drop ROWS AAA's shipped -25 (its pre-merge
    // 150/200 geometry): the merged bulk levels 189/210 must drive the 10.0%.
    await renderView([
      { ...ROWS[0]!, to52wHighPct: null, from52wLowPct: null },
      row("ZZZ", { high52w: 100, low52w: 80, close: 90 }),
    ]);

    await waitFor(() =>
      expect(screen.getByTestId("range52-distance-AAA")).toHaveTextContent("10.0% below high"),
    );
    expect(screen.getByTestId("range52-dot-AAA")).toHaveAttribute("data-dot-pct", "82.500");
    expect(screen.getByTestId("range52-recency-AAA")).toHaveTextContent("High last touched 23 Nov");
    expect(screen.getByTestId("range52-distance-ZZZ")).toHaveTextContent("10.0% below high");
    expect(screen.getByTestId("range52-recency-ZZZ")).toHaveTextContent("No dated high touch");
  });

  test("a failed bulk fetch leaves the range list intact with touch n/a, a distinct retryable notice and no em dash", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    bulkMock.error = new Error("network down");
    await renderView([ROWS[0]!, ROWS[1]!]);

    expect(screen.getByTestId("range52-row-AAA")).toBeInTheDocument();
    expect(screen.getByTestId("range52-dot-AAA")).toBeInTheDocument();
    expect(screen.getByTestId("range52-recency-AAA")).toHaveTextContent("No dated high touch");
    expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · n/a");
    expect(screen.getByTestId("range52-touch-count")).toHaveTextContent("0 with touch · 2 n/a");
    expect(screen.queryByTestId("range52-empty")).not.toBeInTheDocument();
    const warning = screen.getByTestId("range52-freshness-warning");
    expect(warning).toBeInTheDocument();
    const alert = within(warning).getByRole("alert");
    expect(alert).toHaveTextContent("LevelBook touch dates unavailable");
    expect(alert).toHaveTextContent("could not be loaded");
    expect(alert.textContent).not.toContain("—");
    expect(warning.textContent).not.toContain("—");
    // Retry refetches; a now-healthy bulk clears the error notice.
    bulkMock.error = null;
    bulkMock.response = TOUCH_BULK;
    fireEvent.click(screen.getByTestId("range52-retry"));
    await waitFor(() => expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 2 Dec"));
    expect(screen.queryByTestId("range52-freshness-warning")).not.toBeInTheDocument();
    errSpy.mockRestore();
  });

  test("becoming visible auto-retries a failed bulk load without clicking Retry", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    bulkMock.error = new Error("network down");
    await renderView([ROWS[0]!, ROWS[1]!]);

    expect(screen.getByTestId("range52-freshness-warning")).toBeInTheDocument();
    expect(screen.getByTestId("range52-recency-AAA")).toHaveTextContent("No dated high touch");

    // API recovers while the user is away; returning to the tab retries on its own.
    bulkMock.error = null;
    bulkMock.response = TOUCH_BULK;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));

    await waitFor(() => expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 2 Dec"));
    expect(screen.queryByTestId("range52-freshness-warning")).not.toBeInTheDocument();
    errSpy.mockRestore();
  });

  test("an untouched snapshot gets a distinct notice (no retry, no em dash) so error and empty differ", async () => {
    bulkMock.response = {
      as_of: "2026-12-04",
      source_hash: "no-dates",
      rows: { AAA: { high: 200, low: 100, close: 150, days_ago: null, low_days_ago: null } },
    };
    await renderView([ROWS[0]!]);
    await waitFor(() => expect(screen.getByTestId("range52-freshness-warning")).toBeInTheDocument());
    const warning = screen.getByTestId("range52-freshness-warning");
    expect(warning).toHaveTextContent("No dated touch data in this snapshot");
    expect(warning.textContent).not.toContain("could not be loaded");
    expect(warning.textContent).not.toContain("—");
    expect(screen.queryByTestId("range52-retry")).not.toBeInTheDocument();
  });

  test("while the bulk fetch is pending the list area says it is loading (not 'no dated touch')", async () => {
    let resolveBulk!: (value: Week52BulkResponse) => void;
    bulkMock.promise = new Promise<Week52BulkResponse>((resolve) => {
      resolveBulk = resolve;
    });
    await renderView(ROWS);
    const loadingLine = screen.getByTestId("range52-loading");
    expect(loadingLine).toHaveTextContent("Loading touch dates");
    expect(loadingLine.className).not.toContain("hidden");
    expect(screen.getByTestId("range52-list")).toContainElement(loadingLine);
    resolveBulk(TOUCH_BULK);
    bulkMock.promise = null;
    await waitFor(() => expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 2 Dec"));
    expect(screen.queryByTestId("range52-loading")).not.toBeInTheDocument();
  });

  test("list shows a scroll cue in a reserved strip below the scrollport when it overflows (never overlaying a card)", async () => {
    await renderWithTouch();
    const list = screen.getByTestId("range52-list");
    // Cue is overflow-conditioned at every width now (was narrow-only and
    // default-on): stub an overflowing scrollport, then it appears.
    setListMetrics(list, 1000, 200, 0);
    fireEvent.scroll(list);
    const cue = await screen.findByTestId("range52-scroll-cue");
    expect(cue).toHaveTextContent("Scroll for more");
    expect(cue.className).not.toContain("sm:hidden");
    // In-flow strip after the list: the scrollport shrinks by the cue height
    // instead of the cue painting over the last visible card's meta line.
    expect(cue.className).not.toContain("absolute");
    expect(cue.className).toContain("flex-shrink-0");
    expect(list.parentElement).toBe(cue.parentElement);
    expect(list.compareDocumentPosition(cue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.contains(cue)).toBe(false);
  });

  test("scroll cue is overflow-conditioned at every width: absent when the list fits, present on overflow, clears at bottom", async () => {
    await renderWithTouch();
    const list = screen.getByTestId("range52-list");
    // No overflow (happy-dom 0/0 metrics): no cue even with >3 rows — a
    // fitting list (e.g. single-group timeline frames) never shows one.
    expect(screen.queryByTestId("range52-scroll-cue")).not.toBeInTheDocument();
    setListMetrics(list, 1000, 200, 0);
    fireEvent.scroll(list);
    await waitFor(() => expect(screen.getByTestId("range52-scroll-cue")).toBeInTheDocument());
    // Same affordance at desktop widths: not narrow-only (no sm:hidden).
    expect(screen.getByTestId("range52-scroll-cue").className).not.toContain("sm:hidden");
    // Scrolled to the end (796 + 200 >= 1000 - 4): cue clears.
    setListMetrics(list, 1000, 200, 796);
    fireEvent.scroll(list);
    await waitFor(() => expect(screen.queryByTestId("range52-scroll-cue")).not.toBeInTheDocument());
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

  test("desktop list shrinks to content instead of letterboxing small subsets empty", async () => {
    await renderView(ROWS);
    const list = screen.getByTestId("range52-list");
    // Mobile keeps the flex-1 scrollport; >=900px the list sizes to its rows
    // (capped, still scrolling) so the footer follows short subsets. The
    // chain is shrinkable (grow-0/shrink/basis-auto) rather than flex-none
    // so a tall grouped list shrinks into the panel instead of clipping
    // past the footer; fitting content still sizes to its rows.
    expect(list.className).toContain("flex-1");
    expect(list.className).not.toContain("min-[900px]:flex-none");
    expect(list.className).toContain("min-[900px]:shrink");
    expect(list.className).toContain("min-[900px]:basis-auto");
    expect(list.className).toContain("min-[900px]:max-h-[58vh]");
    const region = screen.getByTestId("range52-list-region");
    expect(region.className).not.toContain("min-[900px]:flex-none");
    expect(region.className).toContain("min-[900px]:shrink");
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

  test("at-close empty state offers a clickable suggestion to the newest dated bucket", async () => {
    await renderWithTouch();
    clickSegment("range52-touch-selector", "atClose");
    const empty = screen.getByTestId("range52-empty");
    expect(empty).toHaveTextContent("No highs in this window");
    const suggestion = screen.getByTestId("range52-empty-suggestion");
    expect(suggestion).toHaveTextContent("most recently touched 25 Nov");
    fireEvent.click(suggestion);
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    expect(rowKeys()).toEqual(["AAA"]);
  });

  test("timeline date buckets partition All by calendar days vs as-of (both-ends overlaps, no Today claim)", async () => {
    await renderWithTouch();
    const selector = screen.getByTestId("range52-touch-selector");
    const labels = [...selector.querySelectorAll("button[data-value]")].map((b) => b.textContent ?? "");
    // Date buckets still partition All (0+1+0+2+1=4); Both ends >10d is an
    // overlapping predicate over the same rows, not part of the partition.
    expect(labels).toEqual([
      "At close · 1–2 Dec (0)",
      "2–7 days ago (1)",
      "8–29 days ago (0)",
      "30+ days ago (2)",
      "Both ends >10d (2)",
      "No dated touch (1)",
      "All (4)",
    ]);
    expect(selector.textContent).not.toContain("Today");
    expect(screen.getByTestId("range52-asof-note")).toHaveTextContent("as of 2 Dec");
    selectSort("recent");
    clickSegment("range52-touch-selector", "recent7");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    expect(rowKeys()).toEqual(["AAA"]);
    expect(screen.getByTestId("range52-group-header-2026-11-25")).toHaveTextContent("High last touched · 25 Nov · 1 stock");
  });

  test("mixed bulk sessions chip the range and at-close grouping still keys off the conservative as_of", async () => {
    bulkMock.response = {
      // Backend now publishes the OLDEST row session as the global as_of.
      as_of: "2026-12-02",
      as_of_min: "2026-12-02",
      as_of_max: "2026-12-04",
      as_of_mixed: true,
      source_hash: "oldest-cohort",
      rows: {
        AAA: {
          high: 200, low: 100, close: 150, days_ago: 0, low_days_ago: 5,
          high_touches: 1, low_touches: 1,
          high_last_touch: "2026-12-02", low_last_touch: "2026-11-27",
        },
      },
    };
    await renderView([ROWS[0]!]);

    await waitFor(() =>
      expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 2 Dec · mixed to 4 Dec"),
    );
    expect(screen.getByTestId("range52-asof-note")).toHaveTextContent("as of 2 Dec");
    // Touch on 2 Dec is atClose only against the conservative 2 Dec stamp;
    // against the 4 Dec newest session it would be 2 days old (recent7).
    const selector = screen.getByTestId("range52-touch-selector");
    expect(selector.querySelector('button[data-value="atClose"]')).toHaveTextContent("At close · 1–2 Dec (1)");
    clickSegment("range52-touch-selector", "atClose");
    await waitFor(() => expect(rowKeys()).toEqual(["AAA"]));
  });

  test("a touch exactly on as-of reads 'last touched' (never 'at close'); one day before shares the window only", async () => {
    bulkMock.response = {
      as_of: "2026-12-02",
      source_hash: "exact-asof",
      rows: {
        EXACT: {
          high: 200, low: 100, close: 150, days_ago: 0, low_days_ago: 5,
          high_touches: 1, low_touches: 1,
          high_last_touch: "2026-12-02", low_last_touch: "2026-11-27",
        },
        EVE: {
          high: 200, low: 100, close: 150, days_ago: 1, low_days_ago: 6,
          high_touches: 1, low_touches: 1,
          high_last_touch: "2026-12-01", low_last_touch: "2026-11-26",
        },
      },
    };
    await renderView([
      row("EXACT", { close: 150, high52w: 200, low52w: 100 }),
      row("EVE", { close: 150, high52w: 200, low52w: 100 }),
    ]);
    await waitFor(() =>
      expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 2 Dec"),
    );

    // Date headers belong to the recent sort; closest (default) is flat.
    selectSort("recent");
    expect(screen.getByTestId("range52-group-header-2026-12-02")).toHaveTextContent(
      "High last touched · 2 Dec",
    );
    const eveHeader = screen.getByTestId("range52-group-header-2026-12-01");
    expect(eveHeader).toHaveTextContent("High last touched · 1 Dec");
    expect(eveHeader.textContent).not.toContain("at close");

    // Both dates are inside the 0–1 calendar-day at-close WINDOW; only the
    // exact as-of date gets the "at close" wording.
    clickSegment("range52-touch-selector", "atClose");
    await waitFor(() => expect(rowKeys()).toEqual(["EXACT", "EVE"]));
  });

  test("both-ends window keeps only rows untouched >10d on BOTH sides", async () => {
    await renderWithTouch();
    const bothEnds = screen.getByTestId("range52-touch-selector").querySelector('button[data-value="bothEnds"]')!;
    expect(bothEnds).toHaveTextContent("Both ends >10d (2)");
    clickSegment("range52-touch-selector", "bothEnds");
    await waitFor(() => expect(bothEnds).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 2 of 2"));
    // AAA fails (high touched 5d ago); BBB (20d/12d) and CCC (400d/50d) pass.
    expect(rowKeys()).toEqual(["BBB", "CCC"]);
    // Each row states BOTH touch dates so the >10d-on-both-sides criterion
    // decodes in-frame, whichever side is selected.
    expect(screen.getByTestId("range52-recency-BBB")).toHaveTextContent("H 15 Oct · L 18 Nov");
    expect(screen.getByTestId("range52-recency-CCC")).toHaveTextContent("H 29 Oct · L 13 Oct");
    expect(screen.getByTestId("range52-header")).toHaveTextContent("Last touches H · L");

    clickSegment("range52-side-selector", "low");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 2 of 2"));
    expect(screen.getByTestId("range52-recency-BBB")).toHaveTextContent("H 15 Oct · L 18 Nov");
  });

  test("undated touches are noted", async () => {
    await renderWithTouch();
    expect(screen.getByTestId("range52-undated-note")).toHaveTextContent("1 undated");
  });

  test("undated window filters to rows without a dated touch", async () => {
    await renderWithTouch();
    clickSegment("range52-touch-selector", "undated");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    expect(rowKeys()).toEqual(["NUL"]);
  });

  test("30+ days ago window filters by calendar days vs as-of", async () => {
    await renderWithTouch();
    clickSegment("range52-touch-selector", "older30");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 2 of 2"));
    expect(rowKeys()).toEqual(expect.arrayContaining(["BBB", "CCC"]));
  });

  test("older30 window sorts nearest first by distance", async () => {
    bulkMock.response = TOUCH_BULK;
    const extra = row("DDD", { close: 118, high52w: 120, low52w: 80, pos52w: 90, to52wHighPct: -1.67 });
    // make DDD a 30d+ high touch
    (TOUCH_BULK.rows as any).DDD = { high: 120, low: 80, close: 118, days_ago: 35, low_days_ago: 10, high_touches: 1, low_touches: 1, high_last_touch: "2026-10-28", low_last_touch: "2026-11-20" };
    await renderView([...ROWS, extra]);
    await waitFor(() => expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 2 Dec"));
    clickSegment("range52-side-selector", "high");
    clickSegment("range52-touch-selector", "older30");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 3 of 3"));
    // Calendar buckets vs as-of 2 Dec: DDD 28 Oct, BBB 15 Oct and CCC (2025) are all 30+ days ago;
    // nearest-first by distance: DDD 1.67%, BBB 2.0%, CCC 3.33%.
    expect(rowKeys()).toEqual(["DDD", "BBB", "CCC"]);
    delete (TOUCH_BULK.rows as any).DDD;
  });

  test("map toggle switches to quadrant", async () => {
    await renderWithTouch();
    fireEvent.click(screen.getByTestId("range52-map-toggle"));
    await waitFor(() => expect(screen.getByTestId("range52-quadrant")).toBeInTheDocument());
  });

  test("regression: bulk without dated touches ignores windows and renders range rows", async () => {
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
    clickSegment("range52-touch-selector", "atClose");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 15 of 15"));
    expect(screen.getByTestId("range52-list")).toBeInTheDocument();
    expect(screen.queryByTestId("range52-empty")).not.toBeInTheDocument();
  });

  test("regression: a 360ONE-like row (days_ago=0, older high price date) is in 2–7 days ago, not at close", async () => {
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
    // Exact touch 1 Dec vs as-of 4 Dec = 3 calendar days: recent7 bucket, and NOT atClose.
    clickSegment("range52-touch-selector", "atClose");
    await waitFor(() => expect(screen.getByTestId("range52-empty")).toBeInTheDocument());
    clickSegment("range52-touch-selector", "recent7");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    expect(rowKeys()).toEqual(["360ONE"]);
    selectSort("recent");
    // days_ago=0 beside a 1 Dec exact touch (as-of 4 Dec) must not read as touched at close/today.
    expect(screen.getByTestId("range52-recency-360ONE")).toHaveTextContent("High last touched 1 Dec");
    const header = screen.getByTestId("range52-group-header-2026-12-01");
    expect(header).toHaveTextContent("High last touched · 1 Dec · 1 stock");
    expect(header.textContent).not.toContain("at close");
    expect(header.textContent).not.toContain("Today");
  });

  test("histogram bin pin filters the list on top of All, and clearing restores it", async () => {
    await renderWithTouch();
    expect(rowKeys()).toEqual(["BBB", "CCC", "AAA", "NUL"]);

    const highBin = screen.getByTestId("range52-histogram-bin-9");
    expect(highBin).toHaveAttribute("aria-label", "90 to 100 percent of range, 2 stocks");
    fireEvent.click(highBin);

    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 2 of 2"));
    expect(rowKeys()).toEqual(["BBB", "CCC"]);
    expect(screen.getByTestId("range52-histogram-detail")).toHaveTextContent(
      "90–100% of range · 2 of 3 stocks (67%)",
    );

    fireEvent.click(screen.getByTestId("range52-histogram-clear"));
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 4 of 4"));
    expect(rowKeys()).toEqual(["BBB", "CCC", "AAA", "NUL"]);
  });

  test("histogram pin composes with the timeline window and auto-clears when its bin empties", async () => {
    await renderWithTouch();

    fireEvent.click(screen.getByTestId("range52-histogram-bin-5"));
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 1 of 1"));
    expect(rowKeys()).toEqual(["AAA"]);

    // AAA touched 25 Nov = 7 calendar days before the 2 Dec as-of (recent7),
    // so the pin survives that window; older30 has no 50–60% row and clears it.
    clickSegment("range52-touch-selector", "recent7");
    expect(rowKeys()).toEqual(["AAA"]);
    expect(screen.getByTestId("range52-histogram-bin-5")).toHaveAttribute("aria-pressed", "true");

    clickSegment("range52-touch-selector", "older30");
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 2 of 2"));
    expect(rowKeys()).toEqual(expect.arrayContaining(["BBB", "CCC"]));
    expect(screen.getByTestId("range52-histogram-bin-9")).toHaveAttribute("aria-pressed", "false");
  });

  test("default sort is closest to high with gap chips; recent restores date grouping", async () => {
    await renderWithTouch();

    const sortSelect = screen
      .getByTestId("range52-sort-select")
      .querySelector("select") as HTMLSelectElement;
    expect(sortSelect.value).toBe("closest");
    expect(sortSelect.textContent).toContain("Closest to high");
    expect(rowKeys()).toEqual(["BBB", "CCC", "AAA", "NUL"]);
    expect(screen.getByTestId("range52-gap-BBB")).toHaveTextContent("2.0% to high");
    expect(screen.getByTestId("range52-gap-BBB").getAttribute("title")).toBe(
      "2.0% below 52-week high of ₹100",
    );
    expect(screen.getByTestId("range52-gap-AAA")).toHaveTextContent("25.0% to high");
    expect(screen.queryByTestId("range52-gap-NUL")).not.toBeInTheDocument();
    // No fixture row touched the high on the 2 Dec as-of date.
    expect(screen.queryByTestId("range52-new-high-BBB")).not.toBeInTheDocument();

    selectSort("recent");
    expect(rowKeys()).toEqual(["AAA", "BBB", "CCC", "NUL"]);
    expect(screen.getByTestId("range52-group-header-2026-11-25")).toHaveTextContent(
      "High last touched · 25 Nov · 1 stock",
    );
  });

  test("new-high badge + At-high preset: touched on as-of OR 0.0% gap; within presets reuse the distance filter", async () => {
    bulkMock.response = {
      as_of: "2026-12-11",
      source_hash: "badge-fixture",
      rows: {
        NEWHIGH: { high: 120, low: 80, close: 119, days_ago: 0, low_days_ago: 30, high_touches: 1, low_touches: 1, high_last_touch: "2026-12-11", low_last_touch: "2026-11-11" },
        FARTODAY: { high: 120, low: 80, close: 100, days_ago: 0, low_days_ago: 30, high_touches: 1, low_touches: 1, high_last_touch: "2026-12-11", low_last_touch: "2026-11-11" },
        NEAROLD: { high: 120, low: 80, close: 119.5, days_ago: 40, low_days_ago: 30, high_touches: 1, low_touches: 1, high_last_touch: "2026-11-01", low_last_touch: "2026-11-11" },
        ATGAP: { high: 120, low: 80, close: 120, days_ago: 90, low_days_ago: 30, high_touches: 1, low_touches: 1, high_last_touch: "2026-09-12", low_last_touch: "2026-11-11" },
        MID3: { high: 120, low: 80, close: 117.6, days_ago: 40, low_days_ago: 30, high_touches: 1, low_touches: 1, high_last_touch: "2026-11-01", low_last_touch: "2026-11-11" },
      },
    };
    await renderView([
      row("NEWHIGH", { close: 119, high52w: 120, low52w: 80 }),
      row("FARTODAY", { close: 100, high52w: 120, low52w: 80 }),
      row("NEAROLD", { close: 119.5, high52w: 120, low52w: 80 }),
      row("ATGAP", { close: 120, high52w: 120, low52w: 80 }),
      row("MID3", { close: 117.6, high52w: 120, low52w: 80 }),
    ]);
    await waitFor(() =>
      expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 11 Dec"),
    );

    // Closest-first default: ATGAP 0%, NEAROLD 0.4%, NEWHIGH 0.8%, MID3 2%, FARTODAY 16.7%.
    expect(rowKeys()).toEqual(["ATGAP", "NEAROLD", "NEWHIGH", "MID3", "FARTODAY"]);
    expect(screen.getByTestId("range52-new-high-NEWHIGH")).toHaveTextContent("New high today");
    expect(screen.getByTestId("range52-new-high-FARTODAY")).toHaveTextContent("New high today");
    expect(screen.getByTestId("range52-new-high-ATGAP")).toHaveTextContent("New high today");
    expect(screen.queryByTestId("range52-new-high-NEAROLD")).not.toBeInTheDocument();
    expect(screen.getByTestId("range52-preset-all")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByTestId("range52-preset-atHigh"));
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 3 of 3"));
    expect(rowKeys()).toEqual(["ATGAP", "NEWHIGH", "FARTODAY"]);
    expect(screen.getByTestId("range52-preset-atHigh")).toHaveAttribute("aria-pressed", "true");
    expect(
      (screen.getByTestId("range52-nearness-select").querySelector("select") as HTMLSelectElement).value,
    ).toBe("all");

    fireEvent.click(screen.getByTestId("range52-preset-within1"));
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 3 of 3"));
    expect(rowKeys()).toEqual(["ATGAP", "NEAROLD", "NEWHIGH"]);
    expect(screen.getByTestId("range52-preset-within1")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("range52-preset-atHigh")).toHaveAttribute("aria-pressed", "false");
    expect(
      (screen.getByTestId("range52-nearness-select").querySelector("select") as HTMLSelectElement).value,
    ).toBe("1");

    fireEvent.click(screen.getByTestId("range52-preset-within3"));
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 4 of 4"));
    expect(rowKeys()).toEqual(["ATGAP", "NEAROLD", "NEWHIGH", "MID3"]);
    expect(
      (screen.getByTestId("range52-nearness-select").querySelector("select") as HTMLSelectElement).value,
    ).toBe("3");

    fireEvent.click(screen.getByTestId("range52-preset-all"));
    await waitFor(() => expect(screen.getByTestId("range52-count")).toHaveTextContent("showing 5 of 5"));
    expect(screen.getByTestId("range52-preset-all")).toHaveAttribute("aria-pressed", "true");
  });

  test("low side defaults to closest-to-low with above-low gap chips and no high presets", async () => {
    await renderWithTouch();
    clickSegment("range52-side-selector", "low");

    expect(rowKeys()).toEqual(["AAA", "CCC", "BBB", "NUL"]);
    const sortSelect = screen
      .getByTestId("range52-sort-select")
      .querySelector("select") as HTMLSelectElement;
    expect(sortSelect.value).toBe("closest");
    expect(sortSelect.textContent).toContain("Closest to low");
    expect(screen.getByTestId("range52-gap-AAA")).toHaveTextContent("50.0% above low");
    expect(screen.getByTestId("range52-gap-AAA").getAttribute("title")).toBe(
      "50.0% above 52-week low of ₹100",
    );
    expect(screen.queryByTestId("range52-presets")).not.toBeInTheDocument();
    expect(screen.queryByTestId("range52-new-high-AAA")).not.toBeInTheDocument();
  });
});

describe("Range52View accessibility", () => {
  test("every control names the data it operates on", async () => {
    await renderWithTouch();

    expect(screen.getByTestId("range52-side-selector")).toHaveAccessibleName(/52-week level side/i);
    expect(screen.getByTestId("range52-touch-selector")).toHaveAccessibleName(/touch timeline window/i);
    expect(
      screen.getByTestId("range52-nearness-select").querySelector("select"),
    ).toHaveAccessibleName(/distance to 52-week level/i);
    expect(
      screen.getByTestId("range52-sort-select").querySelector("select"),
    ).toHaveAccessibleName(/sort 52-week range/i);
    expect(screen.getByTestId("range52-preset-atHigh")).toHaveAccessibleName(/at high today/i);
    expect(screen.getByTestId("range52-undated-note")).toHaveAccessibleName(/show 1 undated row/i);
  });

  test("the map/list toggle names the view it will show", async () => {
    await renderWithTouch();
    const toggle = screen.getByTestId("range52-map-toggle");

    expect(toggle).toHaveAccessibleName(/show quadrant map/i);
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByTestId("range52-quadrant")).toBeInTheDocument());
    expect(toggle).toHaveAccessibleName(/show range list/i);
  });

  test("the quadrant canvas is an image with a text alternative carrying its axes and counts", async () => {
    const onSymbolClick = await renderWithTouch();
    fireEvent.click(screen.getByTestId("range52-map-toggle"));
    await waitFor(() => expect(screen.getByTestId("range52-canvas")).toBeInTheDocument());

    const canvas = screen.getByTestId("range52-canvas");
    // Mobile: the chart flexes to its panel (flex-1); at desktop widths the
    // wrapper caps its height so a small subset no longer letterboxes the
    // panel 40-55% empty — the section shrinks to content there.
    expect(canvas.className).not.toContain("h-[260px]");
    expect(canvas.className).not.toContain("h-[320px]");
    expect(canvas.className).toContain("flex-1");
    expect(canvas.className).toContain("min-h-0");
    expect(canvas.parentElement?.className).toContain("min-[900px]:h-[min(460px,54vh)]");
    // Narrow: the canvas floor is low enough (140px) that the flex-none
    // legend below it keeps its full natural height in-frame — the key is
    // not clipped to its first lines by the chart row.
    expect(canvas.parentElement?.className).toContain("min-h-[140px]");
    const legend = screen.getByTestId("range52-quadrant-legend");
    expect(legend.className).toContain("flex-none");
    expect(legend.className).toContain("overflow-visible");
    expect(legend.className).not.toContain("max-h-28");
    expect(legend.className).toContain("min-[900px]:overflow-y-auto");
    expect(legend.className).toContain("min-[900px]:max-h-[min(460px,54vh)]");
    // The point key sits at the TOP of the legend (before the descriptive
    // area note, itself hidden below 900px) as a compact wrapping column
    // set with no nested scroll box, so numbers stay visible in-frame.
    const pointKey = screen.getByTestId("range52-quadrant-point-key");
    expect(pointKey.className).toContain("flex-wrap");
    expect(pointKey.className).not.toContain("overflow-y-auto");
    expect(pointKey.className).not.toContain("max-h-28");
    const areaNote = screen.getByTestId("range52-quadrant-area-note");
    expect(areaNote.className).toContain("hidden");
    expect(areaNote.className).toContain("min-[900px]:block");
    expect(
      pointKey.compareDocumentPosition(areaNote) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByTestId("range52-quadrant-chart-row").className).toContain("min-[900px]:flex-none");
    // No caption/legend overlap at narrow: the bottom caption strip carries
    // no height below 900px (its axis ranges fold into the count line) and
    // the chart row clips instead of painting over the strip below it.
    const caption = screen.getByTestId("range52-quadrant-caption").closest("div")!;
    expect(caption.className).toContain("hidden");
    expect(caption.className).toContain("min-[900px]:block");
    expect(screen.getByTestId("range52-quadrant-chart-row").className).toContain("overflow-hidden");
    expect(screen.getByTestId("range52-quadrant-count")).toHaveTextContent("x 0–20%");
    expect(screen.getByTestId("range52-quadrant-count")).toHaveTextContent("y 0–30d");
    // Point key: non-hover identity for the plotted point (number ↔ symbol),
    // clickable like the chart points.
    const key = screen.getByTestId("range52-quadrant-point-key");
    expect(key).toHaveTextContent("1 BBB");
    // Per-symbol point-key entries carry a logo avatar (pictorial only);
    // BBB has no stored logoid in this fixture, so it resolves via the
    // symbol endpoint. Entries stay capped by quadrantLegendEntries.
    const pointKeyButton = screen.getByTestId("range52-point-key-1");
    const avatarImg = pointKeyButton.querySelector('[data-testid="symbol-avatar"] img');
    expect(avatarImg?.getAttribute("src")).toBe(symbolLogoUrl("BBB"));
    expect(pointKeyButton.querySelector('[aria-hidden="true"] [data-testid="symbol-avatar"]')).not.toBeNull();
    fireEvent.click(screen.getByTestId("range52-point-key-1"));
    expect(onSymbolClick).toHaveBeenCalledWith("BBB");
    expect(canvas).toHaveAttribute("role", "img");
    expect(canvas).toHaveAccessibleName(/distance to high \(0 to 20 percent\)/i);
    expect(canvas).toHaveAccessibleName(/1 of 4 stocks plotted/i);
    expect(canvas).toHaveAccessibleName(/1 beyond 20 percent/i);
    expect(canvas).toHaveAccessibleName(/1 beyond 365 days/i);
    expect(canvas).toHaveAccessibleName(/1 missing touch data/i);
  });

  test("a data refresh keeps focus on the same row", async () => {
    bulkMock.response = TOUCH_BULK;
    const [rows, setRows] = createSignal<MarketRow[]>(ROWS);
    renderWithProviders(() => <Range52View rows={rows()} />);
    await waitFor(() =>
      expect(screen.getByTestId("range52-freshness")).toHaveTextContent("Levels · 2 Dec"),
    );

    const row = screen.getByTestId("range52-row-AAA");
    row.focus();
    expect(document.activeElement).toBe(row);

    // A poll delivers fresh row objects, so every decorated list entry is new.
    setRows(ROWS.map((entry) => ({ ...entry })));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("range52-row-AAA")),
    );
  });

  test("date groups are labelled groups for the rows they contain", async () => {
    await renderWithTouch();
    selectSort("recent");

    const header = screen.getByTestId("range52-group-header-2026-11-25");
    const group = header.closest('[role="group"]');
    expect(group).not.toBeNull();
    expect(group).toHaveAccessibleName(/High last touched · 25 Nov/);
  });

  test("the result count is the single polite status region", async () => {
    await renderWithTouch();

    expect(screen.getByTestId("range52-count")).toHaveAttribute("role", "status");
    expect(
      screen.getByTestId("range52-view").querySelectorAll('[role="status"]'),
    ).toHaveLength(1);
    expect(screen.getByTestId("range52-footer")).not.toHaveAttribute("role", "status");
  });
});
