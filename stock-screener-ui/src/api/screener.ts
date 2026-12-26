import { fetchWithAuth } from "../state/auth";
import type { Stock } from "../types";
import { apiErrorFromResponse } from "./apiError";
import { API_BASE } from "./config";

export const SWING_52W_HIGH_SECTION = "52W HIGH — CASH LONG";
export const SWING_52W_LOW_SECTION = "52W LOW — OPTIONS ONLY";
export const SWING_52W_API = `${API_BASE}/api/screener`;

export type Swing52wSectionId = "high" | "low";

export interface Swing52wSwingGate {
  passed: boolean | null;
  rule?: string | null;
  thresholds?: Record<string, unknown> | null;
  reasons?: string[] | null;
}

export interface Swing52wIndicators {
  dist_high_pct: number | null;
  dist_low_pct: number | null;
  gap_pct: number | null;
  bars_since_touch: number | null;
  rsi14: number | null;
  /** Informational only — ADX is display-only, never a pass/fail gate. */
  adx14: number | null;
  vol_ratio20: number | null;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  atr14_pct: number | null;
  mom5: number | null;
  mom20: number | null;
  mom60: number | null;
  turnover20: number | null;
}

export type Swing52wEvidenceMetric =
  | number
  | null
  | {
      expectancy_pct?: number | null;
      mean_pct?: number | null;
      trades?: number | null;
      trade_count?: number | null;
      profit_factor?: number | null;
      pf?: number | null;
      win_rate_pct?: number | null;
      [key: string]: unknown;
    };

export interface Swing52wExpectancyEvidence {
  label?: string | null;
  train?: Swing52wEvidenceMetric;
  heldout?: Swing52wEvidenceMetric;
  held_out?: Swing52wEvidenceMetric;
  full?: Swing52wEvidenceMetric;
  /** True when the number is an ATM CE proxy, not a realized 6Y option-chain backtest. */
  proxy?: boolean | null;
  data_gap?: string | null;
  note?: string | null;
}

export interface Swing52wRow extends Stock {
  section?: string | null;
  trade_expression?: string | null;
  swing_gate?: Swing52wSwingGate | null;
  indicators?: Partial<Swing52wIndicators> | null;
  expectancy_evidence?: Swing52wExpectancyEvidence | null;
  source?: string | null;
  as_of?: string | null;
  delay_label?: string | null;
  stale?: boolean | null;
  range_updated_at?: string | null;
  /** Normalized indicator fields, mirrored from `indicators`; null = unavailable. */
  dist_high_pct?: number | null;
  dist_low_pct?: number | null;
  bars_since_touch?: number | null;
  rsi14?: number | null;
  adx14?: number | null;
  vol_ratio20?: number | null;
  ema20?: number | null;
  ema50?: number | null;
  ema200?: number | null;
  atr14_pct?: number | null;
  mom5?: number | null;
  mom20?: number | null;
  mom60?: number | null;
  turnover20?: number | null;
}

export interface Swing52wPayloadSection {
  section?: string | null;
  title?: string | null;
  rows?: Swing52wRow[];
  approaching?: Swing52wRow[];
  touched?: Swing52wRow[];
  qualified?: Swing52wRow[];
  trade_expression?: string | null;
  expectancy_evidence?: Swing52wExpectancyEvidence | null;
  swing_gate?: Swing52wSwingGate | null;
}

export interface Swing52wPayload {
  screener?: string | null;
  section?: string | null;
  trade_expression?: string | null;
  swing_gate?: Swing52wSwingGate | null;
  expectancy_evidence?: Swing52wExpectancyEvidence | null;
  source?: string | null;
  feed?: string | null;
  as_of?: string | null;
  delay_label?: string | null;
  stale?: boolean | null;
  stale_reason?: string | null;
  range_updated_at?: string | null;
  warning?: string | null;
  cash_long_signal?: boolean | null;
  allowed_instruments?: string[] | null;
  forbidden_instruments?: string[] | null;
  approaching?: Swing52wRow[];
  touched?: Swing52wRow[];
  qualified?: Swing52wRow[];
  rows?: Swing52wRow[];
  sections?: Swing52wPayloadSection[];
}

export interface Swing52wHonesty {
  source: string | null;
  as_of: string | null;
  delay_label: string | null;
  stale: boolean;
  stale_reason: string | null;
  range_updated_at: string | null;
  warning: string | null;
}

export interface Swing52wSectionData {
  id: Swing52wSectionId;
  label: string;
  rows: Swing52wRow[];
  trade_expression: string | null;
  expectancy_evidence: Swing52wExpectancyEvidence | null;
  swing_gate: Swing52wSwingGate | null;
}

export interface Swing52wNormalized {
  high: Swing52wSectionData;
  low: Swing52wSectionData;
  honesty: Swing52wHonesty;
}

export interface FetchSwing52wParams {
  provider?: string;
  mode?: string;
  screener?: string;
  signal?: AbortSignal;
}

