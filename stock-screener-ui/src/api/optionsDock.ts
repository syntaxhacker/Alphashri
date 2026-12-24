/**
 * Options dock data client (E1 underlying metadata, E2 option chain).
 *
 * The chain endpoint is Upstox-shaped: per-strike `ce`/`pe` objects nest
 * `market_data` and an `option_greeks` object that is `null` when upstream
 * omits it. Every consumer here works on a flat, nullable-greek DTO, because a
 * `?? 0` on a missing delta silently invents a delta-neutral leg.
 *
 * A request whose `AbortSignal` fires resolves to `null` instead of throwing —
 * closing the dock or switching expiry is a normal event, not an error.
 */

import { fetchWithAuth } from "../state/auth";
import {
  ApiError,
  humanMessageForApiCode,
  retryAfterMsOf,
  type ApiErrorKind,
} from "./apiError";
import { API_ENDPOINTS } from "./config";
import { dedupeInFlight } from "./requestDedupe";
import { finiteNumber } from "./wireParse";


/** One retry at most, and only for a failure that can plausibly succeed again. */
const RETRY_DELAY_MS = 250;
/** Overall deadline for a single attempt. A hung upstream must reach the UI as
 * a typed timeout (and its Retry banner), never as an eternal `loading` state. */
export const REQUEST_TIMEOUT_MS = 10_000;

export interface DockExpiry {
  date: string;
  weekly: boolean;
  dteDays: number;
  lotSize: number;
  tickSize: number;
}

/** One row of `GET /options/underlyings` — the picker catalogue, in backend order. */
export interface DockUnderlyingEntry {
  symbol: string;
  name: string;
  instrumentKey: string;
  lotSize: number;
  tickSize: number;
}

export interface UnderlyingInfo {
  symbol: string;
  exchange: string;
  fno: boolean;
  instrumentKey: string;
  spot: number;
  expiries: DockExpiry[];
  defaultExpiry: string | null;
  marketState: "open" | "closed" | "pre_open";
}

export type DockErrorKind = Extract<
  ApiErrorKind,
  "not_fno" | "auth" | "rate_limited" | "upstream" | "network" | "timeout" | "credential_missing"
>;

/** Kept as a named export for existing panels; now a shared-contract subclass. */
export class OptionDockError extends ApiError {
  declare readonly kind: DockErrorKind;

  constructor(
    kind: DockErrorKind,
    message: string,
    status: number | null = null,
    retryAfterMs: number | null = null,
    code: string | null = null,
  ) {
    super(message, status, retryAfterMs, kind, code);
    this.name = "OptionDockError";
  }
}

export interface ChainLeg {
  ltp: number | null;
  oi: number;
  prevOi: number;
  volume: number;
  iv: number | null;
  /** Backend validity flag (`option_greeks.iv_valid`); `false` already nulls `iv` in `leg()`. */
  ivValid?: boolean;
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  pop: number | null;
  bid: number | null;
  ask: number | null;
  instrumentKey: string;
}

export interface ChainRow {
  strike: number;
  ce: ChainLeg;
  pe: ChainLeg;
}

/** One labelled strike level from the chain's `levels` block. */
export interface ChainLevel {
  strike: number;
  side: "above" | "below" | null;
  /** 0..1 within its family. `null` when the denominator is 0 — never 0. */
  strength: number | null;
  /** OI for walls, payout for max pain, net GEX for gamma levels. */
  oi: number | null;
  payout: number | null;
  netGex: number | null;
}

export interface OptionChainGexLevels {
  support: ChainLevel | null;
  resistance: ChainLevel | null;
  fuelUp: ChainLevel | null;
  fuelDown: ChainLevel | null;
  flip: number | null;
  regime: string | null;
  degraded: boolean | null;
}

/** Top-level levels object added by `/api/options/chain` (see docs/OPTIONS_LEVELS_CONTRACT.md). */
export interface OptionChainLevels {
  spot: number | null;
  step: number | null;
  thin: boolean | null;
  callWall: ChainLevel | null;
  putWall: ChainLevel | null;
  callWalls: ChainLevel[];
  putWalls: ChainLevel[];
  maxPain: ChainLevel | null;
  gex: OptionChainGexLevels;
}

