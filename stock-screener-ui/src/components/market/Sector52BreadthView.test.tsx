// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { RouterContext } from "@solidjs/router";
import { UIProvider } from "@/ui";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { parseColor } from "@/utils/contrast";
import { VIZ_SCALE_PNL } from "@/ui/palette";
import type { MarketRow } from "@/types/marketScreener";
import type { MarketSnapshotAggregates } from "./marketTreemap";
import {
  breadthBarColor,
  Sector52BreadthView,
  sectorBreadthExtent,
  sectorBreadthFromAggregates,
  sortSectorBreadth,
} from "./Sector52BreadthView";

const EMPTY_ROW: MarketRow = {
  symbol: "",
  name: "",
  sector: null,
  exchange: "NSE",
  close: 100,
  change: null,
  relativeVolume: null,
  marketCapCr: null,
  capTier: null,
  rsi: null,
  adx: null,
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
  fno: false,
  etf: false,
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
};

const row = (overrides: Partial<MarketRow>): MarketRow => ({ ...EMPTY_ROW, ...overrides });

/**
 * Contradictory rows (Alpha 2/3 near high, Beta 1/3): recomputing from
 * these gives different shares/order than the aggregates below, so every
 * rendered bar proves it consumed `aggregates.sector_52w`, not the rows.
 */
const ROWS = [
  row({ symbol: "A1", sector: "Alpha", change: 1, to52wHighPct: -2, from52wLowPct: 5 }),
  row({ symbol: "A2", sector: "Alpha", change: -1, to52wHighPct: -7, from52wLowPct: 20 }),
  row({ symbol: "A3", sector: "Alpha", change: 3, to52wHighPct: -4, from52wLowPct: 30 }),
  row({ symbol: "B1", sector: "Beta", change: 0.5, to52wHighPct: -1, from52wLowPct: 8 }),
  row({ symbol: "B2", sector: "Beta", change: -0.5, to52wHighPct: -10, from52wLowPct: 9 }),
  row({ symbol: "B3", sector: "Beta", change: 2, to52wHighPct: -6, from52wLowPct: 12 }),
];

const AGGREGATE_ROWS = [
  { sector: "Alpha", n: 300, near_high_pct: 12.5, near_low_pct: 40, median_change: -0.75 },
  { sector: "Beta", n: 200, near_high_pct: 55, near_low_pct: 5, median_change: 2.25 },
];

const AGGREGATES: MarketSnapshotAggregates = { sector_52w: AGGREGATE_ROWS };

const renderView = (
  aggregates: MarketSnapshotAggregates | null | undefined = AGGREGATES,
  rows: MarketRow[] = ROWS,
  onSymbolClick = vi.fn(),
) => {
  renderWithProviders(() => (
    <Sector52BreadthView rows={rows} aggregates={aggregates} onSymbolClick={onSymbolClick} />
  ));
  return onSymbolClick;
};

afterEach(cleanup);