/** One contract-level label → section id map; never infer high from a missing label. */
export function resolveSectionId(label: unknown): Swing52wSectionId | null {
  if (typeof label !== "string") return null;
  const upper = label.toUpperCase();
  if (upper.includes("52W HIGH") && upper.includes("CASH LONG")) return "high";
  if (upper.includes("52W LOW") && upper.includes("OPTIONS ONLY")) return "low";
  if (upper === "HIGH" || upper === "52W_HIGH" || upper.includes("CASH LONG")) return "high";
  if (upper === "LOW" || upper === "52W_LOW" || upper.includes("OPTIONS ONLY")) return "low";
  return null;
}

/** Null/undefined/non-finite stay null — never coerce missing indicator data to 0. */
export function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || typeof value !== "number") return null;
  return Number.isFinite(value) ? value : null;
}

function firstText(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return null;
}

function firstEvidence(...values: unknown[]): Swing52wExpectancyEvidence | null {
  for (const value of values) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Swing52wExpectancyEvidence;
    }
  }
  return null;
}

const INDICATOR_KEYS = [
  "dist_high_pct",
  "dist_low_pct",
  "gap_pct",
  "bars_since_touch",
  "rsi14",
  "adx14",
  "vol_ratio20",
  "ema20",
  "ema50",
  "ema200",
  "atr14_pct",
  "mom5",
  "mom20",
  "mom60",
  "turnover20",
] as const;

export function buildSwing52wUrl(params: FetchSwing52wParams = {}): string {
  const provider = params.provider || "upstox";
  const mode = params.mode || "intraday";
  const screener = params.screener || "52w_high";
  const search = new URLSearchParams({ provider, mode, screener });
  return `${SWING_52W_API}?${search.toString()}`;
}

async function fetchOneSection(params: FetchSwing52wParams): Promise<Swing52wPayload> {
  const options: RequestInit = params.signal ? { signal: params.signal } : {};
  const response = await fetchWithAuth(buildSwing52wUrl(params), options);
  if (!response.ok) {
    throw await apiErrorFromResponse(response, "Failed to fetch 52W swing screener");
  }
  return response.json();
}

function tagSection(payload: Swing52wPayload, label: string): Swing52wPayload {
  const tag = (rows: Swing52wRow[] | undefined) =>
    (rows ?? []).map((row) => ({ ...row, section: row.section ?? label }));
  return {
    ...payload,
    section: payload.section ?? label,
    approaching: tag(payload.approaching),
    touched: tag(payload.touched),
    qualified: tag(payload.qualified),
  };
}

/** Without an explicit screener, compose both backend sections into one two-surface payload. */
export async function fetchSwing52wPayload(params: FetchSwing52wParams = {}): Promise<Swing52wPayload> {
  if (params.screener) return fetchOneSection(params);
  const [high, low] = await Promise.all([
    fetchOneSection({ ...params, screener: "52w_high" }),
    fetchOneSection({ ...params, screener: "52w_low" }),
  ]);
  return {
    screener: "52w_swing",
    sections: [
      tagSection(high, SWING_52W_HIGH_SECTION),
      tagSection(low, SWING_52W_LOW_SECTION),
    ],
    source: high.source ?? low.source ?? null,
    as_of: high.as_of ?? low.as_of ?? null,
    delay_label: high.delay_label ?? low.delay_label ?? null,
    stale: high.stale === true || low.stale === true,
    stale_reason: high.stale_reason ?? low.stale_reason ?? null,
    range_updated_at: high.range_updated_at ?? low.range_updated_at ?? null,
    warning: high.warning ?? low.warning ?? null,
  };
}

function classifyRow(row: Swing52wRow, context: Swing52wSectionId | null): Swing52wSectionId | null {
  const labelled = resolveSectionId(row.section);
  if (labelled) return labelled;
  if (context) return context;
  // A cash-long swing gate belongs to the HIGH surface only. LOW rows never
  // carry one, so the absence of a gate is never proof of a cash-long signal.
  if (row.swing_gate && typeof row.swing_gate === "object") return "high";
  return null;
}

function flattenRow(row: Swing52wRow, section: Swing52wSectionId): Swing52wRow {
  const indicators = row.indicators ?? {};
  const flat: Swing52wRow = { ...row };
  // Legacy `Stock.gap_pct` is typed non-null, but null means "unavailable" in
  // the swing payload; the normalized row preserves null so cells render "—".
  const flatNumbers = flat as Record<string, number | null>;
  for (const key of INDICATOR_KEYS) {
    flatNumbers[key] = nullableNumber(key in indicators ? indicators[key] : row[key]);
  }
  flat.section = section === "high" ? SWING_52W_HIGH_SECTION : SWING_52W_LOW_SECTION;
  // Never propagate a cash-long gate into the options-only surface.
  flat.swing_gate = section === "high" && row.swing_gate && typeof row.swing_gate === "object"
    ? row.swing_gate
    : null;
  return flat;
}