export interface OptionDockChain {
  expiry: string;
  spot: number;
  /** Put/call OI ratio, `null` when CE OI is 0 (0/0 must never render 0.00). */
  pcr: number | null;
  /** Backend canonical ATM IV (`summary.atm_iv`, vol points, 0–100); `null` when unavailable. */
  atmIv: number | null;
  /**
   * Backend ±1σ expected move (`summary.expected_move`, points) computed by
   * `api/options.calculate_expected_move`; `null` when spot/IV unavailable.
   * Always set by `normalizeChain`; optional only for hand-built fixtures.
   */
  expectedMove?: { upper: number; lower: number; range: number } | null;
  spotChangePct: number | null;
  rows: ChainRow[];
  asOf: string | null;
  /**
   * IST session date the chain's quotes belong to (`session_date`). Present
   * even when `asOf` is only the request time, so a closed-market read can
   * date itself instead of looking live.
   */
  sessionDate?: string | null;
  /** Backend verdict on whether the chain quotes are live (`quotes_live`). */
  quotesLive?: boolean | null;
  /** `null` for a legacy payload with no levels block. */
  levels?: OptionChainLevels | null;
}

interface RawMarketData {
  ltp?: unknown;
  oi?: unknown;
  prev_oi?: unknown;
  volume?: unknown;
  bid_price?: unknown;
  ask_price?: unknown;
}

interface RawGreeks {
  iv?: unknown;
  iv_valid?: boolean;
  delta?: unknown;
  gamma?: unknown;
  theta?: unknown;
  vega?: unknown;
  pop?: unknown;
}

interface RawContract {
  instrument_key?: unknown;
  /** Backend also publishes the flag at leg level; greeks-level wins when both arrive. */
  iv_valid?: boolean;
  market_data?: RawMarketData | null;
  option_greeks?: RawGreeks | null;
}

interface RawChainRow {
  strike?: unknown;
  ce?: RawContract | null;
  pe?: RawContract | null;
}

interface RawChainLevel {
  strike?: unknown;
  side?: unknown;
  strength?: unknown;
  oi?: unknown;
  payout?: unknown;
  net_gex?: unknown;
}

interface RawGexLevels {
  support?: unknown;
  resistance?: unknown;
  fuel_up?: unknown;
  fuel_down?: unknown;
  flip?: unknown;
  regime?: unknown;
  degraded?: unknown;
}

interface RawLevels {
  spot?: unknown;
  step?: unknown;
  thin?: unknown;
  call_wall?: unknown;
  put_wall?: unknown;
  call_walls?: unknown;
  put_walls?: unknown;
  max_pain?: unknown;
  gex?: RawGexLevels | null;
}

interface RawChainResponse {
  expiry?: unknown;
  spot?: unknown;
  timestamp?: unknown;
  spot_change_pct?: unknown;
  chain?: unknown;
  levels?: unknown;
  session_date?: unknown;
  quotes_live?: unknown;
  summary?: {
    pcr?: unknown;
    atm_iv?: unknown;
    expected_move?: { upper?: unknown; lower?: unknown; range?: unknown } | null;
  } | null;
}

interface RawUnderlyingsResponse {
  underlyings?: unknown;
}

interface RawUnderlyingResponse {
  symbol?: unknown;
  exchange?: unknown;
  fno?: unknown;
  instrument_key?: unknown;
  spot?: unknown;
  default_expiry?: unknown;
  market_state?: unknown;
  expiries?: unknown;
}

/** OI/volume legitimately default to 0; IV and greeks never do. */
function count(value: unknown): number {
  return finiteNumber(value) ?? 0;
}

function leg(raw: RawContract | null | undefined): ChainLeg {
  const market = raw?.market_data ?? null;
  const greeks = raw?.option_greeks ?? null;
  // Invalid IV is missing IV: backend flags absurd prints (e.g. >100) via
  // `iv_valid`; keep the leg's iv null rather than charting/annualising it.
  const ivValid = greeks?.iv_valid ?? raw?.iv_valid;
  return {
    ltp: finiteNumber(market?.ltp),
    oi: count(market?.oi),
    prevOi: count(market?.prev_oi),
    volume: count(market?.volume),
    iv: ivValid === false ? null : finiteNumber(greeks?.iv),
    ivValid: ivValid === true || ivValid === false ? ivValid : undefined,
    delta: finiteNumber(greeks?.delta),
    gamma: finiteNumber(greeks?.gamma),
    theta: finiteNumber(greeks?.theta),
    vega: finiteNumber(greeks?.vega),
    pop: finiteNumber(greeks?.pop),
    bid: finiteNumber(market?.bid_price),
    ask: finiteNumber(market?.ask_price),
    instrumentKey: String(raw?.instrument_key ?? ""),
  };
}

