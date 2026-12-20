// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { describe, it, expect, afterEach, beforeEach, vi, test } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestResultsTable, RESULTS_SELECTED_ROW_TINT, RESULTS_TABLE_COLUMN_IDS, RESULTS_TABLE_MIN_WIDTH } from "./BacktestResultsTable";
import type { BacktestResult } from "../../types/backtest";
import "@testing-library/jest-dom/vitest";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

function mockResult(overrides: Partial<BacktestResult> = {}): BacktestResult {
  return {
    symbol: "TCS",
    wins: 27,
    losses: 14,
    breakeven: 1,
    gross_pnl: 17500,
    total_costs: 2500,
    net_pnl: 15000,
    trades: 42,
    win_rate: 65.5,
    pf: 1.8,
    expectancy: 357.14,
    max_drawdown: { abs_inr: 2000, pct: 8.5, peak_inr: 23529.41 },
    sharpe_ratio: 1.4,
    gross_profit: 20000,
    // Backend gross_loss is a POSITIVE magnitude (stats.py).
    gross_loss: 5000,
    avg_win: 740.74,
    avg_loss: -357.14,
    net_pnl_pct: 2.34,
    tp_exits: 10,
    sl_exits: 32,
    eod_exits: 0,
    ...overrides,
  };
}