describe("Sector52BreadthView — 52-week breadth bars (backend aggregates)", () => {
  test("passthrough: shipped shares/n/median map verbatim, ranked by shipped near-high", () => {
    const breadth = sectorBreadthFromAggregates(AGGREGATES);
    expect(breadth.map((entry) => entry.sector)).toEqual(["Beta", "Alpha"]);
    expect(breadth[0]).toEqual({
      sector: "Beta",
      n: 200,
      nearHighPct: 55,
      nearLowPct: 5,
      medianChange: 2.25,
    });
    expect(breadth[1]).toEqual({
      sector: "Alpha",
      n: 300,
      nearHighPct: 12.5,
      nearLowPct: 40,
      medianChange: -0.75,
    });
    // Bare array and camelCase spellings parse identically.
    expect(sectorBreadthFromAggregates(AGGREGATE_ROWS)).toEqual(breadth);
    expect(
      sectorBreadthFromAggregates([
        { sector: "Beta", n: 200, nearHighPct: 55, nearLowPct: 5, medianChange: 2.25 },
      ]),
    ).toEqual([breadth[0]]);
  });

  test("parser hygiene: blank sectors and share-less rows are skipped, junk yields no rows", () => {
    const breadth = sectorBreadthFromAggregates([
      { sector: "  ", n: 9, near_high_pct: 90, near_low_pct: 90, median_change: 9 },
      { sector: "NoShare", n: 3, near_high_pct: null, near_low_pct: null, median_change: 1 },
      { sector: "OneSide", n: 4, near_high_pct: 25, near_low_pct: null, median_change: null },
      null,
      "junk",
    ]);
    expect(breadth).toEqual([
      { sector: "OneSide", n: 4, nearHighPct: 25, nearLowPct: 0, medianChange: null },
    ]);
    expect(sectorBreadthFromAggregates(null)).toEqual([]);
    expect(sectorBreadthFromAggregates(undefined)).toEqual([]);
    expect(sectorBreadthFromAggregates("junk")).toEqual([]);
  });

  test("renders one labelled bar per sector in shipped ranked order with both percentages and a numeric title", () => {
    renderView();
    const names = screen
      .getAllByTestId(/^sector-52w-row-/)
      .map((element) => element.getAttribute("data-testid"));
    expect(names).toEqual(["sector-52w-row-beta", "sector-52w-row-alpha"]);

    const alpha = screen.getByTestId("sector-52w-row-alpha");
    expect(alpha).toHaveTextContent("Alpha");
    expect(screen.getByTestId("sector-52w-pct-alpha")).toHaveTextContent("12.5%");
    expect(alpha).toHaveTextContent("300 · near-low 40.0%");
    expect(alpha.getAttribute("title")).toContain("near high 12.5%");
    expect(alpha.getAttribute("title")).toContain("near low 40.0%");
    expect(alpha.getAttribute("title")).toContain("median -0.75%");

    expect(screen.getByTestId("sector-52w-pct-beta")).toHaveTextContent("55.0%");
    expect(screen.getByTestId("sector-52w-row-beta")).toHaveTextContent("near-low 5.0%");
    expect(screen.getByTestId("sector-52w-breadth-count")).toHaveTextContent("2 sectors");
  });

  test("toggle switches the plotted measure and recolours bars green → red via VIZ_SCALE_PNL", () => {
    renderView();
    const bar = screen.getByTestId("sector-52w-bar-alpha");
    const nearHigh = parseColor(bar.style.getPropertyValue("background-color"));
    expect(nearHigh.g).toBeGreaterThan(nearHigh.r);

    const toggle = screen.getByTestId("sector-52w-breadth-toggle");
    fireEvent.click(toggle.querySelector('[data-value="low"]') as HTMLButtonElement);

    expect(screen.getByTestId("sector-52w-pct-alpha")).toHaveTextContent("40.0%");
    const nearLow = parseColor(bar.style.getPropertyValue("background-color"));
    expect(nearLow.r).toBeGreaterThan(nearLow.g);
    expect(breadthBarColor("high", 1)).toBe(VIZ_SCALE_PNL[8]);
    expect(breadthBarColor("low", 1)).toBe(VIZ_SCALE_PNL[0]);
  });

  test("one extreme sector caps the bar extent; an ordinary spread keeps the exact max", () => {
    const ordinary = Array.from({ length: 10 }, (_, index) => ({
      sector: `S${index}`,
      n: 10,
      nearHighPct: index + 1,
      nearLowPct: 5,
      medianChange: null,
    }));
    // No domination: the robust ceiling is the plain maximum.
    expect(sectorBreadthExtent(ordinary, "high")).toBe(10);
    const dominated = ordinary.map((entry, index) =>
      index === 0 ? { ...entry, nearHighPct: 100 } : entry,
    );
    // 10 ordinary sectors + one at 100 → ceiling lands on p90 (10), not 100.
    expect(sectorBreadthExtent(dominated, "high")).toBe(10);

    renderView({
      sector_52w: dominated.map((entry) => ({
        sector: entry.sector,
        n: entry.n,
        near_high_pct: entry.nearHighPct,
        near_low_pct: entry.nearLowPct,
      })),
    });
    expect(screen.getByTestId("sector-52w-breadth-scale-note")).toHaveTextContent(
      "scale capped at 10.0%",
    );
    // Printed share stays exact even where the drawn bar is clamped.
    expect(screen.getByTestId("sector-52w-pct-s0")).toHaveTextContent("100.0%");
    expect(screen.getByTestId("sector-52w-bar-s9").style.width).toBe("100.000%");
  });

  test("sortSectorBreadth ranks by the active share with sector-name tie-break, without mutating input", () => {
    const rows = [
      { sector: "Beta", n: 1, nearHighPct: 50, nearLowPct: 10, medianChange: null },
      { sector: "Alpha", n: 1, nearHighPct: 50, nearLowPct: 30, medianChange: null },
      { sector: "Gamma", n: 1, nearHighPct: 10, nearLowPct: 30, medianChange: null },
    ];
    expect(sortSectorBreadth(rows, "high").map((entry) => entry.sector)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);
    expect(sortSectorBreadth(rows, "low").map((entry) => entry.sector)).toEqual([
      "Alpha",
      "Gamma",
      "Beta",
    ]);
    expect(rows.map((entry) => entry.sector)).toEqual(["Beta", "Alpha", "Gamma"]);
  });

  test("near-low mode re-ranks rows by near-low desc (monotonic) and toggling back restores high order", () => {
    renderView();
    const rowOrder = () =>
      screen
        .getAllByTestId(/^sector-52w-row-/)
        .map((element) => element.getAttribute("data-testid"));
    const pctOrder = () =>
      screen
        .getAllByTestId(/^sector-52w-pct-/)
        .map((element) => Number.parseFloat(element.textContent ?? ""));

    expect(rowOrder()).toEqual(["sector-52w-row-beta", "sector-52w-row-alpha"]);
    expect(pctOrder()).toEqual([55, 12.5]);

    const toggle = screen.getByTestId("sector-52w-breadth-toggle");
    fireEvent.click(toggle.querySelector('[data-value="low"]') as HTMLButtonElement);
    expect(rowOrder()).toEqual(["sector-52w-row-alpha", "sector-52w-row-beta"]);
    expect(pctOrder()).toEqual([40, 5]);

    fireEvent.click(toggle.querySelector('[data-value="high"]') as HTMLButtonElement);
    expect(rowOrder()).toEqual(["sector-52w-row-beta", "sector-52w-row-alpha"]);
    expect(pctOrder()).toEqual([55, 12.5]);
  });

  test("a -0.001 median renders 0.00% in the row title, never -0.00%", () => {
    renderView({
      sector_52w: [
        { sector: "Flat", n: 10, near_high_pct: 20, near_low_pct: 5, median_change: -0.001 },
      ],
    });
    const title = screen.getByTestId("sector-52w-row-flat").getAttribute("title") ?? "";
    expect(title).toContain("median 0.00%");
    expect(title).not.toContain("-0.00%");
  });

  test("sector-aggregate rows render no company logo (no single symbol to brand)", () => {
    renderView();
    const breadth = screen.getByTestId("sector-52w-breadth");
    expect(breadth.querySelectorAll('[data-testid="symbol-avatar"]')).toHaveLength(0);
    expect(breadth.querySelectorAll("img")).toHaveLength(0);
    expect(screen.queryAllByTestId("symbol-avatar")).toHaveLength(0);
  });

  test("outside a Router the rows stay inert divs and never forward a sector name to onSymbolClick", () => {
    const onSymbolClick = renderView();
    const alpha = screen.getByTestId("sector-52w-row-alpha");
    expect(alpha.tagName).toBe("DIV");
    fireEvent.click(alpha);
    fireEvent.click(screen.getByTestId("sector-52w-bar-beta"));
    expect(onSymbolClick).not.toHaveBeenCalled();
  });

  test("inside a Router a row click (and Enter) navigates to the market screener seeded with the encoded sector", () => {
    const navigate = vi.fn();
    const onSymbolClick = vi.fn();
    render(() => (
      <RouterContext.Provider value={{ navigatorFactory: () => navigate } as never}>
        <UIProvider>
          <Sector52BreadthView
            rows={ROWS}
            aggregates={{
              sector_52w: [
                { sector: "Oil & Gas", n: 42, near_high_pct: 30, near_low_pct: 5, median_change: 1 },
              ],
            }}
            onSymbolClick={onSymbolClick}
          />
        </UIProvider>
      </RouterContext.Provider>
    ));

    const row = screen.getByTestId("sector-52w-row-oil-gas");
    expect(row.tagName).toBe("BUTTON");
    expect(row).toHaveClass("cursor-pointer");

    fireEvent.click(row);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/screener/market?sector=Oil%20%26%20Gas");
    // The drill is a sector navigation, never a symbol click.
    expect(onSymbolClick).not.toHaveBeenCalled();

    fireEvent.keyDown(row, { key: "Enter" });
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenLastCalledWith("/screener/market?sector=Oil%20%26%20Gas");
  });

  test("absent aggregates show the empty state even when rows carry data (no recompute fallback)", () => {
    renderView(null);
    const empty = screen.getByTestId("sector-52w-breadth-empty");
    expect(empty).toHaveTextContent("No 52-week breadth data.");
    expect(empty).toHaveClass("flex-none", "py-6");
    expect(empty).not.toHaveClass("flex-1", "min-h-0");
    expect(screen.queryAllByTestId(/^sector-52w-row-/)).toHaveLength(0);
  });

  test("a shipped null median reports no median, never a fabricated 0.00%", () => {
    const aggregates: MarketSnapshotAggregates = {
      sector_52w: [
        { sector: "Alpha", n: 2, near_high_pct: 100, near_low_pct: 0, median_change: null },
      ],
    };
    const breadth = sectorBreadthFromAggregates(aggregates);
    expect(breadth).toHaveLength(1);
    expect(breadth[0]!.medianChange).toBeNull();
    expect(breadth[0]!.nearHighPct).toBe(100);

    renderView(aggregates);
    const title = screen.getByTestId("sector-52w-row-alpha").getAttribute("title") ?? "";
    expect(title).toContain("median —");
    expect(title).not.toContain("median 0.00%");
    expect(screen.getByTestId("sector-52w-pct-alpha")).toHaveTextContent("100.0%");
    expect(document.body.textContent).not.toContain("NaN");
  });

  test("single-stock shipped sector in near-low mode renders an honest 0.0% with a zero-width bar", () => {
    renderView(
      {
        sector_52w: [
          { sector: "Solo", n: 1, near_high_pct: 100, near_low_pct: 0, median_change: 1 },
        ],
      },
      [
        ...ROWS,
        null as unknown as MarketRow,
        row({ symbol: "NOSEC", sector: null, change: 1, to52wHighPct: -1, from52wLowPct: 1 }),
      ],
    );
    expect(screen.getByTestId("sector-52w-breadth-count")).toHaveTextContent("1 sectors");
    expect(screen.getByTestId("sector-52w-pct-solo")).toHaveTextContent("100.0%");
    expect(screen.getByTestId("sector-52w-row-solo")).toHaveTextContent("n=1");

    fireEvent.click(
      screen.getByTestId("sector-52w-breadth-toggle").querySelector('[data-value="low"]') as HTMLButtonElement,
    );
    expect(screen.getByTestId("sector-52w-pct-solo")).toHaveTextContent("0.0%");
    expect(screen.getByTestId("sector-52w-bar-solo").style.width).toBe("0.000%");
    expect(document.body.innerHTML).not.toContain("NaN");
  });

  test("share-less aggregates yield no bars and no NaN anywhere in the DOM", () => {
    renderView({
      sector_52w: [
        { sector: "Alpha", n: 3, near_high_pct: null, near_low_pct: null, median_change: null },
      ],
    });
    expect(screen.queryAllByTestId(/^sector-52w-row-/)).toHaveLength(0);
    expect(screen.getByTestId("sector-52w-breadth-empty")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("NaN");
    expect(document.body.innerHTML).not.toContain("NaN");
  });
});

describe("Sector52BreadthView — narrow-viewport bar preservation", () => {
  test("sector label wraps inside its column instead of truncating at 390px", () => {
    renderView();
    const alpha = screen.getByTestId("sector-52w-row-alpha");
    const label = alpha.querySelector('[title="Alpha"]');
    expect(label).not.toBeNull();
    expect(label).toHaveClass("w-[96px]");
    expect(label).toHaveClass("sm:w-[140px]");
    expect(label).not.toHaveClass("truncate");
    expect(label).toHaveClass("whitespace-normal", "break-words");
    expect(label).toHaveAttribute("title", "Alpha");
    expect(label).toHaveTextContent("Alpha");
  });

  test("F3: n= and near-low share stay on screen at 390 on a second wrapped line", () => {
    renderView();
    const detail = screen.getByTestId("sector-52w-detail-alpha");
    expect(detail.className).not.toMatch(/\bhidden\b/);
    expect(detail).toHaveClass("basis-full", "sm:basis-auto");
    expect(detail).toHaveTextContent("n=300");
    expect(detail).toHaveTextContent("near-low 40.0%");
    expect(screen.getByTestId("sector-52w-row-alpha")).toHaveClass("flex-wrap");
    expect(detail).toHaveAttribute("title");
    expect(detail.getAttribute("title")).toContain("near low 40.0%");
  });

  test("the bar keeps a minimum width so it cannot collapse at 390px", () => {
    renderView();
    const barWrap = screen.getByTestId("sector-52w-bar-alpha").parentElement;
    expect(barWrap).not.toBeNull();
    expect(barWrap).toHaveClass("flex-1");
    expect(barWrap).toHaveClass("min-w-[48px]");
    expect(barWrap).not.toHaveClass("min-w-0");
  });

  test("the toolbar never clips its controls", () => {
    renderView();
    const toolbar = screen.getByTestId("sector-52w-breadth-toolbar");
    expect(toolbar).not.toHaveClass("overflow-hidden");
  });

  test("segment labels use the short form and keep cutoffs in the group aria-label", () => {
    renderView();
    const toggle = screen.getByTestId("sector-52w-breadth-toggle");
    const visibleLabels = Array.from(toggle.querySelectorAll("button")).map(
      (button) => button.textContent,
    );
    expect(visibleLabels).toEqual(["Near high", "Near low"]);
    expect(toggle.getAttribute("aria-label")).toContain("≤5%");
    expect(toggle.getAttribute("aria-label")).toContain("≤10%");
    expect(document.body.textContent).not.toContain("Near high (≤5%)");
  });
});
