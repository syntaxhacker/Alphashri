import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { isAbortError } from "../../api/apiError";
import { createMonteCarloSeed, runMonteCarlo } from "../../api/monteCarlo";
import type { PooledRawTrade } from "../../types/backtest";
import type { MonteCarloSummary } from "../../types/monteCarlo";
import { useAuth } from "../auth/AuthProvider";
import { EmptyState } from "../common/states";
import { MonteCarloPanel } from "./MonteCarloPanel";
import { tradePnlInExitOrder } from "./tradePnl";

/** Defaults for the auto-run: enough paths to be stable, cheap enough to be interactive. */
export const MONTE_CARLO_N_SIMS = 1000;
export const MONTE_CARLO_RUIN_FRACTION = 0.5;
export const MONTE_CARLO_FALLBACK_EQUITY = 100_000;

export interface BacktestMonteCarloSectionProps {
  /** Pooled raw trades for the displayed run (empty after a history load). */
  trades: readonly PooledRawTrade[];
  /** Cost mode the displayed run used; drives per-trade canonical net. */
  includeCosts?: boolean;
  /**
   * True when the displayed results came from saved history. History keeps
   * results but not pooled trades, so an empty list means "re-run to
   * simulate", not "this run had no trades".
   */
  historyLoaded?: boolean;
}

/**
 * Monte Carlo section body: derives per-trade net P&L from the displayed run's
 * pooled trades, runs the panel-local simulation (never the global backtest
 * store) and aborts a superseded request when the trades change.
 */
export function BacktestMonteCarloSection(props: BacktestMonteCarloSectionProps) {
  const auth = useAuth();
  const [summary, setSummary] = createSignal<MonteCarloSummary | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const tradePnl = createMemo(() => tradePnlInExitOrder(props.trades, props.includeCosts));
  // The simulation pools every displayed trade, so the panel can state its sample.
  const symbolCount = createMemo(() => new Set(props.trades.map((t) => t.symbol)).size);
  let controller: AbortController | null = null;
  let requestSeq = 0;

  const abortInFlight = () => {
    controller?.abort();
    controller = null;
  };
  onCleanup(abortInFlight);

  createEffect(() => {
    const pnl = tradePnl();
    const capital = auth.user?.initial_capital;
    const initialEquity =
      capital && capital > 0 ? capital : MONTE_CARLO_FALLBACK_EQUITY;
    const seq = ++requestSeq;
    abortInFlight();

    if (pnl.length === 0) {
      setSummary(null);
      setError(null);
      setLoading(false);
      return;
    }

    controller = new AbortController();
    const { signal } = controller;
    setSummary(null);
    setError(null);
    setLoading(true);

    void runMonteCarlo(
      {
        trade_pnl: pnl,
        n_sims: MONTE_CARLO_N_SIMS,
        method: "bootstrap",
        seed: createMonteCarloSeed(),
        initial_equity: initialEquity,
        ruin_threshold_fraction: MONTE_CARLO_RUIN_FRACTION,
        horizon: pnl.length,
      },
      { signal },
    )
      .then((result) => {
        if (seq !== requestSeq || signal.aborted) return;
        setSummary(result);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (seq !== requestSeq || signal.aborted) return;
        if (isAbortError(err)) {
          setLoading(false);
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
  });

  const hasTrades = () => tradePnl().length > 0;
  // The effect runs after the first paint; treat "trades, no outcome yet" as
  // loading so the panel never flashes its empty state before the request.
  const simulating = () =>
    loading() || (hasTrades() && summary() === null && error() === null);

  return (
    <Show
      when={hasTrades()}
      fallback={
        <EmptyState
          kind="no-data"
          title="Monte Carlo needs trades"
          description={
            props.historyLoaded
              ? "Saved backtests keep results but not the pooled per-trade P&L. Re-run this backtest to simulate it."
              : "Run a backtest with trades to simulate the distribution of outcomes."
          }
          data-testid="mc-section-empty"
        />
      }
    >
      <MonteCarloPanel
        summary={summary()}
        loading={simulating()}
        error={error()}
        tradeCount={tradePnl().length}
        symbolCount={symbolCount()}
      />
    </Show>
  );
}