describe("BacktestResultsTable", () => {
  const mockOnRowClick = vi.fn();
  const mockOnSort = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const defaultProps = {
    selectedSymbol: null,
    sortColumn: "symbol",
    sortDirection: "asc" as const,
    onRowClick: mockOnRowClick,
    onSort: mockOnSort,
  };

  it("renders empty state when no results", () => {
    render(() => <BacktestResultsTable results={[]} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("results-empty")).toBeInTheDocument();
    expect(screen.getByText("No results yet. Run a backtest.")).toBeInTheDocument();
  });

  it("renders table wrapper with testid when results present", () => {
    const results = [mockResult(), mockResult({ symbol: "INFY" })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("results-table-wrapper")).toBeInTheDocument();
  });

  it("renders table headers with correct labels", () => {
    const results = [mockResult()];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByText("Symbol", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Net PnL", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Trades", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("WR%", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("PF", { exact: false })).toBeInTheDocument();
    // U11: PF abbreviation spelled out via tooltip on the header.
    expect(screen.getByText("PF", { exact: true })).toHaveAttribute(
      "title",
      "Profit factor — gross profit ÷ |gross loss| (∞ when no losses)",
    );
    // TP/SL moved to the expandable row detail so the primary columns fit.
    expect(screen.queryByText("TP/SL", { exact: false })).not.toBeInTheDocument();
  });

  it("keeps primary columns within the 427px rail budget in declared order", () => {
    const results = [mockResult()];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    const table = screen.getByTestId("results-table");
    const headerIds = Array.from(table.querySelectorAll("th[id^='paper-tanstack-header-']")).map((th) =>
      th.id.replace("paper-tanstack-header-", ""),
    );
    expect(headerIds).toEqual([...RESULTS_TABLE_COLUMN_IDS]);
    expect(RESULTS_TABLE_MIN_WIDTH).toBeLessThanOrEqual(427);
  });

  it("right-aligns every numeric header label on the value edge, with the sort arrow outside the wrapper", () => {
    const results = [mockResult()];
    render(
      () => <BacktestResultsTable results={results} {...defaultProps} sortColumn="net_pnl" sortDirection="desc" />,
      { wrapper: Wrapper },
    );
    const table = screen.getByTestId("results-table");
    for (const id of ["net_pnl", "trades", "win_rate", "pf"]) {
      const th = table.querySelector<HTMLElement>(`th[id="paper-tanstack-header-${id}"]`);
      const wrapper = th?.querySelector<HTMLElement>("div");
      expect(wrapper).not.toBeNull();
      expect(wrapper!.className).toContain("justify-end");
      expect(wrapper!.style.float).toBe("right");
    }
    // The active-sort arrow is a sibling after the wrapper, so it cannot push
    // the label away from the column's right edge.
    const netPnlTh = table.querySelector<HTMLElement>('th[id="paper-tanstack-header-net_pnl"]')!;
    expect(netPnlTh.querySelector("div")?.textContent).toBe("Net PnL");
    expect(netPnlTh.textContent).toBe("Net PnL ▼");
  });

  it("renders the win-rate value as one text run so its right edge is the whole value", () => {
    const results = [mockResult({ win_rate: 65.5 })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    const wr = screen.getByTestId("wr-TCS");
    expect(wr).toHaveTextContent("66%");
    expect(wr.childNodes).toHaveLength(1);
  });

  it("toggle exposes aria-expanded/aria-controls and sticky fill layout is applied", async () => {
    const results = [mockResult()];
    const { container } = render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    const toggle = screen.getByTestId("result-toggle-TCS");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "result-detail-TCS");
    expect(toggle).toHaveAttribute("aria-label", "Expand details for TCS");
    // fillContainer: Paper container flexes (no 65vh cap); stickyHeader sticks th.
    const paper = container.querySelector<HTMLElement>(".paper-tanstack-container");
    expect(paper?.style.flex).toContain("1 1 0%");
    expect(paper?.style.maxHeight).toBe("");
    const th = container.querySelector<HTMLElement>("th");
    expect(th?.style.position).toBe("sticky");

    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAttribute("aria-label", "Collapse details for TCS");
    expect(screen.getByTestId("result-detail-TCS")).toBeInTheDocument();
  });

  it("shows TP/SL, expectancy and max drawdown in the expandable detail", async () => {
    const results = [mockResult()];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("detail-tpsl-TCS")).not.toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("result-toggle-TCS"));
    expect(screen.getByTestId("detail-tpsl-TCS")).toHaveTextContent("10/32");
    expect(screen.getByTestId("detail-expectancy-TCS")).toHaveTextContent("+₹0.4K");
    expect(screen.getByTestId("detail-maxdd-TCS")).toHaveTextContent("₹2.0K");
    expect(screen.getByTestId("detail-maxdd-TCS")).toHaveTextContent("8.5% of peak");
    expect(screen.getByTestId("detail-avgwl-TCS")).toHaveTextContent("+₹0.7K");
    expect(screen.getByTestId("detail-grosspl-TCS")).toHaveTextContent("+₹20.0K");
    expect(screen.getByTestId("detail-grosspl-TCS")).toHaveTextContent("₹-5.0K");
  });

  it("dashes 0.0 sentinels in detail: no-loss row shows no avg loss / gross loss", async () => {
    const results = [mockResult({ losses: 0, avg_loss: 0, gross_loss: 0, pf: null })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    await fireEvent.click(screen.getByTestId("result-toggle-TCS"));
    expect(screen.getByTestId("detail-avgwl-TCS")).toHaveTextContent("+₹0.7K");
    expect(screen.getByTestId("detail-avgwl-TCS")).toHaveTextContent("—");
    expect(screen.getByTestId("detail-grosspl-TCS")).not.toHaveTextContent("₹0");
    expect(screen.getByTestId("detail-grosspl-TCS")).toHaveTextContent("+₹20.0K / —");
  });

  it("renders rows for each result", () => {
    const symbols = ["TCS", "INFY", "RELIANCE"];
    const results = symbols.map((sym) => mockResult({ symbol: sym }));
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("result-row-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("result-row-INFY")).toBeInTheDocument();
    expect(screen.getByTestId("result-row-RELIANCE")).toBeInTheDocument();
  });

  describe("cell value formatting", () => {
    test.each([
      ["positive P&L as +₹15.0K", { net_pnl: 15000 }, "net-pnl-TCS", "+₹15.0K"],
      ["negative P&L as ₹-5.0K", { net_pnl: -5000 }, "net-pnl-TCS", "₹-5.0K"],
      ["trades count", { trades: 42 }, "trades-TCS", "42"],
      ["win rate rounded to integer percent", { win_rate: 65.5 }, "wr-TCS", "66%"],
      ["profit factor to one decimal", { pf: 1.823 }, "pf-TCS", "1.8"],
      ["undefined win_rate as dash", { win_rate: undefined }, "wr-TCS", "—"],
      ["undefined pf as dash (not sent by backend)", { pf: undefined }, "pf-TCS", "—"],
      ["null pf as infinity (no losing trades)", { pf: null }, "pf-TCS", "∞"],
      [
        "zero values formatted correctly",
        { net_pnl: 0, trades: 0, win_rate: 0, pf: 0 },
        "net-pnl-TCS",
        "₹0.0K",
      ],
    ])("%s", (_, overrides, cellTestId, expectedText) => {
      const results = [mockResult(overrides)];
      render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
      expect(screen.getByTestId(cellTestId)).toHaveTextContent(expectedText);
    });
  });

  it("calls onRowClick when row is clicked", async () => {
    const results = [mockResult({ symbol: "TCS" })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    const row = screen.getByTestId("result-row-TCS");
    await fireEvent.click(row);
    expect(mockOnRowClick).toHaveBeenCalledWith("TCS");
  });

  it("highlights selected row", () => {
    const results = [mockResult({ symbol: "TCS" }), mockResult({ symbol: "INFY" })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} selectedSymbol="INFY" />, {
      wrapper: Wrapper,
    });
    const rowINFY = screen.getByTestId("result-row-INFY");
    expect(rowINFY).toHaveClass("result-row-selected");
    // The wash is AA-safe for every P&L ink, and the amber inset edge is the
    // non-colour cue, so selection never rests on the 1.2:1 tint alone.
    expect(rowINFY.style.backgroundColor).toBe(RESULTS_SELECTED_ROW_TINT);
    expect(rowINFY.style.boxShadow).toContain("inset");
  });

  it("adds a >= 3:1 hover edge on top of the shared 7% hover tint", () => {
    const results = [mockResult()];
    const { container } = render(() => <BacktestResultsTable results={results} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const css = container.querySelector('[data-testid="results-hover-cue"]')?.textContent ?? "";
    expect(css).toContain(':hover');
    expect(css).toContain("inset 2px 0 0");
  });

  it("handles undefined win_rate gracefully", () => {
    const results = [mockResult({ win_rate: undefined })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("wr-TCS")).toHaveTextContent("—");
  });

  it("handles undefined pf gracefully (dash, never 0.0)", () => {
    const results = [mockResult({ pf: undefined })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("pf-TCS")).toHaveTextContent("—");
  });

  it("renders null pf as infinity", () => {
    const results = [mockResult({ pf: null })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("pf-TCS")).toHaveTextContent("∞");
  });

  it("handles zero values: a zero-trade row dashes PF/WR instead of claiming 0.0 / 0%", () => {
    const results = [mockResult({ net_pnl: 0, trades: 0, win_rate: 0, pf: 0 })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("net-pnl-TCS")).toHaveTextContent("₹0.0K");
    expect(screen.getByTestId("trades-TCS")).toHaveTextContent("0");
    expect(screen.getByTestId("wr-TCS")).toHaveTextContent("—");
    expect(screen.getByTestId("pf-TCS")).toHaveTextContent("—");
  });

  it("keeps a real 0% WR / 0.0 PF when the row actually traded", () => {
    const results = [mockResult({ trades: 3, win_rate: 0, pf: 0 })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("wr-TCS")).toHaveTextContent("0%");
    expect(screen.getByTestId("pf-TCS")).toHaveTextContent("0.0");
  });

  it("renders a real value below display precision as a bound, never ₹0.0K", () => {
    const results = [mockResult({ net_pnl: -0.004, expectancy: -49.9, avg_loss: -0.0001 })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("net-pnl-TCS")).toHaveTextContent("<₹0.1K");
    expect(screen.getByTestId("net-pnl-TCS")).not.toHaveTextContent("-0.0K");
  });

  it("dashes a broken WR instead of painting a red 0% / Infinity%", () => {
    const results = [
      mockResult({ symbol: "NAN", trades: 5, win_rate: Number.NaN }),
      mockResult({ symbol: "INF", trades: 5, win_rate: Number.POSITIVE_INFINITY }),
    ];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    for (const symbol of ["NAN", "INF"]) {
      const wr = screen.getByTestId(`wr-${symbol}`);
      expect(wr).toHaveTextContent("—");
      expect(wr.className).not.toContain("text-fin-negative");
    }
  });

  it("colours the rounded WR, so text and tone agree", () => {
    const results = [
      mockResult({ symbol: "A", trades: 10, win_rate: 49.5 }),
      mockResult({ symbol: "B", trades: 10, win_rate: 39.6 }),
    ];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    // 49.5 displays 50% and must be green, not dimmed.
    expect(screen.getByTestId("wr-A")).toHaveTextContent("50%");
    expect(screen.getByTestId("wr-A").className).toContain("text-fin-positive");
    // 39.6 displays 40% and must be dimmed, not red.
    expect(screen.getByTestId("wr-B")).toHaveTextContent("40%");
    expect(screen.getByTestId("wr-B").className).not.toContain("text-fin-negative");
  });

  it("does not suppress per-symbol metrics when the trade count is unknown", async () => {
    const results = [
      mockResult({ trades: undefined as unknown as number, win_rate: 60, pf: 1.5 }),
    ];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("wr-TCS")).toHaveTextContent("60%");
    expect(screen.getByTestId("pf-TCS")).toHaveTextContent("1.5");
    await fireEvent.click(screen.getByTestId("result-toggle-TCS"));
    expect(screen.getByTestId("detail-expectancy-TCS")).toHaveTextContent("+₹0.4K");
    expect(screen.getByTestId("detail-maxdd-TCS")).toHaveTextContent("₹2.0K");
    expect(screen.getByTestId("detail-netpct-TCS")).toHaveTextContent("+2.3%");
  });

  it("dashes the MaxDD percentage when it is non-finite", async () => {
    const results = [
      mockResult({ max_drawdown: { abs_inr: 2000, pct: Number.NaN, peak_inr: 23529.41 } }),
    ];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    await fireEvent.click(screen.getByTestId("result-toggle-TCS"));
    const maxdd = screen.getByTestId("detail-maxdd-TCS");
    expect(maxdd).toHaveTextContent("₹2.0K");
    expect(maxdd).toHaveTextContent("— of peak");
    expect(maxdd).not.toHaveTextContent("NaN");
  });

  it("dashes the MaxDD value when abs_inr is non-finite", async () => {
    const results = [
      mockResult({ max_drawdown: { abs_inr: Number.NaN, pct: 8.5, peak_inr: 23529.41 } }),
    ];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    await fireEvent.click(screen.getByTestId("result-toggle-TCS"));
    expect(screen.getByTestId("detail-maxdd-TCS")).toHaveTextContent("—");
  });

  it("treats the 0.0 Net ÷ traded sentinel as missing in the detail", async () => {
    const results = [mockResult({ net_pnl: 5000, net_pnl_pct: 0 })];
    render(() => <BacktestResultsTable results={results} {...defaultProps} />, { wrapper: Wrapper });
    await fireEvent.click(screen.getByTestId("result-toggle-TCS"));
    expect(screen.getByTestId("detail-netpct-TCS")).toHaveTextContent("—");
  });
});
