// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { BacktestMonteCarloSection } from "./BacktestMonteCarloSection";
import { tradePnlInExitOrder } from "./tradePnl";
import { createMonteCarloSeed, runMonteCarlo } from "../../api/monteCarlo";
import type { PooledRawTrade } from "../../types/backtest";
import type { MonteCarloSummary } from "../../types/monteCarlo";

const auth = vi.hoisted(() => ({
  user: { initial_capital: 250_000 } as { initial_capital: number } | null,
}));

vi.mock("../../api/monteCarlo", () => ({
  runMonteCarlo: vi.fn(),
  createMonteCarloSeed: vi.fn(() => 424242),
}));

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => auth,
}));

const mockedRun = vi.mocked(runMonteCarlo);
const mockedSeed = vi.mocked(createMonteCarloSeed);

const Wrapper = (props: { children: JSX.Element }) => (
  <UIProvider>{props.children}</UIProvider>
);

function makeSummary(overrides: Partial<MonteCarloSummary> = {}): MonteCarloSummary {
  return {
    method: "bootstrap",
    n_sims: 1000,
    seed: 424242,
    horizon: 3,
    initial_equity: 250_000,
    ruin_threshold: 0.5,
    percentiles: {
      final_pnl: { p5: -100, p25: 0, p50: 100, p75: 200, p95: 300 },
      max_drawdown_pct: { p5: 1, p25: 2, p50: 3, p75: 4, p95: 5 },
    },
    prob_profit: 0.6,
    risk_of_ruin: 0.1,
    expectancy_mean: 10,
    expectancy_p5: -1,
    expectancy_p95: 20,
    longest_loss_streak_median: 1,
    longest_loss_streak_p95: 2,
    worst_final_pnl: -100,
    best_final_pnl: 200,
    histogram: { bins: [0, 100, 200], counts: [1, 2] },
    ...overrides,
  };
}

const TRADES: PooledRawTrade[] = [
  {
    symbol: "B",
    exit_time: "2026-01-02T10:00:00",
    gross_pnl: 200,
    trading_costs: 20,
    net_pnl: 180,
  },
  {
    symbol: "A",
    exit_time: "2026-01-01T10:00:00",
    gross_pnl: 100,
    trading_costs: 10,
    net_pnl: 90,
  },
  { symbol: "C", exit_time: "2026-01-03T10:00:00", net_pnl: 50 },
];

beforeEach(() => {
  auth.user = { initial_capital: 250_000 };
  mockedRun.mockReset();
  mockedSeed.mockReset();
  mockedSeed.mockReturnValue(424242);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BacktestMonteCarloSection", () => {
  it("derives exit-ordered canonical net P&L and posts the default simulation", async () => {
    mockedRun.mockResolvedValue(makeSummary());

    render(() => <BacktestMonteCarloSection trades={TRADES} includeCosts />, {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(1));
    const [payload, options] = mockedRun.mock.calls[0];
    expect(payload).toEqual({
      trade_pnl: [90, 180, 50],
      n_sims: 1000,
      method: "bootstrap",
      seed: 424242,
      initial_equity: 250_000,
      ruin_threshold_fraction: 0.5,
      horizon: 3,
    });
    expect(options?.signal).toBeDefined();
    expect(options?.signal?.aborted).toBe(false);

    expect(await screen.findByTestId("mc-summary")).toBeInTheDocument();
  });

  it("uses gross P&L when costs are excluded", async () => {
    mockedRun.mockResolvedValue(makeSummary());

    render(() => <BacktestMonteCarloSection trades={TRADES} includeCosts={false} />, {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(1));
    expect(mockedRun.mock.calls[0][0].trade_pnl).toEqual([100, 200, 50]);
  });

  it("uses the stored net when the cost mode is unknown", async () => {
    mockedRun.mockResolvedValue(makeSummary());

    render(() => <BacktestMonteCarloSection trades={TRADES} />, { wrapper: Wrapper });

    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(1));
    expect(mockedRun.mock.calls[0][0].trade_pnl).toEqual([90, 180, 50]);
  });

  it.each([
    ["zero capital", { initial_capital: 0 }],
    ["no user", null],
  ])("falls back to 100000 initial equity with %s", async (_label, user) => {
    auth.user = user;
    mockedRun.mockResolvedValue(makeSummary());

    render(() => <BacktestMonteCarloSection trades={TRADES} />, { wrapper: Wrapper });

    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(1));
    expect(mockedRun.mock.calls[0][0].initial_equity).toBe(100_000);
  });

  it("shows the loading state while the simulation is in flight", async () => {
    mockedRun.mockImplementation(() => new Promise<MonteCarloSummary>(() => {}));

    render(() => <BacktestMonteCarloSection trades={TRADES} />, { wrapper: Wrapper });

    expect(await screen.findByTestId("mc-loading")).toBeInTheDocument();
  });

  it("aborts a superseded request when the trades change", async () => {
    const [trades, setTrades] = createSignal<PooledRawTrade[]>([TRADES[0]]);
    mockedRun.mockImplementation(() => new Promise<MonteCarloSummary>(() => {}));

    render(() => <BacktestMonteCarloSection trades={trades()} />, { wrapper: Wrapper });

    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(1));
    const firstSignal = mockedRun.mock.calls[0][1]?.signal;
    expect(firstSignal?.aborted).toBe(false);

    setTrades([TRADES[1]]);

    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(2));
    expect(firstSignal?.aborted).toBe(true);
    const secondSignal = mockedRun.mock.calls[1][1]?.signal;
    expect(secondSignal?.aborted).toBe(false);

    cleanup();
    expect(secondSignal?.aborted).toBe(true);
  });

  it("does not call the engine without pooled trades", async () => {
    render(() => <BacktestMonteCarloSection trades={[]} />, { wrapper: Wrapper });

    await Promise.resolve();
    expect(mockedRun).not.toHaveBeenCalled();
    expect(screen.getByTestId("mc-section-empty")).toHaveTextContent(
      "Run a backtest with trades",
    );
  });

  it("says history keeps no pooled trades instead of claiming there were none", async () => {
    render(() => <BacktestMonteCarloSection trades={[]} historyLoaded />, {
      wrapper: Wrapper,
    });

    await Promise.resolve();
    expect(mockedRun).not.toHaveBeenCalled();
    expect(screen.getByTestId("mc-section-empty")).toHaveTextContent(
      "Saved backtests keep results but not the pooled per-trade P&L. Re-run this backtest to simulate it.",
    );
  });

  it("renders the request error instead of a summary", async () => {
    mockedRun.mockRejectedValue(new Error("trade_pnl must not be empty"));

    render(() => <BacktestMonteCarloSection trades={TRADES} />, { wrapper: Wrapper });

    expect(await screen.findByTestId("mc-error")).toHaveTextContent(
      "trade_pnl must not be empty",
    );
    expect(screen.queryByTestId("mc-summary")).not.toBeInTheDocument();
  });
});

describe("tradePnlInExitOrder", () => {
  it("falls back to entry time and skips trades without a readable P&L", () => {
    expect(
      tradePnlInExitOrder([
        { symbol: "X", entry_time: "2026-01-02T10:00:00", net_pnl: 20 },
        { symbol: "Y", entry_time: "2026-01-01T10:00:00", net_pnl: 10 },
        { symbol: "Z", net_pnl: Number.NaN },
        { symbol: "W" },
      ]),
    ).toEqual([10, 20]);
  });
});
