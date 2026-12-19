import { API_BASE } from "@/api/config";
import { fetchJsonWithAuth } from "../state/auth";
import type { MonteCarloRequest, MonteCarloSummary } from "../types/monteCarlo";

export const MONTE_CARLO_ENDPOINT = "/api/backtest/montecarlo";

export interface MonteCarloRequestOptions {
  /** Abort the in-flight request when the caller supersedes it. */
  signal?: AbortSignal;
}

/**
 * `POST /api/backtest/montecarlo`.
 *
 * `fetchJsonWithAuth` is the shared authenticated helper from `state/auth`:
 * it attaches the bearer token (and refreshes on a 401), turns a non-2xx body
 * into the typed `ApiError` with the backend's `detail`/`message`, and parses
 * the JSON success body. This call is panel-local and never writes the global
 * backtest store, so a simulation cannot clobber /run results.
 */
export async function runMonteCarlo(
  payload: MonteCarloRequest,
  opts: MonteCarloRequestOptions = {},
): Promise<MonteCarloSummary> {
  return fetchJsonWithAuth<MonteCarloSummary>(
    `${API_BASE}${MONTE_CARLO_ENDPOINT}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: opts.signal,
    },
    "Monte Carlo request failed",
  );
}
