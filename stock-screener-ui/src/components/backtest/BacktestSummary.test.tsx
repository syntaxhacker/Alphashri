// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { describe, it, expect, afterEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestSummary, resolveTotals, formatCosts, formatWinRate, formatPf, formatPnlDisplay } from "./BacktestSummary";
import "@testing-library/jest-dom/vitest";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

describe("resolveTotals", () => {
  it("returns null when totals is null", () => {
    expect(resolveTotals(null)).toBeNull();
  });

  it("returns null when totals is undefined", () => {
    expect(resolveTotals(undefined)).toBeNull();
  });

  it("maps totals correctly", () => {
    const totals = {
      net_pnl: 15000,
      total_costs: 2500,
      win_rate: 65.5,
      trades: 42,
      pf: null,
    };
    const result = resolveTotals(totals);
    expect(result).toEqual({
      netPnl: 15000,
      totalCosts: 2500,
      winRate: 65.5,
      trades: 42,
      pf: null,
      expectancy: null,
      maxDrawdown: null,
      sharpeRatio: null,
      grossPnl: 0,
      grossProfit: undefined,
      grossLoss: undefined,
      avgWin: null,
      avgLoss: null,
      wins: undefined,
      losses: undefined,
      breakeven: undefined,
      netPnlPct: null,
    });
  });

  it("handles undefined values with defaults", () => {
    const totals = {
      net_pnl: undefined,
      total_costs: undefined,
      win_rate: undefined,
      trades: undefined,
    };
    const result = resolveTotals(totals);
    expect(result).toEqual({
      netPnl: 0,
      totalCosts: 0,
      winRate: 0,
      trades: 0,
      pf: undefined,
      expectancy: null,
      maxDrawdown: null,
      sharpeRatio: null,
      grossPnl: 0,
      avgWin: null,
      avgLoss: null,
      netPnlPct: null,
    });
  });
});

describe("formatCosts", () => {
  it("formats costs in thousands with 1 decimal", () => {
    expect(formatCosts(2500)).toBe("₹2.5K");
  });

  it("formats zero costs", () => {
    expect(formatCosts(0)).toBe("₹0.0K");
  });

  it("formats large costs", () => {
    expect(formatCosts(150000)).toBe("₹150.0K");
  });

  it("formats fractional thousands", () => {
    expect(formatCosts(12345)).toBe("₹12.3K");
  });
});

describe("formatPf", () => {
  it("renders backend null pf as infinity, never 0.0", () => {
    expect(formatPf(null)).toBe("∞");
  });

  it("renders a missing pf as an em dash", () => {
    expect(formatPf(undefined)).toBe("—");
  });

  it("renders numeric pf to one decimal, including a real zero", () => {
    expect(formatPf(1.823)).toBe("1.8");
    expect(formatPf(0)).toBe("0.0");
  });
});

describe("formatPnlDisplay", () => {
  it("keeps real signed values", () => {
    expect(formatPnlDisplay(15000)).toBe("+₹15.0K");
    expect(formatPnlDisplay(-5000)).toBe("₹-5.0K");
  });

  it("drops the sign when the value rounds to zero (never ₹-0.0K / +₹0.0K)", () => {
    expect(formatPnlDisplay(-0.004)).toBe("₹0.0K");
    expect(formatPnlDisplay(-49.9)).toBe("₹0.0K");
    expect(formatPnlDisplay(0)).toBe("₹0.0K");
    expect(formatPnlDisplay(49.9)).toBe("₹0.0K");
  });
});

describe("formatWinRate", () => {
  it("formats win rate with no decimals", () => {
    expect(formatWinRate(65.5)).toBe("66%");
  });

  it("formats 100% win rate", () => {
    expect(formatWinRate(100)).toBe("100%");
  });

  it("formats 0% win rate", () => {
    expect(formatWinRate(0)).toBe("0%");
  });

  it("formats 33.33% to 33%", () => {
    expect(formatWinRate(33.33)).toBe("33%");
  });
});

