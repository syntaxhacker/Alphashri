/**
 * One typed HTTP error contract for API helpers, stores and panels.
 *
 * `message` is always populated, so a panel that renders `error` as a string is
 * unaffected; `status`, `kind` and `retryAfterMs` are the additive detail a
 * status-aware Retry needs. An abort is never routed through here as an error —
 * callers use `isAbortError` to treat it as a silent no-op.
 */

export type ApiErrorKind =
  | "unauthorized"
  /** Legacy alias still emitted by OptionDockError for 401. */
  | "auth"
  | "rate_limited"
  | "aborted"
  | "network"
  | "server"
  | "client"
  | "not_fno"
  | "credential_missing"
  | "upstream"
  | "timeout";

/** Plain-words guidance for a backend that has no market-data token configured. */
export const CREDENTIAL_MISSING_MESSAGE =
  "Market data token not configured — set UPSTOX_ANALYTICS_TOKEN and restart";

export class ApiError extends Error {
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  readonly kind: ApiErrorKind;
  /** Backend error code (`upstox_credential_missing`, `not_fno`, …), never rendered raw. */
  readonly code: string | null;

  constructor(
    message: string,
    status: number | null,
    retryAfterMs: number | null = null,
    kind?: ApiErrorKind,
    code: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.kind = kind ?? kindFromStatus(status);
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function kindFromStatus(status: number | null): ApiErrorKind {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate_limited";
  if (status === 0 || status === null) return "network";
  if (status >= 500) return "server";
  return "client";
}

export function retryAfterMsOf(response: Response): number | null {
  const header = response.headers?.get?.("Retry-After");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  }
  return null;
}

/**
 * Plain-words message for a structured backend error. Known codes map to
 * guidance a user can act on; an unknown code keeps the server's own sentence
 * (still prose, never the code itself) and, without one, falls back with the
 * HTTP status. Raw JSON is never returned: a panel rendering `message` must
 * never leak `{"code":…}` into the UI.
 */
export function humanMessageForApiCode(
  code: string | null,
  detail: string,
  status: number | null,
  fallback: string,
): string {
  if (code === "upstox_credential_missing") return CREDENTIAL_MISSING_MESSAGE;
  if (code === "not_fno") {
    const symbol = /:\s*(\S+)\s*$/.exec(detail)?.[1];
    if (symbol) return `Not an F&O underlying: ${symbol}`;
    return detail && !/unknown underlying/i.test(detail) ? detail : "Not an F&O underlying";
  }
  if (code === "upstox_auth_required") return "Reconnect Upstox in Settings";
  if (detail) return detail;
  return code && status != null ? `${fallback} (HTTP ${status})` : fallback;
}

function kindForApiCode(code: string | null): ApiErrorKind | null {
  switch (code) {
    case "upstox_credential_missing":
      return "credential_missing";
    case "not_fno":
      return "not_fno";
    case "rate_limited":
      return "rate_limited";
    case "upstox_auth_required":
      return "unauthorized";
    default:
      return null;
  }
}

/** `{code, detail}` may sit at the top level or nested under FastAPI's `detail`. */
function parseErrorBody(body: unknown): { code: string | null; detail: string } {
  if (!body || typeof body !== "object") return { code: null, detail: "" };
  const root = body as Record<string, unknown>;
  const nested =
    root.detail != null && typeof root.detail === "object" && !Array.isArray(root.detail)
      ? (root.detail as Record<string, unknown>)
      : null;
  const codeOf = (row: Record<string, unknown> | null) =>
    typeof row?.code === "string" && row.code ? row.code : null;
  const code = codeOf(nested) ?? codeOf(root);

  let detail = "";
  if (typeof nested?.detail === "string") detail = nested.detail;
  else if (typeof root.detail === "string") detail = root.detail;
  else if (Array.isArray(root.detail)) {
    // FastAPI validation errors: keep the human `msg` sentences, drop the JSON.
    detail = root.detail
      .map((item) =>
        item != null && typeof item === "object" && typeof (item as { msg?: unknown }).msg === "string"
          ? (item as { msg: string }).msg
          : null,
      )
      .filter((msg): msg is string => msg != null)
      .join("; ");
  } else if (typeof root.message === "string") detail = root.message;
  else if (typeof root.error === "string") detail = root.error;
  return { code, detail };
}

/** Build a typed error from a non-ok response, preserving status + Retry-After. */
export async function apiErrorFromResponse(
  response: Response,
  fallback: string,
): Promise<ApiError> {
  let code: string | null = null;
  let detail = "";
  try {
    ({ code, detail } = parseErrorBody(await response.json()));
  } catch {
    // An unparseable error body still produces a typed error with the status.
  }
  const status = response.status ?? null;
  return new ApiError(
    humanMessageForApiCode(code, detail, status, fallback),
    status,
    response.status === 429 ? retryAfterMsOf(response) : null,
    kindForApiCode(code) ?? undefined,
    code,
  );
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ((error as { name?: unknown }).name !== "AbortError") return false;
  return (
    error instanceof Error ||
    (typeof DOMException !== "undefined" && error instanceof DOMException)
  );
}

/** Wrap an untyped throw into the shared contract without losing its message. */
export function asApiError(error: unknown, fallback: string): ApiError {
  if (error instanceof ApiError) return error;
  if (isAbortError(error)) return new ApiError("Request aborted", 0, null, "aborted");
  const message = error instanceof Error && error.message ? error.message : fallback;
  return new ApiError(message, 0, null, "network");
}
