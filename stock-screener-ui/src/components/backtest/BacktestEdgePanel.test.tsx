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
    expect(screen.getByTestId("edge-empty")).toBeInTheDocument();
    expect(screen.getByText(/Select a symbol with trades/)).toBeInTheDocument();
  });

  test("shows the filtered empty state when every trade is filtered out", () => {
    const trades = [makeTrade({ net_pnl: -20, exit_reason: "SL" })];
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} filters={{ side: "ALL", result: "WIN", reason: "ALL" }} />,
      { wrapper: Wrapper },
    );
    expect(screen.queryByTestId("edge-panel")).toBeNull();
    expect(screen.getByTestId("edge-filtered-empty")).toHaveTextContent("No trades match the current filters.");
  });

  test("renders every edge section", () => {
    const trades = [
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30, exit_reason: "TP" }),
      makeTrade({ entry_time: "2026-02-17T13:30:00+05:30", net_pnl: -20, exit_reason: "SL", hold_duration_minutes: 200 }),
    ];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });

    const panel = screen.getByTestId("edge-panel");
    expect(panel).toBeInTheDocument();
    // The collapsible body owns vertical scrolling (and its scroll cue); the
    // edge content must not create a nested scroll region that hides sections.
    expect(panel.className).not.toContain("overflow-auto");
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

  test("orders sections side → exit reason so the last section sits at the end of the scrollport", () => {
    const trades = [
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30, exit_reason: "TP" }),
      makeTrade({ entry_time: "2026-02-17T13:30:00+05:30", net_pnl: -20, exit_reason: "SL", hold_duration_minutes: 200 }),
    ];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });
    const panel = screen.getByTestId("edge-panel");
    const order = [...panel.querySelectorAll('[data-testid^="edge-section-"]')].map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(order).toEqual([
      "edge-section-side",
      "edge-section-time-of-day",
      "edge-section-weekday",
      "edge-section-hold-duration",
      "edge-section-exit-reason",
    ]);
    // No descendant may introduce its own scrollport: the CollapsiblePanel body
    // is the only scroller, so its scroll cue always matches real overflow.
    const nested = [...panel.querySelectorAll<HTMLElement>("*")].filter((el) => {
      const cls = el.getAttribute("class") ?? "";
      return /overflow-(auto|scroll)/.test(cls) || /(auto|scroll)/.test(el.style.overflowY) || /(auto|scroll)/.test(el.style.overflowX);
    });
    expect(nested).toEqual([]);
  });

  test("narrow rail: bucket rows truncate fixed cells instead of overflowing the row", () => {
    const trades = [makeTrade({ exit_reason: "TRAILING_STOP_WITH_A_VERY_LONG_REASON" })];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });
    const row = screen.getByTestId("edge-row-TRAILING_STOP_WITH_A_VERY_LONG_REASON");
    // Full label stays available as the native tooltip, the visible cell ellipsizes.
    expect(row).toHaveAttribute("title", expect.stringContaining("TRAILING_STOP_WITH_A_VERY_LONG_REASON"));
    const cells = [...row.querySelectorAll<HTMLElement>("p")];
    expect(cells.length).toBeGreaterThanOrEqual(3);
    for (const cell of cells) {
      expect(cell.style.overflow).toBe("hidden");
      expect(cell.style.textOverflow).toBe("ellipsis");
      expect(cell.style.whiteSpace).toBe("nowrap");
      expect(cell.style.minWidth).toMatch(/^0(px)?$/);
    }
    const bar = row.querySelector<HTMLElement>("div.relative");
    expect(bar).not.toBeNull();
    expect(bar!.style.minWidth).toMatch(/^0(px)?$/);
    const line = row.firstElementChild as HTMLElement;
    expect(line.style.minWidth).toMatch(/^0(px)?$/);
  });

  test("meta subline wraps within the rail and never forces a row wider", () => {
    const trades = [makeTrade()];
    const stats = {
      edge: {
        byHour: [
          {
            key: "10",
            label: "10–11",
            count: 5,
            wins: 4,
            losses: 1,
            net_pnl: 500,
            profit_factor: null,
            expectancy: 100,
          },
        ],
      },
    };
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} />, { wrapper: Wrapper });
    const meta = screen.getByTestId("edge-row-meta-10");
    expect(meta.style.marginLeft).toBe("68px");
    expect(meta.style.minWidth).toMatch(/^0(px)?$/);
    expect(meta.style.overflowWrap).toBe("anywhere");
    expect(meta.style.textAlign).toBe("right");
  });

  test("summary and insight lines wrap long content instead of overflowing horizontally", () => {
    const trades = [makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30 })];
    render(() => <BacktestEdgePanel symbol="NETWEB-LONG-SYMBOL-NAME" trades={trades} />, { wrapper: Wrapper });
    const header = screen.getByText(/NETWEB-LONG-SYMBOL-NAME/).closest("p");
    expect(header).not.toBeNull();
    expect(header!.style.overflowWrap).toBe("anywhere");
    for (const id of ["edge-insight-best", "edge-insight-worst"]) {
      const line = screen.getByTestId(id);
      expect(line.style.overflowWrap).toBe("anywhere");
      expect(line.style.display).toBe("block");
    }
  });
});
