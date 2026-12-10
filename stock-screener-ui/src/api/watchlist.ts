/**
 * Global watchlist client — BACKEND §3 (`GET`/`PUT /api/notifications/watchlist`).
 *
 * Transport + defensive normalization only (notifier.ts prefs idiom): the
 * store lane (W7) owns optimistic state. Every GET goes through
 * `fetchWithAuth` behind a GET-ETag cache; a successful mutation clears it so
 * the next read cannot revalidate against pre-mutation state.
 *
 * Wire contract (watchlist-plan BACKEND.md §1.2/§3.1; W2 landed:
 * `GET`/`PUT /api/notifications/watchlist` in `api/notifier/router.py`,
 * rule registry in `api/notifier/watch_rules.py`). Phase A admits
 * `sma_cross` on `1D` only (see `WatchSmaParams`):
 * - Item: `{id, symbol, market, alerts[]}`; `market` is `"india"` in v1
 *   (`"usa"` is preserved on read for the additive US limb, BACKEND §1.2).
 * - Alert (rule): `{id, kind, enabled, cooldown_sec, severity_floor, telegram,
 *   params}` with kind-shaped `params` (threshold / threshold_pct /
 *   period+timeframe+direction). Extra keys are `extra="forbid"` server-side,
 *   so writes rebuild canonically key-by-key per kind.
 * - `GET` returns `{items, revision}` (`revision` null when no row exists);
 *   `PUT` sends `{items, base_revision?}` — present+stale => 409
 *   `{detail:"watchlist_conflict", revision:<current>}` (no items copy,
 *   BACKEND §3.1), absent/empty => unguarded replace.
 * - Tolerant read (BACKEND §2.1/§3.1): malformed items/alerts (bad symbol,
 *   unknown kind, bad params) are dropped per-row, never blanking the list;
 *   only a malformed top-level envelope throws.
 */

import { fetchWithAuth } from "../state/auth";
import { ApiError, retryAfterMsOf, type ApiErrorKind } from "./apiError";
import { API_BASE } from "./config";
import type { NotifierSeverity } from "./notifier";

export type WatchlistSeverity = NotifierSeverity;

/** v1 stores `"india"` only (BACKEND §1.2); `"usa"` survives a read so a future US limb round-trips. */
export type WatchlistMarket = "india" | "usa";

export type WatchPriceKind = "price_above" | "price_below" | "price_crosses";
export type WatchPctKind = "pct_move_1m" | "pct_move_5m" | "pct_move_day";
export type WatchSmaKind = "sma_cross";
export type WatchAlertKind = WatchPriceKind | WatchPctKind | WatchSmaKind;

export const WATCHLIST_KINDS = [
  "price_above",
  "price_below",
  "price_crosses",
  "pct_move_1m",
  "pct_move_5m",
  "pct_move_day",
  "sma_cross",
] as const satisfies readonly WatchAlertKind[];

export type WatchPctDirection = "any" | "up" | "down";
export type WatchSmaDirection = "above" | "below";
export type WatchSmaTimeframe = "1m" | "5m" | "15m" | "1D";

export interface WatchPriceParams {
  threshold: number;
  hysteresis_pct?: number;
}

export interface WatchPctParams {
  /** Null/absent = catalog default threshold (BACKEND §1.2). */
  threshold_pct?: number | null;
  direction?: WatchPctDirection;
}

export interface WatchSmaParams {
  period?: number;
  /**
   * Backend Phase A accepts `1D` only until Phase B — intraday frames get a
   * loud 422 `invalid_alert_params`. The TS type stays wide (W7/W8 may pass
   * wider strings); the backend is the enforcement point.
   */
  timeframe: WatchSmaTimeframe;
  direction: WatchSmaDirection;
  hysteresis_pct?: number;
}

