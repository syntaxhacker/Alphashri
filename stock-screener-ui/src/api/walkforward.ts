import type { WalkForwardRequest, WalkForwardResponse } from "../types/walkforward";
import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "@/api/config";

/**
 * POST /api/backtest/walkforward, mirroring `runBacktest` in
 * `src/api/backtest.ts`: `fetchWithAuth` supplies the bearer-token header
 * (and refresh-on-401), the body is JSON, and a non-2xx `detail`/`error`
 * field becomes the thrown message. Unlike `runBacktest` this helper is
 * panel-local: it does not write the global backtest store, so a WFO run
 * never clobbers the normal /run results, charts or progress state.
 * The route maps handler `ValueError` to HTTP 400 (`{detail}`).
 */
/**
 * FastAPI 422 bodies carry `detail` as an array of {loc, msg, ...} objects;
 * stringifying that directly yields "[object Object]". Render each item as
 * "<last loc segment>: <msg>" (e.g. "train_days: Input should be a valid
 * integer") and never fall through to object stringification.
 */
function formatErrorDetail(detail: unknown, depth = 0): string | null {
  if (typeof detail === "string") return detail || null;
  if (typeof detail === "number") return String(detail);
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item || null;
        if (typeof item === "number") return String(item);
        if (item && typeof item === "object") {
          const rec = item as { loc?: unknown; msg?: unknown; message?: unknown };
          const loc = Array.isArray(rec.loc) ? rec.loc : [];
          const field = loc.length ? String(loc[loc.length - 1]) : "";
          const text =
            typeof rec.msg === "string" ? rec.msg : typeof rec.message === "string" ? rec.message : "";
          if (field && text) return `${field}: ${text}`;
          return text || field || null;
        }
        return null;
      })
      .filter((part): part is string => Boolean(part));
    return parts.length ? parts.join("; ") : null;
  }
  if (detail && typeof detail === "object") {
    const rec = detail as { msg?: unknown; message?: unknown; detail?: unknown };
    if (typeof rec.msg === "string" && rec.msg) return rec.msg;
    if (typeof rec.message === "string" && rec.message) return rec.message;
    // Prod 500/503 wrap as {detail:{code,detail:"..."}} — render the inner
    // message instead of dropping to the generic status text (depth-guarded).
    if (depth < 3) return formatErrorDetail(rec.detail, depth + 1);
    return null;
  }
  return null;
}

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
      msg = formatErrorDetail(errBody?.detail) ?? formatErrorDetail(errBody?.error) ?? msg;
    } catch {
      // Non-JSON error body (e.g. proxy 502): keep the status message.
    }
    throw new Error(msg);
  }

  return (await response.json()) as WalkForwardResponse;
}
