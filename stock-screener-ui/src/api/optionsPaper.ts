/**
 * Client for the options paper book. The backend speaks snake_case in some
 * places and camelCase in others, so every payload passes through the
 * normalizers below. Missing arrays become [], missing numbers become 0 —
 * a partial response must still render rather than throw.
 */

import { fetchWithAuth } from "../state/auth";
import type {
  ChainSnapshot,
  ChainSnapshotLeg,
  OptionAction,
  OptionPaperLeg,
  OptionPaperOrderRequest,
  OptionPaperOrderResult,
  OptionPaperPosition,
  OptionPaperSource,
  OptionPaperStatus,
  OptionReplayResult,
  OptionType,
  ReplayCoverage,
  ReplayFrame,
  ReplayLegCandle,
  ReplaySession,
} from "../types/optionsPaper";
import { API_BASE } from "./config";

const BASE = `${API_BASE}/api/options-paper`;

type Raw = Record<string, unknown>;

function asRecord(value: unknown): Raw {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Raw)
    : {};
}

function pick(row: Raw, ...keys: string[]): unknown {
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function num(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = typeof value === "string" ? Number(value) : (value as number);
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "true" || v === "1" || v === "yes") return true;
    if (v === "false" || v === "0" || v === "no") return false;
  }
  return fallback;
}

function str(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : fallback;
  if (typeof value === "boolean") return value ? "true" : "false";
  return fallback;
}

function nullableStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const valueStr = str(value).trim();
  return valueStr === "" ? null : valueStr;
}

