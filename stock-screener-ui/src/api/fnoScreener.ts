/**
 * F&O options screener API contract.
 * GET /api/options/screener (backend implemented in parallel).
 */

import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "@/api/config";
import { apiErrorFromResponse, humanMessageForApiCode } from "./apiError";

const FNO_SCREENER_API = `${API_BASE}/api/options/screener`;

export type FnoScreenerSide = "call" | "put";

export type FnoScreenerCallPreset =
  | "cheap_momentum"
  | "max_torque"
  | "balanced"
  | "high_pop"
  | "breakout";

export type FnoScreenerPutPreset =
  | "put_momentum"
  | "put_breakdown"
  | "put_value"
  | "put_high_pop";

export type FnoScreenerPreset = FnoScreenerCallPreset | FnoScreenerPutPreset;

export interface FnoScreenerExpiry {
  date: string;
  days_to_expiry: number;
}

export interface FnoScreenerRow {
  symbol: string;
  spot: number;
  d1: number;
  d5: number;
  vol_ratio: number;
  above20: number;
  setup: "BREAKOUT" | "NEAR HIGH" | "EXTENDED" | "BASE" | "WEAK" | "WATCH";
  call: string;
  strike: number;
  otm_pct: number;
  premium: number;
  cost_lot: number;
  breakeven: number;
  pop: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  iv: number;
  oi: number;
  volume: number;
  spread_pct: number;
  move_2pct_est: number;
  /** New contract metadata — optional so older call payloads still parse. */
  side?: FnoScreenerSide;
  contract?: string;
  pcr?: number;
  pe_oi?: number;
  ce_oi?: number;
  pe_oi_doi?: number;
  ce_oi_doi?: number;
  /** 0..1 fraction of total option volume on the PE side. */
  pe_vol_share?: number;
  max_pain?: number;
  put_wall?: number;
  call_wall?: number;
  /** Human-readable setup label supplied by the backend; absent on older payloads. */
  setup_label?: string;
  /** Backend ordinal rank for `setup_label` (unitless ordering key). */
  setup_rank?: number;
  /** Backend result rank for this row (unitless ordinal). */
  rank?: number;
  /** Contract lot size (quantity per lot). */
  lot_size?: number;
}

export interface FnoScreenerError {
  symbol?: string;
  stage?: string;
  /** Human-readable message; never a raw serialized backend object. */
  error?: string;
  /**
   * Backend error code (`upstox_credential_missing`, `not_fno`, …), preserved
   * through normalization so callers can still branch on it.
   */
  code?: string;
}

/** The wire accepts bare strings or `{symbol, stage, error}` objects. */
export type FnoScreenerIssue = string | FnoScreenerError;

export interface FnoScreenerResponse {
  status: "ok";
  side?: FnoScreenerSide;
  as_of: string;
  expiry: string;
  expiries: FnoScreenerExpiry[];
  preset: string;
  scanned: number;
  matched: number;
  stale: boolean;
  warnings: FnoScreenerIssue[];
  /**
   * The route emits `{symbol, stage, error}` objects (`api/options_screener.py`);
   * an older shape used bare strings, so both are accepted.
   */
  errors: FnoScreenerIssue[];
  rows: FnoScreenerRow[];
}

export interface FnoScreenerParams {
  symbol?: string;
  side?: FnoScreenerSide;
  expiry?: string;
  preset?: FnoScreenerPreset;
  limit?: number;
  max_cost?: number;
  min_cost?: number;
  min_pop?: number;
  max_pop?: number;
  min_volume?: number;
  otm_min?: number;
  otm_max?: number;
  refresh?: boolean;
}

const FNO_ISSUE_FALLBACK = "Upstream options data unavailable";

interface IssueFields {
  code: string | null;
  detail: string;
}

/** Scrape `code`/`detail`/`message` out of a Python-dict-style repr. */
function looseFields(text: string): IssueFields {
  const field = (key: string): string => {
    const pattern = new RegExp(
      `['"]?${key}['"]?\\s*:\\s*(['"])([\\s\\S]*?)\\1\\s*(?:[,}]|$)`,
    );
    return pattern.exec(text)?.[2]?.trim() ?? "";
  };
  return {
    code: field("code") || null,
    detail: field("detail") || field("message") || field("error"),
  };
}

/** Read code + prose from an already-decoded object, following nested `detail`. */
function fieldsFromObject(row: Record<string, unknown>): IssueFields {
  let code = typeof row.code === "string" && row.code.trim() ? row.code.trim() : null;
  let detail = "";

  for (const key of ["detail", "message", "error"]) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) {
      detail = value.trim();
      break;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const nested = fieldsFromObject(value as Record<string, unknown>);
      code = code ?? nested.code;
      if (nested.detail) {
        detail = nested.detail;
        break;
      }
    }
  }

  return { code, detail };
}

/**
 * Pull code + prose out of one issue entry. A string that looks serialized
 * (`{…}` / `[…]`) is decoded as JSON first, then with a tolerant key scraper so
 * Python's single-quoted dict repr is handled too.
 */
function readIssue(raw: string): IssueFields {
  const text = raw.trim();
  if (!text) return { code: null, detail: "" };
  if (!text.startsWith("{") && !text.startsWith("[")) return { code: null, detail: text };

  let fields: IssueFields | null = null;
  try {
    const parsed: unknown = JSON.parse(text);
    const row = Array.isArray(parsed) ? parsed[0] : parsed;
    if (row && typeof row === "object" && !Array.isArray(row)) {
      fields = fieldsFromObject(row as Record<string, unknown>);
    }
  } catch {
    // Not JSON (e.g. `{'code': 'upstox_credential_missing'}`): scrape below.
  }
  fields ??= looseFields(text);

  // A `detail` that is itself serialized must not leak through either.
  if (fields.detail.startsWith("{") || fields.detail.startsWith("[")) {
    const nested = readIssue(fields.detail);
    return {
      code: fields.code ?? nested.code,
      detail: nested.detail === fields.detail ? "" : nested.detail,
    };
  }
  return fields;
}