function normalizeExpiry(raw: unknown): DockExpiry | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const date = String(row.date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return {
    date,
    weekly: Boolean(row.weekly),
    dteDays: count(row.dte_days),
    lotSize: count(row.lot_size),
    tickSize: finiteNumber(row.tick_size) ?? 0.05,
  };
}

export function normalizeUnderlyingsList(raw: unknown): DockUnderlyingEntry[] {
  const rows = (raw as RawUnderlyingsResponse | null | undefined)?.underlyings;
  if (!Array.isArray(rows)) return [];
  const out: DockUnderlyingEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const symbol = String(record.symbol ?? "").trim().toUpperCase();
    if (!symbol) continue;
    out.push({
      symbol,
      name: String(record.name ?? ""),
      instrumentKey: String(record.instrument_key ?? ""),
      lotSize: count(record.lot_size),
      tickSize: finiteNumber(record.tick_size) ?? 0.05,
    });
  }
  return out;
}

export function normalizeUnderlying(raw: RawUnderlyingResponse | null | undefined): UnderlyingInfo {
  const expiries = Array.isArray(raw?.expiries)
    ? raw.expiries.map(normalizeExpiry).filter((e): e is DockExpiry => e !== null)
    : [];
  expiries.sort((a, b) => a.date.localeCompare(b.date));
  const state = String(raw?.market_state ?? "closed");
  const marketState: UnderlyingInfo["marketState"] =
    state === "open" || state === "pre_open" ? state : "closed";
  const defaultExpiry = typeof raw?.default_expiry === "string" ? raw.default_expiry : null;
  return {
    symbol: String(raw?.symbol ?? "").toUpperCase(),
    exchange: String(raw?.exchange ?? "NSE").toUpperCase(),
    fno: raw?.fno !== false && expiries.length > 0,
    instrumentKey: String(raw?.instrument_key ?? ""),
    spot: finiteNumber(raw?.spot) ?? 0,
    expiries,
    defaultExpiry,
    marketState,
  };
}

/**
 * A level is a plain object; every field is read with `finiteNumber()` so an absent
 * strength/payout/OI stays `null`. No level object ever becomes `{}` or `0`.
 */
function normalizeLevel(raw: unknown): ChainLevel | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as RawChainLevel;
  const strike = finiteNumber(row.strike);
  if (strike == null) return null;
  return {
    strike,
    side: row.side === "above" || row.side === "below" ? row.side : null,
    strength: finiteNumber(row.strength),
    oi: finiteNumber(row.oi),
    payout: finiteNumber(row.payout),
    netGex: finiteNumber(row.net_gex),
  };
}

function normalizeLevels(raw: unknown): OptionChainLevels | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as RawLevels;
  const gex = row.gex && typeof row.gex === "object" ? row.gex : null;
  const walls = (value: unknown): ChainLevel[] =>
    Array.isArray(value)
      ? value.map(normalizeLevel).filter((level): level is ChainLevel => level != null)
      : [];
  return {
    spot: finiteNumber(row.spot),
    step: finiteNumber(row.step),
    thin: typeof row.thin === "boolean" ? row.thin : null,
    callWall: normalizeLevel(row.call_wall),
    putWall: normalizeLevel(row.put_wall),
    callWalls: walls(row.call_walls),
    putWalls: walls(row.put_walls),
    maxPain: normalizeLevel(row.max_pain),
    gex: {
      support: normalizeLevel(gex?.support),
      resistance: normalizeLevel(gex?.resistance),
      fuelUp: normalizeLevel(gex?.fuel_up),
      fuelDown: normalizeLevel(gex?.fuel_down),
      flip: finiteNumber(gex?.flip),
      regime: typeof gex?.regime === "string" ? gex.regime : null,
      degraded: typeof gex?.degraded === "boolean" ? gex.degraded : null,
    },
  };
}

/**
 * Legacy-only ATM IV fallback for payloads with no `summary` block at all:
 * the nearest strike quoting an IV in (0, 100], averaging CE+PE there when
 * both quote. Canonical frames carry `summary.atm_iv` (backend CE+PE average,
 * capped at 100) and never reach this — a frontend nearest-leg recompute
 * would silently disagree with the backend definition.
 */
function legacyNearestQuotedIv(rows: ChainRow[], spot: number): number | null {
  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    const distance = Math.abs(row.strike - spot);
    if (distance >= bestDistance) continue;
    const quoted = [row.ce.iv, row.pe.iv].filter(
      (iv): iv is number => iv != null && Number.isFinite(iv) && iv > 0 && iv <= 100,
    );
    if (quoted.length === 0) continue;
    bestDistance = distance;
    best = quoted.reduce((sum, iv) => sum + iv, 0) / quoted.length;
  }
  return best;
}

