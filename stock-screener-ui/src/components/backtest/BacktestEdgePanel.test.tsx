// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { describe, expect, test, afterEach } from "vitest";
import { render, screen, cleanup } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { Trade } from "../../types/backtest";
import { BacktestEdgePanel } from "./BacktestEdgePanel";
import "@testing-library/jest-dom/vitest";

afterEach(() => cleanup());

function makeTrade(over: Partial<Trade> = {}): Trade {
  return {
    entry_price: 100,
    exit_price: 102,
    entry_time: "2026-02-16T09:30:00+05:30",
    exit_time: "2026-02-16T10:00:00+05:30",
    quantity: 10,
    gross_pnl: 20,
    gross_pnl_pct: 1,
    trading_costs: 2,
    net_pnl: 18,
    net_pnl_pct: 1.8,
    exit_reason: "TP",
    hold_duration_minutes: 30,
    date: "2026-02-16",
    ...over,
  } as Trade;
}

const Wrapper = ({ children }: { children: JSX.Element }) => <UIProvider>{children}</UIProvider>;

describe("BacktestEdgePanel", () => {
  test("shows a prompt when there are no trades", () => {
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={[]} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("edge-panel")).toBeNull();
    expect(screen.getByText(/Select a symbol with trades/)).toBeInTheDocument();
  });

  test("renders every edge section", () => {
    const trades = [
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30, exit_reason: "TP" }),
      makeTrade({ entry_time: "2026-02-17T13:30:00+05:30", net_pnl: -20, exit_reason: "SL", hold_duration_minutes: 200 }),
    ];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });

    expect(screen.getByTestId("edge-panel")).toBeInTheDocument();
    expect(screen.getByTestId("edge-section-side")).toBeInTheDocument();
    expect(screen.getByTestId("edge-section-time-of-day")).toBeInTheDocument();
    expect(screen.getByTestId("edge-section-weekday")).toBeInTheDocument();
    expect(screen.getByTestId("edge-section-hold-duration")).toBeInTheDocument();
    expect(screen.getByTestId("edge-section-exit-reason")).toBeInTheDocument();
    // Client bucketBy buckets carry no backend PF/expectancy — no meta subline.
    expect(screen.queryAllByTestId(/^edge-row-meta-/)).toHaveLength(0);
  });

  test("uses backend stats.edge hour buckets on the unfiltered payload", () => {
    const trades = [makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30 })];
    const stats = {
      edge: {
        byHour: [
          { key: "10", label: "10–11", count: 5, wins: 4, losses: 1, net_pnl: 500, profit_factor: null, expectancy: 100 },
          { key: "14", label: "14–15", count: 3, wins: 0, losses: 3, net_pnl: -90, profit_factor: 0, expectancy: -30 },
        ],
      },
    };
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} />, { wrapper: Wrapper });
    expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("10–11");
    expect(screen.getByTestId("edge-insight-worst")).toHaveTextContent("14–15");
    // Backend PF/expectancy preserved through the normaliser and rendered per bucket
    // (null PF = infinite, per formatPf convention).
    expect(screen.getByTestId("edge-row-meta-10")).toHaveTextContent("PF ∞ · Exp +₹100/trade");
    expect(screen.getByTestId("edge-row-meta-14")).toHaveTextContent("PF 0.0 · Exp ₹-30/trade");
    expect(screen.getByTestId("edge-row-10")).toHaveAttribute("title", expect.stringContaining("PF ∞"));
  });

  test("shows best/worst by symbol + pooled L/S + exit mix from pooled/backend stats (R51/R52/R54)", () => {
    const trades = [makeTrade({ net_pnl: 30 })];
    const stats = {
      exits: { TP: 3, SL: 4, EOD: 20, TRAILING_STOP: 1 },
      edge: {
        by_side: [
          { key: "LONG", label: "Long", count: 12, wins: 7, losses: 5, net_pnl: 1234 },
          { key: "SHORT", label: "Short", count: 3, wins: 1, losses: 2, net_pnl: -456 },
        ],
      },
    };
    const pooledTrades = [
      { symbol: "NETWEB", net_pnl: 100 },
      { symbol: "NETWEB", net_pnl: 50 },
      { symbol: "SBILIFE", net_pnl: -100 },
    ] as never[];
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} pooledTrades={pooledTrades} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("edge-insight-best-symbol")).toHaveTextContent("NETWEB");
    expect(screen.getByTestId("edge-insight-worst-symbol")).toHaveTextContent("SBILIFE");
    expect(screen.getByTestId("edge-pooled-side-line")).toHaveTextContent(
      "Long +₹1234 (12 trades) · Short ₹-456 (3 trades)",
    );
    expect(screen.getByTestId("edge-exits-mix")).toHaveTextContent("Exits (run): TP 3 · SL 4 · EOD 20 · Trailing stop 1");
  });

  test("omits pooled symbol / exits lines when pooled stats are absent (guards)", () => {
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={[makeTrade()]} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("edge-insight-best-symbol")).not.toBeInTheDocument();
    expect(screen.queryByTestId("edge-pooled-side-line")).not.toBeInTheDocument();
    expect(screen.queryByTestId("edge-exits-mix")).not.toBeInTheDocument();
  });

  test("falls back to filtered bucketBy when a filter is active (backend buckets ignored)", () => {
    const trades = [
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30 }),
      makeTrade({ entry_time: "2026-02-16T13:30:00+05:30", net_pnl: -20 }),
    ];
    const stats = {
      edge: { byHour: [{ key: "10", label: "10–11", count: 5, wins: 4, losses: 1, net_pnl: 500 }] },
    };
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} filters={{ side: "ALL", result: "WIN", reason: "ALL" }} />,
      { wrapper: Wrapper },
    );
    // WIN filter leaves only the 09:30 trade; backend 10–11 bucket must not appear
    expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("09–10");
    expect(screen.getByTestId("edge-insight-best")).not.toHaveTextContent("10–11");
  });

  test("reports best and worst time-of-day windows", () => {
    const trades = [
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30 }),
      makeTrade({ entry_time: "2026-02-16T13:30:00+05:30", net_pnl: -20 }),
    ];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });
    expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("09–10");
    expect(screen.getByTestId("edge-insight-worst")).toHaveTextContent("13–14");
  });
});