function entryFields(entry: FnoScreenerIssue | null | undefined): IssueFields {
  if (entry == null) return { code: null, detail: "" };
  if (typeof entry === "string") return readIssue(entry);
  if (typeof entry !== "object") return { code: null, detail: "" };
  const fields = fieldsFromObject(entry as Record<string, unknown>);
  if (!fields.detail) return fields;
  // `error`/`message` may itself be a serialized object (the auth stage stores
  // `str(exc.detail)`), so decode it and let its code win when none was set.
  const nested = readIssue(fields.detail);
  return { code: fields.code ?? nested.code, detail: nested.detail };
}

/**
 * Human prose for one `errors[]`/`warnings[]` entry. Known backend codes go
 * through `humanMessageForApiCode`; raw serialized objects never come back.
 */
export function fnoIssueMessage(entry: FnoScreenerIssue | null | undefined): string {
  const { code, detail } = entryFields(entry);
  if (!code && !detail) return FNO_ISSUE_FALLBACK;
  const message = humanMessageForApiCode(code, detail, null, FNO_ISSUE_FALLBACK).trim();
  return !message || message.startsWith("{") || message.startsWith("[")
    ? FNO_ISSUE_FALLBACK
    : message;
}

/** Backend code for one entry, preserved so credential/auth paths stay detectable. */
export function fnoIssueCode(entry: FnoScreenerIssue | null | undefined): string | null {
  return entryFields(entry).code;
}

function normalizeIssue(entry: unknown): FnoScreenerError | null {
  if (typeof entry !== "string" && (entry == null || typeof entry !== "object")) return null;
  const issue = entry as FnoScreenerIssue;
  const fields = entryFields(issue);
  const row = typeof issue === "object" ? (issue as Record<string, unknown>) : {};
  return {
    ...(typeof row.symbol === "string" && row.symbol ? { symbol: row.symbol } : {}),
    ...(typeof row.stage === "string" && row.stage ? { stage: row.stage } : {}),
    ...(fields.code ? { code: fields.code } : {}),
    error: fnoIssueMessage(issue),
  };
}

function normalizeIssues(list: unknown): FnoScreenerError[] {
  return Array.isArray(list)
    ? list.map(normalizeIssue).filter((issue): issue is FnoScreenerError => issue !== null)
    : [];
}

export const FNO_PRESETS: Record<FnoScreenerCallPreset, { label: string; description: string }> = {
  cheap_momentum: { label: "Cheap Momentum", description: "Low-premium setups riding intraday momentum" },
  max_torque: { label: "Max Torque", description: "Positive 1D/5D, ranked by estimated return on a 2% spot move" },
  balanced: { label: "Balanced", description: "Positive 1D/5D, ranked by POP then estimated 2% move return" },
  high_pop: { label: "High POP", description: "Highest probability-of-profit calls" },
  breakout: { label: "Breakout", description: "Setups triggering on breakout candles" },
};

export const FNO_PUT_PRESETS: Record<FnoScreenerPutPreset, { label: string; description: string }> = {
  put_momentum: { label: "Put Momentum", description: "Weak 1D/5D names with put OI building" },
  put_breakdown: { label: "Put Breakdown", description: "Below the 20-DMA, WEAK setup, 5D ≤ −2%" },
  put_value: { label: "Cheap IV", description: "Lowest implied-vol puts (IV ≤ 35)" },
  put_high_pop: { label: "High POP", description: "Highest probability-of-profit puts (POP ≥ 25)" },
};

function setNumberParam(params: URLSearchParams, key: string, value: number | undefined): void {
  if (value === undefined || value === null || Number.isNaN(value)) return;
  params.set(key, String(value));
}

/** Build the screener URL from params, omitting empty values (testable seam). */
export function buildFnoScreenerUrl(params: FnoScreenerParams = {}): string {
  const searchParams = new URLSearchParams();
  const symbol = params.symbol?.trim();
  if (symbol) searchParams.set("symbol", symbol);
  if (params.side) searchParams.set("side", params.side);
  if (params.expiry) searchParams.set("expiry", params.expiry);
  if (params.preset) searchParams.set("preset", params.preset);
  setNumberParam(searchParams, "limit", params.limit);
  setNumberParam(searchParams, "max_cost", params.max_cost);
  setNumberParam(searchParams, "min_cost", params.min_cost);
  setNumberParam(searchParams, "min_pop", params.min_pop);
  setNumberParam(searchParams, "max_pop", params.max_pop);
  setNumberParam(searchParams, "min_volume", params.min_volume);
  setNumberParam(searchParams, "otm_min", params.otm_min);
  setNumberParam(searchParams, "otm_max", params.otm_max);
  if (params.refresh === true) searchParams.set("refresh", "true");
  return `${FNO_SCREENER_API}?${searchParams.toString()}`;
}

export async function fetchFnoScreener(
  params: FnoScreenerParams = {},
  init?: RequestInit,
): Promise<FnoScreenerResponse> {
  const response = await fetchWithAuth(buildFnoScreenerUrl(params), init);
  if (!response.ok) {
    throw await apiErrorFromResponse(response, `F&O screener failed (HTTP ${response.status})`);
  }
  const payload = (await response.json()) as FnoScreenerResponse;
  return {
    ...payload,
    errors: normalizeIssues(payload.errors),
    warnings: normalizeIssues(payload.warnings),
  };
}
