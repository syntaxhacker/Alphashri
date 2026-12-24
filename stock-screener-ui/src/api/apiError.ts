/**
 * One typed HTTP error contract for API helpers, stores and panels.
 *
 * `message` is always populated, so a panel that renders `error` as a string is
 * unaffected; `status`, `kind` and `retryAfterMs` are the additive detail a
 * status-aware Retry needs. An abort is never routed through here as an error —
 * callers use `isAbortError` to treat it as a silent no-op.
 */

import { plainObject } from "./wireParse";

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
  /** Capacity cap from a structured 429 (`max_in_flight`), when the route sends one. */
  readonly maxInFlight: number | null;
  /** Occupied slots from a structured 429 (`in_flight`), when the route sends one. */
  readonly inFlight: number | null;

  constructor(
    message: string,
    status: number | null,
    retryAfterMs: number | null = null,
    kind?: ApiErrorKind,
    code: string | null = null,
    maxInFlight: number | null = null,
    inFlight: number | null = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.kind = kind ?? kindFromStatus(status);
    this.code = code;
    this.maxInFlight = maxInFlight;
    this.inFlight = inFlight;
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

/** A string that starts like a serialized object/array is data, not prose. */
const DICT_SHAPED = /^\s*[[{]/;
/** How many times a nested `{detail: …}` / stringified object may be unwrapped. */
const MAX_UNWRAP_DEPTH = 3;

function stringField(row: Record<string, unknown> | null, ...keys: string[]): string {
  if (!row) return "";
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function codeField(row: Record<string, unknown> | null): string | null {
  return stringField(row, "code") || null;
}

/** Read `'key': 'value'` from a Python-repr/single-quoted object string. */
function quotedField(text: string, key: string): string {
  const pattern = new RegExp(`['"]${key}['"]\\s*:\\s*(['"])([\\s\\S]*?)\\1`);
  return pattern.exec(text)?.[2]?.trim() ?? "";
}

/**
 * Unwrap a stringified error object (`"{'code': 'not_fno', 'detail': '…'}"`)
 * into a code and a human sentence. Non-dict strings are returned untouched.
 */
function unwrapDictString(text: string, depth = 0): { code: string | null; detail: string } {
  if (!DICT_SHAPED.test(text)) return { code: null, detail: text };
  if (depth > MAX_UNWRAP_DEPTH) return { code: null, detail: "" };

  try {
    const parsed: unknown = JSON.parse(text);
    const unwrapped = fromParsedValue(parsed, depth + 1);
    if (unwrapped.code || unwrapped.detail) return unwrapped;
    if (typeof parsed === "string" && !DICT_SHAPED.test(parsed)) {
      return { code: null, detail: parsed };
    }
  } catch {
    // Single-quoted / Python-repr objects are not JSON; use the tolerant path.
  }

  return {
    code: quotedField(text, "code") || null,
    detail:
      quotedField(text, "detail") ||
      quotedField(text, "message") ||
      quotedField(text, "msg") ||
      quotedField(text, "hint") ||
      quotedField(text, "error"),
  };
}

/** Extract a code and a human sentence from an already-parsed JSON value. */
function fromParsedValue(value: unknown, depth = 0): { code: string | null; detail: string } {
  if (typeof value === "string") {
    return depth > MAX_UNWRAP_DEPTH ? { code: null, detail: "" } : unwrapDictString(value, depth);
  }

  if (Array.isArray(value)) {
    let code: string | null = null;
    const parts: string[] = [];
    for (const item of value) {
      const unwrapped = fromParsedValue(item, depth + 1);
      code ??= unwrapped.code;
      if (unwrapped.detail) parts.push(unwrapped.detail);
    }
    return { code, detail: parts.join("; ") };
  }

  const row = plainObject(value);
  if (!row) return { code: null, detail: "" };

  const code =
    codeField(row) ?? codeField(plainObject(row.detail)) ?? codeField(plainObject(row.error));

  const direct = stringField(row, "detail", "message", "msg", "hint", "error");
  if (direct) {
    const unwrapped = unwrapDictString(direct, depth + 1);
    return {
      code: code ?? unwrapped.code,
      detail: unwrapped.detail || (DICT_SHAPED.test(direct) ? "" : direct),
    };
  }

  if (row.detail != null && typeof row.detail === "object") {
    const nested = fromParsedValue(row.detail, depth + 1);
    return { code: code ?? nested.code, detail: nested.detail };
  }

  return { code, detail: "" };
}

function knownApiCodeMessage(code: string | null, detail: string): string | null {
  if (code === "upstox_credential_missing") return CREDENTIAL_MISSING_MESSAGE;
  if (code === "database_unavailable") {
    return "Database unavailable right now — retry shortly";
  }
  if (code === "tradingview_unavailable") {
    return "TradingView data source unavailable — retry shortly";
  }
  if (code === "not_fno") {
    const symbol = /:\s*(\S+)\s*$/.exec(detail)?.[1];
    if (symbol) return `Not an F&O underlying: ${symbol}`;
    return detail && !/unknown underlying/i.test(detail) ? detail : "Not an F&O underlying";
  }
  if (code === "upstox_auth_required") return "Reconnect Upstox in Settings";
  return null;
}

function fallbackMessage(code: string | null, status: number | null, fallback: string): string {
  return code && status != null ? `${fallback} (HTTP ${status})` : fallback;
}

/** Replace any leftover JSON fragment so a panel can never render braces. */
function stripDictFragments(text: string, replacement: string): string {
  let out = text.trim();
  for (let i = 0; i <= MAX_UNWRAP_DEPTH && /[{}[\]]/.test(out); i += 1) {
    const next = out
      .replace(/\{[^{}]*\}|\[[^[\]]*\]/g, replacement)
      .replace(/\s+/g, " ")
      .trim();
    if (next === out) break;
    out = next;
  }
  return /[{}[\]]/.test(out) ? replacement : out;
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
  const raw = detail ?? "";
  const dictShaped = DICT_SHAPED.test(raw);
  const unwrapped = unwrapDictString(raw);
  const resolvedCode = code ?? unwrapped.code;
  const replacement =
    knownApiCodeMessage(resolvedCode, "") ?? fallbackMessage(resolvedCode, status, fallback);

  let message = knownApiCodeMessage(resolvedCode, unwrapped.detail) ?? unwrapped.detail;
  if (dictShaped || DICT_SHAPED.test(message)) {
    message = stripDictFragments(message, replacement);
  }

  return message || replacement;
}

function kindForApiCode(code: string | null): ApiErrorKind | null {
  switch (code) {
    case "upstox_credential_missing":
      return "credential_missing";
    case "tradingview_unavailable":
      return "upstream";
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

/**
 * Render a FastAPI error `detail` as prose: strings/numbers pass through,
 * validation arrays become "<field>: <msg>; …", and nested
 * `{detail: {detail: …}}` wrappers are unwrapped up to `maxDepth` levels
 * (prod 500/503 bodies nest one level deeper than the 422 shape).
 */
export function formatErrorDetail(detail: unknown, maxDepth = 2, depth = 0): string | null {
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
    if (depth < maxDepth) return formatErrorDetail(rec.detail, maxDepth, depth + 1);
    return null;
  }
  return null;
}

/**
 * Prose for any error body: FastAPI `detail` first (string, validation array,
 * envelope object or stringified object), then a top-level `error`/`message`
 * (the US chart routes answer `{error: "us_no_data", …}`). Always returns a
 * string, so a caller can never render `[object Object]`.
 */
export function errorMessageFromBody(body: unknown, fallback: string): string {
  if (Array.isArray(body)) return formatErrorDetail(body) ?? fallback;
  const row = plainObject(body);
  return (
    formatErrorDetail(row?.detail) ??
    formatErrorDetail(row?.error) ??
    formatErrorDetail(row?.message) ??
    fallback
  );
}

/**
 * Read `{code, detail|message|hint}` from an error body, unwrapping FastAPI's
 * nested `detail` and stringified objects. The message is always a string:
 * an object is never returned (or stringified) as the user-facing detail.
 */
export function parseErrorBody(body: unknown): { code: string | null; detail: string } {
  let code: string | null = null;
  const messages: string[] = [];

  const visit = (value: unknown, depth: number): void => {
    if (value == null || depth > MAX_UNWRAP_DEPTH) return;

    if (typeof value === "string") {
      const unwrapped = unwrapDictString(value, depth);
      code ??= unwrapped.code;
      if (unwrapped.detail) messages.push(unwrapped.detail);
      else if (!DICT_SHAPED.test(value) && value.trim()) messages.push(value.trim());
      return;
    }

    if (Array.isArray(value)) {
      // FastAPI validation errors: keep the human `msg` sentences, drop `loc`.
      for (const item of value) visit(item, depth + 1);
      return;
    }

    const row = plainObject(value);
    if (!row) return;

    code ??= codeField(row);

    const direct = stringField(row, "detail", "message", "hint", "msg", "error");
    if (direct) {
      const unwrapped = unwrapDictString(direct, depth);
      code ??= unwrapped.code;
      if (unwrapped.detail) messages.push(unwrapped.detail);
      else if (!DICT_SHAPED.test(direct)) messages.push(direct);
    }

    for (const key of ["detail", "error", "errors", "message", "data", "context"]) {
      const child = row[key];
      if (child != null && typeof child === "object") visit(child, depth + 1);
    }
  };

  visit(body, 0);
  return { code, detail: messages.join("; ") };
}

/** Human wait for a Retry-After value: `12s`, `1m 5s`. */
export function formatRetryWait(retryAfterMs: number): string {
  const seconds = Math.max(0, Math.ceil(retryAfterMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/** Headlines for the structured capacity 429s; the server's own sentence is
 *  deliberately not shown for these (it is a developer hint, not user copy). */
const RATE_LIMIT_HEADLINE: Record<string, string> = {
  too_many_runs: "Too many backtests are already running",
  user_scan_limit: "Too many pattern scans are already running",
  too_many_detects: "Too many pattern checks are already running",
  replay_in_progress: "A replay is already running",
};

function sentenceOf(text: string): string {
  const trimmed = text
    .trim()
    .replace(/\s*try again later\.?$/i, "")
    .replace(/[. ]+$/, "");
  if (!trimmed) return "";
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}.`;
}

function withWait(base: string, retryAfterMs: number | null): string {
  const trimmed = base.trim();
  if (!trimmed) return "";
  const punctuated = /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  if (retryAfterMs == null || retryAfterMs <= 0) return punctuated;
  return `${punctuated} Try again in ${formatRetryWait(retryAfterMs)}.`;
}

/**
 * Calm, specific prose for a 429. Capacity codes name what is busy and the
 * cap; any other 429 keeps the server's sentence (login throttle) or the
 * caller's fallback. The Retry-After wait is appended whenever present.
 */
export function rateLimitMessage(
  code: string | null,
  detail: string,
  retryAfterMs: number | null,
  maxInFlight: number | null,
  fallback = "",
): string {
  const headline = code ? RATE_LIMIT_HEADLINE[code] : null;
  if (headline) {
    const cap = maxInFlight != null ? `${headline} (${maxInFlight} at a time).` : `${headline}.`;
    return withWait(cap, retryAfterMs);
  }
  return withWait(sentenceOf(detail) || fallback.trim(), retryAfterMs) || "Too many requests right now.";
}

function numberField(row: Record<string, unknown> | null, ...keys: string[]): number | null {
  if (!row) return null;
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return null;
}

/** `max_in_flight` / `in_flight` from a structured 429, wherever the envelope nests them. */
export function rateLimitMetaOf(body: unknown): { maxInFlight: number | null; inFlight: number | null } {
  let maxInFlight: number | null = null;
  let inFlight: number | null = null;

  const visit = (value: unknown, depth: number): void => {
    if (value == null || depth > MAX_UNWRAP_DEPTH) return;
    if (typeof value === "string") {
      if (!DICT_SHAPED.test(value)) return;
      try {
        visit(JSON.parse(value), depth + 1);
      } catch {
        // Python-repr objects are handled by parseErrorBody for code/detail.
      }
      return;
    }
    const row = plainObject(value);
    if (!row) return;
    maxInFlight ??= numberField(row, "max_in_flight");
    inFlight ??= numberField(row, "in_flight");
    for (const key of ["detail", "error", "context"]) visit(row[key], depth + 1);
  };

  visit(body, 0);
  return { maxInFlight, inFlight };
}

/** Build a typed error from a non-ok response, preserving status + Retry-After. */
export async function apiErrorFromResponse(
  response: Response,
  fallback: string,
): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // An unparseable error body still produces a typed error with the status.
  }
  const { code, detail } = parseErrorBody(body);
  const status = response.status ?? null;
  // Retry-After is authoritative on every throttled/unavailable response, not
  // only 429: the structured 503s (database_unavailable, tradingview_unavailable)
  // send it too, and the Retry control must respect that wait.
  const retryAfterMs = retryAfterMsOf(response);
  const { maxInFlight, inFlight } = status === 429 ? rateLimitMetaOf(body) : { maxInFlight: null, inFlight: null };
  return new ApiError(
    status === 429
      ? rateLimitMessage(code, detail, retryAfterMs, maxInFlight, fallback)
      : humanMessageForApiCode(code, detail, status, fallback),
    status,
    retryAfterMs,
    kindForApiCode(code) ?? undefined,
    code,
    maxInFlight,
    inFlight,
  );
}

/**
 * Typed error from a structured error frame. SSE `error` events carry
 * `{code, message}` with no HTTP status, so the code (not the status) decides
 * the kind; an unknown code is an upstream/server fault, never a client one.
 */
export function apiErrorFromCode(
  code: string | null,
  detail: string,
  fallback: string,
  retryAfterMs: number | null = null,
): ApiError {
  return new ApiError(
    humanMessageForApiCode(code, detail, null, fallback),
    null,
    retryAfterMs,
    kindForApiCode(code) ?? "server",
    code,
  );
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  // An abort may already be wrapped by asApiError (kind "aborted"): keep its
  // identity so callers do not treat a cancelled request as a failure.
  if (error instanceof ApiError && error.kind === "aborted") return true;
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