export function normalizeChain(raw: RawChainResponse | null | undefined): OptionDockChain {
  const rows: ChainRow[] = [];
  if (Array.isArray(raw?.chain)) {
    for (const item of raw.chain as RawChainRow[]) {
      const strike = finiteNumber(item?.strike);
      if (strike == null) continue;
      rows.push({ strike, ce: leg(item?.ce), pe: leg(item?.pe) });
    }
  }
  rows.sort((a, b) => a.strike - b.strike);

  const spot = finiteNumber(raw?.spot) ?? 0;
  const rawMove = raw?.summary?.expected_move ?? null;
  const moveUpper = finiteNumber(rawMove?.upper);
  const moveLower = finiteNumber(rawMove?.lower);
  const moveRange = finiteNumber(rawMove?.range);
  const expectedMove =
    moveUpper != null && moveLower != null && moveRange != null && moveRange > 0
      ? { upper: moveUpper, lower: moveLower, range: moveRange }
      : null;
  const ceOi = rows.reduce((sum, row) => sum + row.ce.oi, 0);
  const peOi = rows.reduce((sum, row) => sum + row.pe.oi, 0);
  // CE OI 0 -> PCR is undefined, never the summary's legacy 0.00 fallback:
  // backend sends `summary.pcr: null` for exactly this case.
  const pcr = ceOi > 0 ? peOi / ceOi : null;
  // Canonical ATM IV is the backend `summary.atm_iv` (CE+PE average at ATM,
  // capped at 100). An explicit null stays null; only payloads that predate
  // the field (no `atm_iv` key) fall back to the nearest quoted IV.
  const summary = raw?.summary ?? null;
  const hasSummaryAtmIv =
    summary != null && typeof summary === "object" && "atm_iv" in summary;
  const canonicalAtmIv = finiteNumber(summary?.atm_iv);
  const atmIv = hasSummaryAtmIv
    ? canonicalAtmIv != null && canonicalAtmIv > 0 && canonicalAtmIv <= 100
      ? canonicalAtmIv
      : null
    : legacyNearestQuotedIv(rows, spot);

  return {
    expiry: String(raw?.expiry ?? ""),
    spot,
    pcr: pcr != null && Number.isFinite(pcr) ? pcr : null,
    atmIv,
    expectedMove,
    spotChangePct: finiteNumber(raw?.spot_change_pct),
    rows,
    asOf: typeof raw?.timestamp === "string" ? raw.timestamp : null,
    sessionDate: typeof raw?.session_date === "string" ? raw.session_date : null,
    quotesLive: raw?.quotes_live === true ? true : raw?.quotes_live === false ? false : null,
    levels: normalizeLevels(raw?.levels),
  };
}

async function readDetail(response: Response): Promise<{ code: string; detail: string }> {
  try {
    const body = (await response.json()) as { detail?: unknown; code?: unknown };
    const rawDetail = body?.detail;
    const nested = rawDetail && typeof rawDetail === "object" ? (rawDetail as Record<string, unknown>) : null;
    const code = nested ? String(nested.code ?? "") : String(body?.code ?? "");
    const detail = nested
      ? String(nested.detail ?? "")
      : typeof rawDetail === "string"
        ? rawDetail
        : "";
    return { code, detail };
  } catch {
    return { code: "", detail: "" };
  }
}

function isAbort(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

async function toDockError(response: Response, fallback: string): Promise<OptionDockError> {
  const { code, detail } = await readDetail(response);
  const message = humanMessageForApiCode(code || null, detail, response.status, fallback);
  if (response.status === 401) {
    return new OptionDockError("auth", "Reconnect Upstox in Settings", 401, null, code || null);
  }
  // A missing server token cannot be fixed by retrying or reconnecting a broker.
  if (code === "upstox_credential_missing") {
    return new OptionDockError("credential_missing", message, response.status, null, code);
  }
  if (response.status === 404 && (code === "not_fno" || /not_fno|unknown underlying/i.test(detail))) {
    return new OptionDockError("not_fno", message, 404, null, code || "not_fno");
  }
  if (response.status === 429) {
    return new OptionDockError("rate_limited", detail || "Rate limited", 429, retryAfterMsOf(response), code || null);
  }
  if (response.status === 404) {
    return new OptionDockError("not_fno", message || "No listed options", 404, null, code || null);
  }
  return new OptionDockError("upstream", message, response.status, null, code || null);
}

function isRetryable(error: OptionDockError): boolean {
  return error.kind === "network" || (error.kind === "upstream" && (error.status == null || error.status >= 500));
}

/** A raceable deadline. `cancel()` must run on every settled attempt so a
 * resolved fetch does not leave a timer that can reject an already-finished
 * request (fake timers make that leak visible). */
function deadline(): { promise: Promise<never>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new OptionDockError("timeout", "The options service took too long to respond"));
    }, REQUEST_TIMEOUT_MS);
  });
  return {
    promise,
    cancel: () => {
      if (timer != null) clearTimeout(timer);
    },
  };
}