function collectPayloadRows(payload: Swing52wPayload): Swing52wRow[] {
  const rows: Swing52wRow[] = [
    ...(Array.isArray(payload.rows) ? payload.rows : []),
    ...(Array.isArray(payload.approaching) ? payload.approaching : []),
    ...(Array.isArray(payload.touched) ? payload.touched : []),
    ...(Array.isArray(payload.qualified) ? payload.qualified : []),
  ];
  for (const section of Array.isArray(payload.sections) ? payload.sections : []) {
    rows.push(...(Array.isArray(section.rows) ? section.rows : []));
    rows.push(...(Array.isArray(section.approaching) ? section.approaching : []));
    rows.push(...(Array.isArray(section.touched) ? section.touched : []));
    rows.push(...(Array.isArray(section.qualified) ? section.qualified : []));
  }
  return rows;
}

/** Partition a backend payload into the two labelled, mutually exclusive surfaces. */
export function normalizeSwing52wPayload(
  payload: Swing52wPayload | null | undefined,
  screener?: string | null,
): Swing52wNormalized {
  const source = payload ?? {};
  const screenerId = firstText(screener, source.screener);
  const context: Swing52wSectionId | null =
    screenerId === "52w_high" ? "high"
      : screenerId === "52w_low" ? "low"
        : null;
  const highRows: Swing52wRow[] = [];
  const lowRows: Swing52wRow[] = [];
  const seen = new Set<string>();

  for (const row of collectPayloadRows(source)) {
    if (!row || typeof row.symbol !== "string" || !row.symbol) continue;
    const section = classifyRow(row, context);
    if (!section) continue;
    // A symbol may appear in both legacy `approaching` and `touched` arrays;
    // keep one row per (section, symbol) so the gate cannot be double-counted.
    const key = `${section}:${row.symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    (section === "high" ? highRows : lowRows).push(flattenRow(row, section));
  }

  const sectionMeta = (id: Swing52wSectionId): Swing52wPayloadSection =>
    (source.sections ?? []).find((s) => resolveSectionId(s?.section ?? s?.title) === id) ?? {};
  const highMeta = sectionMeta("high");
  const lowMeta = sectionMeta("low");
  const firstRow = collectPayloadRows(source)[0];

  return {
    high: {
      id: "high",
      label: SWING_52W_HIGH_SECTION,
      rows: highRows,
      trade_expression: firstText(highMeta.trade_expression, source.trade_expression, highRows[0]?.trade_expression),
      expectancy_evidence: firstEvidence(
        highMeta.expectancy_evidence,
        source.expectancy_evidence,
        highRows[0]?.expectancy_evidence,
      ),
      swing_gate: (highMeta.swing_gate ?? source.swing_gate ?? highRows[0]?.swing_gate) ?? null,
    },
    low: {
      id: "low",
      label: SWING_52W_LOW_SECTION,
      rows: lowRows,
      trade_expression: firstText(lowMeta.trade_expression, lowRows[0]?.trade_expression),
      expectancy_evidence: firstEvidence(
        lowMeta.expectancy_evidence,
        lowRows[0]?.expectancy_evidence,
      ),
      // No cash-long gate exists for the options-only surface.
      swing_gate: null,
    },
    honesty: {
      source: firstText(source.source, firstRow?.source),
      as_of: firstText(source.as_of, firstRow?.as_of),
      delay_label: firstText(source.delay_label, firstRow?.delay_label),
      stale: source.stale === true || firstRow?.stale === true,
      stale_reason: firstText(source.stale_reason, firstRow?.stale_reason),
      range_updated_at: firstText(source.range_updated_at, firstRow?.range_updated_at),
      warning: firstText(source.warning),
    },
  };
}

function evidenceNumber(value: unknown): number | null {
  if (typeof value === "number") return nullableNumber(value);
  if (value && typeof value === "object") {
    const metric = value as Record<string, unknown>;
    return nullableNumber(metric.expectancy_pct ?? metric.mean_pct);
  }
  return null;
}

/** Honest expectancy label — missing evidence prints "—", never a fabricated number. */
export function formatEvidenceMetric(metric: Swing52wEvidenceMetric | undefined | null): string {
  const value = evidenceNumber(metric);
  if (value === null) return "—";
  const details: string[] = [];
  if (metric && typeof metric === "object") {
    const trades = nullableNumber(metric.trades ?? metric.trade_count);
    if (trades !== null) details.push(`${Math.round(trades).toLocaleString("en-IN")} trades`);
    const pf = nullableNumber(metric.profit_factor ?? metric.pf);
    if (pf !== null) details.push(`PF ${pf.toFixed(2)}`);
    const wr = nullableNumber(metric.win_rate_pct);
    if (wr !== null) details.push(`${wr.toFixed(0)}% WR`);
  }
  const sign = value > 0 ? "+" : "";
  const label = `${sign}${value.toFixed(3)}%`;
  return details.length > 0 ? `${label} (${details.join(", ")})` : label;
}
