/**
 * Monte Carlo analysis of backtest results.
 *
 * Two shapes live here:
 *
 * - `MonteCarloRequest` is the UI-facing request. It uses the UI method names
 *   ("shuffle") and expresses the ruin floor as a fraction.
 * - `MonteCarloSummary` mirrors `backtest/monte_carlo.py` field for field, so a
 *   raw backend response can be rendered without reshaping.
 *
 * Conventions:
 *
 * - `prob_profit` / `risk_of_ruin` are fractions in [0, 1] (render ×100).
 * - `max_drawdown_pct` percentiles are already percent units.
 * - `histogram.bins` are ascending bin EDGES (numpy.histogram convention):
 *   `bins.length === counts.length + 1`, bin `i` spans `[bins[i], bins[i+1]]`.
 */

/** How a simulated path is built, as selected in the UI. */
export type MonteCarloMethod = "bootstrap" | "shuffle";

/** Method names accepted by `backtest/monte_carlo.py` and echoed back. */
export type MonteCarloBackendMethod = "bootstrap" | "permutation";

/**
 * Payload for `POST /api/backtest/montecarlo`.
 *
 * `runMonteCarlo` translates this into `MonteCarloWireRequest`: "shuffle"
 * becomes "permutation", a missing seed is generated client-side, and
 * `ruin_threshold_fraction` is sent as the backend's `ruin_threshold`.
 */
export interface MonteCarloRequest {
  /** Per-trade net P&L in account currency, in execution order. */
  trade_pnl: number[];
  /** Number of simulated equity paths. */
  n_sims: number;
  method: MonteCarloMethod;
  /** Deterministic RNG seed; `null`/omitted asks the client to generate one. */
  seed?: number | null;
  /** Starting equity for every simulated path. */
  initial_equity: number;
  /**
   * Ruin floor as a FRACTION of `initial_equity`, in [0, 1]: a path is ruined
   * when equity ever falls to or below
   * `ruin_threshold_fraction * initial_equity`. This is not an absolute
   * equity level.
   */
  ruin_threshold_fraction: number;
  /** Trades per simulated path. */
  horizon: number;
}

/** Request body actually POSTed; uses the backend's parameter names. */
export interface MonteCarloWireRequest {
  trade_pnl: number[];
  n_sims: number;
  method: MonteCarloBackendMethod;
  seed: number;
  initial_equity: number;
  /**
   * Fraction of initial equity, in [0, 1]. The backend compares equity
   * against `ruin_threshold * initial_equity`.
   */
  ruin_threshold: number;
  horizon: number;
}

/** Percentile band shared by final P&L, max drawdown and drawdown absolute. */
export interface MonteCarloPercentiles {
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

/** The three percentile distributions returned by the backend. */
export interface MonteCarloPercentileSet {
  /** Final P&L across paths, in account currency. */
  final_pnl: MonteCarloPercentiles;
  /** Max drawdown in % of path equity (positive magnitude). */
  max_drawdown_pct: MonteCarloPercentiles;
  /** Max drawdown in account currency. Optional: the panel does not render it. */
  max_drawdown_abs?: MonteCarloPercentiles;
}

/** Final P&L distribution as a binned histogram. */
export interface MonteCarloHistogram {
  /** Ascending bin edges; length is `counts.length + 1`. */
  bins: number[];
  /** Paths per bin; bin `i` spans `bins[i]`..`bins[i + 1]`. */
  counts: number[];
}

/**
 * Summary returned by `POST /api/backtest/montecarlo`, matching
 * `simulate_monte_carlo` in `backtest/monte_carlo.py`.
 */
export interface MonteCarloSummary {
  /** Backend echoes "bootstrap"/"permutation"; "shuffle" is accepted for older callers. */
  method: MonteCarloBackendMethod | MonteCarloMethod;
  n_sims: number;
  /** The seed the backend ran with (always an integer; typed nullable for callers). */
  seed?: number | null;
  /** Effective trades per path. */
  horizon?: number;
  initial_equity?: number;
  /** Ruin floor as a fraction of initial equity, in [0, 1]. */
  ruin_threshold?: number;
  percentiles: MonteCarloPercentileSet;
  /** Share of paths ending profitable, 0..1. */
  prob_profit: number;
  /** Share of paths that breached the ruin threshold, 0..1. */
  risk_of_ruin: number;
  /** Mean per-path expectancy, in account currency. */
  expectancy_mean: number;
  /** 5th percentile of per-path expectancy, in account currency. */
  expectancy_p5: number;
  /** 95th percentile of per-path expectancy, in account currency. */
  expectancy_p95: number;
  /** Median longest losing streak across paths, in trades. */
  longest_loss_streak_median: number;
  /** 95th percentile longest losing streak, in trades. */
  longest_loss_streak_p95: number;
  /** Worst path's final P&L, in account currency. */
  worst_final_pnl: number;
  /** Best path's final P&L, in account currency. */
  best_final_pnl: number;
  histogram: MonteCarloHistogram;
}
