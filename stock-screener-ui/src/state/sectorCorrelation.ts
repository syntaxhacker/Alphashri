import { createFieldSubscriber } from "./createSubscriber";
import { asApiError, isAbortError, type ApiError } from "../api/apiError";
import { fetchSectorCorrelation } from "../api/sectorCorrelation";
import type { SectorCorrelationResponse } from "../types/sector";

type SectorCorrelationField =
  | "market"
  | "lookbackDays"
  | "data"
  | "isLoading"
  | "error"
  | "apiError";

const { subscribe, subscribeToFields, notify } =
  createFieldSubscriber<SectorCorrelationField>();
export { subscribe, subscribeToFields, notify };

export let market: "india" | "america" = "india";
export let lookbackDays: number = 90;
export let data: SectorCorrelationResponse | null = null;
export let isLoading = false;
export let error: string | null = null;
/** Typed failure detail for status-aware Retry. Additive; `error` stays a string. */
export let apiError: ApiError | null = null;

export function setMarket(m: "india" | "america") {
  market = m;
  notify(["market"]);
}

export function setLookbackDays(days: number) {
  lookbackDays = days;
  notify(["lookbackDays"]);
}

export function setIsLoading(loading: boolean) {
  isLoading = loading;
  notify(["isLoading"]);
}

export function setError(err: string | null, typed: ApiError | null = null) {
  error = err;
  apiError = typed;
  notify(["error", "apiError"]);
}

export function setCorrelationData(d: SectorCorrelationResponse) {
  data = d;
  notify(["data"]);
}

/** A hung upstream must lose the race too, or this section stays loading. */
export const CORRELATION_FETCH_TIMEOUT_MS = 15_000;

// Switching market/lookback can overlap two fetches. Only the newest request
// may publish: a slower older response must not overwrite its data, error or
// loading state (the shared isLoading would flip false while the new one runs).
let requestGeneration = 0;

/**
 * Test-only teardown (`__resetX` convention): restore defaults and advance the
 * generation so any in-flight fetch from the previous test cannot repopulate
 * the shared store when its late continuation resolves.
 */
export function __resetSectorCorrelationStore(): void {
  requestGeneration += 1;
  market = "india";
  lookbackDays = 90;
  data = null;
  isLoading = false;
  error = null;
  apiError = null;
  notify(["market", "lookbackDays", "data", "isLoading", "error", "apiError"]);
}

export async function fetchCorrelationData() {
  const generation = ++requestGeneration;
  // Start and settle each publish one field-scoped notification instead of the
  // five global passes (loading true, error clear, data, error clear, loading
  // false) the old sequential setters produced.
  isLoading = true;
  error = null;
  apiError = null;
  notify(["isLoading", "error", "apiError"]);
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error("Sector correlation fetch timed out")),
      CORRELATION_FETCH_TIMEOUT_MS,
    );
  });
  try {
    const response = await Promise.race([
      fetchSectorCorrelation({
        market,
        lookback_days: lookbackDays,
      }),
      timeout,
    ]);
    if (generation !== requestGeneration) return;
    data = response;
    error = null;
    apiError = null;
    isLoading = false;
    notify(["data", "error", "apiError", "isLoading"]);
  } catch (err) {
    if (generation !== requestGeneration) return;
    if (isAbortError(err)) {
      isLoading = false;
      notify(["isLoading"]);
      return;
    }
    error = err instanceof Error ? err.message : "Failed to fetch correlation data";
    apiError = asApiError(err, "Failed to fetch correlation data");
    isLoading = false;
    notify(["error", "apiError", "isLoading"]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}