describe("BacktestSummary", () => {
  const mockTotals = {
    net_pnl: 15000,
    total_costs: 2500,
    win_rate: 65.5,
    trades: 42,
  };

  it("renders nothing when totals is null", () => {
    render(() => <BacktestSummary totals={null} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("results-summary")).not.toBeInTheDocument();
  });

  it("renders nothing when totals is undefined", () => {
    render(() => <BacktestSummary totals={undefined} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("results-summary")).not.toBeInTheDocument();
  });

  it("displays net P&L with correct formatting", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-net-pnl")).toHaveTextContent("+₹15.0K");
  });

  it("displays costs correctly", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-costs")).toHaveTextContent("₹2.5K");
  });

  it("displays win rate correctly", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-wr")).toHaveTextContent("66%");
  });

  it("displays trades count correctly", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-trades")).toHaveTextContent("42");
  });

  it("renders backend pf null as infinity", () => {
    render(() => <BacktestSummary totals={{ ...mockTotals, pf: null }} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-pf")).toHaveTextContent("∞");
  });

  it("renders backend pf numeric value", () => {
    render(() => <BacktestSummary totals={{ ...mockTotals, pf: 1.8 }} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-pf")).toHaveTextContent("1.8");
  });

  it("handles negative net P&L", () => {
    const negativeTotals = { ...mockTotals, net_pnl: -5000 };
    render(() => <BacktestSummary totals={negativeTotals} />, { wrapper: Wrapper });
    // formatPnl returns "+₹5.0K" for positive and "₹-5.0K" for negative
    expect(screen.getByTestId("summary-net-pnl")).toHaveTextContent("₹-5.0K");
  });

  it("applies valid fin tones to signed values (D04: positive/negative tones silently rendered white)", () => {
    const negativeTotals = { ...mockTotals, net_pnl: -5000 };
    render(() => <BacktestSummary totals={negativeTotals} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-net-pnl")).toHaveClass("text-fin-negative");
    expect(screen.getByTestId("summary-costs")).toHaveClass("text-fin-negative");
  });

  it("applies the positive fin tone to a positive net P&L (D04)", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-net-pnl")).toHaveClass("text-fin-positive");
  });

  it("labels WR scope as all-symbols with the BE-excluded definition (U11)", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.getByText("all symbols")).toBeInTheDocument();
    expect(screen.getByTestId("summary-wr")).toBeInTheDocument();
    expect(screen.getByTestId("summary-wr").closest("[title]")?.getAttribute("title")).toContain("all symbols");
  });

  it("shows the week42 signals caption only when totals carry both fields (R55)", () => {
    render(
      () => <BacktestSummary totals={{ ...mockTotals, n_signals: 42, n_unfilled_friday: 5 }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-week42-caption")).toHaveTextContent(
      "Oct 5–9 window · 42 signals · 5 unfilled (Fri)",
    );
    // Single-line ellipsis with full text on hover (rail-ux provenance pattern).
    const caption = screen.getByTestId("summary-week42-caption");
    expect(caption).toHaveAttribute("title", "Oct 5–9 window · 42 signals · 5 unfilled (Fri)");
    expect(caption.className).toContain("truncate");
  });

  it("omits the week42 caption for non-week42 totals (R55 guard)", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("summary-week42-caption")).not.toBeInTheDocument();
  });

  it("has no internal scroll: primary KPIs always visible, rest behind More stats (rail-ux)", async () => {
    render(() => <BacktestSummary totals={richTotals} />, { wrapper: Wrapper });
    const root = screen.getByTestId("results-summary");
    expect(root.style.maxHeight).toBe("");
    expect(root.className).not.toContain("overflow-y-auto");
    expect(screen.queryByTestId("summary-scroll-cue")).not.toBeInTheDocument();
    // Uniform rhythm: subtext row reserved even when empty (NBSP placeholder).
    expect(screen.getByTestId("summary-pf").closest("div")?.parentElement?.textContent).toContain("\u00A0");

    // Primary strip: Net/PF/Trades/WR outside the collapsible region.
    for (const id of ["summary-net-pnl", "summary-pf", "summary-trades", "summary-wr"]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
      expect(screen.getByTestId(id).closest('[data-testid="summary-grid"]')).toBeNull();
    }
    expect(screen.getByTestId("summary-primary-grid")).toBeInTheDocument();
    expect(screen.getByTestId("summary-secondary-grid")).toBeInTheDocument();

    // Collapsed by default (DOM-preserved, display:none like the hero disclosure).
    const toggle = screen.getByTestId("summary-more-stats-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("More stats");
    const grid = screen.getByTestId("summary-grid");
    expect(grid.style.display).toBe("none");
    expect(toggle.getAttribute("aria-controls")).toBe(grid.id);
    // All 9 expanded metrics stay in the DOM with their values while collapsed.
    for (const id of ["summary-wlbe", "summary-costs", "summary-gross", "summary-gross-profit", "summary-gross-loss", "summary-avg-win", "summary-avg-loss", "summary-net-pct", "summary-payoff"]) {
      expect(screen.getByTestId(id).closest('[data-testid="summary-grid"]')).not.toBeNull();
    }
    expect(screen.getByTestId("summary-costs")).toHaveTextContent("₹2.5K");

    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(grid.style.display).toBe("grid");

    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(grid.style.display).toBe("none");
  });

  it("adapts the primary KPI grid to the rail width and wraps labels instead of clipping", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    // Container-query driven: 2 columns in a 320px rail, 4 from ~384px up, so a
    // 20px value never overflows its cell at the narrowest rail. The wrapper is
    // a flex item, so it must opt into full width: inline-size containment
    // otherwise collapses its intrinsic width to 0 (regression guarded here).
    const container = screen.getByTestId("results-summary").parentElement;
    expect(container?.className).toContain("@container");
    expect(container?.className).toContain("w-full");
    const primary = screen.getByTestId("summary-primary-grid");
    expect(primary.className).toContain("grid-cols-2");
    expect(primary.className).toContain("@sm:grid-cols-4");
    // Labels wrap (recent change) rather than ellipsising mid-word at 320px.
    const label = screen.getByText("Net PnL");
    expect(label.style.whiteSpace).toBe("normal");
    expect(label.style.overflowWrap).toBe("anywhere");
  });

  it("pins KPI values to a shared row baseline when a label wraps at 320", () => {
    render(() => <BacktestSummary totals={richTotals} />, { wrapper: Wrapper });
    // "Sharpe (per-trade)" wraps to two lines at the 320px rail. The label row
    // is the flexible track, so all three cells in the row stretch to the same
    // height and their value/subtext rows stay aligned.
    const secondary = screen.getByTestId("summary-secondary-grid");
    expect(secondary.className).toContain("grid-cols-3");
    for (const id of ["summary-expectancy", "summary-maxdd", "summary-sharpe"]) {
      const cell = screen.getByTestId(id).parentElement!;
      expect(cell.style.display).toBe("grid");
      expect(cell.style.getPropertyValue("grid-template-rows")).toBe("minmax(0, 1fr) auto auto");
    }
  });

  it("keeps sentinel dash semantics inside the expanded grid after expanding", async () => {
    render(
      () => (
        <BacktestSummary
          totals={{ ...richTotals, wins: 0, losses: 14, breakeven: 0, trades: 14, pf: 0, avg_win: 0, gross_profit: 0, gross_loss: 5000, expectancy: -357.14 }}
        />
      ),
      { wrapper: Wrapper },
    );
    await fireEvent.click(screen.getByTestId("summary-more-stats-toggle"));
    expect(screen.getByTestId("summary-grid").style.display).toBe("grid");
    expect(screen.getByTestId("summary-avg-win")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-gross-profit")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-payoff")).toHaveTextContent("—");
  });

  it("handles zero values: a no-trade run dashes PF/WR instead of claiming 0.0 / 0%", () => {
    const zeroTotals = {
      net_pnl: 0,
      total_costs: 0,
      win_rate: 0,
      trades: 0,
      pf: 0,
    };
    render(() => <BacktestSummary totals={zeroTotals} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-net-pnl")).toHaveTextContent("₹0.0K");
    expect(screen.getByTestId("summary-trades")).toHaveTextContent("0");
    expect(screen.getByTestId("summary-pf")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-wr")).toHaveTextContent("—");
  });

  it("has proper labels for each stat", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.getByText("Net PnL")).toBeInTheDocument();
    expect(screen.getByText("Costs")).toBeInTheDocument();
    expect(screen.getByText("WR")).toBeInTheDocument();
    expect(screen.getByText("PF")).toBeInTheDocument();
    expect(screen.getByText("Trades")).toBeInTheDocument();
  });

  const richTotals = {
    net_pnl: 15000,
    gross_pnl: 17500,
    total_costs: 2500,
    win_rate: 65.5,
    trades: 42,
    pf: 1.8,
    expectancy: 357.14,
    max_drawdown: { abs_inr: 2000, pct: 8.5, peak_inr: 23529.41 },
    sharpe_ratio: 1.4,
    wins: 27,
    losses: 14,
    breakeven: 1,
    gross_profit: 20000,
    // Backend gross_loss is a POSITIVE magnitude (stats.py) — never signed negative.
    gross_loss: 5000,
    avg_win: 740.74,
    avg_loss: -357.14,
    net_pnl_pct: 2.34,
    stocks_tested: 5,
  };

  it("renders the expanded metric grid with correctly labelled semantics", () => {
    render(() => <BacktestSummary totals={richTotals} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-expectancy")).toHaveTextContent("+₹0.4K");
    expect(screen.getByTestId("summary-maxdd")).toHaveTextContent("₹2.0K");
    expect(screen.getByText("Sharpe (per-trade)")).toBeInTheDocument();
    expect(screen.getByTestId("summary-sharpe")).toHaveTextContent("1.40");
    expect(screen.getByTestId("summary-wlbe")).toHaveTextContent("27/14/1");
    expect(screen.getByTestId("summary-gross")).toHaveTextContent("+₹17.5K");
    expect(screen.getByTestId("summary-gross-profit")).toHaveTextContent("+₹20.0K");
    expect(screen.getByTestId("summary-gross-loss")).toHaveTextContent("₹-5.0K");
    expect(screen.getByTestId("summary-avg-win")).toHaveTextContent("+₹0.7K");
    expect(screen.getByTestId("summary-avg-loss")).toHaveTextContent("₹-0.4K");
    expect(screen.getByText("Net ÷ traded")).toBeInTheDocument();
    expect(screen.getByTestId("summary-net-pct")).toHaveTextContent("+2.3%");
    expect(screen.getByTestId("summary-payoff")).toHaveTextContent("2.07");
    expect(screen.getByTestId("summary-grid")).toBeInTheDocument();
  });

  it("shows the cost-drag ratio only against positive gross P&L", () => {
    const { unmount } = render(
      () => <BacktestSummary totals={{ ...richTotals, gross_pnl: 10000, total_costs: 2500 }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-costs").parentElement?.textContent).toContain("25.0% of gross");
    unmount();
    render(
      () => <BacktestSummary totals={{ ...richTotals, gross_pnl: -40, total_costs: 8073 }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-costs").parentElement?.textContent).not.toContain("% of gross");
  });

  it("renders 0.0 backend sentinels as em dashes: no-win run", () => {
    render(
      () => (
        <BacktestSummary
          totals={{
            ...richTotals,
            wins: 0,
            losses: 14,
            breakeven: 0,
            trades: 14,
            pf: 0,
            avg_win: 0,
            gross_profit: 0,
            gross_loss: 5000,
            expectancy: -357.14,
          }}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-avg-win")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-gross-profit")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-payoff")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-avg-loss")).toHaveTextContent("₹-0.4K");
    expect(screen.getByTestId("summary-gross-loss")).toHaveTextContent("₹-5.0K");
  });

  it("renders 0.0 backend sentinels as em dashes: no-loss run (PF infinite)", () => {
    render(
      () => (
        <BacktestSummary
          totals={{
            ...richTotals,
            wins: 27,
            losses: 0,
            trades: 27,
            pf: null,
            avg_loss: 0,
            gross_loss: 0,
          }}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-pf")).toHaveTextContent("∞");
    expect(screen.getByTestId("summary-avg-loss")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-gross-loss")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-payoff")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-avg-win")).toHaveTextContent("+₹0.7K");
  });

  it("renders 0.0 backend sentinels as em dashes: no-trades run", () => {    render(
      () => (
        <BacktestSummary
          totals={{
            net_pnl: 0,
            gross_pnl: 0,
            total_costs: 0,
            win_rate: 0,
            trades: 0,
            pf: 0,
            expectancy: 0,
            avg_win: 0,
            avg_loss: 0,
            wins: 0,
            losses: 0,
            breakeven: 0,
            gross_profit: 0,
            gross_loss: 0,
            net_pnl_pct: 0,
            max_drawdown: { abs_inr: 0, pct: null, peak_inr: 0 },
          }}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-expectancy")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-net-pct")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-maxdd")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-avg-win")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-avg-loss")).toHaveTextContent("—");
  });

  it("dashes the MaxDD percentage when a drawdown has no positive peak", () => {
    render(
      () => (
        <BacktestSummary
          totals={{ ...richTotals, trades: 33, max_drawdown: { abs_inr: 5977, pct: 0, peak_inr: 0 } }}
        />
      ),
      { wrapper: Wrapper },
    );
    const value = screen.getByTestId("summary-maxdd");
    expect(value).toHaveTextContent("₹6.0K");
    expect(value.parentElement).toHaveTextContent("— of peak");
    expect(value.parentElement).not.toHaveTextContent("0.0% of peak");
  });

  it("renders em dashes (never 0) for metrics the payload omits", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    for (const id of ["summary-expectancy", "summary-sharpe", "summary-maxdd", "summary-wlbe", "summary-avg-win", "summary-avg-loss", "summary-net-pct", "summary-payoff"]) {
      expect(screen.getByTestId(id)).toHaveTextContent("—");
    }
  });

  it("surfaces skipped stocks from the prop with symbol and reason", () => {
    render(
      () => (
        <BacktestSummary
          totals={mockTotals}
          skippedStocks={[
            { symbol: "BAD1", error: "No data" },
            { symbol: "BAD2", error: "fetch failed" },
          ]}
        />
      ),
      { wrapper: Wrapper },
    );
    const strip = screen.getByTestId("summary-skipped");
    expect(strip).toHaveTextContent("2 skipped");
    expect(strip).toHaveTextContent("BAD1 (No data)");
    expect(strip).toHaveTextContent("BAD2 (fetch failed)");
    // Single-line ellipsis; full list preserved in the title on hover.
    expect(strip).toHaveAttribute("title", "2 skipped — BAD1 (No data), BAD2 (fetch failed)");
    expect(strip.className).toContain("truncate");
  });

  it("surfaces skipped stocks attached to totals by the normaliser", () => {
    render(
      () => <BacktestSummary totals={{ ...mockTotals, skipped_stocks: [{ symbol: "ZZZ", error: "timeout" }] }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-skipped")).toHaveTextContent("ZZZ (timeout)");
  });

  it("renders no skipped strip when none were skipped", () => {
    render(() => <BacktestSummary totals={{ ...mockTotals, skipped_stocks: [] }} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("summary-skipped")).not.toBeInTheDocument();
  });

  it("updates the DOM when the totals prop signal changes", () => {
    const [totals, setTotals] = createSignal({
      net_pnl: 15000,
      total_costs: 2500,
      win_rate: 65.5,
      trades: 42,
    });
    render(() => <BacktestSummary totals={totals()} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-net-pnl")).toHaveTextContent("+₹15.0K");
    expect(screen.getByTestId("summary-trades")).toHaveTextContent("42");

    setTotals({ ...totals(), net_pnl: 25000, trades: 100 });
    expect(screen.getByTestId("summary-net-pnl")).toHaveTextContent("+₹25.0K");
    expect(screen.getByTestId("summary-trades")).toHaveTextContent("100");
  });
});
