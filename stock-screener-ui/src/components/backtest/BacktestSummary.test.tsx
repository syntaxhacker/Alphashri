// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { describe, it, expect, afterEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestSummary, resolveTotals, formatCosts, formatWinRate, formatPf, formatPnlDisplay, roundWinRate, formatNetPct } from "./BacktestSummary";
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
      grossPnl: null,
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

  it("keeps missing values null instead of fabricating zeros", () => {
    const totals = {
      net_pnl: undefined,
      total_costs: undefined,
      win_rate: undefined,
      trades: undefined,
    };
    const result = resolveTotals(totals);
    expect(result).toEqual({
      netPnl: null,
      totalCosts: null,
      winRate: null,
      trades: null,
      pf: undefined,
      expectancy: null,
      maxDrawdown: null,
      sharpeRatio: null,
      grossPnl: null,
      avgWin: null,
      avgLoss: null,
      netPnlPct: null,
    });
  });

  it("keeps a real zero and treats NaN as missing", () => {
    const result = resolveTotals({
      net_pnl: 0,
      total_costs: Number.NaN,
      win_rate: 0,
      trades: 0,
      gross_pnl: 0,
    });
    expect(result).toMatchObject({
      netPnl: 0,
      totalCosts: null,
      winRate: 0,
      trades: 0,
      grossPnl: 0,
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

  it("never renders a real cost as ₹0.0K", () => {
    expect(formatCosts(49)).toBe("<₹0.1K");
    expect(formatCosts(-49)).toBe("<₹0.1K");
  });

  it("dashes missing and non-finite costs", () => {
    expect(formatCosts(null)).toBe("—");
    expect(formatCosts(undefined)).toBe("—");
    expect(formatCosts(Number.NaN)).toBe("—");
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

  it("never renders a real value as ₹0.0K or a fake signed zero", () => {
    expect(formatPnlDisplay(-0.004)).toBe("<₹0.1K");
    expect(formatPnlDisplay(-49.9)).toBe("<₹0.1K");
    expect(formatPnlDisplay(0)).toBe("₹0.0K");
    expect(formatPnlDisplay(49.9)).toBe("<₹0.1K");
  });

  it("dashes non-finite P&L", () => {
    expect(formatPnlDisplay(Number.NaN)).toBe("—");
    expect(formatPnlDisplay(Number.POSITIVE_INFINITY)).toBe("—");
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

  it("never rounds across 0/100", () => {
    expect(formatWinRate(0.4)).toBe("<1%");
    expect(formatWinRate(99.6)).toBe(">99%");
    // Exact bounds keep their real value.
    expect(formatWinRate(0)).toBe("0%");
    expect(formatWinRate(100)).toBe("100%");
  });

  it("dashes non-finite win rates", () => {
    expect(formatWinRate(Number.NaN)).toBe("—");
    expect(formatWinRate(Number.POSITIVE_INFINITY)).toBe("—");
  });

  it("exposes the one rounded value used by text and colour", () => {
    expect(roundWinRate(49.5)).toBe(50);
    expect(roundWinRate(39.6)).toBe(40);
    expect(roundWinRate(Number.NaN)).toBeNull();
    expect(roundWinRate(undefined)).toBeNull();
  });
});

describe("formatNetPct", () => {
  it("formats a signed percent to one decimal", () => {
    expect(formatNetPct(2.34)).toBe("+2.3%");
    expect(formatNetPct(-1.24)).toBe("-1.2%");
  });

  it("treats the backend 0.0 no-notional sentinel as missing", () => {
    expect(formatNetPct(0)).toBe("—");
    expect(formatNetPct(null)).toBe("—");
    expect(formatNetPct(undefined)).toBe("—");
    expect(formatNetPct(Number.NaN)).toBe("—");
  });

  it("never prints a signed zero for a tiny real return", () => {
    expect(formatNetPct(0.04)).toBe("<0.1%");
    expect(formatNetPct(-0.04)).toBe("<0.1%");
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
    // BE is excluded from WR but counted in Trades, so the chip says so.
    expect(screen.getByText("all symbols · BE excluded")).toBeInTheDocument();
    expect(screen.getByTestId("summary-wr")).toBeInTheDocument();
    expect(screen.getByTestId("summary-wr").closest("[title]")?.getAttribute("title")).toContain("all symbols");
  });

  it("shows the week42 signals caption without a hardcoded date window (R55)", () => {
    render(
      () => <BacktestSummary totals={{ ...mockTotals, n_signals: 42, n_unfilled_friday: 5 }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-week42-caption")).toHaveTextContent(
      "42 signals · 5 unfilled (Fri)",
    );
    // Single-line ellipsis with full text on hover (rail-ux provenance pattern).
    const caption = screen.getByTestId("summary-week42-caption");
    expect(caption).toHaveAttribute("title", "42 signals · 5 unfilled (Fri)");
    expect(caption).not.toHaveTextContent("Oct 5");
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

  it("explains dense abbreviations in an expandable, keyboard-focusable legend", async () => {
    render(() => <BacktestSummary totals={richTotals} />, { wrapper: Wrapper });
    const toggle = screen.getByTestId("summary-metrics-legend-toggle");
    const legend = screen.getByTestId("summary-metrics-legend");

    // A native button is keyboard reachable, and the legend is controlled by it.
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle.getAttribute("aria-controls")).toBe(legend.id);
    expect(legend.style.display).toBe("none");

    // Definitions are real text (readable without hover), covering the
    // abbreviations that previously only had per-cell titles.
    for (const text of [
      "PF (profit factor) = gross profit ÷ gross loss",
      "WR (win rate) = wins ÷ decided trades",
      "MaxDD (max drawdown) = largest peak-to-trough fall",
      "W/L/BE = wins / losses / breakeven trade counts",
      "Net ÷ traded = net P&L ÷ summed traded notional",
      "Payoff = average win ÷ average loss magnitude",
    ]) {
      expect(legend).toHaveTextContent(text);
    }

    toggle.focus();
    expect(toggle).toHaveFocus();
    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(legend.style.display).toBe("block");

    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(legend.style.display).toBe("none");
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

  it("dashes missing totals instead of rendering them as zeros", () => {
    render(() => <BacktestSummary totals={{}} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-net-pnl")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-trades")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-costs")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-gross")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-wlbe")).toHaveTextContent("—");
  });

  it("dashes each W/L/BE field it does not have instead of fabricating zeros", () => {
    render(() => <BacktestSummary totals={{ ...richTotals, wins: 27, losses: undefined, breakeven: undefined }} />, { wrapper: Wrapper });
    expect(screen.getByTestId("summary-wlbe")).toHaveTextContent("27/—/—");
  });

  it("never claims a 0.0% Net ÷ traded return from the no-notional sentinel", () => {
    const { unmount } = render(
      () => <BacktestSummary totals={{ ...richTotals, net_pnl: 5000, net_pnl_pct: 0 }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-net-pct")).toHaveTextContent("—");
    unmount();
    render(
      () => <BacktestSummary totals={{ ...richTotals, net_pnl: 5, net_pnl_pct: 0.04 }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-net-pct")).toHaveTextContent("<0.1%");
  });

  it("names the win/loss P&L decomposition without overloading 'gross'", () => {
    render(() => <BacktestSummary totals={richTotals} />, { wrapper: Wrapper });
    expect(screen.getByText("Win P&L")).toBeInTheDocument();
    expect(screen.getByText("Loss P&L")).toBeInTheDocument();
    expect(screen.queryByText("Gross Profit")).not.toBeInTheDocument();
    expect(screen.queryByText("Gross Loss")).not.toBeInTheDocument();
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

  it("shows the cost-drag ratio only against positive gross P&L, labelled as gross P&L", () => {
    const { unmount } = render(
      () => <BacktestSummary totals={{ ...richTotals, gross_pnl: 10000, total_costs: 2500 }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-costs").parentElement?.textContent).toContain("25.0% of gross P&L");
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

  it("shows capital and index points/ticks/lots when totals carry them", () => {
    render(
      () => (
        <BacktestSummary
          totals={{
            ...mockTotals,
            capital: 100000,
            instrument_kind: "index",
            total_points: 4.1,
            total_ticks: 82,
            total_lots: 2,
          }}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("summary-capital")).toHaveTextContent("Capital: ₹1.0L");
    expect(screen.getByTestId("summary-index-points")).toHaveTextContent("+4.10 pts · 82 ticks · 2 lots");
    expect(screen.queryByTestId("summary-capital-strip")).not.toBeNull();
  });

  it("omits the capital/index strip on legacy totals", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("summary-capital-strip")).toBeNull();
    expect(screen.queryByTestId("summary-capital")).toBeNull();
    expect(screen.queryByTestId("summary-index-points")).toBeNull();
  });
});

describe("BacktestSummary vs Buy & Hold strip", () => {
  const mockTotals = {
    net_pnl: 15000,
    net_pnl_pct: 2.5,
    total_costs: 2500,
    win_rate: 65.5,
    trades: 42,
  };
  const holdBenchmark = {
    net_pnl: 10000,
    pct_return: 1.5,
    positive_symbols: 2,
    total_symbols: 3,
    per_symbol: [],
    capital_basis: "fixed_qty: 100 shares/symbol; costs via calculate_trading_costs",
  };

  it("renders strategy, hold, delta and beat_hold when benchmark beats hold", () => {
    render(
      () => <BacktestSummary totals={{ ...mockTotals, buy_hold: holdBenchmark }} />,
      { wrapper: Wrapper },
    );
    const strip = screen.getByTestId("summary-buy-hold-strip");
    expect(strip).toBeInTheDocument();
    expect(strip).toHaveAttribute("data-beat-hold", "true");
    expect(strip).toHaveTextContent("Strategy vs Buy & Hold");
    expect(strip).toHaveTextContent("Beat Buy & Hold");
    expect(screen.getByTestId("summary-buy-hold-strategy")).toHaveTextContent("+₹15.0K");
    expect(screen.getByTestId("summary-buy-hold-net-pnl")).toHaveTextContent("+₹10.0K");
    expect(screen.getByTestId("summary-buy-hold-pct")).toHaveTextContent("+1.5%");
    expect(screen.getByTestId("summary-buy-hold-delta")).toHaveTextContent("+₹5.0K");
    expect(screen.getByTestId("summary-buy-hold-basis")).toHaveTextContent("100 shares/symbol");
  });

  it("marks beat_hold false and shows the negative delta when strategy trails hold", () => {
    render(
      () => (
        <BacktestSummary
          totals={{ ...mockTotals, net_pnl: 5000, buy_hold: holdBenchmark }}
        />
      ),
      { wrapper: Wrapper },
    );
    const strip = screen.getByTestId("summary-buy-hold-strip");
    expect(strip).toHaveAttribute("data-beat-hold", "false");
    expect(strip).toHaveTextContent("Trail Buy & Hold");
    expect(screen.getByTestId("summary-buy-hold-delta")).toHaveTextContent("₹-5.0K");
  });

  it("omits the strip on legacy payloads without buy_hold", () => {
    render(() => <BacktestSummary totals={mockTotals} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("summary-buy-hold-strip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("summary-buy-hold-delta")).not.toBeInTheDocument();
  });
});

describe("BacktestSummary portfolio alpha detail", () => {
  const portfolioDetail = {
    strategy: "dd_dip_band",
    config: { days: 2190, lookback_peak: 120 },
    stats: { sharpe: 2.09, max_drawdown_pct: -11.18 },
    equity_curve: [
      { date: "2020-01-01", equity: 1000000, exposure: 1 },
      { date: "2023-01-01", equity: 1500000, exposure: 0 },
      { date: "2026-01-01", equity: 29238955, exposure: 1 },
    ],
    portfolio_trades: [
      { date: "2023-01-01", action: "CASH_SWITCH", exposure: 0 },
      { date: "2023-02-01", action: "REENTER", exposure: 1 },
    ],
    per_symbol: [
      { symbol: "RELIANCE", net_pnl: 1200000, contribution_pct: 6.24 },
      { symbol: "TCS", net_pnl: 720000, contribution_pct: 3.74 },
    ],
  };
  const totals = {
    net_pnl: 19238955,
    gross_pnl: 19300000,
    total_costs: 61045,
    win_rate: 58.4,
    trades: 412,
    pf: 1.85,
    sharpe_ratio: 2.09,
    max_drawdown: { abs_inr: 112000, pct: -11.18, peak_inr: 1000000 },
    buy_hold: {
      net_pnl: 15096347,
      pct_return: 301.93,
      positive_symbols: 44,
      total_symbols: 50,
      per_symbol: [],
      capital_basis: "equal-weight NIFTY50 basket",
    },
    portfolio_detail: portfolioDetail,
  };

  it("shows totals, buy-hold delta, equity curve, exposure switches and per-symbol contributions", () => {
    render(() => <BacktestSummary totals={totals} />, { wrapper: Wrapper });

    expect(screen.getByTestId("summary-net-pnl")).toHaveTextContent("+₹19239.0K");
    expect(screen.getByTestId("summary-wr")).toHaveTextContent("58%");
    expect(screen.getByTestId("summary-pf")).toHaveTextContent("1.9");
    const strip = screen.getByTestId("summary-buy-hold-strip");
    expect(strip).toHaveAttribute("data-beat-hold", "true");
    expect(screen.getByTestId("summary-buy-hold-net-pnl")).toHaveTextContent("+₹15096.3K");
    expect(screen.getByTestId("summary-buy-hold-delta")).toHaveTextContent("+₹4142.6K");

    const section = screen.getByTestId("summary-portfolio-section");
    expect(section).toHaveTextContent("Sharpe 2.09");
    expect(section).toHaveTextContent("1 cash switch");
    expect(section).toHaveTextContent("3 sessions");
    expect(screen.getByTestId("portfolio-equity-path")).toHaveAttribute("points");
    expect(screen.getByTestId("portfolio-row-RELIANCE")).toHaveTextContent("+₹1200.0K");
    expect(screen.getByTestId("portfolio-row-RELIANCE")).toHaveTextContent("+6.2%");
    expect(screen.getByTestId("portfolio-row-TCS")).toBeInTheDocument();
  });

  it("accepts an explicit portfolioDetail prop and omits the section on single-stock runs", () => {
    render(() => <BacktestSummary totals={{ net_pnl: 100, trades: 1 }} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("summary-portfolio-section")).not.toBeInTheDocument();
  });
});
