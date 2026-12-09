// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test } from "vitest";
import { createSignal } from "solid-js";
import type { MarketRow } from "../../types/marketScreener";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { BREADTH_MIN_COVERAGE, computeMarketBreadth } from "./marketBreadth";
import {
  MarketBreadthStrip,
  breadthTitleSentence,
  formatBreadthCluster,
  formatBreadthStatus,
} from "./MarketBreadthStrip";

const AS_OF = "2026-11-22T09:41:00+05:30";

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
    sma20: 90,
    sma50: 85,
    sma200: 70,
    perfW: 1,
    perf1m: 2,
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
    volume: 1200,
    avgVolume: 1000,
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

const ROWS: MarketRow[] = [
  row("AAA", { change: 2, close: 130, volume: 2000 }),
  row("BBB", { change: -1, close: 75, low52w: 75, volume: 1500 }),
  row("CCC", { change: 0 }),
  row("ETF", { etf: true, change: 9, close: 200 }),
];

afterEach(cleanup);

describe("MarketBreadthStrip", () => {
  test("renders the loaded-row breadth stats with the snapshot as-of time", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip rows={ROWS} asOf={AS_OF} isLoading={false} />
    ));

    const strip = screen.getByTestId("market-breadth");
    expect(strip).toBeInTheDocument();
    expect(screen.getByTestId("market-breadth-advances")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-declines")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-unchanged")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-new-highs")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-new-lows")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-up-volume")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-down-volume")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-avg")).toHaveTextContent("+0.33%");
    expect(screen.getByTestId("market-breadth-median")).toHaveTextContent("+0.00%");
    expect(screen.getByTestId("market-breadth-rows")).toHaveTextContent("4 (1 ETF excluded)");
    // AS_OF carries +05:30, so the canonical IST as-of is its own wall time
    // on any browser zone — never the browser-local rendering.
    expect(screen.getByTestId("market-breadth-as-of")).toHaveTextContent("as of 09:41");
    // The snapshot has no index row, so there is no Nifty chip to render.
    expect(screen.queryByTestId("market-breadth-index")).not.toBeInTheDocument();
  });

  test("a bare load shows only the loading state", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip rows={[]} asOf={null} isLoading />
    ));
    expect(screen.getByTestId("market-breadth-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("market-breadth-advances")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-breadth-empty")).not.toBeInTheDocument();
  });

  test("an empty snapshot shows a dash-style empty state, not zeroes", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip rows={[]} asOf={null} isLoading={false} />
    ));
    expect(screen.getByTestId("market-breadth-empty-text")).toHaveTextContent(
      "No rows loaded — breadth unavailable",
    );
    expect(screen.queryByTestId("market-breadth-advances")).not.toBeInTheDocument();
  });

  test("an undefined rows prop renders the empty state instead of reading length on undefined", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip rows={undefined as unknown as MarketRow[]} asOf={null} isLoading={false} />
    ));
    expect(screen.getByTestId("market-breadth-empty-text")).toHaveTextContent(
      "No rows loaded — breadth unavailable",
    );
    expect(screen.queryByTestId("market-breadth-advances")).not.toBeInTheDocument();
  });

  test("poor field coverage shows dashes and an explicit coverage note", () => {
    const thin = ROWS.map((item) =>
      row(item.symbol, {
        ...item,
        high52w: null,
        low52w: null,
        to52wHighPct: null,
        from52wLowPct: null,
        volume: null,
        avgVolume: null,
      }),
    );
    renderWithProviders(() => (
      <MarketBreadthStrip rows={thin} asOf={AS_OF} isLoading={false} />
    ));

    expect(screen.getByTestId("market-breadth-new-highs")).toHaveTextContent("—");
    expect(screen.getByTestId("market-breadth-new-lows")).toHaveTextContent("—");
    expect(screen.getByTestId("market-breadth-up-volume")).toHaveTextContent("—");
    expect(screen.getByTestId("market-breadth-down-volume")).toHaveTextContent("—");
    const note = screen.getByTestId("market-breadth-coverage");
    expect(note).toHaveTextContent(`need ≥${Math.round(BREADTH_MIN_COVERAGE * 100)}%`);
    expect(note).toHaveTextContent("52W highs");
    expect(note).toHaveTextContent("volume");
  });

  test("keeps one compact scrolling strip with no page-level overflow", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip rows={ROWS} asOf={AS_OF} isLoading={false} />
    ));
    const strip = screen.getByTestId("market-breadth");
    expect(strip).toHaveClass("flex-shrink-0");
    expect(strip).toHaveClass("min-w-0");
    const scroller = strip.querySelector(".overflow-x-auto");
    expect(scroller).not.toBeNull();
    expect(scroller).toHaveClass("whitespace-nowrap");
  });

  test("the scrolling strip is one keyboard stop with a visible focus ring", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip rows={ROWS} asOf={AS_OF} isLoading={false} />
    ));
    const scroller = screen.getByTestId("market-breadth").querySelector(".overflow-x-auto");
    expect(scroller).toHaveAttribute("tabindex", "0");
    expect(scroller).toHaveAttribute("role", "group");
    expect(scroller).toHaveAttribute("aria-label", "Market breadth statistics");
    expect(scroller).toHaveClass("focus-visible:ring-1", "focus-visible:ring-fin-primary");
  });

  test("a missing as-of timestamp is shown as a dash, never Invalid Date", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip rows={ROWS} asOf={null} isLoading={false} />
    ));
    const asOf = screen.getByTestId("market-breadth-as-of");
    expect(asOf).toHaveTextContent("as of —");
    expect(asOf).not.toHaveTextContent("Invalid");
  });

  test("F6: exactly one scroll cue appears when stats overflow, and none when they fit", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip rows={ROWS} asOf={AS_OF} isLoading={false} />
    ));
    const strip = screen.getByTestId("market-breadth");
    const scroller = strip.querySelector<HTMLElement>(".overflow-x-auto")!;
    const setMetrics = (scrollWidth: number, clientWidth: number, scrollLeft = 0) => {
      Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: scrollWidth });
      Object.defineProperty(scroller, "clientWidth", { configurable: true, value: clientWidth });
      Object.defineProperty(scroller, "scrollLeft", {
        configurable: true,
        writable: true,
        value: scrollLeft,
      });
      window.dispatchEvent(new Event("resize"));
    };

    expect(screen.queryByTestId("market-breadth-scroll")).toBeNull();
    setMetrics(720, 360);
    const cues = screen.getAllByTestId("market-breadth-scroll");
    expect(cues).toHaveLength(1);
    expect(cues[0]).toHaveAttribute("aria-label", "Scroll breadth stats");
    expect(cues[0]).toHaveAttribute("tabindex", "-1");
    // Pointer accelerator for the focusable scroller: keep the xs 24px floor.
    expect(cues[0]).toHaveClass("size-6");

    fireEvent.click(cues[0]!);
    expect(scroller.scrollLeft).toBeGreaterThan(0);
    setMetrics(720, 360, 720 - 360);
    expect(screen.queryByTestId("market-breadth-scroll")).toBeNull();
    setMetrics(360, 360);
    expect(screen.queryByTestId("market-breadth-scroll")).toBeNull();
  });

  test("F6: re-measures when rows load after mount, without a resize or scroll event", async () => {
    const [rows, setRows] = createSignal<MarketRow[]>([]);
    const [loading, setLoading] = createSignal(true);
    renderWithProviders(() => (
      <MarketBreadthStrip rows={rows()} asOf={AS_OF} isLoading={loading()} />
    ));
    expect(screen.getByTestId("market-breadth-loading")).toBeInTheDocument();

    setRows(ROWS);
    setLoading(false);
    const scroller = screen
      .getByTestId("market-breadth")
      .querySelector<HTMLElement>(".overflow-x-auto")!;
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 720 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 360 });
    Object.defineProperty(scroller, "scrollLeft", { configurable: true, writable: true, value: 0 });
    setRows([...ROWS]);
    await Promise.resolve();

    expect(screen.getAllByTestId("market-breadth-scroll")).toHaveLength(1);
  });

  test("S1: the cue reserve keeps the trailing stat clear of the chevron", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip rows={ROWS} asOf={AS_OF} isLoading={false} />
    ));
    const scroller = screen
      .getByTestId("market-breadth")
      .querySelector<HTMLElement>(".overflow-x-auto")!;
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 720 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 360 });
    Object.defineProperty(scroller, "scrollLeft", { configurable: true, writable: true, value: 0 });
    window.dispatchEvent(new Event("resize"));

    expect(screen.getAllByTestId("market-breadth-scroll")).toHaveLength(1);
    expect(scroller).toHaveStyle({ "padding-right": "32px" });
    expect(scroller.parentElement).toHaveStyle({ "padding-right": "32px" });
    expect(scroller).toHaveClass("max-[899px]:gap-1");
  });
});

