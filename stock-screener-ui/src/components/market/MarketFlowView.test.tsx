// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { createSignal } from "solid-js";

// Every option the host is handed, in order: an identical poll must add none.
const hostOptions = vi.hoisted(() => ({ values: [] as unknown[] }));

// The bars are canvas now: stub the shared host (role/label/tabIndex mirror
// the real EChartsHost) and assert the option shape in the .option.test file.
vi.mock("@/components/charts/EChartsHost", async () => {
  const { createEffect, on } = await import("solid-js");
  return {
    EChartsHost: (props: any) => {
      createEffect(on(props.option, (value: unknown) => hostOptions.values.push(value)));
      return (
        <div
          data-testid={props["data-testid"]}
          role="img"
          aria-label={props.label}
          tabIndex={0}
          style={props.style}
        />
      );
    },
  };
});
import type { MarketRow } from "@/types/marketScreener";
import type { MarketSnapshotAggregates } from "./marketTreemap";
import {
  flowTooltip,
  formatAmount,
  MarketFlowView,
  sectorFlowFromAggregates,
  sectorFlowFromRows,
} from "./MarketFlowView";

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
      positive_turnover: 611.5,
      negative_turnover: 8388.5,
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
      positive_turnover: 2617,
      negative_turnover: 1383,
      median_change: 0.75,
      advances: 5,
      declines: 1,
      missing: 0,
    },
    {
      sector: "Beta",
      turnover: 1000,
      signed_turnover: -100,
      positive_turnover: 450,
      negative_turnover: 550,
      median_change: -0.5,
      advances: 0,
      declines: 2,
      missing: 1,
      members: 2,
    },
  ],
};

const renderView = (
  rows: MarketRow[],
  aggregates: MarketSnapshotAggregates | null = AGGREGATES,
  hasActiveFilters?: boolean,
) => {
  renderWithProviders(() => (
    <MarketFlowView
      rows={rows}
      currency="INR"
      aggregates={aggregates}
      hasActiveFilters={hasActiveFilters}
    />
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
      positiveTurnover: 611.5,
      negativeTurnover: 8388.5,
      change: -4.25,
      advances: 2,
      declines: 9,
      missingTurnover: 3,
    });
    // No member count shipped -> null, never a recomputed count.
    expect(groups[1]!.members).toBeNull();
  });

  test("absent legs fall back to (turnover ± signed) / 2 (cache-window derivation)", () => {
    const groups = sectorFlowFromAggregates([
      { sector: "Gamma", turnover: 9000, signed_turnover: -7777 },
      { sector: "Alpha", turnover: 4000, signed_turnover: 1234 },
    ]);
    const gamma = groups.find((g) => g.sector === "Gamma")!;
    expect(gamma.positiveTurnover).toBeCloseTo(611.5);
    expect(gamma.negativeTurnover).toBeCloseTo(8388.5);
    const alpha = groups.find((g) => g.sector === "Alpha")!;
    expect(alpha.positiveTurnover).toBe(2617);
    expect(alpha.negativeTurnover).toBe(1383);
    // Shipped legs win over the derivation when present.
    const shipped = sectorFlowFromAggregates([
      { sector: "Zero", turnover: 1000, signed_turnover: 0, positive_turnover: 300, negative_turnover: 300 },
    ]);
    expect(shipped[0]!.positiveTurnover).toBe(300);
    expect(shipped[0]!.negativeTurnover).toBe(300);
  });

  test("absent aggregates yield no groups — rows are never re-aggregated", () => {
    expect(sectorFlowFromAggregates(null)).toHaveLength(0);
    expect(sectorFlowFromAggregates(undefined)).toHaveLength(0);
    expect(sectorFlowFromAggregates([])).toHaveLength(0);
  });
});