export interface WatchRuleBase {
  id: string;
  enabled: boolean;
  /** Null = kind default (BACKEND §1.2). */
  cooldown_sec: number | null;
  /** Null = no floor (emit at any severity). */
  severity_floor: WatchlistSeverity | null;
  telegram: boolean;
}

export interface WatchPriceRule extends WatchRuleBase {
  kind: WatchPriceKind;
  params: WatchPriceParams;
}

export interface WatchPctRule extends WatchRuleBase {
  kind: WatchPctKind;
  params: WatchPctParams;
}

export interface WatchSmaRule extends WatchRuleBase {
  kind: WatchSmaKind;
  params: WatchSmaParams;
}

export type WatchRule = WatchPriceRule | WatchPctRule | WatchSmaRule;

/** BACKEND calls the rules `alerts`; `WatchRule` and `WatchlistAlert` are the same shape. */
export type WatchlistAlert = WatchRule;

export interface WatchlistItem {
  id: string;
  symbol: string;
  market: WatchlistMarket;
  alerts: WatchRule[];
}

/**
 * Loose PUT input accepted alongside the strict `WatchlistItem`: store/draft
 * shapes with `kind: string` and `params: Record<string, unknown>` (the W7
 * store's structural types) save through the same canonical rebuild — known
 * keys per kind only, everything else stripped at runtime.
 */
export interface WatchlistRuleInput {
  id?: string | null;
  kind?: string | null;
  enabled?: boolean | null;
  cooldown_sec?: number | null;
  severity_floor?: WatchlistSeverity | string | null;
  /** Alias for `severity_floor` (folded on write). */
  severity?: WatchlistSeverity | string | null;
  telegram?: boolean | null;
  params?: Record<string, unknown> | null;
  /** Flat aliases folded into `params` on write. */
  threshold?: number | null;
  threshold_pct?: number | null;
  hysteresis_pct?: number | null;
  period?: number | null;
  timeframe?: string | null;
  direction?: string | null;
  [key: string]: unknown;
}

export interface WatchlistItemInput {
  id?: string | null;
  symbol?: string | null;
  market?: WatchlistMarket | string | null;
  alerts?: readonly WatchlistRuleInput[] | null;
  [key: string]: unknown;
}

export type WatchlistSaveItem = WatchlistItem | WatchlistItemInput;

export interface WatchlistResponse {
  items: WatchlistItem[];
  /** Row `updated_at` ISO-µs string, or null when no row exists yet. Pass back as `base_revision` on PUT. */
  revision: string | null;
}

export type WatchlistOut = WatchlistResponse;

/** BACKEND §1.4 caps (single source; components must not restate literals). */
export const WATCHLIST_MAX_ITEMS = 100;
export const WATCHLIST_MAX_SYMBOLS = WATCHLIST_MAX_ITEMS;
export const WATCHLIST_MAX_ALERTS_PER_SYMBOL = 10;
export const WATCHLIST_MAX_ALERTS_PER_ITEM = WATCHLIST_MAX_ALERTS_PER_SYMBOL;
export const WATCHLIST_MAX_ALERTS = 200;
export const WATCHLIST_MAX_BYTES = 64 * 1024;

const BASE = `${API_BASE}/api/notifications`;
const WATCHLIST_URL = `${BASE}/watchlist`;

type Raw = Record<string, unknown>;

function asObject(value: unknown): Raw | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Raw)
    : null;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function severityOrNull(value: unknown): WatchlistSeverity | null {
  const candidate = text(value)?.toLowerCase();
  return candidate === "info" ||
    candidate === "warning" ||
    candidate === "high" ||
    candidate === "critical"
    ? candidate
    : null;
}

const PRICE_KINDS: ReadonlySet<string> = new Set(["price_above", "price_below", "price_crosses"]);
const PCT_KINDS: ReadonlySet<string> = new Set(["pct_move_1m", "pct_move_5m", "pct_move_day"]);
const SMA_TIMEFRAMES: ReadonlySet<string> = new Set(["1m", "5m", "15m", "1D"]);
const SYMBOL_RE = /^[A-Z0-9&._-]{1,32}$/;

