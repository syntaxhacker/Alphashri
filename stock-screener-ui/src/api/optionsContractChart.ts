/**
 * Contract chart client for a single CE/PE instrument.
 *
 * The wire payload is `{t,o,h,l,c,v,oi}` per candle. Every consumer here gets a
 * camelCase candle with a real ISO timestamp; a candle missing a finite OHLC
 * value is dropped rather than zero-filled, because a `?? 0` would draw a fake
 * premium collapse. An unreadable envelope is an error — never an empty chart.
 *
 * Aborts are propagated with their original `AbortError` name: the panel aborts
 * on interval change/unmount and must not render that as a failure.
 */

import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "./config";
import { finiteNumber, finiteText } from "./wireParse";

const CONTRACT_CHART_PATH = "/api/options/contract-chart";

/** Codes emitted by `api/options_contract_chart.py`, turned into actionable copy. */
const DETAIL_MESSAGES: Record<string, string> = {
  upstox_auth_required: "Reconnect Upstox in Settings",
  upstox_rate_limited: "Option chart is rate limited — try again shortly",
  options_contract_chart_unavailable: "The option chart service is unavailable right now",
  options_contract_chart_timeout: "The option chart service took too long to respond",
  invalid_instrument_key: "This contract key is not valid",
  invalid_interval: "That interval is not supported",
  invalid_days: "That history window is not supported",
  invalid_underlying: "This contract's underlying is not valid",
  invalid_expiry: "This contract's expiry is not valid",
  invalid_strike: "This contract's strike is not valid",
  invalid_side: "This contract's side is not valid",
};

export type ContractInterval = "1m" | "5m" | "15m";
export type ContractDays = 1 | 2 | 3;

const CONTRACT_INTERVALS: readonly ContractInterval[] = ["1m", "5m", "15m"];

export interface ContractCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  oi: number;
}

export interface ContractCandles {
  instrumentKey: string;
  interval: ContractInterval;
  candles: ContractCandle[];
  source: string;
  cached: boolean;
  emptyReason: string | null;
}

export type ContractSide = "CE" | "PE";

export interface ContractChartParams {
  instrumentKey: string;
  interval: ContractInterval;
  days?: ContractDays;
  /** Chain identity the premium series is keyed by; sent only when present. */
  underlying?: string;
  expiry?: string;
  strike?: number;
  side?: ContractSide;
}

export type ContractChartErrorKind = "auth" | "http" | "malformed" | "network" | "invalid";

export class ContractChartError extends Error {
  readonly kind: ContractChartErrorKind;
  readonly status: number | null;