describe("MarketFlowView — sectorFlowFromRows parity with backend _sector_flow", () => {
  // Hand-computed against snapshot.py `_sector_flow` / `_median_field`:
  // valueTraded wins, volume*close is the fallback, both missing counts
  // missing, change 0 is neither advance nor decline, non-finite change
  // rows are skipped entirely, blank sector is Unclassified.
  const FLOW_ROWS: MarketRow[] = [
    row("A1", { sector: " Alpha ", change: 2, valueTraded: 1000, volume: 999, close: 999 }),
    row("A2", { sector: "Alpha", change: -1, valueTraded: null, volume: 10, close: 50 }),
    row("A3", { sector: "Alpha", change: 0, valueTraded: null, volume: null, close: 100 }),
    row("A4", { sector: "Alpha", change: 4, valueTraded: null, volume: 10, close: null }),
    row("B1", { sector: "Beta", change: -2, valueTraded: 2000, close: 100 }),
    row("B2", { sector: "Beta", change: -6, valueTraded: 1000, close: 100 }),
    row("C1", { sector: "   ", change: 3, valueTraded: 500, close: 100 }),
    row("C2", { sector: null, change: -3, valueTraded: null, volume: 5, close: 20 }),
    row("D1", { sector: "Delta", change: 1, valueTraded: 600, close: 100 }),
    row("X1", { sector: "Alpha", change: Number.NaN, valueTraded: 99999, close: 100 }),
    row("X2", { sector: "Beta", change: null, valueTraded: 88888, close: 100 }),
  ];

  test("groups mirror the backend formula exactly, incl. even-count median and tie ordering", () => {
    expect(sectorFlowFromRows(FLOW_ROWS)).toEqual([
      // Beta: 2000+1000 traded, both declines, median (-6 + -2)/2 = -4.
      {
        sector: "Beta",
        members: 2,
        turnover: 3000,
        signedTurnover: -3000,
        positiveTurnover: 0,
        negativeTurnover: 3000,
        change: -4,
        advances: 0,
        declines: 2,
        missingTurnover: 0,
      },
      // Alpha: 1000 + 10*50 traded; A3/A4 missing; median of [2,-1,0,4] = (0+2)/2 = 1.
      {
        sector: "Alpha",
        members: 4,
        turnover: 1500,
        signedTurnover: 500,
        positiveTurnover: 1000,
        negativeTurnover: 500,
        change: 1,
        advances: 2,
        declines: 1,
        missingTurnover: 2,
      },
      // Delta ties Unclassified on turnover 600 and wins the sector-asc tie-break.
      {
        sector: "Delta",
        members: 1,
        turnover: 600,
        signedTurnover: 600,
        positiveTurnover: 600,
        negativeTurnover: 0,
        change: 1,
        advances: 1,
        declines: 0,
        missingTurnover: 0,
      },
      // Blank/null sectors fold into Unclassified: 500 + 5*20, median (-3+3)/2 = 0.
      {
        sector: "Unclassified",
        members: 2,
        turnover: 600,
        signedTurnover: 400,
        positiveTurnover: 500,
        negativeTurnover: 100,
        change: 0,
        advances: 1,
        declines: 1,
        missingTurnover: 0,
      },
    ]);
  });

  test("absent or empty rows yield no groups", () => {
    expect(sectorFlowFromRows(null)).toEqual([]);
    expect(sectorFlowFromRows(undefined)).toEqual([]);
    expect(sectorFlowFromRows([])).toEqual([]);
  });

  test("legs: zero-change traded value is in turnover but neither leg; missing traded adds no leg", () => {
    const groups = sectorFlowFromRows([
      row("A1", { sector: "Alpha", change: 1, valueTraded: 100, close: 100 }),
      row("A2", { sector: "Alpha", change: -1, valueTraded: 40, close: 100 }),
      row("A3", { sector: "Alpha", change: 0, valueTraded: 70, close: 100 }),
      row("A4", { sector: "Alpha", change: 2, valueTraded: null, volume: null, close: null }),
      row("A5", { sector: "Alpha", change: Number.NaN, valueTraded: 999, close: 100 }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      sector: "Alpha",
      members: 4,
      turnover: 210,
      signedTurnover: 60,
      positiveTurnover: 100,
      negativeTurnover: 40,
      missingTurnover: 1,
    });
  });
});

describe("MarketFlowView — render", () => {
  test("renders header totals and bars, without stat cards, legend or top lists", () => {
    renderView(ROWS);
    expect(screen.getByTestId("market-flow-view")).toBeInTheDocument();
    expect(screen.getByTestId("market-flow-title")).toHaveTextContent(
      "Money flow — signed turnover by sector",
    );
    expect(screen.getByTestId("money-flow-mode")).toHaveAttribute("aria-label", "Money flow mode");
    expect(screen.getByTestId("market-flow-definition")).toHaveTextContent(
      "Signed turnover = Σ traded value × sign(day change) — proxy, not fund flows",
    );
    // −7777 + 1234 − 100 from the aggregates; the rows would give +1900.
    expect(screen.getByTestId("market-flow-count")).toHaveTextContent(
      `Net ${formatAmount(-6643, "INR", true)} · 1 in / 2 out · 3 sectors`,
    );
    expect(screen.queryByTestId("market-flow-summary")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-total-signed")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-inflow-count")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-outflow-count")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-sector-coverage")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-legend")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-lists")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-top-inflows")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-top-outflows")).not.toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toContain("Top 5 inflows");
    expect(document.body.textContent ?? "").not.toContain("Top 5 outflows");
    expect(document.body.textContent ?? "").not.toContain("Total signed turnover (proxy)");
    expect(document.body.textContent ?? "").not.toContain("Sector coverage");
    expect(screen.getByTestId("market-flow-bars")).toBeInTheDocument();
    // Bars sort by signed turnover desc: Alpha (+1234) leads, Gamma (−7777) trails.
    expect(screen.getByTestId("market-flow-bar-0")).toHaveAttribute("data-sector", "Alpha");
    expect(screen.getByTestId("market-flow-bar-2")).toHaveAttribute("data-sector", "Gamma");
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

  test("filtered: groups come from rows even when aggregates differ, with disclosure note", () => {
    renderView(ROWS, AGGREGATES, true);
    // Rows aggregate to Alpha +3000 / Beta −1000 / Unclassified −100 = +1900;
    // the aggregates would give −6643 with Gamma leading turnover.
    expect(screen.getByTestId("market-flow-count")).toHaveTextContent(
      `Net ${formatAmount(1900, "INR", true)} · 1 in / 2 out · 3 sectors`,
    );
    expect(screen.getByTestId("market-flow-bar-0")).toHaveAttribute("data-sector", "Alpha");
    expect(screen.getByTestId("market-flow-bar-2")).toHaveAttribute("data-sector", "Beta");
    expect(document.body.textContent ?? "").not.toContain("Gamma");
    expect(screen.getByTestId("market-flow-filtered-note")).toHaveTextContent(
      "Filtered subset · 6 stocks",
    );
  });

  test("unfiltered (explicit false): aggregates win and no disclosure note", () => {
    renderView(ROWS, AGGREGATES, false);
    expect(screen.getByTestId("market-flow-count")).toHaveTextContent(
      `Net ${formatAmount(-6643, "INR", true)} · 1 in / 2 out · 3 sectors`,
    );
    expect(screen.queryByTestId("market-flow-filtered-note")).not.toBeInTheDocument();
  });

  test("filtered with no rows: honest empty state and no disclosure note", () => {
    renderView([], AGGREGATES, true);
    expect(screen.getByTestId("market-flow-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-filtered-note")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-flow-bars")).not.toBeInTheDocument();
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

  test("css keeps only the chart container styles and the 12px type floor", () => {
    renderView(ROWS);
    const css = screen.getByTestId("market-flow-css").textContent ?? "";
    expect(css).toContain(".mf-chart");
    expect(css).toContain("flex: 1");
    expect(css).not.toContain(".mf-stat");
    expect(css).not.toContain(".mf-summary");
    expect(css).not.toContain(".mf-legend");
    expect(css).not.toContain(".mf-lists");
    expect(css).not.toContain(".mf-list");
    expect(css).not.toMatch(/font-size:\s*11px/);
    expect(css).not.toMatch(/gap:\s*6px/);
  });

  test("sector-only surfaces render no per-symbol logos", () => {
    renderView(ROWS);
    // Every surface here is a sector aggregate (header totals, bars);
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
    expect(title).toContain(`turnover ${formatAmount(9000, "INR")}`);
    expect(title).toContain("median change");
    expect(title).toContain("advances");
    expect(title).toContain("missing turnover");
    expect(title).toContain("3 missing turnover");
  });

  test("mode switch: Inflow re-sorts by advancers' turnover with magnitude title and header total", () => {
    renderView(ROWS);
    fireEvent.click(within(screen.getByTestId("money-flow-mode")).getByText("Inflow"));
    expect(screen.getByTestId("market-flow-title")).toHaveTextContent(
      "Money flow — advancers' turnover (magnitude)",
    );
    expect(screen.getByTestId("market-flow-definition")).toHaveTextContent(
      "Inflow = advancers' traded value",
    );
    expect(screen.getByTestId("market-flow-definition")).toHaveTextContent("proxy, not fund flows");
    // Header total is the mode total (611.5 + 2617 + 450), not net −6643.
    expect(screen.getByTestId("market-flow-count")).toHaveTextContent(
      `Inflow ${formatAmount(3678.5, "INR")} · 1 in / 2 out · 3 sectors`,
    );
    // Positive-leg desc: Alpha 2617, Gamma 611.5, Beta 450.
    expect(screen.getByTestId("market-flow-bar-0")).toHaveAttribute("data-sector", "Alpha");
    expect(screen.getByTestId("market-flow-bar-1")).toHaveAttribute("data-sector", "Gamma");
    expect(screen.getByTestId("market-flow-bar-2")).toHaveAttribute("data-sector", "Beta");
    expect(screen.getByTestId("market-flow-bar-meta-0").textContent?.trim()).toContain(
      formatAmount(2617, "INR"),
    );
    expect(screen.getByTestId("market-flow-bar-0").getAttribute("title") ?? "").toContain(
      "inflow",
    );
    expect(screen.getByTestId("market-flow-sr-list")).toHaveAttribute(
      "aria-label",
      "Sector inflow — advancers' turnover (magnitude)",
    );
    const aria = screen.getByTestId("market-flow-bars").getAttribute("aria-label") ?? "";
    expect(aria).toContain("Advancers' turnover by sector (magnitude)");
    expect(aria).toContain("Alpha");
    expect(aria).toContain(formatAmount(2617, "INR"));
  });

  test("mode switch: Outflow shows unsigned decliners' magnitude, Gross sums both legs", () => {
    renderView(ROWS);
    fireEvent.click(within(screen.getByTestId("money-flow-mode")).getByText("Outflow"));
    expect(screen.getByTestId("market-flow-title")).toHaveTextContent(
      "Money flow — decliners' turnover (magnitude)",
    );
    expect(screen.getByTestId("market-flow-definition")).toHaveTextContent(
      "Outflow = decliners' traded value",
    );
    expect(screen.getByTestId("market-flow-count")).toHaveTextContent(
      `Outflow ${formatAmount(10321.5, "INR")} · 1 in / 2 out · 3 sectors`,
    );
    // Negative-leg desc: Gamma 8388.5, Alpha 1383, Beta 550.
    expect(screen.getByTestId("market-flow-bar-0")).toHaveAttribute("data-sector", "Gamma");
    const meta0 = screen.getByTestId("market-flow-bar-meta-0").textContent ?? "";
    expect(meta0.trim().startsWith(formatAmount(8388.5, "INR"))).toBe(true);
    expect(meta0).not.toContain(`-${formatAmount(8388.5, "INR")}`);
    const aria = screen.getByTestId("market-flow-bars").getAttribute("aria-label") ?? "";
    expect(aria).toContain("Decliners' turnover by sector (magnitude)");
    expect(aria).not.toContain("-");

    fireEvent.click(within(screen.getByTestId("money-flow-mode")).getByText("Gross"));
    expect(screen.getByTestId("market-flow-title")).toHaveTextContent(
      "Money flow — gross turnover (magnitude)",
    );
    expect(screen.getByTestId("market-flow-count")).toHaveTextContent(
      `Gross ${formatAmount(14000, "INR")} · 1 in / 2 out · 3 sectors`,
    );
    // Gross desc equals turnover order here: Gamma 9000, Alpha 4000, Beta 1000.
    expect(screen.getByTestId("market-flow-bar-0")).toHaveAttribute("data-sector", "Gamma");
    expect(screen.getByTestId("market-flow-bar-meta-0").textContent?.trim()).toContain(
      formatAmount(9000, "INR"),
    );
  });

  test("mode switch preserves the filtered-subset note and keeps every sector", () => {
    renderView(ROWS, AGGREGATES, true);
    fireEvent.click(within(screen.getByTestId("money-flow-mode")).getByText("Gross"));
    expect(screen.getByTestId("market-flow-filtered-note")).toHaveTextContent(
      "Filtered subset · 6 stocks",
    );
    expect(screen.getByTestId("market-flow-count")).toHaveTextContent("3 sectors");
    expect(screen.getByTestId("market-flow-bar-2")).toBeInTheDocument();
  });
});

describe("MarketFlowView — poll reuse", () => {
  test("an identical poll does not rebuild the ECharts option", async () => {
    const [rows, setRows] = createSignal<MarketRow[]>(ROWS);
    renderWithProviders(() => (
      <MarketFlowView
        rows={rows()}
        currency="INR"
        aggregates={AGGREGATES}
        hasActiveFilters={true}
        reducedMotion={true}
      />
    ));
    await vi.waitFor(() => expect(hostOptions.values.length).toBeGreaterThan(0));
    hostOptions.values.length = 0;

    // Fresh array + fresh objects carrying identical values: the live poll shape.
    setRows(rows().map((row) => ({ ...row })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(hostOptions.values).toHaveLength(0);

    // A real change still reaches the host.
    setRows(rows().map((row) => (row.symbol === "A1" ? { ...row, valueTraded: 5000 } : { ...row })));
    await vi.waitFor(() => expect(hostOptions.values.length).toBeGreaterThan(0));
  });
});

describe("flowTooltip", () => {
  test("escapes the sector name instead of rendering it as HTML", () => {
    const html = flowTooltip(
      {
        sector: `<img src=x onerror="alert(1)">`,
        turnover: 1,
        signedTurnover: 1,
        positiveTurnover: 1,
        negativeTurnover: 0,
        change: 1,
        advances: 1,
        declines: 0,
        missingTurnover: 0,
      },
      "INR",
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});
