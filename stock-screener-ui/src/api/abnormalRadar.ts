/**
 * Typed client for the abnormal-market-event radar (`/api/abnormal`).
 * Every read goes through `fetchWithAuth`; failures throw a typed `ApiError`
 * instead of returning an empty payload, so "no events" and "upstream down"
 * stay distinguishable in the UI.
 */

import { fetchWithAuth } from "../state/auth";
import { ApiError, apiErrorFromResponse } from "./apiError";
import { API_BASE } from "./config";

export type AbnormalSeverity = "info" | "warning" | "high" | "critical";
export interface AbnormalItem { symbol: string; instrument_key: string; score: number; severity: AbnormalSeverity; state: string; tags: string[]; title: string; change_pct: number | null; ltp: number | null; circuit_status: string; buy_share_ratio: number | null; evidence: Record<string, unknown>; caveats: string[]; source: string; as_of: string; delayed: boolean; }
export interface AbnormalScanResponse { status: string; as_of: string; session_date: string; market_state: string; source: string; latency_seconds: number | null; delayed: boolean; count: number; items: AbnormalItem[]; }
export interface AbnormalEventRow { dedupe_key: string; symbol: string; rule_id: string; severity: AbnormalSeverity; direction: string; state: string; title: string; body: string; occurred_at: string; }
export interface AbnormalEventsResponse { status: string; count: number; items: AbnormalEventRow[]; }
export interface AbnormalPlaybook { status: string; symbol: string; as_of: string; session_date: string; quote: Record<string, unknown> | null; timeline: Array<Record<string, unknown>>; depth: Record<string, unknown>; derivatives: Record<string, unknown>; catalyst: Array<Record<string, unknown>>; linked_names: Array<Record<string, unknown>>; levels: Record<string, unknown>; assessment: { score: number; severity: AbnormalSeverity; tags: string[]; caveats: string[] }; unavailable_reasons?: Record<string, string>; source: string; delayed: boolean; }

const BASE = `${API_BASE}/api/abnormal`;

export interface AbnormalScanParams {
  universe?: string;
  severity?: string;
  state?: string;
}

export interface AbnormalEventsParams {
  symbol?: string;
  severity?: string;
  limit?: number;
  offset?: number;
}

function setText(query: URLSearchParams, key: string, value: string | undefined): void {
  const clean = value?.trim();
  if (clean) query.set(key, clean);
}

function setNumber(query: URLSearchParams, key: string, value: number | undefined): void {
  if (value !== undefined && value !== null && Number.isFinite(value)) {
    query.set(key, String(Math.trunc(value)));
  }
}

function withQuery(path: string, query: URLSearchParams): string {
  const suffix = query.toString();
  return suffix ? `${BASE}${path}?${suffix}` : `${BASE}${path}`;
}

export function buildAbnormalScanUrl(params: AbnormalScanParams = {}): string {
  const query = new URLSearchParams();
  setText(query, "universe", params.universe);
  setText(query, "severity", params.severity);
  setText(query, "state", params.state);
  return withQuery("/scan", query);
}

export function buildAbnormalEventsUrl(params: AbnormalEventsParams = {}): string {
  const query = new URLSearchParams();
  setText(query, "symbol", params.symbol);
  setText(query, "severity", params.severity);
  setNumber(query, "limit", params.limit);
  setNumber(query, "offset", params.offset);
  return withQuery("/events", query);
}

export function abnormalPlaybookUrl(symbol: string): string {
  const clean = (symbol ?? "").trim();
  if (!clean) throw new ApiError("Abnormal playbook requires a symbol", 400);
  return `${BASE}/playbook/${encodeURIComponent(clean)}`;
}

async function getJson<T>(url: string, label: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchWithAuth(url, signal ? { signal } : {});
  if (!response.ok) {
    throw await apiErrorFromResponse(response, label);
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError(`${label} response was not valid JSON`, response.status);
  }
}

export async function fetchAbnormalScan(
  params: { universe?: string; severity?: string; state?: string; signal?: AbortSignal } = {},
): Promise<AbnormalScanResponse> {
  const { signal, ...query } = params;
  return getJson<AbnormalScanResponse>(
    buildAbnormalScanUrl(query),
    "Failed to load abnormal radar scan",
    signal,
  );
}

export async function fetchAbnormalEvents(
  params: {
    symbol?: string;
    severity?: string;
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  } = {},
): Promise<AbnormalEventsResponse> {
  const { signal, ...query } = params;
  return getJson<AbnormalEventsResponse>(
    buildAbnormalEventsUrl(query),
    "Failed to load abnormal radar events",
    signal,
  );
}

export async function fetchAbnormalPlaybook(
  symbol: string,
  signal?: AbortSignal,
): Promise<AbnormalPlaybook> {
  return getJson<AbnormalPlaybook>(
    abnormalPlaybookUrl(symbol),
    "Failed to load abnormal radar playbook",
    signal,
  );
}