describe("breadth cluster short forms (§8.3)", () => {
  // UP: adv + new high (close 130 ≥ high 120); DOWN: dec + new low
  // (close 75 ≤ low 75); FLAT: unch. Time renders in IST (AS_OF is +05:30).
  const CLUSTER_ROWS: MarketRow[] = [
    row("UP", { change: 2, close: 130, volume: 2000 }),
    row("DOWN", { change: -1, close: 75, low52w: 75, volume: 1500 }),
    row("FLAT", { change: 0 }),
    row("ETF1", { etf: true, change: 9, close: 200 }),
  ];
  const time = "09:41";

  test("full form names Adv/Dec/NewH/NewL/Med + time; compact drops Med to arrows", () => {
    const b = computeMarketBreadth(CLUSTER_ROWS);
    expect(formatBreadthCluster(b, AS_OF, "full")).toBe(
      `Adv 1 · Dec 1 · NewH 1 · NewL 1 · Med +0.00% · ${time}`,
    );
    expect(formatBreadthCluster(b, AS_OF, "compact")).toBe(`1▲ 1▼ · NH 1 · NL 1 · ${time}`);
    // Labelled loaded-row count segment (toolbar count hides <640px): a bare
    // `4 ·` reads as a stray fragment next to the as-of time.
    expect(formatBreadthStatus(b, AS_OF)).toBe(`1▲ 1▼ · NH 1 · NL 1 · 4 rows · ${time}`);
  });

  test("title sentence carries Unch/Avg/placement/Rows + ETF exclusion (M15)", () => {
    const title = breadthTitleSentence(computeMarketBreadth(CLUSTER_ROWS), AS_OF);
    expect(title).toContain("Unchanged 1");
    expect(title).toContain("Avg +0.33%");
    expect(title).toContain("New highs 1");
    expect(title).toContain("Rows 4 (1 ETFs excluded)");
    expect(title).toContain(`as of ${time}`);
  });

  test("thin coverage reads as dashes in cluster forms, explained in the title", () => {
    const thin = computeMarketBreadth([row("A", { change: null, high52w: null, low52w: null, volume: null })]);
    expect(formatBreadthCluster(thin, AS_OF, "compact")).toContain("—▲");
    expect(breadthTitleSentence(thin, AS_OF)).toContain("Low field coverage");
  });

  test("cluster variant renders one line under the preserved root testid", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip variant="cluster" form="compact" rows={CLUSTER_ROWS} asOf={AS_OF} />
    ));
    const root = screen.getByTestId("market-breadth");
    expect(root).toHaveAttribute("role", "region");
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("1▲ 1▼");
    expect(root.title).toContain("Unchanged 1");
    // No strip stat testids in cluster form.
    expect(screen.queryByTestId("market-breadth-advances")).toBeNull();
  });

  test("cluster text truncates inside its band instead of hard-clipping mid-glyph", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip variant="cluster" form="compact" rows={CLUSTER_ROWS} asOf={AS_OF} />
    ));
    const root = screen.getByTestId("market-breadth");
    // The band owns overflow (overflow-hidden Paper / command-bar slot): the
    // cluster must be allowed to shrink and ellipsis-truncate, never sit at
    // flex-shrink-0 and clip a field mid-glyph at the band edge. The full
    // sentence stays in the title either way.
    expect(root.className).not.toContain("flex-shrink-0");
    expect(root.className).toContain("min-w-0");
    const text = screen.getByTestId("market-breadth-cluster-text");
    expect(text.className).toContain("truncate");
    expect(text.className).toContain("min-w-0");
    expect(root.title).toContain("Advances 1");
  });
});