/** First non-null value across sources (nested `params` wins; flat rule fields are the fallback alias). */
function firstPresent(...values: unknown[]): unknown {
  for (const value of values) {
    if (value != null) return value;
  }
  return undefined;
}

/**
 * Tolerant per-rule read (BACKEND §2.1): unknown kind or bad params drop the
 * rule (return null) instead of blanking the list (read-side wide on
 * period/timeframe; backend write gates enforce 1D-only + {20,50,200}@1D).
 * Missing optional fields
 * take the BACKEND §1.2 defaults (enabled true, telegram false,
 * cooldown/severity_floor null, per-kind param defaults filled).
 * `severity`/`min_severity` and flat `threshold`/`threshold_pct`/`period`/
 * `timeframe`/`direction`/`hysteresis_pct` on the rule are accepted as
 * aliases for the nested `params` shape.
 */
export function normalizeWatchRule(raw: unknown, _index = 0): WatchRule | null {
  const row = asObject(raw);
  if (row === null) return null;
  const id = text(row.id);
  if (id === null) return null;
  const kindText = text(row.kind);
  if (kindText === null) return null;
  const kind = kindText.toLowerCase();
  if (!PRICE_KINDS.has(kind) && !PCT_KINDS.has(kind) && kind !== "sma_cross") return null;

  const nested = asObject(row.params) ?? {};
  const base: WatchRuleBase = {
    id,
    enabled: boolOr(row.enabled, true),
    cooldown_sec: (() => {
      const n = num(row.cooldown_sec ?? row.cooldownSec);
      return n === null ? null : Math.trunc(n);
    })(),
    severity_floor: severityOrNull(row.severity_floor ?? row.severity ?? row.min_severity),
    telegram: boolOr(row.telegram, false),
  };

  if (PRICE_KINDS.has(kind)) {
    const threshold = num(firstPresent(nested.threshold, row.threshold));
    if (threshold === null || threshold <= 0) return null;
    const hysteresis = num(
      firstPresent(nested.hysteresis_pct, nested.hysteresisPct, row.hysteresis_pct),
    );
    if (hysteresis !== null && hysteresis < 0) return null;
    return {
      ...base,
      kind: kind as WatchPriceKind,
      params: { threshold, hysteresis_pct: hysteresis ?? 0 },
    };
  }

  if (PCT_KINDS.has(kind)) {
    const rawThreshold = firstPresent(nested.threshold_pct, nested.thresholdPct, row.threshold_pct);
    let thresholdPct: number | null = null;
    if (rawThreshold !== undefined) {
      const n = num(rawThreshold);
      if (n === null || n <= 0) return null;
      thresholdPct = n;
    }
    const directionText = text(firstPresent(nested.direction, row.direction))?.toLowerCase();
    if (
      directionText !== undefined &&
      directionText !== "any" &&
      directionText !== "up" &&
      directionText !== "down"
    ) {
      return null;
    }
    return {
      ...base,
      kind: kind as WatchPctKind,
      params: {
        threshold_pct: thresholdPct,
        direction: (directionText ?? "any") as WatchPctDirection,
      },
    };
  }

  // sma_cross
  const rawPeriod = firstPresent(nested.period, row.period);
  let period = 20;
  if (rawPeriod !== undefined) {
    const n = num(rawPeriod);
    if (n === null || n <= 0) return null;
    period = Math.trunc(n);
  }
  const timeframeText = text(firstPresent(nested.timeframe, row.timeframe));
  const timeframe =
    timeframeText !== null && timeframeText.toLowerCase() === "1d" ? "1D" : timeframeText;
  if (timeframe === null || !SMA_TIMEFRAMES.has(timeframe)) return null;
  const directionText = text(firstPresent(nested.direction, row.direction))?.toLowerCase();
  if (directionText !== "above" && directionText !== "below") return null;
  const hysteresis = num(
    firstPresent(nested.hysteresis_pct, nested.hysteresisPct, row.hysteresis_pct),
  );
  if (hysteresis !== null && hysteresis < 0) return null;
  return {
    ...base,
    kind: "sma_cross",
    params: {
      period,
      timeframe: timeframe as WatchSmaTimeframe,
      direction: directionText,
      hysteresis_pct: hysteresis ?? 0.1,
    },
  };
}