function nullableNum(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = num(value, Number.NaN);
  return Number.isFinite(n) ? n : null;
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function numArr(value: unknown): number[] {
  return arr(value).map((entry) => num(entry));
}

function action(value: unknown): OptionAction {
  return str(value).toUpperCase() === "SELL" ? "SELL" : "BUY";
}

function opt(value: unknown): OptionType {
  return str(value).toUpperCase() === "PE" ? "PE" : "CE";
}

function source(value: unknown): OptionPaperSource {
  return str(value).toLowerCase() === "replay" ? "replay" : "live";
}

function status(value: unknown): OptionPaperStatus {
  const key = str(value).toLowerCase();
  return key === "closed" || key === "expired" ? key : "open";
}

function normalizeLeg(raw: unknown): OptionPaperLeg {
  const row = asRecord(raw);
  return {
    id: num(pick(row, "id", "legId", "leg_id")),
    positionId: num(pick(row, "positionId", "position_id")),
    action: action(pick(row, "action", "side")),
    optType: opt(pick(row, "optType", "opt_type", "opt", "type")),
    strike: num(pick(row, "strike", "strikePrice", "strike_price")),
    lots: num(row.lots),
    qty: num(pick(row, "qty", "quantity")),
    instrumentKey: nullableStr(pick(row, "instrumentKey", "instrument_key")),
    entryTs: nullableStr(pick(row, "entryTs", "entry_ts")),
    entryPremium: num(pick(row, "entryPremium", "entry_premium")),
    markPremium: num(pick(row, "markPremium", "mark_premium", "mark")),
    markTs: nullableStr(pick(row, "markTs", "mark_ts")),
    exitPremium: nullableStr(pick(row, "exitPremium", "exit_premium")) === null
      ? null
      : num(pick(row, "exitPremium", "exit_premium")),
    entryCosts: nullableNum(pick(row, "entryCosts", "entry_costs")),
    costsVersion: nullableStr(pick(row, "costsVersion", "costs_version")),
    entryCostBreakdown: normalizeCostBreakdown(
      pick(row, "entryCostBreakdown", "entry_cost_breakdown"),
    ),
    fillTime: nullableStr(pick(row, "fillTime", "fill_time")),
    markSource: nullableStr(pick(row, "markSource", "mark_source")),
    markStale: (() => {
      const value = pick(row, "markStale", "mark_stale");
      return value === undefined ? undefined : bool(value);
    })(),
    markAgeSec: nullableNum(pick(row, "markAgeSec", "mark_age_sec")),
    spotObservedAt: nullableStr(pick(row, "spotObservedAt", "spot_observed_at")),
  };
}

export function normalizeOptionPaperPosition(raw: unknown): OptionPaperPosition {
  const row = asRecord(raw);
  const netDebit = num(pick(row, "netDebit", "net_debit"));
  const unrealized = num(pick(row, "unrealizedPnl", "unrealized_pnl"));
  return {
    id: num(row.id),
    uuid: str(pick(row, "uuid", "id")),
    userId: num(pick(row, "userId", "user_id")),
    source: source(pick(row, "source")),
    status: status(pick(row, "status")),
    underlying: str(pick(row, "underlying", "symbol")),
    expiry: str(row.expiry).slice(0, 10),
    name: str(row.name),
    entryTs: str(pick(row, "entryTs", "entry_ts", "entry_time")),
    entrySpot: num(pick(row, "entrySpot", "entry_spot")),
    lots: num(row.lots),
    netDebit,
    costsEst: num(pick(row, "costsEst", "costs_est")),
    maxProfit: num(pick(row, "maxProfit", "max_profit")),
    maxLoss: num(pick(row, "maxLoss", "max_loss")),
    breakevens: numArr(pick(row, "breakevens", "breakeven")),
    realizedPnl: num(pick(row, "realizedPnl", "realized_pnl")),
    closeReason: nullableStr(pick(row, "closeReason", "close_reason")),
    closedAt: nullableStr(pick(row, "closedAt", "closed_at")),
    notes: str(row.notes),
    comment: str(row.comment),
    legs: arr(pick(row, "legs", "options", "optionLegs")).map(normalizeLeg),
    unrealizedPnl: unrealized,
    totalPnl: num(pick(row, "totalPnl", "total_pnl"), unrealized),
    markSpot: num(pick(row, "markSpot", "mark_spot")),
    markTs: nullableStr(pick(row, "markTs", "mark_ts")),
    dte: num(pick(row, "dte", "daysToExpiry", "days_to_expiry")),
    createdAt: str(pick(row, "createdAt", "created_at")),
    updatedAt: str(pick(row, "updatedAt", "updated_at")),
    slippageTicks: nullableNum(pick(row, "slippageTicks", "slippage_ticks")),
    slippagePoints: nullableNum(pick(row, "slippagePoints", "slippage_points")),
  };
}

function normalizeCoverage(raw: unknown): ReplayCoverage {
  const row = asRecord(raw);
  const gapList = arr(pick(row, "gapList", "gap_list"))
    .map((entry) =>
      typeof entry === "string" || typeof entry === "number"
        ? str(entry).trim()
        : str(pick(asRecord(entry), "t", "time", "ts")).trim(),
    )
    .filter((entry) => entry !== "");
  return {
    frames: num(row.frames),
    first: nullableStr(pick(row, "first", "first_t")),
    last: nullableStr(pick(row, "last", "last_t")),
    gaps: num(row.gaps),
    gapList,
    expectedFrames: nullableNum(pick(row, "expectedFrames", "expected_frames")),
    cadenceSec: nullableNum(pick(row, "cadenceSec", "cadence_sec")),
    distinctDays: nullableNum(pick(row, "distinctDays", "distinct_days")),
    spanDays: nullableNum(pick(row, "spanDays", "span_days")),
    perDay: normalizePerDay(pick(row, "perDay", "per_day")),
  };
}

function normalizeFrameLegs(raw: unknown): ReplayFrame["legs"] {
  const row = asRecord(raw);
  const keys = Object.keys(row);
  if (keys.length === 0) return undefined;
  const out: NonNullable<ReplayFrame["legs"]> = {};
  for (const key of keys) {
    const leg = asRecord(row[key]);
    out[key] = {
      grossPnl: nullableNum(pick(leg, "grossPnl", "gross_pnl")),
      entryCostsBooked: nullableNum(pick(leg, "entryCostsBooked", "entry_costs_booked")),
      netPnl: nullableNum(pick(leg, "netPnl", "net_pnl")),
    };
  }
  return out;
}

function normalizeFrame(raw: unknown): ReplayFrame {
  const row = asRecord(raw);
  const marksRaw = asRecord(pick(row, "marks", "premiums"));
  const marks: Record<string, number> = {};
  for (const key of Object.keys(marksRaw)) marks[key] = num(marksRaw[key]);
  const activeRaw = asRecord(pick(row, "active", "activeLegs"));
  const active: Record<string, boolean> = {};
  for (const key of Object.keys(activeRaw)) active[key] = bool(activeRaw[key]);
  return {
    t: str(pick(row, "t", "time", "ts")),
    spot: num(row.spot),
    marks,
    active,
    priced: bool(pick(row, "priced", "isPriced"), true),
    grossPnl: num(pick(row, "grossPnl", "gross_pnl")),
    netPnl: num(pick(row, "netPnl", "net_pnl")),
    netDebit: num(pick(row, "netDebit", "net_debit")),
    equity: num(pick(row, "equity", "pnl")),
    chargesBooked: nullableNum(pick(row, "chargesBooked", "charges_booked")),
    maxDrawdown: nullableNum(pick(row, "maxDrawdown", "max_drawdown")),
    legs: normalizeFrameLegs(pick(row, "legs")),
    spotObservedAt: nullableStr(pick(row, "spotObservedAt", "spot_observed_at")),
    markObservedAt: normalizeObservedField(
      pick(row, "markObservedAt", "mark_observed_at"),
      undefined,
    ),
    markSource: normalizeObservedField(pick(row, "markSource", "mark_source"), null),
  };
}

function normalizeCostBreakdown(raw: unknown): Record<string, number> | undefined {
  const row = asRecord(raw);
  const out: Record<string, number> = {};
  for (const key of Object.keys(row)) {
    const value = nullableNum(row[key]);
    if (value !== null) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Observed-at / mark-source fields ride the wire as a per-leg ISO map on the
 * current backend, but older shapes carried a scalar: pass either through
 * losslessly, mapping map values to nullable strings.
 */
function normalizeObservedField(
  raw: unknown,
  absent: Record<string, string | null> | string | null | undefined,
): Record<string, string | null> | string | null | undefined {
  if (raw === null || raw === undefined) return absent;
  if (typeof raw === "string" || typeof raw === "number") return nullableStr(raw);
  if (Array.isArray(raw)) return absent;
  const row = asRecord(raw);
  const out: Record<string, string | null> = {};
  for (const key of Object.keys(row)) out[key] = nullableStr(row[key]);
  return out;
}

/** Frames per day: a `{date: count}` map, or `[{date, frames}]` rows. */
function normalizePerDay(raw: unknown): Record<string, number> | undefined {
  if (Array.isArray(raw)) {
    const out: Record<string, number> = {};
    for (const entry of raw) {
      const row = asRecord(entry);
      const day = nullableStr(pick(row, "date", "day", "t"));
      const count = nullableNum(pick(row, "frames", "count", "n"));
      if (day !== null && count !== null) out[day] = count;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  if (raw === null || raw === undefined || typeof raw !== "object") return undefined;
  const row = asRecord(raw);
  const out: Record<string, number> = {};
  for (const key of Object.keys(row)) {
    const value = nullableNum(row[key]);
    if (value !== null) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeNumByLeg(raw: unknown): Record<string, number | null> | undefined {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const row = asRecord(raw);
  const out: Record<string, number | null> = {};
  for (const key of Object.keys(row)) out[key] = nullableNum(row[key]);
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeReplayLeg(raw: unknown): OptionReplayResult["legs"][number] {
  const leg = asRecord(raw);
  return {
    key: nullableStr(pick(leg, "key", "legKey", "leg_key")),
    action: action(pick(leg, "action", "side")),
    opt: opt(pick(leg, "opt", "optType", "opt_type")),
    strike: num(pick(leg, "strike")),
    lots: num(leg.lots),
    qty: num(pick(leg, "qty", "quantity")),
    entryPremium: num(pick(leg, "entryPremium", "entry_premium")),
    entryTime: nullableStr(pick(leg, "entryTime", "entry_time")),
    fillTime: nullableStr(pick(leg, "fillTime", "fill_time")),
    entryCosts: nullableNum(pick(leg, "entryCosts", "entry_costs")),
    entryCostBreakdown: normalizeCostBreakdown(pick(leg, "entryCostBreakdown", "entry_cost_breakdown")),
    costsVersion: nullableStr(pick(leg, "costsVersion", "costs_version")),
  };
}

/** Explicit unbounded flag when the backend sent one; undefined when it sent none. */
function unboundedFlag(row: Raw, ...keys: string[]): boolean | undefined {
  const value = pick(row, ...keys);
  if (value !== undefined) return bool(value);
  for (const nestedKey of ["unbounded", "unboundedFlags"]) {
    const nested = asRecord(row[nestedKey]);
    const nestedValue = pick(nested, ...keys);
    if (nestedValue !== undefined) return bool(nestedValue);
  }
  return undefined;
}

/**
 * Per-leg candles arrive keyed by contract (`25700-CE`) with short OHLC fields.
 * Invalid points are dropped rather than zero-filled, and each series is sorted
 * so the chart never sees a backwards time axis.
 */
function normalizeLegCandles(raw: unknown): Record<string, ReplayLegCandle[]> {
  const row = asRecord(raw);
  const out: Record<string, ReplayLegCandle[]> = {};
  for (const key of Object.keys(row)) {
    const candles: ReplayLegCandle[] = [];
    for (const entry of arr(row[key])) {
      const candle = asRecord(entry);
      const t = str(pick(candle, "t", "time", "ts"));
      const o = nullableNum(pick(candle, "o", "open"));
      const h = nullableNum(pick(candle, "h", "high"));
      const l = nullableNum(pick(candle, "l", "low"));
      const c = nullableNum(pick(candle, "c", "close"));
      // An incomplete OHLC row is not a candle: drop it instead of turning a
      // missing print into a zero-priced bar.
      if (!t || o == null || h == null || l == null || c == null) continue;
      candles.push({ t, o, h, l, c });
    }
    candles.sort((a, b) => a.t.localeCompare(b.t));
    if (candles.length > 0) out[key] = candles;
  }
  return out;
}

export function normalizeOptionReplayResult(raw: unknown): OptionReplayResult {
  const row = asRecord(raw);
  const payoff = asRecord(row.payoff);
  const summary = asRecord(row.summary);
  // A recorded snapshot/file replay is still a replay: only an explicit live
  // provider stays "live", and the raw provider string is kept beside it
  // instead of being remapped away.
  const rawSource = nullableStr(pick(row, "source", "provider"));
  const payoffMaxProfit =
    nullableNum(pick(payoff, "maxProfit", "max_profit")) ??
    nullableNum(pick(row, "maxProfit", "max_profit"));
  const payoffMaxLoss =
    nullableNum(pick(payoff, "maxLoss", "max_loss")) ??
    nullableNum(pick(row, "maxLoss", "max_loss"));
  const hasMaxProfitKey =
    "maxProfit" in payoff || "max_profit" in payoff || "maxProfit" in row || "max_profit" in row;
  const hasMaxLossKey =
    "maxLoss" in payoff || "max_loss" in payoff || "maxLoss" in row || "max_loss" in row;
  return {
    positionId: nullableStr(pick(row, "positionId", "position_id")) === null
      ? null
      : num(pick(row, "positionId", "position_id")),
    underlying: str(pick(row, "underlying", "symbol")),
    expiry: str(row.expiry).slice(0, 10),
    source: rawSource === null ? source(pick(row, "source")) : rawSource.toLowerCase() === "live" ? "live" : "replay",
    rawSource,
    entryTime: nullableStr(pick(row, "entryTime", "entry_time")),
    fillTime: nullableStr(pick(row, "fillTime", "fill_time")),
    endTs: nullableStr(pick(row, "endTs", "end_ts")),
    legCandles: normalizeLegCandles(pick(row, "legCandles", "leg_candles")),
    frames: arr(pick(row, "frames", "timeline")).map(normalizeFrame),
    legs: arr(row.legs).map(normalizeReplayLeg),
    netDebit: num(pick(row, "netDebit", "net_debit")),
    summary: {
      realized: num(pick(summary, "realized")),
      unrealized: num(pick(summary, "unrealized")),
      total: num(pick(summary, "total")),
      maxDrawdown: num(pick(summary, "maxDrawdown", "max_drawdown")),
      costs: num(pick(summary, "costs", "costTotal", "cost_total")),
      // B5 field wins; the legacy aggregate is the only fallback (never derived).
      entryCosts:
        nullableNum(pick(summary, "entryCosts", "entry_costs")) ??
        nullableNum(pick(summary, "costs", "costTotal", "cost_total")),
      costsVersion: nullableStr(pick(summary, "costsVersion", "costs_version")),
      closedAt: nullableStr(pick(summary, "closedAt", "closed_at")),
      markAt: nullableStr(pick(summary, "markAt", "mark_at")),
      exitCosts: nullableNum(pick(summary, "exitCosts", "exit_costs")),
      netIfClosed: nullableNum(pick(summary, "netIfClosed", "net_if_closed")),
      exitCostsByLeg: normalizeNumByLeg(pick(summary, "exitCostsByLeg", "exit_costs_by_leg")),
      netIfClosedByLeg: normalizeNumByLeg(pick(summary, "netIfClosedByLeg", "net_if_closed_by_leg")),
    },
    coverage: normalizeCoverage(row.coverage),
    payoff: {
      spots: numArr(pick(payoff, "spots", "strikes")),
      expiry: numArr(pick(payoff, "expiry", "pnl", "values")),
      // Null is meaningful (unbounded): nullableNum keeps it, never 0.
      maxProfit: payoffMaxProfit,
      maxLoss: payoffMaxLoss,
      // The backend emits the unbounded flags top-level only (payoff carries
      // spots/expiry), so payoff mirrors the top-level flag like the values
      // above; an explicit nested flag still wins for legacy payloads. Last
      // resort derives from a present-but-null bound.
      maxProfitUnbounded:
        unboundedFlag(
          payoff,
          "maxProfitUnbounded",
          "max_profit_unbounded",
          "unboundedProfit",
          "unbounded_profit",
        ) ??
        unboundedFlag(
          row,
          "maxProfitUnbounded",
          "max_profit_unbounded",
          "unboundedProfit",
          "unbounded_profit",
        ) ??
        (hasMaxProfitKey ? payoffMaxProfit === null : undefined),
      maxLossUnbounded:
        unboundedFlag(
          payoff,
          "maxLossUnbounded",
          "max_loss_unbounded",
          "unboundedLoss",
          "unbounded_loss",
        ) ??
        unboundedFlag(
          row,
          "maxLossUnbounded",
          "max_loss_unbounded",
          "unboundedLoss",
          "unbounded_loss",
        ) ??
        (hasMaxLossKey ? payoffMaxLoss === null : undefined),
    },
    breakevens: numArr(pick(row, "breakevens", "breakeven")),
    maxProfit:
      nullableNum(pick(row, "maxProfit", "max_profit")) ??
      nullableNum(pick(payoff, "maxProfit", "max_profit")),
    maxLoss:
      nullableNum(pick(row, "maxLoss", "max_loss")) ?? nullableNum(pick(payoff, "maxLoss", "max_loss")),
    maxProfitUnbounded: unboundedFlag(
      row,
      "maxProfitUnbounded",
      "max_profit_unbounded",
      "unboundedProfit",
      "unbounded_profit",
    ),
    maxLossUnbounded: unboundedFlag(
      row,
      "maxLossUnbounded",
      "max_loss_unbounded",
      "unboundedLoss",
      "unbounded_loss",
    ),
    skipped: nullableStr(row.skipped),
    skippedCode: nullableStr(pick(row, "skippedCode", "skipped_code")),
  };
}

export function normalizeOptionPaperOrderResult(raw: unknown): OptionPaperOrderResult {
  const row = asRecord(raw);
  const wrappedPosition = pick(row, "position", "order");
  const wrappedReplay = pick(row, "replay", "preview");
  const looksLikePosition =
    pick(row, "id", "positionId", "position_id", "underlying", "legs", "options") !== undefined;
  const directPosition = wrappedPosition ??
    (wrappedReplay === undefined && looksLikePosition ? row : undefined);
  return {
    dryRun: bool(pick(row, "dryRun", "dry_run")),
    position: directPosition == null ? null : normalizeOptionPaperPosition(directPosition),
    replay: wrappedReplay == null ? null : normalizeOptionReplayResult(wrappedReplay),
  };
}

function normalizeReplaySession(raw: unknown): ReplaySession {
  const row = asRecord(raw);
  return {
    underlying: str(pick(row, "underlying", "symbol")),
    expiry: str(row.expiry).slice(0, 10),
    date: str(pick(row, "date", "session_date")),
    source: (() => {
      const value = str(pick(row, "source", "provider"));
      return value === "snapshot" || value === "chain10s" || value === "upstox"
        ? value
        : "snapshot";
    })(),
    frames: num(pick(row, "frames", "count")),
    usableFrames: nullableNum(pick(row, "usableFrames", "usable_frames")) ?? undefined,
    firstTs: nullableStr(pick(row, "firstTs", "first_ts")),
    lastTs: nullableStr(pick(row, "lastTs", "last_ts")),
  };
}

function normalizeChainSnapshot(raw: unknown): ChainSnapshot {
  const row = asRecord(raw);
  const legs: ChainSnapshotLeg[] = arr(pick(row, "legs", "rows", "strikes")).map((entry) => {
    if (Array.isArray(entry)) {
      return {
        strike: num(entry[0]),
        ceLtp: num(entry[1]),
        peLtp: num(entry[4]),
        ceOi: num(entry[2]),
        peOi: num(entry[5]),
      };
    }
    const leg = asRecord(entry);
    return {
      strike: num(pick(leg, "strike", "strikePrice", "strike_price")),
      ceLtp: num(pick(leg, "ceLtp", "ce_ltp", "ceLtp")),
      peLtp: num(pick(leg, "peLtp", "pe_ltp")),
      ceOi: num(pick(leg, "ceOi", "ce_oi")),
      peOi: num(pick(leg, "peOi", "pe_oi")),
    };
  });
  return {
    t: str(pick(row, "t", "time", "ts")),
    spot: num(pick(row, "spot", "underlyingSpotPrice")),
    expiry: str(row.expiry).slice(0, 10),
    legs,
    source: str(pick(row, "source", "provider")),
    gaps: num(row.gaps),
  };
}

async function bodySlice(response: Response, limit = 200): Promise<string> {
  const text = await response.text().catch(() => "");
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

async function throwHttpError(response: Response, label: string): Promise<never> {
  const slice = await bodySlice(response);
  throw new Error(`${label} (HTTP ${response.status})${slice ? `: ${slice}` : ""}`);
}

async function jsonBody(response: Response, label: string): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new Error(`${label}: the server returned an unreadable response`);
  }
}

async function post<T>(
  path: string,
  body: unknown,
  label: string,
  normalize: (payload: unknown) => T,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetchWithAuth(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) await throwHttpError(response, label);
  return normalize(await jsonBody(response, label));
}

async function get<T>(
  path: string,
  label: string,
  normalize: (payload: unknown) => T,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetchWithAuth(`${BASE}${path}`, { signal });
  if (!response.ok) await throwHttpError(response, label);
  return normalize(await jsonBody(response, label));
}

function normalizePositionList(payload: unknown): OptionPaperPosition[] {
  const row = asRecord(payload);
  const source = Array.isArray(payload) ? payload : pick(row, "positions", "items", "results");
  return arr(source).map(normalizeOptionPaperPosition);
}

function normalizeSessionList(payload: unknown): ReplaySession[] {
  const row = asRecord(payload);
  const source = Array.isArray(payload) ? payload : pick(row, "sessions", "items", "results");
  return arr(source).map(normalizeReplaySession);
}

export async function placeOptionPaperOrder(
  req: OptionPaperOrderRequest,
  signal?: AbortSignal,
): Promise<OptionPaperOrderResult> {
  return post("/orders", req, "Failed to place paper order", normalizeOptionPaperOrderResult, signal);
}

export async function previewOptionPaperOrder(
  req: OptionPaperOrderRequest,
  signal?: AbortSignal,
): Promise<OptionReplayResult> {
  const result = await placeOptionPaperOrder({ ...req, dryRun: true }, signal);
  // A skipped replay with zero frames is a result the panel renders honestly,
  // not a transport failure: only a missing replay is an error here.
  if (!result.replay || (result.replay.frames.length === 0 && !result.replay.skipped)) {
    throw new Error("The paper order preview returned no replay frames");
  }
  return result.replay;
}

export async function fetchOptionPaperPositions(
  filterStatus?: OptionPaperStatus | "all",
  signal?: AbortSignal,
): Promise<OptionPaperPosition[]> {
  // "all" must be sent literally: the API defaults an absent status to open.
  const query = filterStatus ? `?status=${filterStatus}` : "";
  return get(`/positions${query}`, "Failed to fetch option positions", normalizePositionList, signal);
}

export async function fetchOptionPaperPosition(
  positionId: number,
  signal?: AbortSignal,
): Promise<OptionPaperPosition> {
  return get(`/positions/${positionId}`, "Failed to fetch option position", normalizeOptionPaperPosition, signal);
}

export async function addOptionPaperLeg(
  positionId: number,
  leg: {
    action: "BUY" | "SELL";
    opt: "CE" | "PE";
    strike: number | string;
    lots: number;
    instrumentKey?: string;
    entryTs?: string;
  },
  signal?: AbortSignal,
): Promise<OptionPaperPosition> {
  return post(
    `/positions/${positionId}/legs`,
    leg,
    "Failed to add option leg",
    normalizeOptionPaperPosition,
    signal,
  );
}

export async function closeOptionPaperPosition(
  positionId: number,
  premiums?: Record<string, number>,
  signal?: AbortSignal,
): Promise<OptionPaperPosition> {
  return post(
    `/positions/${positionId}/close`,
    { premiums: premiums ?? {} },
    "Failed to close option position",
    normalizeOptionPaperPosition,
    signal,
  );
}

const SESSIONS_TTL_MS = 30_000;

let sessionsInFlight: Promise<ReplaySession[]> | null = null;
let sessionsCache: { rows: ReplaySession[]; expiresAt: number } | null = null;

/** Drops the memoized sessions list; the next call goes to the network. */
export function resetReplaySessionsCache(): void {
  sessionsCache = null;
}

/**
 * An aborting caller races its own signal against a shared source and rejects
 * alone, leaving the underlying work running for other waiters. With no
 * signal the source passes through untouched.
 */
function withAbortRace<T>(source: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return source;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    source.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (failure: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(failure);
      },
    );
  });
}

/**
 * Single-flight plus a 30s TTL memo: concurrent callers (container seed +
 * panel clamp load in the same mount cycle) share one request, and remounts
 * or tab switches within the TTL reuse the settled list instead of
 * refetching. The flight evicts on settle; failures are never memoized, so
 * the next call retries. The shared request carries no caller's signal.
 */
export function fetchReplaySessions(signal?: AbortSignal): Promise<ReplaySession[]> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (sessionsCache && Date.now() < sessionsCache.expiresAt) {
    return withAbortRace(Promise.resolve(sessionsCache.rows), signal);
  }
  sessionsCache = null;
  sessionsInFlight ??= get("/replay/sessions", "Failed to fetch replay sessions", normalizeSessionList)
    .then((rows) => {
      sessionsCache = { rows, expiresAt: Date.now() + SESSIONS_TTL_MS };
      return rows;
    })
    .finally(() => {
      sessionsInFlight = null;
    });
  return withAbortRace(sessionsInFlight, signal);
}

export async function fetchReplayFrames(
  positionId: number,
  signal?: AbortSignal,
  endTs?: string | null,
): Promise<OptionReplayResult> {
  // The API expects the camelCase query alias; an omitted bound keeps the
  // legacy open-position behaviour.
  const query = endTs ? `?${new URLSearchParams({ endTs }).toString()}` : "";
  return get(
    `/replay/${positionId}${query}`,
    "Failed to fetch replay frames",
    normalizeOptionReplayResult,
    signal,
  );
}

const chainAtInFlight = new Map<string, Promise<ChainSnapshot>>();

/**
 * Single-flight per underlying|date|time: identical concurrent lookups (the
 * launcher pricing one recorded session, however many legs the preset picks
 * from it) share one request, which evicts on settle. An aborting caller
 * races its own signal and rejects alone; the shared fetch carries no
 * caller's signal.
 */
export function fetchChainAt(
  underlying: string,
  date: string,
  time: string,
  signal?: AbortSignal,
): Promise<ChainSnapshot> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const key = `${underlying}|${date}|${time}`;
  let flight = chainAtInFlight.get(key);
  if (!flight) {
    const query = new URLSearchParams({ underlying, date, time });
    flight = get(`/chain-at?${query.toString()}`, "Failed to fetch chain snapshot", normalizeChainSnapshot).finally(
      () => {
        if (chainAtInFlight.get(key) === flight) chainAtInFlight.delete(key);
      },
    );
    chainAtInFlight.set(key, flight);
  }
  return withAbortRace(flight, signal);
}