export async function requestJson<T>(
  url: string,
  signal: AbortSignal | undefined,
  fallbackMessage: string,
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal?.aborted) return null;

    // Each attempt owns its signal: the deadline can abort the losing fetch
    // without touching a signal shared with other callers. The caller's signal
    // is linked to it, so cancelling the dock still cancels the in-flight call.
    const attemptController = new AbortController();
    const onCallerAbort = () => attemptController.abort();
    signal?.addEventListener("abort", onCallerAbort, { once: true });
    if (signal?.aborted) {
      signal.removeEventListener("abort", onCallerAbort);
      return null;
    }

    const timer = deadline();
    let response: Response;
    try {
      // The deadline is a separate race arm so a hung fetch — one that ignores
      // abort — still surfaces as a typed timeout.
      response = await Promise.race([
        fetchWithAuth(url, { signal: attemptController.signal }),
        timer.promise,
      ]);
    } catch (error) {
      if (error instanceof OptionDockError && error.kind === "timeout") {
        // Stop the losing fetch instead of letting it run to completion.
        attemptController.abort();
        // A caller abort must keep its abort semantics, not become a timeout.
        if (signal?.aborted) return null;
        throw error;
      }
      if (isAbort(error) || signal?.aborted) return null;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        continue;
      }
      throw new OptionDockError("network", "Could not reach the options service");
    } finally {
      signal?.removeEventListener("abort", onCallerAbort);
      timer.cancel();
    }
    if (!response.ok) {
      const failure = await toDockError(response, fallbackMessage);
      if (attempt === 0 && isRetryable(failure)) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        continue;
      }
      throw failure;
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new OptionDockError("upstream", fallbackMessage, response.status);
    }
  }
  return null;
}

export async function fetchUnderlying(
  symbol: string,
  signal?: AbortSignal,
): Promise<UnderlyingInfo | null> {
  const body = await requestJson<RawUnderlyingResponse>(
    `${API_ENDPOINTS.OPTIONS}/underlying/${encodeURIComponent(symbol)}`,
    signal,
    "Could not load the option listing",
  );
  return body ? normalizeUnderlying(body) : null;
}

export async function fetchUnderlyings(signal?: AbortSignal): Promise<DockUnderlyingEntry[]> {
  // The dock panel and the options workspace both load the catalogue on
  // mount; identical flights are joined, and each caller keeps its own abort.
  const result = await dedupeInFlight(
    "options-underlyings",
    async (flightSignal) => {
      const body = await requestJson<RawUnderlyingsResponse>(
        `${API_ENDPOINTS.OPTIONS}/underlyings`,
        flightSignal,
        "Could not load the underlyings list",
      );
      return body ? normalizeUnderlyingsList(body) : [];
    },
    signal,
  );
  return result ?? [];
}

export async function fetchChain(
  symbol: string,
  expiry: string,
  signal?: AbortSignal,
  options?: { refresh?: boolean },
): Promise<OptionDockChain | null> {
  const refresh = options?.refresh ? "&refresh=1" : "";
  const query = `expiry=${encodeURIComponent(expiry)}${refresh}`;
  // Dock and workspace can request the same chain at once: join the flight,
  // while each caller keeps its own abort (the shared request dies only when
  // every caller has aborted).
  return dedupeInFlight(
    `options-chain\u0000${symbol}\u0000${expiry}\u0000${refresh}`,
    async (flightSignal) => {
      const body = await requestJson<RawChainResponse>(
        `${API_ENDPOINTS.OPTIONS}/chain/${encodeURIComponent(symbol)}?${query}`,
        flightSignal,
        "Could not load the option chain",
      );
      return body ? normalizeChain(body) : null;
    },
    signal,
  );
}
