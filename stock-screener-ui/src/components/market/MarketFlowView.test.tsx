// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";

// The bars are canvas now: stub the shared host (role/label/tabIndex mirror
// the real EChartsHost) and assert the option shape in the .option.test file.
vi.mock("@/components/charts/EChartsHost", () => ({
  EChartsHost: (props: any) => (
    <div
      data-testid={props["data-testid"]}
      role="img"
      aria-label={props.label}
      tabIndex={0}
      style={props.style}
    />
  ),
}));
import type { MarketRow } from "@/types/marketScreener";
import type { MarketSnapshotAggregates } from "./marketTreemap";
import { formatAmount, MarketFlowView, sectorFlowFromAggregates } from "./MarketFlowView";

const blank: MarketRow = {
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

const row = (symbol: string, overrides: Partial<MarketRow>): MarketRow => ({
  ...blank,
  symbol,
  name: symbol,
  ...overrides,
});

// Rows that would aggregate completely differently if the client recomputed:
// Alpha +3000 signed, Beta −1000, plus an Unclassified tail.
const ROWS: MarketRow[] = [
  row("A1", { sector: "Alpha", change: 1, valueTraded: 1000, close: 100 }),
  row("A2", { sector: "Alpha", change: 99, valueTraded: 1000, close: 100 }),
  row("A3", { sector: "Alpha", change: 2, valueTraded: 1000, close: 100 }),
  row("B1", { sector: "Beta", change: -1, valueTraded: 500, close: 100 }),
  row("B2", { sector: "Beta", change: -3, valueTraded: 500, close: 100 }),
  row("C1", { sector: null, change: -0.5, valueTraded: 100, close: 100 }),
];

// Backend universe-level aggregates, deliberately unlike any row computation:
// Gamma leads turnover with a large outflow the rows never show.
const AGGREGATES: MarketSnapshotAggregates = {
  sector_flow: [
    {
      sector: "Gamma",
      turnover: 9000,
      signed_turnover: -7777,
      median_change: -4.25,
      advances: 2,
      declines: 9,
      missing: 3,
      members: 11,
    },
    {
      sector: "Alpha",
      turnover: 4000,
      signed_turnover: 1234,
      median_change: 0.75,
      advances: 5,
      declines: 1,
      missing: 0,
    },
    {
      sector: "Beta",
      turnover: 1000,
      signed_turnover: -100,
      median_change: -0.5,
      advances: 0,
      declines: 2,
      missing: 1,
      members: 2,
    },
  ],
};

const renderView = (rows: MarketRow[], aggregates: MarketSnapshotAggregates | null = AGGREGATES) => {
  renderWithProviders(() => (
    <MarketFlowView rows={rows} currency="INR" aggregates={aggregates} />
  ));
};

afterEach(cleanup);

describe("MarketFlowView — aggregate consumption", () => {
  test("maps sector_flow rows and sorts by turnover (presentation only)", () => {
    const groups = sectorFlowFromAggregates(AGGREGATES.sector_flow);
    expect(groups.map((g) => g.sector)).toEqual(["Gamma", "Alpha", "Beta"]);
    expect(groups[0]).toMatchObject({
      sector: "Gamma",
      members: 11,
      turnover: 9000,
      signedTurnover: -7777,
      change: -4.25,
      advances: 2,
      declines: 9,
      missingTurnover: 3,
    });
    // No member count shipped -> null, never a recomputed count.
    expect(groups[1]!.members).toBeNull();
  });

  test("absent aggregates yield no groups — rows are never re-aggregated", () => {
    expect(sectorFlowFromAggregates(null)).toHaveLength(0);
    expect(sectorFlowFromAggregates(undefined)).toHaveLength(0);
    expect(sectorFlowFromAggregates([])).toHaveLength(0);
  });
});

describe("MarketFlowView — render", () => {
  test("renders the aggregate summary, bars and top lists", () => {
    renderView(ROWS);
    expect(screen.getByTestId("market-flow-summary")).toBeInTheDocument();
    // −7777 + 1234 − 100 from the aggregates; the rows would give +1900.
    expect(screen.getByTestId("market-flow-total-signed")).toHaveTextContent(
      formatAmount(-6643, "INR", true),
    );
    expect(screen.getByTestId("market-flow-inflow-count")).toHaveTextContent("1");
    expect(screen.getByTestId("market-flow-outflow-count")).toHaveTextContent("2");
    expect(screen.getByTestId("market-flow-sector-coverage")).toHaveTextContent("3");
    expect(screen.getByTestId("market-flow-bars")).toBeInTheDocument();
    expect(screen.getByTestId("market-flow-legend")).toHaveTextContent("Inflow");
    expect(screen.getByTestId("market-flow-legend")).toHaveTextContent("Outflow");
    // Bars sort by signed turnover desc: Alpha (+1234) leads, Gamma (−7777) trails.
    expect(screen.getByTestId("market-flow-bar-0")).toHaveAttribute("data-sector", "Alpha");
    expect(screen.getByTestId("market-flow-bar-2")).toHaveAttribute("data-sector", "Gamma");
    expect(screen.getByTestId("market-flow-top-inflows")).toHaveTextContent("Alpha");
    expect(screen.getByTestId("market-flow-top-outflows")).toHaveTextContent("Gamma");
  });

  test("empty state when aggregates are absent, even with rows present", () => {
    renderView(ROWS, null);
    expect(screen.getByTestId("market-flow-empty")).toHaveTextContent(
      "No sector data in the current filter.",
    );
    expect(screen.queryByTestId("market-flow-bars")).not.toBeInTheDocument();
  });

  test("empty state with no rows and no aggregates", () => {
    renderView([], null);
    expect(screen.getByTestId("market-flow-empty")).toBeInTheDocument();
  });

  test("keyboard/aria fallback: focusable canvas image plus sr-only bar list", () => {
    renderView(ROWS);
    const chart = screen.getByTestId("market-flow-bars");
    expect(chart).toHaveAttribute("tabindex", "0");
    expect(chart).toHaveAttribute("role", "img");
    expect(chart.getAttribute("aria-label") ?? "").toContain("Alpha");
    // Per-bar text equivalents live in the sr-only list (BarRace precedent).
    const bar = screen.getByTestId("market-flow-bar-0");
    expect(bar).toHaveAttribute("title");
    expect(bar).toHaveAttribute("aria-label");
    expect(screen.getByTestId("market-flow-bar-name-0")).toHaveTextContent("Alpha");
    expect(screen.getByTestId("market-flow-bar-meta-0")).toHaveTextContent(formatAmount(1234, "INR", true));
    fireEvent.keyDown(chart, { key: "Enter" });
  });

  test("css keeps the 12px type floor and the 8pt gap rhythm", () => {
    renderView(ROWS);
    const css = screen.getByTestId("market-flow-css").textContent ?? "";
    expect(css).not.toMatch(/font-size:\s*11px/);
    expect(css).not.toMatch(/gap:\s*6px/);
  });

  test("sector-only surfaces render no per-symbol logos", () => {
    renderView(ROWS);
    // Every surface here is a sector aggregate (bars, summary, top lists);
    // none has a single symbol, so no row's logo is borrowed for a sector.
    expect(document.querySelector('[data-testid="symbol-avatar"]')).toBeNull();
    expect(document.querySelector('img[src*="/api/logos"]')).toBeNull();
    expect(screen.getByTestId("market-flow-bar-0")).toHaveAttribute("data-sector", "Alpha");
  });

  test("hover tooltip contains required fields from the aggregate row", () => {
    renderView(ROWS);
    // Gamma is the trailing bar (largest outflow) under signed-descending order.
    const bar = screen.getByTestId("market-flow-bar-2");
    const title = bar.getAttribute("title") ?? "";
    expect(title).toContain("Gamma");
    expect(title).toContain("signed turnover");
    expect(title).toContain("median change");
    expect(title).toContain("advances");
    expect(title).toContain("missing turnover");
    expect(title).toContain("3 missing turnover");
  });
});
