/** Shared JSON helpers for report API clients (event watch, profitability). */

import { fetchWithAuth } from "../state/auth";
import { apiErrorFromResponse, asApiError, isAbortError } from "./apiError";

export async function parseReportJson<T>(
  response: Response,
  fallback: string,
): Promise<T> {
  if (!response.ok) throw await apiErrorFromResponse(response, fallback);
  return response.json();
}

/** Fetch a JSON report endpoint, surfacing failures as the shared typed ApiError. */
export async function fetchReportJson<T>(
  url: string,
  signal: AbortSignal | undefined,
  fallback: string,
): Promise<T> {
  let response: Response;
  try {
    response = await fetchWithAuth(url, { signal });
  } catch (error) {
    // An abort keeps its own semantics; a network failure becomes typed.
    if (isAbortError(error)) throw error;
    throw asApiError(error, fallback);
  }
  return parseReportJson(response, fallback);
}
