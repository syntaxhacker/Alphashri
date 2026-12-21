import { API_BASE } from "@/api/config";
import { fetchJsonWithAuth } from "../state/auth";
import type {
  MonteCarloBackendMethod,
  MonteCarloRequest,
  MonteCarloSummary,
  MonteCarloWireRequest,
} from "../types/monteCarlo";

export const MONTE_CARLO_ENDPOINT = "/api/backtest/montecarlo";

const MAX_SEED = 0xffff_ffff;

export interface MonteCarloRequestOptions {
  /** Abort the in-flight request when the caller supersedes it. */
  signal?: AbortSignal;
}

/**
 * Non-negative 32-bit seed, from the platform CSPRNG when available.
 * The backend rejects negative seeds, so the result is always in
 * `[0, 2^32 - 1]`.
 */
export function createMonteCarloSeed(): number {
  const webCrypto = globalThis.crypto;
  if (webCrypto?.getRandomValues) {
    const buffer = new Uint32Array(1);
    webCrypto.getRandomValues(buffer);
    return buffer[0];
  }
  return Math.floor(Math.random() * (MAX_SEED + 1));
}

/**
 * Translate the UI request into the backend contract:
 *
 * - `"shuffle"` -> `"permutation"` (the backend's name for it),
 * - a `null`/omitted seed -> a generated non-negative integer,
 * - `ruin_threshold_fraction` -> `ruin_threshold`, which the backend
 *   multiplies by `initial_equity` (so it is a fraction, not an absolute
 *   equity floor).
 */
export function toMonteCarloWireRequest(payload: MonteCarloRequest): MonteCarloWireRequest {
  const method: MonteCarloBackendMethod =
    payload.method === "shuffle" ? "permutation" : "bootstrap";
  return {
    trade_pnl: payload.trade_pnl,
    n_sims: payload.n_sims,
    method,
    seed: payload.seed ?? createMonteCarloSeed(),
    initial_equity: payload.initial_equity,
    ruin_threshold: payload.ruin_threshold_fraction,
    horizon: payload.horizon,
  };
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
      body: JSON.stringify(toMonteCarloWireRequest(payload)),
      signal: opts.signal,
    },
    "Monte Carlo request failed",
  );
}