/**
 * Tolerant per-item read: an item without an id or with a bad symbol format
 * is dropped (BACKEND §2.1); its alerts pass through `normalizeWatchRule`.
 */
export function normalizeWatchlistItem(raw: unknown, _index = 0): WatchlistItem | null {
  const row = asObject(raw);
  if (row === null) return null;
  const id = text(row.id);
  if (id === null) return null;
  const symbolText = text(row.symbol);
  if (symbolText === null) return null;
  const symbol = symbolText.toUpperCase();
  if (!SYMBOL_RE.test(symbol)) return null;
  const marketText = text(row.market)?.toLowerCase();
  const market: WatchlistMarket =
    marketText === "usa" || marketText === "america" || marketText === "us" ? "usa" : "india";
  const alertRows = Array.isArray(row.alerts) ? row.alerts : [];
  const alerts = alertRows
    .map((alert, alertIndex) => normalizeWatchRule(alert, alertIndex))
    .filter((alert): alert is WatchRule => alert !== null);
  return { id, symbol, market, alerts };
}

function unwrapWatchlistRoot(raw: unknown): Raw | unknown[] | null {
  let current: unknown = raw;
  for (let depth = 0; depth <= 4; depth += 1) {
    if (Array.isArray(current)) return current;
    const object = asObject(current);
    if (object === null) return null;
    if ("items" in object) return object;
    let unwrapped: Raw | unknown[] | null = null;
    for (const key of ["value", "watchlist", "data", "config"] as const) {
      if (key in object) {
        unwrapped = unwrapWatchlistRoot(object[key]);
        // Only one envelope level of recursion is needed per step; the
        // recursive call itself unwraps deeper levels, so stop at the first hit.
        if (unwrapped !== null) return unwrapped;
        break;
      }
    }
    return object;
  }
  return asObject(current);
}

/**
 * Parse a `WatchlistOut` body. Accepts the bare dedicated shape, a bare
 * `items[]` array, and `user_configs` envelopes (`{value:{items}}` etc.).
 * Individual bad rows are dropped; a non-object top level or non-array
 * `items` is malformed and throws (empty must never masquerade as failed).
 */
export function parseWatchlistResponse(raw: unknown): WatchlistResponse {
  const root = unwrapWatchlistRoot(raw);
  if (root === null) {
    throw new Error("Watchlist payload is malformed: expected an object");
  }
  const rows = Array.isArray(root) ? root : root.items;
  if (!Array.isArray(rows)) {
    throw new Error("Watchlist payload is malformed: items must be an array");
  }
  const items = rows
    .map((row, index) => normalizeWatchlistItem(row, index))
    .filter((item): item is WatchlistItem => item !== null);
  const revision = Array.isArray(root)
    ? null
    : (text(root.revision ?? root.base_revision ?? root.updated_at) ?? null);
  return { items, revision };
}

/** Alias for `parseWatchlistResponse`. */
export const parseWatchlist = parseWatchlistResponse;

function parseWatchlistItemsLoose(value: unknown): WatchlistItem[] | null {
  const rows = Array.isArray(value) ? value : asObject(value)?.items;
  if (!Array.isArray(rows)) return null;
  return rows
    .map((row, index) => normalizeWatchlistItem(row, index))
    .filter((item): item is WatchlistItem => item !== null);
}

// ---------------------------------------------------------------------------
// Error taxonomy (BACKEND §3.1/§3.2 detail codes)
// ---------------------------------------------------------------------------

