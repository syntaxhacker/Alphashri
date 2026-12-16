import { createSubscriber } from "./createSubscriber";
import { asApiError, isAbortError, type ApiError } from "../api/apiError";
import { fetchSectorCorrelation } from "../api/sectorCorrelation";
import type { SectorCorrelationResponse } from "../types/sector";

const { subscribe, notify } = createSubscriber();
export { subscribe, notify };

export let market: "india" | "america" = "india";
export let lookbackDays: number = 90;
export let data: SectorCorrelationResponse | null = null;
export let isLoading = false;
export let error: string | null = null;
/** Typed failure detail for status-aware Retry. Additive; `error` stays a string. */
export let apiError: ApiError | null = null;

export function setMarket(m: "india" | "america") {
  market = m;
  notify();
}

export function setLookbackDays(days: number) {
  lookbackDays = days;
  notify();
}

export function setIsLoading(loading: boolean) {
  isLoading = loading;
  notify();
}

export function setError(err: string | null, typed: ApiError | null = null) {
  error = err;
  apiError = typed;
  notify();
}

export function setCorrelationData(d: SectorCorrelationResponse) {
  data = d;
  notify();
}

/** A hung upstream must lose the race too, or this section stays loading. */
export const CORRELATION_FETCH_TIMEOUT_MS = 15_000;

export async function fetchCorrelationData() {
  setIsLoading(true);
  setError(null);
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
    setCorrelationData(response);
    setError(null);
  } catch (err) {
    if (isAbortError(err)) return;
    setError(
      err instanceof Error ? err.message : "Failed to fetch correlation data",
      asApiError(err, "Failed to fetch correlation data"),
    );
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    setIsLoading(false);
  }
}
