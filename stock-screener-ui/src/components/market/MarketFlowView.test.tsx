// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import type { MarketRow } from "@/types/marketScreener";
import { aggregateSectorFlow, formatAmount, MarketFlowView } from "./MarketFlowView";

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

const ROWS: MarketRow[] = [
  row("A1", { sector: "Alpha", change: 1, valueTraded: 1000, close: 100 }),
  row("A2", { sector: "Alpha", change: 99, valueTraded: 1000, close: 100 }),
  row("A3", { sector: "Alpha", change: 2, valueTraded: 1000, close: 100 }),
  row("B1", { sector: "Beta", change: -1, valueTraded: 500, close: 100 }),
  row("B2", { sector: "Beta", change: -3, valueTraded: 500, close: 100 }),
  row("C1", { sector: null, change: -0.5, valueTraded: 100, close: 100 }),
];

const renderView = (rows: MarketRow[]) => {
  renderWithProviders(() => (
    <MarketFlowView rows={rows} currency="INR" />
  ));
};

afterEach(cleanup);

describe("MarketFlowView — aggregation", () => {
  test("aggregates sectors and sorts by turnover", () => {
    const groups = aggregateSectorFlow(ROWS);
    expect(groups.map((g) => g.sector)).toEqual(["Alpha", "Beta", "Unclassified"]);
    expect(groups[0]).toMatchObject({ sector: "Alpha", members: 3, turnover: 3000, signedTurnover: 3000 });
    expect(groups[1]).toMatchObject({ sector: "Beta", members: 2, turnover: 1000, signedTurnover: -1000 });
  });

  test("empty input yields no groups", () => {
    expect(aggregateSectorFlow([])).toHaveLength(0);
    expect(aggregateSectorFlow(null)).toHaveLength(0);
  });
});

describe("MarketFlowView — render", () => {
  test("renders summary, bars and top lists", () => {
    renderView(ROWS);
    expect(screen.getByTestId("market-flow-summary")).toBeInTheDocument();
    expect(screen.getByTestId("market-flow-total-signed")).toHaveTextContent(formatAmount(1900, "INR", true));
    expect(screen.getByTestId("market-flow-inflow-count")).toHaveTextContent("1");
    expect(screen.getByTestId("market-flow-outflow-count")).toHaveTextContent("2");
    expect(screen.getByTestId("market-flow-sector-coverage")).toHaveTextContent("3");
    expect(screen.getByTestId("market-flow-bars")).toBeInTheDocument();
    expect(screen.getByTestId("market-flow-bar-0")).toBeInTheDocument();
    expect(screen.getByTestId("market-flow-top-inflows")).toBeInTheDocument();
    expect(screen.getByTestId("market-flow-top-outflows")).toBeInTheDocument();
  });

  test("empty state", () => {
    renderView([]);
    expect(screen.getByTestId("market-flow-empty")).toHaveTextContent("No sector data in the current filter.");
  });

  test("keyboard/aria fallback on bar rows", () => {
    renderView(ROWS);
    const bar = screen.getByTestId("market-flow-bar-0");
    expect(bar).toHaveAttribute("tabindex", "0");
    expect(bar).toHaveAttribute("role", "listitem");
    expect(bar).toHaveAttribute("title");
    fireEvent.keyDown(bar, { key: "Enter" });
  });

  test("css keeps the 12px type floor and the 8pt gap rhythm", () => {
    renderView(ROWS);
    const css = screen.getByTestId("market-flow-css").textContent ?? "";
    expect(css).not.toMatch(/font-size:\s*11px/);
    expect(css).not.toMatch(/gap:\s*6px/);
  });

  test("hover tooltip contains required fields", () => {
    renderView(ROWS);
    const bar = screen.getByTestId("market-flow-bar-1");
    const title = bar.getAttribute("title") ?? "";
    expect(title).toContain("signed turnover");
    expect(title).toContain("median change");
    expect(title).toContain("advances");
    expect(title).toContain("missing turnover");
  });
});