export interface WatchlistErrorOptions {
  detailCode?: string | null;
  detailContext?: Record<string, unknown>;
  retryAfterMs?: number | null;
  kind?: ApiErrorKind;
}

export class WatchlistApiError extends ApiError {
  /** Stable backend detail code (`unknown_symbol`, `watchlist_conflict`, …), mirrored on `code`. */
  readonly detailCode: string | null;
  /** Remaining backend error-body fields (`symbol`, `alert_id`, `max_bytes`, `revision`, …). */
  readonly detailContext: Record<string, unknown>;

  constructor(message: string, status: number, options: WatchlistErrorOptions = {}) {
    const detailCode = options.detailCode ?? null;
    super(message, status, options.retryAfterMs ?? null, options.kind, detailCode);
    this.name = "WatchlistApiError";
    this.detailCode = detailCode;
    this.detailContext = options.detailContext ?? {};
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * 409 stale `base_revision`. BACKEND §3.1 deliberately sends only
 * `{detail:"watchlist_conflict", revision:<current>}` — no items copy — so
 * `serverItems` is null unless a future body carries one (parsed defensively
 * from `items`/`current_items`/`server_items`/`watchlist` when present).
 */
export class WatchlistConflictError extends WatchlistApiError {
  readonly serverRevision: string | null;
  /** Alias of `serverRevision`. */
  readonly revision: string | null;
  readonly serverItems: WatchlistItem[] | null;

  constructor(
    message: string,
    serverRevision: string | null,
    serverItems: WatchlistItem[] | null,
    detailContext: Record<string, unknown> = {},
  ) {
    super(message, 409, { detailCode: "watchlist_conflict", detailContext });
    this.name = "WatchlistConflictError";
    this.serverRevision = serverRevision;
    this.revision = serverRevision;
    this.serverItems = serverItems;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isWatchlistConflictError(error: unknown): error is WatchlistConflictError {
  return error instanceof WatchlistConflictError;
}

/** 422 strict-write rejection; `errors` carries per-field messages when the backend sends them. */
export class WatchlistValidationError extends WatchlistApiError {
  readonly errors: string[];

  constructor(message: string, detailContext: Record<string, unknown> = {}, errors: string[] = []) {
    const detailCode = typeof detailContext.detail === "string" ? detailContext.detail : null;
    super(message, 422, { detailCode, detailContext });
    this.name = "WatchlistValidationError";
    this.errors = errors;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 503 `instruments_unavailable` — server state, retryable, never a user-input failure. */
export class WatchlistUnavailableError extends WatchlistApiError {
  readonly retryable = true;

  constructor(
    message: string,
    detailContext: Record<string, unknown> = {},
    retryAfterMs: number | null = null,
  ) {
    super(message, 503, { detailCode: "instruments_unavailable", detailContext, retryAfterMs });
    this.name = "WatchlistUnavailableError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

interface ParsedErrorBody {
  code: string | null;
  context: Record<string, unknown>;
  messages: string[];
}

const CODE_LIKE_RE = /^[a-z0-9_]+$/i;

function messagesFromValue(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const messages: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry.trim() !== "") messages.push(entry);
    else if (asObject(entry)?.msg && typeof asObject(entry)?.msg === "string") {
      messages.push(asObject(entry)?.msg as string);
    }
  }
  return messages;
}

function parseErrorBody(body: unknown): ParsedErrorBody {
  const root = asObject(body) ?? {};
  const nested = asObject(root.detail);
  const context: Record<string, unknown> = { ...root };
  if (nested !== null) Object.assign(context, nested);
  delete context.detail;

  let code: string | null = null;
  let messages: string[] = [];
  const detailString = typeof root.detail === "string" ? root.detail : null;
  if (detailString !== null && detailString.trim() !== "") {
    // A snake_case single token is a stable detail code, not prose to render.
    if (CODE_LIKE_RE.test(detailString.trim())) code = detailString.trim();
    else messages.push(detailString);
  }
  if (
    code === null &&
    typeof nested?.detail === "string" &&
    CODE_LIKE_RE.test(nested.detail.trim())
  ) {
    code = nested.detail.trim();
  }
  if (code === null && typeof context.code === "string" && context.code.trim() !== "") {
    code = context.code.trim();
  }
  if (
    code === null &&
    typeof context.detail === "string" &&
    CODE_LIKE_RE.test(context.detail.trim())
  ) {
    code = context.detail.trim();
  }
  delete context.code;
  if (typeof context.detail === "string") delete context.detail;

  if (Array.isArray(root.detail)) messages = [...messages, ...messagesFromValue(root.detail)];
  messages = [...messages, ...messagesFromValue(context.errors)];
  if (typeof context.message === "string" && context.message.trim() !== "") {
    messages.push(context.message);
  }
  return { code, context, messages };
}

function humanMessageFor(
  code: string | null,
  context: Record<string, unknown>,
  messages: string[],
  status: number,
  fallback: string,
): string {
  const symbol = text(context.symbol);
  const market = text(context.market);
  const alertKind = text(context.kind);
  switch (code) {
    case "watchlist_conflict":
      return "Watchlist changed elsewhere — reload before saving";
    case "instruments_unavailable":
      return "Watchlist unavailable — instruments not loaded yet. Retry shortly";
    case "unknown_symbol":
      return symbol !== null ? `Unknown symbol: ${symbol}` : "Unknown symbol";
    case "duplicate_symbol":
      return symbol !== null ? `Duplicate symbol: ${symbol}` : "Duplicate symbol";
    case "unsupported_market":
      return market !== null ? `Unsupported market: ${market}` : "Unsupported market";
    case "unknown_alert_kind":
      return alertKind !== null ? `Unknown alert kind: ${alertKind}` : "Unknown alert kind";
    case "invalid_alert_params":
      return messages.length > 0 ? messages.join("; ") : "Invalid alert parameters";
    case "duplicate_alert":
      return "Duplicate alert";
    case "too_many_alerts":
      return "Too many alerts in watchlist";
    case "config_too_large":
      return "Watchlist is too large to save";
    default:
      break;
  }
  if (messages.length > 0) return messages.join("; ");
  return status > 0 ? `${fallback} (HTTP ${status})` : fallback;
}

function toWatchlistError(response: Response, body: unknown, fallback: string): WatchlistApiError {
  const status = response.status ?? 0;
  const { code, context, messages } = parseErrorBody(body);
  const message = humanMessageFor(code, context, messages, status, fallback);
  const retryableStatus = status === 429 || status === 503;
  const retryAfterMs = retryableStatus ? retryAfterMsOf(response) : null;

  if (status === 409) {
    const serverRevision =
      text(
        context.revision ??
          context.current_revision ??
          context.server_revision ??
          context.base_revision,
      ) ?? null;
    const serverItems =
      parseWatchlistItemsLoose(context.items) ??
      parseWatchlistItemsLoose(context.current_items) ??
      parseWatchlistItemsLoose(context.server_items) ??
      parseWatchlistItemsLoose(context.serverItems) ??
      parseWatchlistItemsLoose(context.watchlist);
    return new WatchlistConflictError(message, serverRevision, serverItems, context);
  }
  if (status === 422) {
    const detailContext = { ...context, ...(code !== null ? { detail: code } : {}) };
    return new WatchlistValidationError(message, detailContext, messages);
  }
  if (status === 503) {
    return new WatchlistUnavailableError(message, context, retryAfterMs);
  }
  return new WatchlistApiError(message, status, {
    detailCode: code,
    detailContext: context,
    retryAfterMs,
  });
}

async function readErrorBody(response: Response): Promise<unknown> {
  try {
    if (typeof response.text === "function") {
      const raw = await response.text();
      if (raw.trim() === "") return null;
      return JSON.parse(raw) as unknown;
    }
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Transport (notifier.ts GET-ETag / mutation idiom, own cache)
// ---------------------------------------------------------------------------

const etagCache = new Map<string, { etag: string; body: unknown }>();

/** Test/transport hygiene: forget cached validators (also runs after a successful save). */
export function resetWatchlistApiCache(): void {
  etagCache.clear();
}

async function readJsonBody(response: Response, label: string): Promise<unknown> {
  if (typeof response.text === "function") {
    const raw = await response.text();
    if (raw.trim() === "") return {};
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new Error(`${label} response was not valid JSON`);
    }
  }
  return response.json() as Promise<unknown>;
}

async function fetchWatchlistGetJson(
  url: string,
  label: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const cached = etagCache.get(url);
  const init: RequestInit = {
    ...(signal ? { signal } : {}),
    ...(cached ? { headers: { "If-None-Match": cached.etag } } : {}),
  };
  const response = await fetchWithAuth(url, init);
  if (response.status === 304) {
    if (!cached) {
      throw new WatchlistApiError(
        `${label} returned an invalid response (HTTP 304 with no cached result)`,
        304,
      );
    }
    return cached.body;
  }
  if (!response.ok) {
    throw toWatchlistError(response, await readErrorBody(response), label);
  }
  const body = await readJsonBody(response, label);
  const etag = response.headers?.get?.("ETag") ?? null;
  if (etag !== null && etag !== "") {
    etagCache.set(url, { etag, body });
  } else {
    etagCache.delete(url);
  }
  return body;
}

async function fetchWatchlistMutationJson(
  url: string,
  body: unknown,
  label: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetchWithAuth(url, {
    method: "PUT",
    ...(signal ? { signal } : {}),
    body: JSON.stringify(body ?? {}),
  });
  if (!response.ok) {
    throw toWatchlistError(response, await readErrorBody(response), label);
  }
  // Never let a cached validator answer the next GET with pre-save state.
  etagCache.clear();
  return readJsonBody(response, label);
}

// ---------------------------------------------------------------------------
// Canonical PUT rebuild (saveNotifierPrefs lessons: strip nested extras,
// `!= null` omit so explicit null stays absent, falsy-but-real values kept)
// ---------------------------------------------------------------------------

function canonicalParams(kind: unknown, rule: Raw, nested: Raw): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  const put = (key: string, value: unknown) => {
    if (value != null) clean[key] = value;
  };
  if (kind === "price_above" || kind === "price_below" || kind === "price_crosses") {
    put("threshold", firstPresent(nested.threshold, rule.threshold));
    put("hysteresis_pct", firstPresent(nested.hysteresis_pct, rule.hysteresis_pct));
  } else if (kind === "pct_move_1m" || kind === "pct_move_5m" || kind === "pct_move_day") {
    put("threshold_pct", firstPresent(nested.threshold_pct, rule.threshold_pct));
    put("direction", firstPresent(nested.direction, rule.direction));
  } else if (kind === "sma_cross") {
    put("period", firstPresent(nested.period, rule.period));
    put("timeframe", firstPresent(nested.timeframe, rule.timeframe));
    put("direction", firstPresent(nested.direction, rule.direction));
    put("hysteresis_pct", firstPresent(nested.hysteresis_pct, rule.hysteresis_pct));
  }
  // Unknown/missing kind: no known param keys — params stays {} and the
  // backend rejects the kind loudly (strict write, never silently dropped).
  return clean;
}

function canonicalWatchRule(raw: unknown): Record<string, unknown> {
  const rule = asObject(raw) ?? {};
  const nested = asObject(rule.params) ?? {};
  const clean: Record<string, unknown> = {};
  // `!= null` (not `!== undefined`): explicit null from a cast/draft object
  // must stay absent; falsy-but-real values (false, 0) still pass.
  if (rule.id != null) clean.id = rule.id;
  if (rule.kind != null) clean.kind = rule.kind;
  if (rule.enabled != null) clean.enabled = rule.enabled;
  const cooldown = firstPresent(rule.cooldown_sec, rule.cooldownSec);
  if (cooldown != null) clean.cooldown_sec = cooldown;
  const severityFloor = firstPresent(rule.severity_floor, rule.severity, rule.min_severity);
  if (severityFloor != null) clean.severity_floor = severityFloor;
  if (rule.telegram != null) clean.telegram = rule.telegram;
  clean.params = canonicalParams(rule.kind, rule, nested);
  return clean;
}

function canonicalWatchlistItem(raw: unknown): Record<string, unknown> {
  const item = asObject(raw) ?? {};
  const clean: Record<string, unknown> = {};
  if (item.id != null) clean.id = item.id;
  if (item.symbol != null) clean.symbol = item.symbol;
  if (item.market != null) clean.market = item.market;
  clean.alerts = Array.isArray(item.alerts)
    ? item.alerts.map((alert) => canonicalWatchRule(alert))
    : [];
  return clean;
}

export interface WatchlistPutBody {
  items: Record<string, unknown>[];
  base_revision?: string;
}

/**
 * Canonical PUT body: only known keys (per kind inside `params` too), null /
 * undefined omitted at every level, `false`/`0` preserved. Flat rule fields
 * (`threshold`, `period`, …) and `severity` fold into the BACKEND-nested
 * shape. `base_revision` is omitted when null/undefined/empty (unguarded).
 */
export function buildWatchlistPutBody(
  items: readonly WatchlistSaveItem[],
  baseRevision?: string | null,
): WatchlistPutBody {
  const body: WatchlistPutBody = {
    items: (items ?? []).map((item) => canonicalWatchlistItem(item)),
  };
  if (baseRevision != null && baseRevision !== "") body.base_revision = baseRevision;
  return body;
}

function isAbortSignalLike(value: unknown): value is AbortSignal {
  return (
    value !== null &&
    typeof value === "object" &&
    "aborted" in (value as Record<string, unknown>) &&
    typeof (value as { addEventListener?: unknown }).addEventListener === "function"
  );
}

/** Whole watchlist, tolerant-read. `revision` is null on a first-use empty list. */
export async function fetchWatchlist(signal?: AbortSignal): Promise<WatchlistResponse> {
  const body = await fetchWatchlistGetJson(WATCHLIST_URL, "Failed to load watchlist", signal);
  return parseWatchlistResponse(body);
}

export function saveWatchlist(
  items: readonly WatchlistSaveItem[],
  baseRevision?: string | null,
  signal?: AbortSignal,
): Promise<WatchlistResponse>;
export function saveWatchlist(
  items: readonly WatchlistSaveItem[],
  signal?: AbortSignal,
): Promise<WatchlistResponse>;
/**
 * Whole-list replace (BACKEND §3.1). Pass the `revision` from the last GET /
 * save as `baseRevision` to arm the 409 guard; omit/null/empty for an
 * unguarded replace. Throws `WatchlistConflictError` (409),
 * `WatchlistValidationError` (422) or `WatchlistUnavailableError` (503).
 */
export async function saveWatchlist(
  items: readonly WatchlistSaveItem[],
  baseRevisionOrSignal?: string | null | AbortSignal,
  signal?: AbortSignal,
): Promise<WatchlistResponse> {
  let baseRevision: string | null | undefined;
  let effectiveSignal = signal;
  if (isAbortSignalLike(baseRevisionOrSignal)) {
    effectiveSignal = baseRevisionOrSignal;
  } else {
    baseRevision = baseRevisionOrSignal ?? undefined;
  }
  const body = buildWatchlistPutBody(items, baseRevision);
  const raw = await fetchWatchlistMutationJson(
    WATCHLIST_URL,
    body,
    "Failed to save watchlist",
    effectiveSignal,
  );
  return parseWatchlistResponse(raw);
}