  constructor(kind: ContractChartErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = "ContractChartError";
    this.kind = kind;
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function intervalOf(value: unknown): ContractInterval | null {
  return CONTRACT_INTERVALS.includes(value as ContractInterval) ? (value as ContractInterval) : null;
}

/** Epoch milliseconds for a timestamp that actually resolves; `null` otherwise. */
function timestampMs(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Volume/OI are counts: absent means 0, present-but-unusable means "bad candle". */
function count(value: unknown): number | null {
  if (value == null) return 0;
  const parsed = finiteNumber(value);
  return parsed != null && parsed >= 0 ? parsed : null;
}

function decodeCandle(raw: unknown): { ms: number; candle: ContractCandle } | null {
  if (!isRecord(raw)) return null;
  const timestamp = typeof raw.t === "string" ? raw.t.trim() : "";
  const ms = timestampMs(timestamp);
  if (ms == null) return null;

  const open = finiteNumber(raw.o);
  const high = finiteNumber(raw.h);
  const low = finiteNumber(raw.l);
  const close = finiteNumber(raw.c);
  if (open == null || high == null || low == null || close == null) return null;
  if (high < low) return null;

  const volume = count(raw.v);
  const oi = count(raw.oi);
  if (volume == null || oi == null) return null;

  return { ms, candle: { timestamp, open, high, low, close, volume, oi } };
}

/**
 * Validates and normalizes one `contract-chart` payload.
 *
 * A malformed row is skipped so one bad tick cannot blank the whole series; a
 * malformed envelope throws so the UI can offer Retry instead of claiming the
 * contract never traded.
 */
export function decodeContractCandles(
  raw: unknown,
  fallback?: Partial<Pick<ContractChartParams, "instrumentKey" | "interval">>,
): ContractCandles {
  if (!isRecord(raw)) {
    throw new ContractChartError("malformed", "The option chart response was not an object");
  }

  const instrumentKey = finiteText(raw.instrument_key)?.trim() || fallback?.instrumentKey?.trim() || "";
  if (!instrumentKey) {
    throw new ContractChartError("malformed", "The option chart response did not identify the contract");
  }

  const interval = intervalOf(raw.interval) ?? fallback?.interval ?? null;
  if (!interval) {
    throw new ContractChartError("malformed", "The option chart response used an unknown interval");
  }

  if (!Array.isArray(raw.candles)) {
    throw new ContractChartError("malformed", "The option chart response did not contain a candle list");
  }

  // A repeated minute can appear when a range is stitched across cache windows;
  // the later row is the complete one, so it wins.
  const byTime = new Map<number, ContractCandle>();
  for (const item of raw.candles) {
    const decoded = decodeCandle(item);
    if (decoded) byTime.set(decoded.ms, decoded.candle);
  }
  const candles = [...byTime.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, candle]) => candle);

  return {
    instrumentKey,
    interval,
    candles,
    source: finiteText(raw.source) ?? "",
    cached: raw.cached === true,
    emptyReason: finiteText(raw.empty_reason),
  };
}

interface ErrorDetail {
  /** Stable machine code from the backend, when the body carried one. */
  code: string;
  /** Human-readable copy from the backend, when the body carried one. */
  message: string;
}

const NO_DETAIL: ErrorDetail = { code: "", message: "" };

/**
 * Reads the backend's structured `{code, message}` detail, while keeping the
 * legacy plain-string and nested `{detail: "..."}` shapes working. Always
 * returns strings, so an object detail is never rendered into the UI.
 */
async function detailOf(response: Response): Promise<ErrorDetail> {
  try {
    const body = (await response.json()) as unknown;
    if (!isRecord(body)) return NO_DETAIL;
    const detail = body.detail;
    if (isRecord(detail)) {
      const code = typeof detail.code === "string" ? detail.code : "";
      const message = typeof detail.message === "string" ? detail.message : "";
      if (code || message) return { code, message };
      if (typeof detail.detail === "string") return { code: "", message: detail.detail };
    } else if (typeof detail === "string") {
      return { code: "", message: detail };
    }
    if (typeof body.message === "string") return { code: "", message: body.message };
  } catch {
    // Upstream failures are frequently HTML; the status still carries the meaning.
  }
  return NO_DETAIL;
}

async function toContractChartError(response: Response): Promise<ContractChartError> {
  if (response.status === 401) {
    return new ContractChartError("auth", "Reconnect Upstox in Settings", 401);
  }
  const { code, message: serverMessage } = await detailOf(response);
  // The backend sends a stable code plus copy; a known code gets our actionable
  // copy, otherwise the server's message (or a legacy string code) is shown.
  const message = DETAIL_MESSAGES[code] ?? DETAIL_MESSAGES[serverMessage] ?? serverMessage;
  if (response.status === 429) {
    return new ContractChartError("http", message || "The option chart service is rate limited", 429);
  }
  return new ContractChartError("http", message || "Could not load this contract's chart", response.status);
}

export async function fetchContractCandles(
  params: ContractChartParams,
  init: RequestInit = {},
): Promise<ContractCandles> {
  const instrumentKey = params.instrumentKey?.trim();
  if (!instrumentKey) {
    throw new ContractChartError("invalid", "An instrument key is required");
  }

  const query = new URLSearchParams({
    instrument_key: instrumentKey,
    interval: params.interval,
    days: String(params.days ?? 1),
  });
  // The premium series is keyed by the chain identity, so send it whenever the
  // caller has it; absent fields stay absent (the backend answers honestly
  // empty rather than guessing a contract).
  if (params.underlying?.trim()) query.set("underlying", params.underlying.trim());
  if (params.expiry?.trim()) query.set("expiry", params.expiry.trim());
  if (params.strike != null && Number.isFinite(params.strike)) query.set("strike", String(params.strike));
  if (params.side) query.set("side", params.side);

  let response: Response;
  try {
    response = await fetchWithAuth(`${API_BASE}${CONTRACT_CHART_PATH}?${query.toString()}`, init);
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ContractChartError("network", "Could not reach the option chart service");
  }

  if (!response.ok) throw await toContractChartError(response);

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ContractChartError("malformed", "The option chart response was not readable JSON", response.status);
  }

  return decodeContractCandles(body, { instrumentKey, interval: params.interval });
}
