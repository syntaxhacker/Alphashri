import type { WalkForwardRequest, WalkForwardResponse } from "../types/walkforward";
import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "@/api/config";
import { formatErrorDetail } from "./apiError";

/**
 * POST /api/backtest/walkforward, mirroring `runBacktest` in
 * `src/api/backtest.ts`: `fetchWithAuth` supplies the bearer-token header
 * (and refresh-on-401), the body is JSON, and a non-2xx `detail`/`error`
 * field becomes the thrown message. Unlike `runBacktest` this helper is
 * panel-local: it does not write the global backtest store, so a WFO run
 * never clobbers the normal /run results, charts or progress state.
 * The route maps handler `ValueError` to HTTP 400 (`{detail}`).
 */
export async function runWalkForward(
  request: WalkForwardRequest,
): Promise<WalkForwardResponse> {
  const response = await fetchWithAuth(`${API_BASE}/api/backtest/walkforward`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    let msg = `Walk-forward request failed (${response.status})`;
    try {
      const errBody = (await response.json()) as { detail?: unknown; error?: unknown };
      // One level deeper than the 422 shape: prod 500/503 wraps as
      // {detail:{code,detail:"..."}}.
      msg = formatErrorDetail(errBody?.detail, 3) ?? formatErrorDetail(errBody?.error, 3) ?? msg;
    } catch {
      // Non-JSON error body (e.g. proxy 502): keep the status message.
    }
    throw new Error(msg);
  }

  return (await response.json()) as WalkForwardResponse;
}
