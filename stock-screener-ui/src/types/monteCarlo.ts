/**
 * Monte Carlo analysis of backtest results.
 *
 * These shapes mirror the planned backend summary for
 * `POST /api/backtest/montecarlo`:
 *
 * - `prob_profit` / `risk_of_ruin` are fractions in [0, 1] (render ×100).
 * - `max_drawdown_pct` percentiles are already percent units.
 * - `histogram.bins` are ascending bin EDGES (numpy.histogram convention):
 *   `bins.length === counts.length + 1`, bin `i` spans `[bins[i], bins[i+1]]`.
 */

/** How a simulated path is built from the observed trade sequence. */
export type MonteCarloMethod = "bootstrap" | "shuffle";

/** Payload for `POST /api/backtest/montecarlo`. */
export interface MonteCarloRequest {
  /** Per-trade net P&L in account currency, in execution order. */
  trade_pnl: number[];
  /** Number of simulated equity paths. */
  n_sims: number;
  method: MonteCarloMethod;
  /** Deterministic RNG seed; `null`/omitted lets the backend pick one. */
  seed?: number | null;
  /** Starting equity for every simulated path. */
  initial_equity: number;
  /** Equity level at or below which a path counts as ruined. */
  ruin_threshold: number;
  /** Trades per simulated path. */
  horizon: number;
}

/** Percentile band shared by final P&L (currency) and max drawdown (%). */
export interface MonteCarloPercentiles {
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

/** Distribution of per-path expectancy, in account currency. */
export interface MonteCarloExpectancy {
  mean: number;
  p5: number;
  p95: number;
}

/** Distribution of the longest losing streak per path, in trades. */
export interface MonteCarloStreak {
  median: number;
  p95: number;
}

/** Final P&L distribution as a binned histogram. */
export interface MonteCarloHistogram {
  /** Ascending bin edges; length is `counts.length + 1`. */
  bins: number[];
  /** Paths per bin; bin `i` spans `bins[i]`..`bins[i + 1]`. */
  counts: number[];
}

/** Summary returned by `POST /api/backtest/montecarlo`. */
export interface MonteCarloSummary {
  method: MonteCarloMethod;
  n_sims: number;
  seed: number | null;
  /** Final P&L percentiles across paths, in account currency. */
  final_pnl: MonteCarloPercentiles;
  /** Max drawdown percentiles, in % of path equity (positive magnitude). */
  max_drawdown_pct: MonteCarloPercentiles;
  /** Share of paths ending profitable, 0..1. */
  prob_profit: number;
  /** Share of paths that breached the ruin threshold, 0..1. */
  risk_of_ruin: number;
  expectancy: MonteCarloExpectancy;
  longest_losing_streak: MonteCarloStreak;
  /** Worst path's final P&L, in account currency. */
  worst_final_pnl: number;
  /** Best path's final P&L, in account currency. */
  best_final_pnl: number;
  histogram: MonteCarloHistogram;
}
