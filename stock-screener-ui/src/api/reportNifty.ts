import { fetchWithAuth } from "../state/auth";
import { apiErrorFromResponse, asApiError, isAbortError } from "./apiError";
import { safeNum, safeNumNull } from "../utils/reportParsers";
import type {
  NiftyBurst,
  NiftyBurstFuelState,
  NiftyBurstNews,
  NiftyBurstSignal,
  NiftyBurstStructure,
  NiftyControlBlock,
  NiftyControlVerdict,
  NiftyEmaSeries,
  NiftyFlowLeg,
  NiftyFlowWindow,
  NiftyFutures,
  NiftyFuturesPoint,
  NiftyFuturesRegime,
  NiftyGex,
  NiftyGexLevel,
  NiftyGexLevels,
  NiftyGexStrike,
  NiftyIntradayCandle,
  NiftyItmPeFlow,
  NiftyItmPeFlowPoint,
  NiftyItmPeStrike,
  NiftyIvSurface,
  NiftyIvSurfacePoint,
  NiftyMarketBlock,
  NiftyOptionSide,
  NiftyPivots,
  NiftyPivotPrev,
  NiftyPositioningBlock,
  NiftyPositioningLeg,
  NiftyPositioningStrike,
  NiftyPositioningVerdict,
  NiftyPremiumEdge,
  NiftyReference,
  NiftyRegimeBlock,
  NiftyRegimeVerdict,
  NiftyReplay,
  NiftyReplayFrame,
  NiftyReport,
  NiftySensex,
  NiftyStrike,
  NiftyStrengthBlock,
  NiftyStrengthVerdict,
  NiftyStructureShift,
  NiftyTape,
  NiftyTapeChainTuple,
  NiftyTapeRow,
  NiftyTimelineEvent,
  NiftyVixBlock,
} from "../types/niftyReport";

import { API_BASE } from "./config";

const NIFTY_API_BASE = `${API_BASE}/api/reports/nifty`;

/**
 * Optional report feeds resolve to `null`/`[]` so one dead endpoint cannot blank
 * the page. That contract is fine — what is not fine is a 500 or a dropped
 * connection being indistinguishable from "nothing recorded". Several of these
 * are polled every 10-30 s, so log the first failure per endpoint (with its
 * cause) and then every 20th, keeping a persistent outage visible without
 * flooding a desk that stays open all day.
 */
const FAILURE_LOG_EVERY = 20;
const reportedFailures = new Map<string, number>();

function reportFetchFailure(scope: string, error: unknown, status?: number): void {
  const detail =
    status !== undefined
      ? `HTTP ${status}`
      : error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error);
  const count = (reportedFailures.get(scope) ?? 0) + 1;
  reportedFailures.set(scope, count);
  if (count === 1 || count % FAILURE_LOG_EVERY === 0) {
    const repeat = count === 1 ? "" : ` (${count} failures)`;
    console.warn(`[api] ${scope} failed (${detail})${repeat}`);
  }
}

/** A 404 is a legitimately absent resource; anything else is a broken feed. */
function isMissingResource(status: number): boolean {
  return status === 404;
}

/**
 * The backend's "nothing recorded for that date" answer — a 404 envelope
 * (`{is_trading_day:false, date, message}`) for a day, typically today on a
 * non-trading day, with no EOD report yet. The NIFTY by-date endpoint now
 * resolves that state as a 200-empty envelope (see `fetchNiftyByDate`), so
 * this class remains for the generic snapshot endpoint and the legacy
 * envelope. Callers must render it as its own copy, never as a failed
 * request. Duck-typed downstream (`code` + `status`) so mocked modules
 * without this class still classify correctly.
 */
export class ReportNoSnapshotError extends Error {
  readonly status = 404;
  readonly code = "no_snapshot";
  readonly date: string | null;

  constructor(message: string, date: string | null = null) {
    super(message);
    this.name = "ReportNoSnapshotError";
    this.date = date;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Build a {@link ReportNoSnapshotError} when a body is that 404 envelope. */
function noSnapshotError(payload: unknown, status: number, fallback: string): ReportNoSnapshotError | null {
  if (status !== 404) return null;
  const detail = (payload as { detail?: unknown } | null)?.detail;
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return null;
  const d = detail as { is_trading_day?: unknown; date?: unknown };
  if (d.is_trading_day !== false) return null;
  const date = typeof d.date === "string" && d.date ? d.date : null;
  return new ReportNoSnapshotError(detailMessage(payload, fallback), date);
}

/** Generic option-report namespace: one recorded history per underlying. */
function optionsApiBase(symbol: string): string {
  return `${API_BASE}/api/reports/options/${encodeURIComponent(symbol)}`;
}

function normalizeSide(raw: Record<string, unknown> = {}): NiftyOptionSide {
  return {
    ltp: safeNum(raw.ltp),
    close: safeNum(raw.close ?? raw.close_price),
    oi: safeNum(raw.oi),
    prevOi: safeNum(raw.prevOi ?? raw.prev_oi),
    oiChange: safeNum(raw.oiChange ?? raw.oi_change),
    priceChange: safeNum(raw.priceChange ?? raw.price_change),
    volume: safeNum(raw.volume),
    delta: nullNum(raw.delta),
    gamma: nullNum(raw.gamma),
    theta: nullNum(raw.theta),
    vega: nullNum(raw.vega),
    iv: nullNum(raw.iv),
    sentiment:
      typeof raw.sentiment === "string"
        ? raw.sentiment
        : typeof (raw.sentiment as { label?: unknown } | null)?.label === "string"
          ? String((raw.sentiment as { label: string }).label)
          : "Neutral",
  };
}

function normalizeTimeline(raw: unknown): NiftyTimelineEvent[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Record<string, unknown>[]).map((e) => ({
    time: String(e.time ?? e.fetched_at ?? ""),
    title: String(e.title ?? e.event ?? ""),
    detail: String(e.detail ?? ""),
  }));
}

/** Backend speaks snake_case for GEX; absent block stays undefined so old snapshots render. */
function normalizeGexLevel(raw: unknown): NiftyGexLevel {
  const row = (raw ?? {}) as Record<string, unknown>;
  const sideRaw = String(row.side ?? "").toLowerCase();
  return {
    strike: safeNum(row.strike),
    netGex: safeNum(row.netGex ?? row.net_gex),
    ...(sideRaw === "above" || sideRaw === "below"
      ? { side: sideRaw as "above" | "below" }
      : {}),
  };
}

/** One nullable spot-relative level (`null` when the backend has no strike). */
function nullableGexLevel(raw: unknown): NiftyGexLevel | null {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const level = normalizeGexLevel(raw);
  return Number.isFinite(level.strike) && level.strike > 0 ? level : null;
}

/** `levels` block — absent/empty → undefined so legacy payloads fall back. */
function normalizeGexLevels(raw: unknown): NiftyGexLevels | undefined {
  if (raw === null || raw === undefined || typeof raw !== "object") return undefined;
  const l = raw as Record<string, unknown>;
  const levels: NiftyGexLevels = {
    support: nullableGexLevel(l.support),
    resistance: nullableGexLevel(l.resistance),
    fuelDown: nullableGexLevel(l.fuel_down ?? l.fuelDown),
    fuelUp: nullableGexLevel(l.fuel_up ?? l.fuelUp),
  };
  const present = Object.values(levels).some((v) => v !== null);
  return present ? levels : undefined;
}

function normalizeGex(raw: unknown): NiftyGex | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "object") return undefined;
  const g = raw as Record<string, unknown>;
  // Treat an empty object as absent so legacy payloads keep gex undefined.
  if (Object.keys(g).length === 0) return undefined;
  const regimeRaw = String(g.regime ?? "flat").toLowerCase();
  const regime: NiftyGex["regime"] =
    regimeRaw === "long" ? "long" : regimeRaw === "short" ? "short" : "flat";
  const zeroRaw = g.zeroCross ?? g.zero_cross;
  return {
    strikes: (Array.isArray(g.strikes) ? g.strikes : []).map(
      (s): NiftyGexStrike => {
        const row = (s ?? {}) as Record<string, unknown>;
        return {
          strike: safeNum(row.strike),
          callGex: safeNum(row.callGex ?? row.call_gex),
          putGex: safeNum(row.putGex ?? row.put_gex),
          netGex: safeNum(row.netGex ?? row.net_gex),
        };
      },
    ),
    netTotal: safeNum(g.netTotal ?? g.net_total),
    regime,
    topPositive: (Array.isArray(g.topPositive ?? g.top_positive)
      ? ((g.topPositive ?? g.top_positive) as unknown[])
      : []
    ).map(normalizeGexLevel),
    topNegative: (Array.isArray(g.topNegative ?? g.top_negative)
      ? ((g.topNegative ?? g.top_negative) as unknown[])
      : []
    ).map(normalizeGexLevel),
    levels: normalizeGexLevels(g.levels),
    ...(g.degraded === true ? { degraded: true } : {}),
    zeroCross:
      zeroRaw === null || zeroRaw === undefined || zeroRaw === ""
        ? null
        : (() => {
            const n =
              typeof zeroRaw === "string" ? Number(zeroRaw) : (zeroRaw as number);
            return typeof n === "number" && Number.isFinite(n) ? n : null;
          })(),
  };
}

/** Non-finite / absent numeric field → null so the UI can render a dash. */
function nullNum(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" ? Number(value) : (value as number);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** Treat a block as present only when it is a non-empty object. */
function asBlock(raw: unknown): Record<string, unknown> | undefined {
  if (raw === null || raw === undefined || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  return Object.keys(row).length === 0 ? undefined : row;
}

/** Coerce a raw verdict string to one of `allowed`, else null (→ dash). */
function coerceVerdict(raw: unknown, allowed: readonly string[]): string | null {
  const v = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return allowed.includes(v) ? v : null;
}

const CONTROL_VERDICTS = [
  "call_writers",
  "put_writers",
  "call_buyers",
  "put_buyers",
  "net_call_build",
  "net_put_build",
  "balanced",
] as const satisfies readonly NiftyControlVerdict[];

const REGIME_VERDICTS = [
  "range_sell_premium",
  "trend_buy",
  "trend",
  "neutral",
] as const satisfies readonly NiftyRegimeVerdict[];

const STRENGTH_VERDICTS = [
  "strong",
  "neutral",
  "weak",
] as const satisfies readonly NiftyStrengthVerdict[];

const FLOW_REASONS = ["no_flow", "price_conflict"] as const;
const BUILD_SIDES = ["call", "put"] as const;

/** `control` block — absent/empty → undefined, partial → null fields. */
function normalizeControl(raw: unknown): NiftyControlBlock | undefined {
  const c = asBlock(raw);
  if (!c) return undefined;
  return {
    verdict: coerceVerdict(c.verdict, CONTROL_VERDICTS) as NiftyControlVerdict | null,
    flow_bias: nullNum(c.flow_bias ?? c.flowBias),
    flow_reason: coerceVerdict(c.flow_reason ?? c.flowReason, FLOW_REASONS) as NiftyControlBlock["flow_reason"],
    build_side: coerceVerdict(c.build_side ?? c.buildSide, BUILD_SIDES) as NiftyControlBlock["build_side"],
    spot_change: nullNum(c.spot_change ?? c.spotChange),
    ce_doi: nullNum(c.ce_doi ?? c.ceDoi),
    pe_doi: nullNum(c.pe_doi ?? c.peDoi),
    atm_ce_iv: nullNum(c.atm_ce_iv ?? c.atmCeIv),
    atm_pe_iv: nullNum(c.atm_pe_iv ?? c.atmPeIv),
    put_skew: nullNum(c.put_skew ?? c.skew),
    skew: nullNum(c.skew ?? c.put_skew),
    gex_regime:
      typeof (c.gex_regime ?? c.gexRegime) === "string"
        ? String(c.gex_regime ?? c.gexRegime)
        : null,
  };
}

/** `iv_surface` block — absent/empty → undefined, partial → null fields. */
function normalizeIvSurface(raw: unknown): NiftyIvSurface | undefined {
  const s = asBlock(raw);
  if (!s) return undefined;
  const atm = asBlock(s.atm);
  const skew = asBlock(s.skew);
  const coverage = asBlock(s.coverage);
  const points = Array.isArray(s.points)
    ? (s.points as Record<string, unknown>[]).map(
        (p): NiftyIvSurfacePoint => ({
          strike: safeNum(p.strike),
          ce_iv: nullNum(p.ce_iv),
          pe_iv: nullNum(p.pe_iv),
          ce_delta: nullNum(p.ce_delta),
          pe_delta: nullNum(p.pe_delta),
        }),
      )
    : [];
  return {
    atm: atm
      ? {
          strike: nullNum(atm.strike),
          ce_iv: nullNum(atm.ce_iv),
          pe_iv: nullNum(atm.pe_iv),
          avg_iv: nullNum(atm.avg_iv),
        }
      : null,
    skew: skew
      ? {
          strike_ce25: nullNum(skew.strike_ce25),
          ce_25d_iv: nullNum(skew.ce_25d_iv),
          strike_pe25: nullNum(skew.strike_pe25),
          pe_25d_iv: nullNum(skew.pe_25d_iv),
          skew_25d: nullNum(skew.skew_25d),
        }
      : null,
    term: Array.isArray(s.term)
      ? (s.term as Record<string, unknown>[]).map((t) => ({
          expiry: String(t.expiry ?? ""),
          atm_iv: nullNum(t.atm_iv),
        }))
      : [],
    coverage: coverage
      ? {
          rows: safeNum(coverage.rows),
          with_ce_iv: safeNum(coverage.with_ce_iv),
          with_pe_iv: safeNum(coverage.with_pe_iv),
          with_delta: safeNum(coverage.with_delta),
        }
      : null,
    degraded: typeof s.degraded === "boolean" ? s.degraded : null,
    points,
  };
}

/** One rolling OI leg (5m/15m) — missing/partial → undefined. */
function normalizeFlowLeg(raw: unknown): NiftyFlowLeg | undefined {
  const r = asBlock(raw);
  if (!r) return undefined;
  return {
    from: String(r.from ?? ""),
    ce: safeNum(r.ce),
    pe: safeNum(r.pe),
    net: safeNum(r.net),
  };
}

/** `flow_window` — the 5m/15m flip read beside the session control block. */
function normalizeFlowWindow(raw: unknown): NiftyFlowWindow | null | undefined {
  const r = asBlock(raw);
  if (!r) return undefined;
  return {
    as_of: String(r.as_of ?? r.asOf ?? ""),
    "5m": normalizeFlowLeg(r["5m"]),
    "15m": normalizeFlowLeg(r["15m"]),
  };
}

/** `regime` block — absent/empty → undefined, partial → null fields. */
function normalizeRegime(raw: unknown): NiftyRegimeBlock | undefined {
  const r = asBlock(raw);
  if (!r) return undefined;
  return {
    verdict: coerceVerdict(r.verdict, REGIME_VERDICTS) as NiftyRegimeVerdict | null,
    range_pts: nullNum(r.range_pts ?? r.rangePts),
    range_baseline_pts: nullNum(r.range_baseline_pts ?? r.rangeBaselinePts),
    range_pct: nullNum(r.range_pct ?? r.rangePct),
    rv: nullNum(r.rv),
    iv: nullNum(r.iv),
    straddle_open: nullNum(r.straddle_open ?? r.straddleOpen),
    straddle_now: nullNum(r.straddle_now ?? r.straddleNow),
    straddle_pct: nullNum(r.straddle_pct ?? r.straddlePct),
    bars: nullNum(r.bars),
    warmup: typeof r.warmup === "boolean" ? r.warmup : null,
  };
}

/** `vix` block — absent/empty → undefined, partial → null fields. */
function normalizeVix(raw: unknown): NiftyVixBlock | undefined {
  const v = asBlock(raw);
  if (!v) return undefined;
  return {
    ltp: nullNum(v.ltp),
    prev_close: nullNum(v.prev_close ?? v.prevClose),
    change_pct: nullNum(v.change_pct ?? v.changePct),
    day_high: nullNum(v.day_high ?? v.dayHigh),
    day_low: nullNum(v.day_low ?? v.dayLow),
  };
}

/** `strength` block — absent/empty → undefined, partial → null fields. */
function normalizeStrength(raw: unknown): NiftyStrengthBlock | undefined {
  const s = asBlock(raw);
  if (!s) return undefined;
  return {
    verdict: coerceVerdict(s.verdict, STRENGTH_VERDICTS) as NiftyStrengthVerdict | null,
    score: nullNum(s.score),
    ema9: nullNum(s.ema9),
    ema20: nullNum(s.ema20),
    ema50: nullNum(s.ema50),
    rsi: nullNum(s.rsi),
    pos_in_range: nullNum(s.pos_in_range ?? s.posInRange),
  };
}

/** `market` block — absent/empty → undefined (unknown → keep polling). */
function normalizeMarket(raw: unknown): NiftyMarketBlock | undefined {
  const m = asBlock(raw);
  if (!m) return undefined;
  const sessionDate = m.session_date ?? m.sessionDate;
  const asOf = m.as_of ?? m.asOf;
  return {
    is_open: typeof m.is_open === "boolean" ? m.is_open : null,
    session_date: typeof sessionDate === "string" ? sessionDate : null,
    as_of: typeof asOf === "string" ? asOf : null,
  };
}

/** `reference` block — absent/empty → null, partial → null fields. */
function normalizeReference(raw: unknown): NiftyReference | null {
  const r = asBlock(raw);
  if (!r) return null;
  return {
    strike: nullNum(r.strike),
    ce_open: nullNum(r.ce_open ?? r.ceOpen),
    pe_open: nullNum(r.pe_open ?? r.peOpen),
    ce_ltp: nullNum(r.ce_ltp ?? r.ceLtp),
    pe_ltp: nullNum(r.pe_ltp ?? r.peLtp),
    ce_change: nullNum(r.ce_change ?? r.ceChange),
    pe_change: nullNum(r.pe_change ?? r.peChange),
    since: typeof r.since === "string" ? r.since : null,
  };
}

const POSITIONING_VERDICTS = [
  "bullish",
  "bearish",
  "balanced",
] as const satisfies readonly NiftyPositioningVerdict[];

/** One leg of a positioning row — `class`/`doi`/`initiated`, snake_case-tolerant. */
function normalizePositioningLeg(raw: unknown): NiftyPositioningLeg {
  const l = (raw ?? {}) as Record<string, unknown>;
  return {
    class: String(l.class ?? l.sentiment ?? "Neutral"),
    doi: safeNum(l.doi ?? l.oi_change ?? l.oiChange),
    initiated: safeNum(l.initiated),
  };
}

/** `positioning` block — absent/empty → undefined, partial → null fields. */
function normalizePositioning(raw: unknown): NiftyPositioningBlock | undefined {
  const p = asBlock(raw);
  if (!p) return undefined;
  const rows = Array.isArray(p.strikes) ? p.strikes : [];
  return {
    verdict: coerceVerdict(
      p.verdict,
      POSITIONING_VERDICTS,
    ) as NiftyPositioningVerdict | null,
    state: nullNum(p.state),
    flow: nullNum(p.flow),
    initiated: nullNum(p.initiated),
    bullCr: nullNum(p.bull_cr ?? p.bullCr),
    bearCr: nullNum(p.bear_cr ?? p.bearCr),
    splitPct: nullNum(p.split_pct ?? p.splitPct),
    ceDoi: nullNum(p.ce_doi ?? p.ceDoi),
    peDoi: nullNum(p.pe_doi ?? p.peDoi),
    lotSize: nullNum(p.lot_size ?? p.lotSize),
    deltaFlip: nullNum(p.delta_flip ?? p.deltaFlip),
    strikes: rows.map((r): NiftyPositioningStrike => {
      const row = (r ?? {}) as Record<string, unknown>;
      return {
        strike: safeNum(row.strike),
        ce: normalizePositioningLeg(row.ce),
        pe: normalizePositioningLeg(row.pe),
        netInitiated: safeNum(row.net_initiated ?? row.netInitiated),
        netState: nullNum(row.net_state ?? row.netState),
      };
    }),
  };
}

/**
 * One structural shift. `kind`/`severity` are kept as raw strings so a newer
 * detector value still surfaces; the UI maps unknown values gracefully.
 * Non-finite numbers become `null`, and an unknown `side` is dropped.
 */
function normalizeStructureShift(raw: unknown): NiftyStructureShift {
  const s = (raw ?? {}) as Record<string, unknown>;
  const sideRaw = String(s.side ?? "").toLowerCase();
  const levelRaw = s.level;
  return {
    t: String(s.t ?? s.time ?? ""),
    kind: String(s.kind ?? ""),
    detail: String(s.detail ?? ""),
    severity: String(s.severity ?? ""),
    magnitude: nullNum(s.magnitude ?? s.mag),
    ...(sideRaw === "call" || sideRaw === "put"
      ? { side: sideRaw as "call" | "put" }
      : {}),
    ...(levelRaw === undefined || levelRaw === null
      ? {}
      : { level: nullNum(levelRaw) }),
  };
}

/**
 * `structure` block — absent/null/non-array → `undefined` (the UI renders
 * nothing), while an explicit empty array stays `[]` so the UI can show its
 * empty state. Newest is last in the payload; the UI reverses for display.
 */
function normalizeStructure(raw: unknown): NiftyStructureShift[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map(normalizeStructureShift);
}

const FUTURES_REGIMES = [
  "long_buildup",
  "short_buildup",
  "long_unwinding",
  "short_covering",
  "neutral",
] as const satisfies readonly NiftyFuturesRegime[];

function normalizeFuturesPoint(raw: unknown): NiftyFuturesPoint {
  const row = (raw ?? {}) as Record<string, unknown>;
  return {
    t: String(row.t ?? row.time ?? ""),
    close: safeNum(row.close),
    oi: safeNum(row.oi),
    volume: safeNum(row.volume),
  };
}

/**
 * `futures` block — a present block stays present even when its series is
 * still empty, so the desk can tell "feed connected, no bars yet" from
 * "this deployment has no futures feed" (absent → null → panel hidden).
 */
export function normalizeFutures(raw: unknown): NiftyFutures | null {
  const f = asBlock(raw);
  if (!f) return null;
  const regime = coerceVerdict(f.regime, FUTURES_REGIMES) as NiftyFuturesRegime | null;
  const asOf = f.as_of ?? f.asOf;
  return {
    symbol: String(f.symbol ?? ""),
    instrument_key: String(f.instrument_key ?? f.instrumentKey ?? ""),
    expiry: String(f.expiry ?? ""),
    series: (Array.isArray(f.series) ? f.series : []).map(normalizeFuturesPoint),
    change_pts: nullNum(f.change_pts ?? f.changePts),
    oi_change: nullNum(f.oi_change ?? f.oiChange),
    regime: regime ?? "neutral",
    as_of: typeof asOf === "string" && asOf ? asOf : null,
  };
}

/** Share is derived when the backend omits it: never print a blank ratio. */
function normalizeItmPePoint(raw: unknown): NiftyItmPeFlowPoint {
  const row = (raw ?? {}) as Record<string, unknown>;
  const itm = safeNum(row.itm_pe_vol ?? row.itmPeVol);
  const total = safeNum(row.total_pe_vol ?? row.totalPeVol);
  const share = nullNum(row.share_pct ?? row.sharePct);
  return {
    t: String(row.t ?? row.time ?? ""),
    itm_pe_vol: itm,
    total_pe_vol: total,
    share_pct: share ?? (total > 0 ? (itm / total) * 100 : 0),
    spot: safeNum(row.spot),
  };
}

/** `itm_pe_flow` block — absent → null (panel hidden), present → empty state. */
export function normalizeItmPeFlow(raw: unknown): NiftyItmPeFlow | null {
  const block = asBlock(raw);
  if (!block) return null;
  const asOf = block.as_of ?? block.asOf;
  return {
    series: (Array.isArray(block.series) ? block.series : []).map(normalizeItmPePoint),
    top: (Array.isArray(block.top) ? block.top : []).map((entry): NiftyItmPeStrike => {
      const row = (entry ?? {}) as Record<string, unknown>;
      return {
        strike: safeNum(row.strike),
        volume: safeNum(row.volume),
        oi: safeNum(row.oi),
      };
    }),
    as_of: typeof asOf === "string" && asOf ? asOf : null,
  };
}

/** 1-minute intraday candles — absent/non-array → undefined. */
export function normalizeIntraday(raw: unknown): NiftyIntradayCandle[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((c) => {
    const row = (c ?? {}) as Record<string, unknown>;
    return {
      time: String(row.time ?? ""),
      open: safeNum(row.open),
      high: safeNum(row.high),
      low: safeNum(row.low),
      close: safeNum(row.close),
    };
  });
}

/** Non-finite EMA point → null so gaps render instead of breaking the line. */
function nullEmaPoint(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "string" ? Number(value) : (value as number);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** EMA series — absent/non-array → undefined, snake_case-tolerant. */
export function normalizeEmas(raw: unknown): NiftyEmaSeries[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((e) => {
    const row = (e ?? {}) as Record<string, unknown>;
    const dataRaw = Array.isArray(row.data) ? row.data : [];
    return {
      period: safeNum(row.period),
      data: dataRaw.map(nullEmaPoint),
    };
  });
}

/**
 * `pivots` block — classic pivots from the previous session's H/L/C.
 * Null-safe: absent → `null`, non-finite levels → `null`, a partial payload
 * keeps the levels it actually carries. Kept as `null` (not undefined) so a
 * backend that explicitly answers `pivots: null` stays `null` — the chart
 * treats both as "nothing to draw".
 */
export function normalizePivots(raw: unknown): NiftyPivots | null {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const prevRaw = p.prev;
  const prev: NiftyPivotPrev | null =
    prevRaw !== null && prevRaw !== undefined && typeof prevRaw === "object"
      ? (() => {
          const r = prevRaw as Record<string, unknown>;
          return {
            date: typeof r.date === "string" ? r.date : null,
            high: nullNum(r.high),
            low: nullNum(r.low),
            close: nullNum(r.close),
          };
        })()
      : null;
  return {
    type: typeof p.type === "string" ? p.type : "classic",
    pp: nullNum(p.pp),
    r1: nullNum(p.r1),
    r2: nullNum(p.r2),
    r3: nullNum(p.r3),
    s1: nullNum(p.s1),
    s2: nullNum(p.s2),
    s3: nullNum(p.s3),
    prev,
  };
}

/** Trimmed non-empty string or null — an empty/whitespace label is no label. */
function nullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

/**
 * `premium_edge` — Black-76 fair premium at HV30. A present block always
 * carries its three sections (all-null fields when a section is missing), so
 * consumers can read `edge.atm.straddle_fair` without optional chaining after
 * the presence check. Missing/malformed blocks return null and render nothing.
 */
export function normalizePremiumEdge(raw: unknown): NiftyPremiumEdge | null {
  if (Array.isArray(raw)) return null;
  const edge = asBlock(raw);
  if (!edge) return null;
  const forward = asBlock(edge.forward);
  const vol = asBlock(edge.vol);
  const atm = asBlock(edge.atm);
  const source = nullableString(vol?.source);
  const warnings = Array.isArray(edge.warnings)
    ? edge.warnings
        .map(nullableString)
        .filter((w): w is string => w !== null)
    : [];
  return {
    as_of: nullableString(edge.as_of ?? edge.asOf),
    expiry: nullableString(edge.expiry),
    dte: nullNum(edge.dte),
    forward: {
      value: nullNum(forward?.value),
      basis_pts: nullNum(forward?.basis_pts ?? forward?.basisPts),
      basis_pct: nullNum(forward?.basis_pct ?? forward?.basisPct),
      strikes_used: safeNum(forward?.strikes_used ?? forward?.strikesUsed),
    },
    vol: {
      atm_iv: nullNum(vol?.atm_iv ?? vol?.atmIv),
      hv30: nullNum(vol?.hv30),
      iv_hv: nullNum(vol?.iv_hv ?? vol?.ivHv),
      expected_move_pts: nullNum(vol?.expected_move_pts ?? vol?.expectedMovePts),
      expected_move_pct: nullNum(vol?.expected_move_pct ?? vol?.expectedMovePct),
      source: source === "rv_cone_30" ? source : null,
      degraded: vol?.degraded === true,
    },
    atm: {
      strike: nullNum(atm?.strike),
      ce_ltp: nullNum(atm?.ce_ltp ?? atm?.ceLtp),
      pe_ltp: nullNum(atm?.pe_ltp ?? atm?.peLtp),
      ce_fair: nullNum(atm?.ce_fair ?? atm?.ceFair),
      pe_fair: nullNum(atm?.pe_fair ?? atm?.peFair),
      ce_rich_pct: nullNum(atm?.ce_rich_pct ?? atm?.ceRichPct),
      pe_rich_pct: nullNum(atm?.pe_rich_pct ?? atm?.peRichPct),
      straddle_mkt: nullNum(atm?.straddle_mkt ?? atm?.straddleMkt),
      straddle_fair: nullNum(atm?.straddle_fair ?? atm?.straddleFair),
      straddle_rich_pct: nullNum(atm?.straddle_rich_pct ?? atm?.straddleRichPct),
    },
    warnings,
    spot: nullNum(edge.spot),
    stale: edge.stale === true,
    as_of_mode: nullableString(edge.as_of_mode ?? edge.asOfMode),
    trend_conflict: edge.trend_conflict === true || edge.trendConflict === true,
    conflict: nullableString(edge.conflict),
  };
}

/** Backend speaks snake_case; the panel speaks camelCase. Normalize once here. */
export function normalizeReport(raw: Record<string, unknown>): NiftyReport {
  const walls = (raw.walls ?? {}) as Record<string, { strike: number; oi: number }[]>;
  const wallsNear = (raw.walls_near ?? raw.wallsNear ?? {}) as Record<
    string,
    { strike: number; oi: number }[]
  >;
  const ohlc = (raw.ohlc ?? {}) as Record<string, unknown>;
  return {
    mode: raw.mode === "eod" ? "eod" : "live",
    date: String(raw.date ?? ""),
    expiry: String(raw.expiry ?? ""),
    spot: safeNum(raw.spot),
    ohlc: {
      open: safeNum(ohlc.open),
      high: safeNum(ohlc.high),
      low: safeNum(ohlc.low),
      close: safeNum(ohlc.close),
    },
    pcrOi: safeNum(raw.pcrOi ?? raw.pcr_oi),
    pcrVol: safeNum(raw.pcrVol ?? raw.pcr_vol),
    maxPain: safeNum(raw.maxPain ?? raw.max_pain),
    walls: { calls: walls.calls ?? [], puts: walls.puts ?? [] },
    wallsNear: {
      calls: wallsNear.calls ?? walls.calls ?? [],
      puts: wallsNear.puts ?? walls.puts ?? [],
    },
    strikes: (Array.isArray(raw.strikes) ? raw.strikes : []).map(
      (s): NiftyStrike => {
        const row = s as Record<string, Record<string, unknown>>;
        return {
          strike: safeNum((s as Record<string, unknown>).strike),
          ce: normalizeSide(row.ce),
          pe: normalizeSide(row.pe),
        };
      },
    ),
    timeline: normalizeTimeline(raw.timeline),
    candles: Array.isArray(raw.candles)
      ? (raw.candles as NiftyReport["candles"])
      : undefined,
    intraday: normalizeIntraday(raw.intraday),
    emas: normalizeEmas(raw.emas),
    // Backend `?tf=` grid echo — carried through when present (absent on
    // the 1m default).
    ...((typeof raw.timeframe === "string" && raw.timeframe)
      ? { timeframe: raw.timeframe }
      : {}),
    pivots: normalizePivots(raw.pivots),
    fetchedAt: (raw.fetchedAt ?? raw.fetched_at) as string | undefined,
    snapshotAt: (raw.snapshotAt ?? raw.snapshot_at) as string | undefined,
    gex: normalizeGex(raw.gex),
    control: normalizeControl(raw.control),
    flow_window: normalizeFlowWindow(raw.flow_window ?? raw.flowWindow),
    regime: normalizeRegime(raw.regime),
    vix: normalizeVix(raw.vix),
    strength: normalizeStrength(raw.strength),
    market: normalizeMarket(raw.market),
    reference: normalizeReference(raw.reference),
    positioning: normalizePositioning(raw.positioning),
    structure: normalizeStructure(raw.structure),
    iv_surface: normalizeIvSurface(raw.iv_surface ?? raw.ivSurface),
    futures: normalizeFutures(raw.futures),
    itm_pe_flow: normalizeItmPeFlow(raw.itm_pe_flow ?? raw.itmPeFlow),
    premium_edge: normalizePremiumEdge(raw.premium_edge ?? raw.premiumEdge),
  };
}

export function normalizeSensex(raw: Record<string, unknown>): NiftySensex {
  const walls = (raw.walls ?? {}) as Record<string, { strike: number; oi: number }[]>;
  const wallsNear = (raw.walls_near ?? raw.wallsNear ?? {}) as Record<
    string,
    { strike: number; oi: number }[]
  >;
  const ohlc = (raw.ohlc ?? {}) as Record<string, unknown>;
  return {
    symbol: "SENSEX",
    spot: safeNum(raw.spot),
    expiry: String(raw.expiry ?? ""),
    pcrOi: safeNum(raw.pcrOi ?? raw.pcr_oi),
    pcrVol: safeNum(raw.pcrVol ?? raw.pcr_vol),
    maxPain: safeNum(raw.maxPain ?? raw.max_pain),
    walls: { calls: walls.calls ?? [], puts: walls.puts ?? [] },
    wallsNear: {
      calls: wallsNear.calls ?? walls.calls ?? [],
      puts: wallsNear.puts ?? walls.puts ?? [],
    },
    ohlc: {
      open: safeNum(ohlc.open),
      high: safeNum(ohlc.high),
      low: safeNum(ohlc.low),
      close: safeNum(ohlc.close),
    },
    fetchedAt: (raw.fetchedAt ?? raw.fetched_at) as string | undefined,
    market: normalizeMarket(raw.market),
  };
}

/** FastAPI `detail` can be a string, a validation array, or a structured
 *  object (the Nifty 404 sends `{is_trading_day, date, message}`). Passing an
 *  object to `new Error()` leaked "[object Object]" into the report banner. */
function detailMessage(payload: unknown, fallback: string): string {
  const detail = (payload as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const parts = detail
      .map((d) => (typeof d === "string" ? d : (d as { msg?: unknown } | null)?.msg))
      .filter((d): d is string => typeof d === "string" && d.trim() !== "");
    if (parts.length > 0) return parts.join("; ");
  }
  if (detail && typeof detail === "object") {
    const d = detail as {
      is_trading_day?: boolean;
      date?: string;
      message?: unknown;
      msg?: unknown;
    };
    if (d.is_trading_day === false && d.date) {
      return `${d.date} was not a trading day — no snapshot recorded.`;
    }
    const msg = d.message ?? d.msg;
    if (typeof msg === "string" && msg.trim()) return msg;
  }
  return fallback;
}

async function parseNiftyResponse(response: Response): Promise<NiftyReport> {
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    const noSnapshot = noSnapshotError(error, response.status, "Failed to fetch Nifty report");
    if (noSnapshot) throw noSnapshot;
    throw new Error(detailMessage(error, "Failed to fetch Nifty report"));
  }
  return normalizeReport((await response.json()) as Record<string, unknown>);
}

export interface NiftyExpiry {
  date: string;
  weekly?: boolean;
  days_to_expiry?: number;
}

export async function fetchNiftyExpiries(
  signal?: AbortSignal,
): Promise<NiftyExpiry[]> {
  const response = await fetchWithAuth(`${NIFTY_API_BASE}/expiries`, {
    signal,
  });
  /*
   * A failure is not an empty listing. Returning `[]` here made a 500 or an
   * expired token render as "No expiries listed" — the panel then tells the
   * user a truthful-looking lie about the exchange instead of surfacing the
   * fault. Throw so the caller can show an error with Retry.
   */
  if (!response.ok) throw await apiErrorFromResponse(response, "Failed to load expiries");
  const data = await response.json().catch(() => ({}));
  return (data as { expiries?: NiftyExpiry[] }).expiries ?? [];
}

export async function fetchLiveNifty(
  expiry?: string,
  signal?: AbortSignal,
  tf?: string,
): Promise<NiftyReport> {
  const params = new URLSearchParams();
  if (expiry) params.set("expiry", expiry);
  // `tf` picks the backend-served chart grid; 1m/absent stays byte-identical.
  if (tf && tf !== "1m") params.set("tf", tf);
  const qs = params.toString();
  const url = qs ? `${NIFTY_API_BASE}/live?${qs}` : `${NIFTY_API_BASE}/live`;
  const response = await fetchWithAuth(url, { signal });
  return parseNiftyResponse(response);
}

export interface BreadthRow {
  label: string;
  last: number | null;
  close: number | null;
  change_pct: number | null;
}

export interface BreadthPayload {
  available: boolean;
  rows: BreadthRow[];
  up: number;
  count: number;
}

/**
 * Five-index breadth for the desk strip. Cheap on the server (60s cache) and
 * never fatal: the strip simply does not render when the quote path is down.
 */
export async function fetchBreadth(signal?: AbortSignal): Promise<BreadthPayload> {
  const response = await fetchWithAuth(`${API_BASE}/api/reports/breadth`, { signal });
  if (!response.ok) throw new Error("Failed to fetch breadth");
  return (await response.json()) as BreadthPayload;
}

/** Build the options-live URL. `candles` is the opt-in slow path. */
function optionsLiveUrl(
  underlying: string,
  expiry: string | undefined,
  candles: boolean,
  tf?: string,
): string {
  const params = new URLSearchParams();
  if (expiry) params.set("expiry", expiry);
  if (candles) params.set("candles", "1");
  if (tf && tf !== "1m") params.set("tf", tf);
  const qs = params.toString();
  return `${API_BASE}/api/reports/options/${encodeURIComponent(underlying)}/live${qs ? `?${qs}` : ""}`;
}

async function parseOptionsLiveResponse(
  response: Response,
  underlying: string,
): Promise<NiftyReport> {
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(
      detailMessage(error, `Failed to fetch ${underlying} option-chain report`),
    );
  }
  return normalizeReport((await response.json()) as Record<string, unknown>);
}

/**
 * `GET /api/reports/options/{underlying}/live` — the same normalized report
 * shape as the Nifty live endpoint, for any option-chain underlying the
 * backend serves (SENSEX, RELIANCE, …). `underlying` is the symbol as the
 * backend knows it (e.g. `NIFTY`, `SENSEX`, `RELIANCE`).
 *
 * This is the FAST path (`candles=false`): the chain renders immediately and
 * `intraday` is empty. Use it for the recurring report poll.
 */
export async function fetchOptionsLive(
  underlying: string,
  expiry?: string,
  signal?: AbortSignal,
  tf?: string,
): Promise<NiftyReport> {
  const url = optionsLiveUrl(underlying, expiry, false, tf);
  // Keep the no-signal call shape identical to before (existing callers and
  // tests assert a single argument).
  const response = signal
    ? await fetchWithAuth(url, { signal })
    : await fetchWithAuth(url);
  return parseOptionsLiveResponse(response, underlying);
}

/**
 * Same report with the 1-minute candles (`?candles=1`).
 *
 * This is the SLOW optional path (first call ~20 s, then cached ~120 s), so it
 * must never gate the first render and must never run in a poll loop. Call it
 * once in the background after `fetchOptionsLive` has painted the chain, then
 * merge `intraday` into the report.
 */
export async function fetchOptionsLiveCandles(
  underlying: string,
  expiry?: string,
  signal?: AbortSignal,
  tf?: string,
): Promise<NiftyReport> {
  const url = optionsLiveUrl(underlying, expiry, true, tf);
  const response = signal
    ? await fetchWithAuth(url, { signal })
    : await fetchWithAuth(url);
  return parseOptionsLiveResponse(response, underlying);
}

export async function fetchLiveSensex(signal?: AbortSignal): Promise<NiftySensex> {
  const response = await fetchWithAuth(`${NIFTY_API_BASE}/sensex`, { signal });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(detailMessage(error, "Failed to fetch Sensex report"));
  }
  return normalizeSensex((await response.json()) as Record<string, unknown>);
}

export async function fetchNiftyByDate(
  date: string,
  signal?: AbortSignal,
  tf?: string,
): Promise<NiftyReport | null> {
  const params = new URLSearchParams({ date });
  if (tf && tf !== "1m") params.set("tf", tf);
  const response = await fetchWithAuth(
    `${NIFTY_API_BASE}?${params.toString()}`,
    { signal },
  );
  if (!response.ok) return parseNiftyResponse(response);
  const raw = (await response.json()) as Record<string, unknown>;
  // 200-empty absence envelope (`available: false` — no snapshot recorded
  // for the date): resolve null exactly like the tape/walls mapping, so
  // Report EOD settles quiet with no HTTP error logged. The legacy 404
  // envelope keeps throwing ReportNoSnapshotError via parseNiftyResponse.
  if (raw && typeof raw === "object" && !Array.isArray(raw) && raw.available === false) {
    return null;
  }
  return normalizeReport(raw);
}

export async function snapshotNifty(
  date?: string,
  expiry?: string,
  tf?: string,
): Promise<NiftyReport> {
  const params = new URLSearchParams();
  if (date) params.set("date", date);
  if (expiry) params.set("expiry", expiry);
  const query = params.toString();
  const url = query ? `${NIFTY_API_BASE}/snapshot?${query}` : `${NIFTY_API_BASE}/snapshot`;
  // The endpoint binds a single `NiftySnapshotRequest` body param and never
  // reads query date/expiry, so any of date/expiry/wide-tf must ride in the
  // JSON body; the persisted snapshot stays canonical 1m and only the
  // response is projected onto the requested grid.
  const wideTf = tf && tf !== "1m" ? tf : undefined;
  const hasBody = Boolean(date || expiry || wideTf);
  const response = await fetchWithAuth(
    url,
    hasBody
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(date ? { date } : {}),
            ...(expiry ? { expiry } : {}),
            ...(wideTf ? { tf: wideTf } : {}),
          }),
        }
      : { method: "POST" },
  );
  return parseNiftyResponse(response);
}

/**
 * `GET /api/reports/nifty/replay?date=…` — the day's recorded minute frames.
 * Each frame's `report` runs through `normalizeReport` and its `sensex` through
 * `normalizeSensex` (null-safe), so a frame is drop-in interchangeable with the
 * single EOD report. Never throws: a missing day (404 / `is_trading_day:false`),
 * a bad payload, or a network failure resolves `null` (or empty `snapshots`)
 * and the caller keeps the plain EOD snapshot.
 */
/** `{reason: count}` with non-finite/negative counts dropped. */
function normalizeReasonCounts(raw: unknown): Record<string, number> | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(value);
    if (key && Number.isFinite(n) && n > 0) out[key] = n;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Normalize one raw replay frame; null when it cannot paint the screen. */
function normalizeReplayFrame(frame: unknown): NiftyReplayFrame | null {
  const f = (frame ?? {}) as Record<string, unknown>;
  const reportRaw = f.report;
  if (reportRaw === null || typeof reportRaw !== "object") return null;
  const sensexRaw = f.sensex;
  return {
    t: typeof f.t === "string" ? f.t : "",
    fetched_at: typeof f.fetched_at === "string" ? f.fetched_at : "",
    report: normalizeReport(reportRaw as Record<string, unknown>),
    sensex:
      sensexRaw !== null && sensexRaw !== undefined && typeof sensexRaw === "object"
        ? normalizeSensex(sensexRaw as Record<string, unknown>)
        : null,
  };
}

export async function fetchNiftyReplay(
  date: string,
  signal?: AbortSignal,
): Promise<NiftyReplay | null> {
  try {
    const response = await fetchWithAuth(
      `${NIFTY_API_BASE}/replay?date=${encodeURIComponent(date)}`,
      { signal },
    );
    if (!response.ok) {
      // A day with no recording is a legitimate 404 — not a broken feed.
      if (!isMissingResource(response.status)) {
        reportFetchFailure("nifty replay", null, response.status);
      }
      return null;
    }
    const data = (await response.json().catch(() => null)) as
      | (Record<string, unknown> & { snapshots?: unknown })
      | null;
    if (!data) {
      reportFetchFailure("nifty replay", "malformed payload");
      return null;
    }
    const raw = Array.isArray(data.snapshots) ? data.snapshots : [];
    const snapshots = raw
      .map(normalizeReplayFrame)
      .filter((x): x is NiftyReplayFrame => x !== null);
    return {
      date: typeof data.date === "string" && data.date ? data.date : date,
      count:
        typeof data.count === "number" && Number.isFinite(data.count)
          ? data.count
          : snapshots.length,
      interval_sec: safeNum(data.interval_sec ?? data.intervalSec, 60),
      snapshots,
      gap_reasons: normalizeReasonCounts(data.gap_reasons),
    };
  } catch (error) {
    // Abort is a silent no-op; anything else is a failed feed, not "no replay".
    if (!isAbortError(error)) reportFetchFailure("nifty replay", error);
    return null;
  }
}

/** Playhead list only (t + spot) — a few KB instead of the whole day. */
export interface NiftyReplayMetaFrame {
  t: string;
  spot?: number;
}

export interface NiftyReplayMeta {
  date: string;
  count: number;
  interval_sec: number;
  frames: NiftyReplayMetaFrame[];
  gap_reasons?: Record<string, number>;
}

export async function fetchNiftyReplayMeta(
  date: string,
  signal?: AbortSignal,
): Promise<NiftyReplayMeta | null> {
  try {
    const response = await fetchWithAuth(
      `${NIFTY_API_BASE}/replay?date=${encodeURIComponent(date)}&meta=1`,
      { signal },
    );
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure("nifty replay meta", null, response.status);
      }
      return null;
    }
    const data = (await response.json().catch(() => null)) as
      | (Record<string, unknown> & { frames?: unknown })
      | null;
    if (!data) {
      reportFetchFailure("nifty replay meta", "malformed payload");
      return null;
    }
    const frames = (Array.isArray(data.frames) ? data.frames : [])
      .map((f): NiftyReplayMetaFrame | null => {
        const row = (f ?? {}) as Record<string, unknown>;
        if (typeof row.t !== "string" || !row.t) return null;
        return { t: row.t, spot: safeNum(row.spot, NaN) };
      })
      .filter((x): x is NiftyReplayMetaFrame => x !== null);
    return {
      date: typeof data.date === "string" && data.date ? data.date : date,
      count: typeof data.count === "number" && Number.isFinite(data.count) ? data.count : frames.length,
      interval_sec: safeNum(data.interval_sec ?? data.intervalSec, 60),
      frames,
      gap_reasons: normalizeReasonCounts(data.gap_reasons),
    };
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure("nifty replay meta", error);
    return null;
  }
}

/** One full frame (the server returns the snapshot at/just before `t`). */
export async function fetchNiftyReplayFrame(
  date: string,
  t: string,
  signal?: AbortSignal,
): Promise<NiftyReplayFrame | null> {
  try {
    const response = await fetchWithAuth(
      `${NIFTY_API_BASE}/replay?date=${encodeURIComponent(date)}&t=${encodeURIComponent(t)}`,
      { signal },
    );
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure("nifty replay frame", null, response.status);
      }
      return null;
    }
    const data = (await response.json().catch(() => null)) as
      | { snapshot?: unknown }
      | null;
    if (!data) return null;
    return normalizeReplayFrame(data.snapshot);
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure("nifty replay frame", error);
    return null;
  }
}

/** One 10-second slim chain snapshot: `rows = [strike, ceLtp, ceOi, ceVol, peLtp, peOi, peVol]`. */
export interface Chain10sSnapshot {
  t: string;
  spot: number;
  expiry?: string;
  rows: number[][];
}

export interface Chain10sPayload {
  date: string;
  count: number;
  rows: Chain10sSnapshot[];
}

/** Slim 10-second chain snapshots (the fast OI/volume feed). */
export async function fetchChain10s(
  date?: string,
  limit = 90,
  signal?: AbortSignal,
): Promise<Chain10sPayload | null> {
  try {
    const qs = new URLSearchParams();
    if (date) qs.set("date", date);
    qs.set("limit", String(limit));
    const response = await fetchWithAuth(`${API_BASE}/api/reports/nifty/chain10s?${qs}`, { signal });
    if (!response.ok) {
      reportFetchFailure("nifty chain10s", null, response.status);
      return null;
    }
    const data = (await response.json().catch(() => null)) as Chain10sPayload | null;
    if (!data || !Array.isArray(data.rows)) return null;
    return data;
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure("nifty chain10s", error);
    return null;
  }
}

/** Server-aggregated 10 s snapshot: totals per side, no strike payload. */
export interface Chain10sSummaryPoint {
  t: string;
  spot: number | null;
  ce_oi: number;
  pe_oi: number;
  ce_vol: number;
  pe_vol: number;
  /** ATM (fixed reference strike) premium — the buy/sell tiebreaker. */
  atm_strike?: number | null;
  ce_prem?: number | null;
  pe_prem?: number | null;
}

export interface Chain10sSummaryPayload {
  date: string;
  count: number;
  summary: Chain10sSummaryPoint[];
}

/**
 * Per-snapshot OI/volume totals from the 10-second chain.
 *
 * `summary=1` keeps the strip cheap: full snapshots are ~177 KB per poll,
 * the totals are ~5 KB.
 */
export async function fetchChain10sSummary(
  date?: string,
  limit = 90,
  signal?: AbortSignal,
): Promise<Chain10sSummaryPoint[]> {
  try {
    const qs = new URLSearchParams({ summary: "1", limit: String(limit) });
    if (date) qs.set("date", date);
    const response = await fetchWithAuth(`${API_BASE}/api/reports/nifty/chain10s?${qs}`, { signal });
    if (!response.ok) {
      // The 10 s chain is the OI strip's only source: a 500 here used to look
      // exactly like a quiet session with no snapshots yet.
      reportFetchFailure("nifty chain10s summary", null, response.status);
      return [];
    }
    const data = (await response.json().catch(() => null)) as Chain10sSummaryPayload | null;
    return Array.isArray(data?.summary) ? data.summary : [];
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure("nifty chain10s summary", error);
    return [];
  }
}

/** One recorded setup-arming event re-derived after a session ends. */
export interface NiftyArmingEvent {
  id: string;
  date: string;
  /** ISO timestamp in IST. */
  t: string;
  score: number;
  max: number;
  reasons: string[];
  spot: number | null;
  phase: string;
  /** Absent on legacy files predating the field; reads as upside. */
  side?: "up" | "down";
  /** Absent on legacy files predating the field; reads as not ignited. */
  ignition?: boolean;
}

export interface NiftyArmingHistory {
  date: string;
  count: number;
  /** Chronological (oldest first); the panel reverses for display. */
  events: NiftyArmingEvent[];
}

/**
 * `GET /api/reports/nifty/arming?date=&limit=` — the recorded arming log.
 *
 * Live arming stays a browser-side computation; only EOD/history reads the
 * backend. Missing files legitimately answer `count: 0`, so a failure resolves
 * an empty history (never throws) while still reporting the broken feed.
 */
export async function fetchNiftyArmingHistory(
  date: string,
  limit = 200,
  signal?: AbortSignal,
): Promise<NiftyArmingHistory> {
  const empty: NiftyArmingHistory = { date, count: 0, events: [] };
  try {
    const qs = new URLSearchParams({ date, limit: String(limit) });
    const response = signal
      ? await fetchWithAuth(`${NIFTY_API_BASE}/arming?${qs}`, { signal })
      : await fetchWithAuth(`${NIFTY_API_BASE}/arming?${qs}`);
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure("nifty arming", null, response.status);
      }
      return empty;
    }
    const data = (await response.json().catch(() => null)) as
      | { date?: unknown; count?: unknown; events?: unknown }
      | null;
    if (!data || !Array.isArray(data.events)) {
      if (data) reportFetchFailure("nifty arming", "malformed payload");
      return empty;
    }
    const events = data.events
      .map((raw): NiftyArmingEvent | null => {
        const row = (raw ?? {}) as Record<string, unknown>;
        const t = typeof row.t === "string" ? row.t : "";
        if (!t) return null;
        return {
          id: String(row.id ?? `${date}:${t}`),
          date: String(row.date ?? date),
          t,
          score: safeNum(row.score),
          max: safeNum(row.max, 11),
          reasons: Array.isArray(row.reasons)
            ? row.reasons.filter((r): r is string => typeof r === "string")
            : [],
          spot: nullNum(row.spot),
          phase: String(row.phase ?? ""),
          ...(row.side === "up" || row.side === "down" ? { side: row.side } : {}),
          ...(row.ignition === true || row.ignition === false
            ? { ignition: row.ignition }
            : {}),
        };
      })
      .filter((event): event is NiftyArmingEvent => event !== null);
    return {
      date: typeof data.date === "string" && data.date ? data.date : date,
      count:
        typeof data.count === "number" && Number.isFinite(data.count)
          ? data.count
          : events.length,
      events,
    };
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure("nifty arming", error);
    return empty;
  }
}

/** One fast move: spot velocity, OI blast or volume blast. */
export interface NiftyBlast {
  kind: "spot" | "oi" | "volume";
  t: string;
  side: "CE" | "PE" | null;
  delta: number;
  label: string;
  detail: string;
  severity: "critical" | "alert" | "warning";
  bias: "bull" | "bear" | "neutral";
}

/**
 * Unified blast feed: spot velocity (1 s tape) + OI/volume (10 s chain).
 *
 * Thresholds are adaptive server-side (`max(floor, k × window median)`), so a
 * quiet lunch does not need the morning's absolute gates.
 */
export async function fetchNiftyBlasts(
  lookbackMin = 5,
  limit = 40,
  signal?: AbortSignal,
  date?: string,
): Promise<NiftyBlast[]> {
  try {
    const qs = new URLSearchParams({
      lookback_min: String(lookbackMin),
      limit: String(limit),
    });
    if (date) qs.set("date", date);
    const url = `${API_BASE}/api/reports/nifty/blasts?${qs}`;
    const response = signal
      ? await fetchWithAuth(url, { signal })
      : await fetchWithAuth(url);
    if (!response.ok) {
      // Polled for alerts: a dead feed must not look like a quiet market.
      if (!isMissingResource(response.status)) {
        reportFetchFailure("nifty blasts", null, response.status);
      }
      return [];
    }
    const data = (await response.json().catch(() => null)) as { blasts?: NiftyBlast[] } | null;
    return Array.isArray(data?.blasts) ? data.blasts : [];
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure("nifty blasts", error);
    return [];
  }
}

/** One spot-velocity blast from the 1-second tick tape. */
export interface SpotBlast {
  t: string;
  from_spot: number;
  to_spot: number;
  delta: number;
  direction: "up" | "down";
  window_sec: number;
  rate_pts_per_sec: number;
}

/**
 * Spot moves ≥ `minPts` inside `window` seconds, newest last.
 *
 * The 1-minute OI tape cannot see these (2026-10-26 12:28: +14.5 pts in 10 s
 * while every OI column looked ordinary).
 */
export async function fetchSpotBlasts(
  date?: string,
  window = 10,
  minPts = 8,
  lookbackMin = 4,
): Promise<SpotBlast[]> {
  try {
    const qs = new URLSearchParams({
      window: String(window),
      min_pts: String(minPts),
      lookback_min: String(lookbackMin),
    });
    if (date) qs.set("date", date);
    const response = await fetchWithAuth(`${API_BASE}/api/reports/nifty/spot-blasts?${qs}`);
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure("nifty spot blasts", null, response.status);
      }
      return [];
    }
    const data = (await response.json().catch(() => null)) as { blasts?: SpotBlast[] } | null;
    return Array.isArray(data?.blasts) ? data.blasts : [];
  } catch (error) {
    reportFetchFailure("nifty spot blasts", error);
    return [];
  }
}

/** Dates that have a per-minute replay log, newest first. */
export async function fetchNiftyReplayDates(signal?: AbortSignal): Promise<string[]> {
  try {
    const response = await fetchWithAuth(`${NIFTY_API_BASE}/replay/dates`, { signal });
    if (!response.ok) {
      // A 404 is an older backend without the endpoint; anything else is broken.
      if (!isMissingResource(response.status)) {
        reportFetchFailure("nifty replay dates", null, response.status);
      }
      return [];
    }
    const data = (await response.json().catch(() => null)) as { dates?: unknown } | null;
    if (!data || !Array.isArray(data.dates)) return [];
    return data.dates.filter((d): d is string => typeof d === "string");
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure("nifty replay dates", error);
    return [];
  }
}

/** One tape row, snake_case-tolerant; numbers default 0, spot_flip stays null-safe. */
/** Row walls arrive as `{calls:[{strike,oi}], puts:[...]}` — reduce to top-OI strikes. */
function topStrike(list: unknown): number {
  if (!Array.isArray(list) || list.length === 0) return 0;
  let best = 0;
  let bestOi = -Infinity;
  for (const e of list) {
    const r = e as Record<string, unknown>;
    const oi = typeof r?.oi === "number" ? r.oi : 0;
    const s = typeof r?.strike === "number" ? r.strike : 0;
    if (oi > bestOi) {
      bestOi = oi;
      best = s;
    }
  }
  return best;
}

export function normalizeTapeRow(raw: Record<string, unknown>): NiftyTapeRow {
  const wallsRaw = (raw.walls ?? {}) as Record<string, unknown>;
  const flipRaw = raw.flip;
  const spotFlipRaw = raw.spot_flip ?? raw.spotFlip;
  const ceLtp = raw.atm_ce_ltp ?? raw.atmCeLtp;
  const peLtp = raw.atm_pe_ltp ?? raw.atmPeLtp;
  const chain = normalizeChain(raw.chain ?? raw.chain_snapshot ?? raw.chainSnapshot);
  return {
    t: String(raw.t ?? raw.time ?? ""),
    spot: safeNum(raw.spot),
    ...(raw.ce_oi !== undefined ? { ce_oi: safeNum(raw.ce_oi) } : {}),
    ...(raw.pe_oi !== undefined ? { pe_oi: safeNum(raw.pe_oi) } : {}),
    // ATM leg premiums — absent on tapes recorded before they were added.
    ...(raw.atm_strike !== undefined ? { atm_strike: safeNum(raw.atm_strike) } : {}),
    ...(ceLtp !== undefined && ceLtp !== null ? { atm_ce_ltp: safeNum(ceLtp) } : {}),
    ...(peLtp !== undefined && peLtp !== null ? { atm_pe_ltp: safeNum(peLtp) } : {}),
    // Per-minute GEX + ATM IV — absent on tapes recorded before they were added.
    ...(raw.net_gex !== undefined && raw.net_gex !== null
      ? { net_gex: nullNum(raw.net_gex) }
      : {}),
    ...(raw.gex_degraded === true ? { gex_degraded: true } : {}),
    ...(raw.atm_ce_iv !== undefined && raw.atm_ce_iv !== null
      ? { atm_ce_iv: nullNum(raw.atm_ce_iv) }
      : {}),
    ...(raw.atm_pe_iv !== undefined && raw.atm_pe_iv !== null
      ? { atm_pe_iv: nullNum(raw.atm_pe_iv) }
      : {}),
    call_doi: safeNum(raw.call_doi ?? raw.callDoi),
    put_doi: safeNum(raw.put_doi ?? raw.putDoi),
    net: safeNum(raw.net),
    net_pct: safeNum(raw.net_pct ?? raw.netPct),
    call_tick: safeNum(raw.call_tick ?? raw.callTick ?? raw.ticks),
    put_tick: safeNum(raw.put_tick ?? raw.putTick ?? raw.ticks),
    pcr_vol: safeNum(raw.pcr_vol ?? raw.pcrVol),
    pcr_oi: safeNum(raw.pcr_oi ?? raw.pcrOi),
    pcr_doi: safeNum(raw.pcr_doi ?? raw.pcrDoi),
    spot_flip:
      spotFlipRaw === null || spotFlipRaw === undefined || spotFlipRaw === ""
        ? null
        : (() => {
            const n =
              typeof spotFlipRaw === "string"
                ? Number(spotFlipRaw)
                : (spotFlipRaw as number);
            return typeof n === "number" && Number.isFinite(n) ? n : null;
          })(),
    max_pain: safeNum(raw.max_pain ?? raw.maxPain),
    flip: safeNum(flipRaw),
    walls: {
      call:
        typeof wallsRaw.call === "number"
          ? wallsRaw.call
          : topStrike(wallsRaw.call ?? wallsRaw.calls),
      put:
        typeof wallsRaw.put === "number"
          ? wallsRaw.put
          : topStrike(wallsRaw.put ?? wallsRaw.puts),
    },
    ...(chain ? { chain } : {}),
  };
}

/**
 * Per-strike chain snapshot — `chain[strike] = [ce_ltp, pe_ltp, ce_oi, pe_oi,
 * ce_vol, pe_vol]` with dead legs as `null`. Keeps only entries whose key is
 * a positive finite strike and whose value is an array; each of the first 6
 * slots normalizes to a finite number or `null` (padded to 6). Empty or
 * malformed entries are dropped, and a missing/empty chain stays `undefined`
 * so the visuals keep their "no tape chain" empty state.
 */
export function normalizeChain(
  raw: unknown,
): Record<string, NiftyTapeChainTuple> | undefined {
  if (raw === null || raw === undefined || typeof raw !== "object") return undefined;
  if (Array.isArray(raw)) return undefined;
  const out: Record<string, NiftyTapeChainTuple> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const strike = Number(key);
    if (!Number.isFinite(strike) || strike <= 0) continue;
    if (!Array.isArray(value) || value.length === 0) continue;
    const slots = (value as unknown[]).slice(0, 6).map((slot) => {
      const n = typeof slot === "string" ? Number(slot) : (slot as number);
      return typeof n === "number" && Number.isFinite(n) ? n : null;
    });
    while (slots.length < 6) slots.push(null);
    out[String(strike)] = slots as NiftyTapeChainTuple;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Top-level walls may be `{call, put}` scalars or `{calls, puts}` strike arrays. */
function normalizeTopWalls(raw: unknown): NiftyTape["walls"] {
  if (raw === null || raw === undefined || typeof raw !== "object") return undefined;
  const w = raw as Record<string, unknown>;
  if (Array.isArray(w.calls) || Array.isArray(w.puts)) {
    const top = (list: unknown): number => {
      if (!Array.isArray(list)) return 0;
      let best = 0;
      let bestOi = -1;
      for (const e of list) {
        const row = (e ?? {}) as Record<string, unknown>;
        const oi = safeNum(row.oi);
        if (oi > bestOi) {
          bestOi = oi;
          best = safeNum(row.strike);
        }
      }
      return best;
    };
    return { call: top(w.calls), put: top(w.puts) };
  }
  const call = safeNum(w.call ?? w.calls);
  const put = safeNum(w.put ?? w.puts);
  if (call === 0 && put === 0) return undefined;
  return { call, put };
}

/** Shared tape payload parser (NIFTY recorder + generic per-symbol history). */
function normalizeTapePayload(
  raw: Record<string, unknown>,
  fallbackDate?: string,
): NiftyTape {
  const pcrOi = safeNum(raw.pcr_oi ?? raw.pcrOi);
  const maxPain = safeNum(raw.max_pain ?? raw.maxPain);
  const flip = safeNum(raw.flip);
  const baselineRaw = raw.baseline_t ?? raw.baselineT;
  return {
    date: String(raw.date ?? fallbackDate ?? ""),
    interval_sec: safeNum(raw.interval_sec ?? raw.intervalSec, 60),
    // 200-empty absence envelope: rows [] already reads as the quiet
    // no-tape state downstream; carry the flags so callers can tell an
    // expected absence from a recorded-but-empty payload.
    ...(typeof raw.available === "boolean" ? { available: raw.available } : {}),
    ...(typeof raw.is_trading_day === "boolean"
      ? { is_trading_day: raw.is_trading_day }
      : {}),
    rows: (Array.isArray(raw.rows) ? raw.rows : []).map((r) =>
      normalizeTapeRow((r ?? {}) as Record<string, unknown>),
    ),
    ...(typeof baselineRaw === "string" && baselineRaw
      ? { baseline_t: baselineRaw }
      : {}),
    ...(pcrOi !== 0 ? { pcr_oi: pcrOi } : {}),
    ...(maxPain !== 0 ? { max_pain: maxPain } : {}),
    ...(flip !== 0 ? { flip } : {}),
    walls: normalizeTopWalls(raw.walls),
  };
}

/** `GET /api/reports/nifty/tape` — one row per minute. No tape recorded is a
 *  200-empty payload (`available: false`, `rows: []`), not an error; only
 *  genuine HTTP failures throw. */
export async function fetchNiftyTape(
  date?: string,
  signal?: AbortSignal,
): Promise<NiftyTape> {
  const url = date
    ? `${NIFTY_API_BASE}/tape?date=${encodeURIComponent(date)}`
    : `${NIFTY_API_BASE}/tape`;
  const response = await fetchWithAuth(url, { signal });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(detailMessage(error, "Failed to fetch Nifty tape"));
  }
  return normalizeTapePayload(
    (await response.json()) as Record<string, unknown>,
    date,
  );
}

/**
 * `GET /api/reports/options/{symbol}/tape?date=` — the same per-minute tape
 * shape as the NIFTY recorder, for any underlying with a recorded history.
 *
 * Never throws: a missing day, an unrecorded symbol (404, or the 200-empty
 * `available: false` absence envelope), a malformed payload or a network
 * failure resolves `null` so the caller keeps its last-good tape.
 */
export async function fetchOptionsTape(
  symbol: string,
  date?: string,
  signal?: AbortSignal,
): Promise<NiftyTape | null> {
  try {
    const base = optionsApiBase(symbol);
    const url = date
      ? `${base}/tape?date=${encodeURIComponent(date)}`
      : `${base}/tape`;
    const response = await fetchWithAuth(url, { signal });
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure(`options tape (${symbol})`, null, response.status);
      }
      return null;
    }
    const raw = await response.json().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    // 200-empty absence (available: false) must resolve exactly like the old
    // 404→null quiet path above: callers only replace the tape when non-null,
    // so returning the empty payload would blank the last-good tape.
    if ((raw as Record<string, unknown>).available === false) return null;
    return normalizeTapePayload(raw as Record<string, unknown>, date);
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options tape (${symbol})`, error);
    return null;
  }
}

/**
 * `GET /api/reports/options/{symbol}/chain10s?summary=1` — per-snapshot OI /
 * volume totals from the 10-second chain. Empty on any failure.
 */
export async function fetchOptionsChain10s(
  symbol: string,
  date?: string,
  limit = 90,
  signal?: AbortSignal,
): Promise<Chain10sSummaryPoint[]> {
  try {
    const qs = new URLSearchParams({ summary: "1", limit: String(limit) });
    if (date) qs.set("date", date);
    const response = await fetchWithAuth(
      `${optionsApiBase(symbol)}/chain10s?${qs}`,
      { signal },
    );
    if (!response.ok) {
      reportFetchFailure(`options chain10s (${symbol})`, null, response.status);
      return [];
    }
    const data = (await response.json().catch(() => null)) as
      | Chain10sSummaryPayload
      | null;
    return Array.isArray(data?.summary) ? data.summary : [];
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options chain10s (${symbol})`, error);
    return [];
  }
}

const BURST_SEVERITIES = ["info", "watch", "alert", "critical"] as const;

/** The backend's fuel 2×2 cells (api/reports_api/nifty_fuel.py). */
const BURST_FUEL_STATES = [
  "fresh_buyers",
  "fresh_sellers",
  "writers_covering",
  "longs_liquidating",
] as const;

/** True when a value is actually present (not undefined/null/empty string). */
function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

function asFinite(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : (value as number);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/**
 * Burst signal block — snake_case-tolerant (`signal_leg ?? leg`). Returns `null`
 * unless strike and entry are both present and finite, so a partial block never
 * leaks into the UI as a half-tradeable object.
 */
function normalizeBurstSignal(raw: unknown): NiftyBurstSignal | null {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const strikeRaw = s.signal_strike ?? s.strike;
  const entryRaw = s.signal_entry ?? s.entry;
  const strike = asFinite(strikeRaw);
  const entry = asFinite(entryRaw);
  if (!present(strikeRaw) || !present(entryRaw)) return null;
  if (strike === null || strike <= 0 || entry === null || entry <= 0) return null;
  const legRaw = String(s.signal_leg ?? s.leg ?? "").toUpperCase();
  return {
    leg: legRaw === "PE" ? "PE" : "CE",
    strike,
    entry,
    sl: safeNum(s.signal_sl ?? s.sl),
    target: safeNum(s.signal_target ?? s.target),
    qty: safeNum(s.signal_qty ?? s.qty),
    lots: safeNum(s.signal_lots ?? s.lots),
    basis: String(s.signal_basis ?? s.basis ?? ""),
  };
}

/** One burst alert, snake_case-tolerant; unknown side/severity coerce to safe defaults. */
function normalizeBurstNews(raw: unknown): NiftyBurstNews[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      const r = (entry ?? {}) as Record<string, unknown>;
      const heading = r.heading ?? r.headline;
      if (typeof heading !== "string" || heading.length === 0) return null;
      return {
        heading,
        link: String(r.link ?? r.url ?? r.article_link ?? ""),
        source: String(r.source ?? ""),
        minutesAway: safeNum(r.minutesAway ?? r.minutes_away),
      } satisfies NiftyBurstNews;
    })
    .filter((x): x is NiftyBurstNews => x !== null);
}

/** One burst's structure evidence (the level the underlying closed beyond). */
function normalizeBurstStructure(raw: unknown): NiftyBurstStructure | null {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const level = asFinite(r.level);
  if (level === null || level <= 0) return null;
  const dir = String(r.direction ?? "").toLowerCase();
  return {
    level,
    direction: dir === "down" ? "down" : "up",
    ...(typeof r.kind === "string" ? { kind: r.kind } : {}),
    ...(asFinite(r.close) !== null ? { close: asFinite(r.close)! } : {}),
    ...(typeof r.confirmed_at === "string" ? { confirmed_at: r.confirmed_at } : {}),
  };
}

const BURST_TYPES = [
  "squeeze", "strike", "premium", "coil",
  "wall", "wall_test", "rejection", "break", "wall_break", "data_stale",
] as const;

export function normalizeBurst(raw: Record<string, unknown>): NiftyBurst {
  const side: NiftyBurst["side"] = raw.side === "put" ? "put" : "call";
  const sevRaw = String(raw.severity ?? "").toLowerCase();
  const severity = (BURST_SEVERITIES as readonly string[]).includes(sevRaw)
    ? (sevRaw as NiftyBurst["severity"])
    : "watch";
  const fuelRaw = String(raw.fuel_state ?? "").toLowerCase();
  const fuel = (BURST_FUEL_STATES as readonly string[]).includes(fuelRaw)
    ? (fuelRaw as NiftyBurstFuelState)
    : null;
  const type = BURST_TYPES.includes(String(raw.type) as (typeof BURST_TYPES)[number])
    ? (raw.type as NiftyBurst["type"])
    : undefined;
  const t = String(raw.t ?? raw.time ?? "");
  const strikeRaw = raw.strike !== undefined && raw.strike !== null ? safeNum(raw.strike) : null;
  const targetRaw = raw.target !== undefined && raw.target !== null ? safeNum(raw.target) : null;
  // Wall relocations carry `from`/`to` (no `wall`); coils carry geometry as
  // optional percents. Keep missing readings absent so the renderer can say
  // "unknown" instead of inventing a level or a 0% measurement.
  const fromRaw = safeNumNull(raw.from);
  const toRaw = safeNumNull(raw.to);
  const migrationRaw = safeNumNull(raw.migration_strikes);
  const rangePctRaw = safeNumNull(raw.range_pct);
  const distPctRaw = safeNumNull(raw.dist_pct);
  // Wall events (and data-stale warnings) are emitted without an `id`. An
  // empty id collapsed every wall event into one row in the panel map AND was
  // silently dropped by the burst WS hook, so derive a deterministic one from
  // the event itself: REST and WS copies of the same event must match.
  const rawId = String(raw.id ?? "").trim();
  const id =
    rawId ||
    `${type ?? "burst"}:${t}:${side}:${strikeRaw ?? ""}:${targetRaw ?? ""}`;
  return {
    id,
    side,
    t,
    delta: safeNum(raw.delta),
    baseline: safeNum(raw.baseline),
    score: safeNum(raw.score),
    severity,
    cumDoi: safeNum(raw.cumDoi ?? raw.cum_doi),
    spot: safeNum(raw.spot),
    tickVol: safeNum(raw.tickVol ?? raw.tick_vol),
    signal: normalizeBurstSignal(raw.signal),
    news: normalizeBurstNews(raw.news),
    // Buyer/writer flow verdict — passed through verbatim when present so the
    // client direction mapping can use it (absent on pre-restart bursts).
    ...(typeof raw.flow === "string" && raw.flow.length > 0 ? { flow: raw.flow } : {}),
    ...(typeof raw.bearish === "boolean" ? { bearish: raw.bearish } : {}),
    // The premium half of the fuel 2×2 (same-side ATM premium change, ₹).
    ...(raw.premChg !== undefined && raw.premChg !== null
      ? { premChg: safeNum(raw.premChg) }
      : {}),
    // The backend's fuel reading is authoritative — it has the same-strike
    // premium change, the client only has a guess.
    ...(fuel ? { fuel_state: fuel } : {}),
    ...(raw.structure !== undefined && raw.structure !== null
      ? { structure: normalizeBurstStructure(raw.structure) }
      : {}),
    ...(raw.invalidation !== undefined && raw.invalidation !== null
      ? { invalidation: safeNum(raw.invalidation) }
      : {}),
    ...(raw.plan_suppressed === true ? { plan_suppressed: true } : {}),
    ...(type ? { type } : {}),
    ...(targetRaw !== null ? { target: targetRaw } : {}),
    ...(raw.wall !== undefined && raw.wall !== null ? { wall: safeNum(raw.wall) } : {}),
    ...(strikeRaw !== null ? { strike: strikeRaw } : {}),
    ...(fromRaw !== null ? { from: fromRaw } : {}),
    ...(toRaw !== null ? { to: toRaw } : {}),
    ...(typeof raw.flip === "boolean" ? { flip: raw.flip } : {}),
    ...(migrationRaw !== null ? { migration_strikes: migrationRaw } : {}),
    ...(rangePctRaw !== null ? { range_pct: rangePctRaw } : {}),
    ...(distPctRaw !== null ? { dist_pct: distPctRaw } : {}),
    ...(typeof raw.leg === "string" ? { leg: raw.leg } : {}),
    ...(typeof raw.label === "string" && raw.label.length > 0 ? { label: raw.label } : {}),
    ...(typeof raw.detail === "string" && raw.detail.length > 0 ? { detail: raw.detail } : {}),
  };
}

/**
 * `GET /api/reports/nifty/bursts` — additive alerting feed. It must never break
 * the page: any non-ok response, parse failure, network error, or abort yields `[]`.
 */
export async function fetchNiftyBursts(
  date?: string,
  signal?: AbortSignal,
): Promise<NiftyBurst[]> {
  const url = date
    ? `${NIFTY_API_BASE}/bursts?date=${encodeURIComponent(date)}`
    : `${NIFTY_API_BASE}/bursts`;
  try {
    const response = await fetchWithAuth(url, { signal });
    if (!response.ok) {
      // The feed is additive but an outright failure is not "no alerts today".
      if (!isMissingResource(response.status)) {
        reportFetchFailure("nifty bursts", null, response.status);
      }
      return [];
    }
    return parseBurstsPayload(await response.json().catch(() => null));
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure("nifty bursts", error);
    return [];
  }
}

/** Shared bursts payload parser (`{count, bursts}` or a bare array). */
function parseBurstsPayload(data: unknown): NiftyBurst[] {
  const rows = Array.isArray(data)
    ? data
    : (data as { bursts?: unknown } | null)?.bursts;
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => normalizeBurst((r ?? {}) as Record<string, unknown>));
}

/** `GET /api/reports/options/{symbol}/bursts?date=` — per-underlying bursts. */
export async function fetchOptionsBursts(
  symbol: string,
  date?: string,
  signal?: AbortSignal,
): Promise<NiftyBurst[]> {
  try {
    const base = optionsApiBase(symbol);
    const url = date ? `${base}/bursts?date=${encodeURIComponent(date)}` : `${base}/bursts`;
    const response = await fetchWithAuth(url, { signal });
    if (!response.ok) {
      // A symbol with no recorder may legitimately 404; a 5xx is a broken feed.
      if (!isMissingResource(response.status)) {
        reportFetchFailure(`options bursts (${symbol})`, null, response.status);
      }
      return [];
    }
    return parseBurstsPayload(await response.json().catch(() => null));
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options bursts (${symbol})`, error);
    return [];
  }
}

/**
 * `GET /api/reports/options/{symbol}/blasts` — the unified spot/OI/volume feed.
 * Non-NIFTY underlyings have no 1-second spot tape, so the spot lane is empty
 * and only the 10-second chain blasts may appear.
 */
export async function fetchOptionsBlasts(
  symbol: string,
  lookbackMin = 5,
  limit = 40,
  signal?: AbortSignal,
): Promise<NiftyBlast[]> {
  try {
    const qs = new URLSearchParams({
      lookback_min: String(lookbackMin),
      limit: String(limit),
    });
    const response = await fetchWithAuth(
      `${optionsApiBase(symbol)}/blasts?${qs}`,
      { signal },
    );
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure(`options blasts (${symbol})`, null, response.status);
      }
      return [];
    }
    const data = (await response.json().catch(() => null)) as
      | { blasts?: NiftyBlast[] }
      | null;
    return Array.isArray(data?.blasts) ? data.blasts : [];
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options blasts (${symbol})`, error);
    return [];
  }
}

/** `GET /api/reports/options/{symbol}/replay/dates` — recorded days, newest first. */
export async function fetchOptionsReplayDates(
  symbol: string,
  signal?: AbortSignal,
): Promise<string[]> {
  try {
    const response = await fetchWithAuth(
      `${optionsApiBase(symbol)}/replay/dates`,
      { signal },
    );
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure(`options replay dates (${symbol})`, null, response.status);
      }
      return [];
    }
    const data = (await response.json().catch(() => null)) as { dates?: unknown } | null;
    if (!data || !Array.isArray(data.dates)) return [];
    return data.dates.filter((d): d is string => typeof d === "string");
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options replay dates (${symbol})`, error);
    return [];
  }
}

/** `GET …/replay?date=` — the day's recorded frames (whole-day payload). */
export async function fetchOptionsReplay(
  symbol: string,
  date: string,
  signal?: AbortSignal,
): Promise<NiftyReplay | null> {
  try {
    const response = await fetchWithAuth(
      `${optionsApiBase(symbol)}/replay?date=${encodeURIComponent(date)}`,
      { signal },
    );
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure(`options replay (${symbol})`, null, response.status);
      }
      return null;
    }
    const data = (await response.json().catch(() => null)) as
      | (Record<string, unknown> & { snapshots?: unknown })
      | null;
    if (!data) return null;
    const raw = Array.isArray(data.snapshots) ? data.snapshots : [];
    const snapshots = raw
      .map(normalizeReplayFrame)
      .filter((x): x is NiftyReplayFrame => x !== null);
    return {
      date: typeof data.date === "string" && data.date ? data.date : date,
      count:
        typeof data.count === "number" && Number.isFinite(data.count)
          ? data.count
          : snapshots.length,
      interval_sec: safeNum(data.interval_sec ?? data.intervalSec, 60),
      snapshots,
      gap_reasons: normalizeReasonCounts(data.gap_reasons),
    };
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options replay (${symbol})`, error);
    return null;
  }
}

/** `GET …/replay?date=&meta=1` — playhead list only (t + spot). */
export async function fetchOptionsReplayMeta(
  symbol: string,
  date: string,
  signal?: AbortSignal,
): Promise<NiftyReplayMeta | null> {
  try {
    const response = await fetchWithAuth(
      `${optionsApiBase(symbol)}/replay?date=${encodeURIComponent(date)}&meta=1`,
      { signal },
    );
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure(`options replay meta (${symbol})`, null, response.status);
      }
      return null;
    }
    const data = (await response.json().catch(() => null)) as
      | (Record<string, unknown> & { frames?: unknown })
      | null;
    if (!data) return null;
    const frames = (Array.isArray(data.frames) ? data.frames : [])
      .map((f): NiftyReplayMetaFrame | null => {
        const row = (f ?? {}) as Record<string, unknown>;
        if (typeof row.t !== "string" || !row.t) return null;
        return { t: row.t, spot: safeNum(row.spot, NaN) };
      })
      .filter((x): x is NiftyReplayMetaFrame => x !== null);
    return {
      date: typeof data.date === "string" && data.date ? data.date : date,
      count:
        typeof data.count === "number" && Number.isFinite(data.count)
          ? data.count
          : frames.length,
      interval_sec: safeNum(data.interval_sec ?? data.intervalSec, 60),
      frames,
      gap_reasons: normalizeReasonCounts(data.gap_reasons),
    };
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options replay meta (${symbol})`, error);
    return null;
  }
}

/** `GET …/replay?date=&t=` — one full frame at/just before `t`. */
export async function fetchOptionsReplayFrame(
  symbol: string,
  date: string,
  minute: string,
  signal?: AbortSignal,
): Promise<NiftyReplayFrame | null> {
  try {
    const response = await fetchWithAuth(
      `${optionsApiBase(symbol)}/replay?date=${encodeURIComponent(date)}&t=${encodeURIComponent(minute)}`,
      { signal },
    );
    if (!response.ok) {
      if (!isMissingResource(response.status)) {
        reportFetchFailure(`options replay frame (${symbol})`, null, response.status);
      }
      return null;
    }
    const data = (await response.json().catch(() => null)) as
      | { snapshot?: unknown }
      | null;
    if (!data) return null;
    return normalizeReplayFrame(data.snapshot);
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options replay frame (${symbol})`, error);
    return null;
  }
}

/**
 * `GET …/snapshot?date=` — the recorded end-of-day report for that symbol.
 *
 * The 404 no-trading-day envelope throws {@link ReportNoSnapshotError} so the
 * caller can show "no EOD report yet" copy; a plain 404 still resolves null.
 * Anything else is a genuine failed fetch and must not masquerade as that
 * empty day.
 */
export async function fetchOptionsSnapshot(
  symbol: string,
  date: string,
  signal?: AbortSignal,
  tf?: string,
): Promise<NiftyReport | null> {
  try {
    // `tf` picks the served grid; 1m/absent keeps the URL byte-identical.
    const tfQuery = tf && tf !== "1m" ? `&tf=${encodeURIComponent(tf)}` : "";
    const response = await fetchWithAuth(
      `${optionsApiBase(symbol)}/snapshot?date=${encodeURIComponent(date)}${tfQuery}`,
      { signal },
    );
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      const noSnapshot = noSnapshotError(payload, response.status, `Failed to fetch ${symbol} snapshot`);
      if (noSnapshot) throw noSnapshot;
      if (!isMissingResource(response.status)) {
        // Not a missing day and not the envelope above: a genuine failure
        // must not masquerade as "no snapshot recorded" (the outer catch logs it).
        throw new Error(detailMessage(payload, `Failed to fetch ${symbol} snapshot`));
      }
      return null;
    }
    const raw = await response.json().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    return normalizeReport(raw as Record<string, unknown>);
  } catch (error) {
    if (error instanceof ReportNoSnapshotError) throw error;
    if (!isAbortError(error)) reportFetchFailure(`options snapshot (${symbol})`, error);
    if (isAbortError(error)) return null;
    throw error instanceof Error ? error : new Error(`Failed to fetch ${symbol} snapshot`);
  }
}

/** Recorder status for one underlying (shape is backend-owned). */
export interface OptionsTapeStatus {
  date?: string | null;
  recording?: boolean;
  rows?: number;
  last_tick?: string | null;
  last_error?: string | null;
  [key: string]: unknown;
}

/** `GET …/tape/status` — is the recorder writing for this symbol? */
export async function fetchOptionsTapeStatus(
  symbol: string,
  signal?: AbortSignal,
): Promise<OptionsTapeStatus | null> {
  try {
    const response = await fetchWithAuth(`${optionsApiBase(symbol)}/tape/status`, {
      signal,
    });
    if (!response.ok) {
      // A status probe that answers 5xx is "unknown", not "not recording".
      if (!isMissingResource(response.status)) {
        reportFetchFailure(`options tape status (${symbol})`, null, response.status);
      }
      return null;
    }
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return data as OptionsTapeStatus;
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options tape status (${symbol})`, error);
    return null;
  }
}

/**
 * `GET /api/options/expiries/{symbol}` — the real exchange listing for an
 * underlying. Returns ISO dates, ascending; empty on any failure.
 */
export async function fetchOptionsExpiries(
  symbol: string,
  signal?: AbortSignal,
): Promise<string[]> {
  try {
    const response = await fetchWithAuth(
      `${API_BASE}/api/options/expiries/${encodeURIComponent(symbol)}`,
      { signal },
    );
    // Same rule as `fetchNiftyExpiries`: a failure must not read as an empty
    // listing. Aborts stay silent so unmounting a window never flashes an error.
    if (!response.ok) throw await apiErrorFromResponse(response, "Failed to load expiries");
    const data = (await response.json().catch(() => null)) as
      | { expiries?: { date?: unknown }[] }
      | null;
    if (!data || !Array.isArray(data.expiries)) return [];
    return data.expiries
      .map((e) => (typeof e?.date === "string" ? e.date : ""))
      .filter((d) => d.length > 0);
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw asApiError(error, "Failed to load expiries");
  }
}

// Walls / 0-DTE pin state — backend-computed, the UI only renders it.

/** Writer/long behaviour on the wall, as classified by the backend. */
export type WallsFlow =
  | "WRITERS_COVERING"
  | "LONG_UNWIND"
  | "WRITERS_ADDING"
  | "LONG_BUILD"
  | "UNKNOWN";

export type WallsStatus = "BREACHED" | "ERODING" | "BUILDING" | "STABLE";

/** Sub-scores behind `fuel_score`; each a 0-100 share of its bucket. */
export interface WallsFuelParts {
  erosion: number;
  volume: number;
  proximity: number;
  gamma: number;
  flow: number;
}

export interface WallsRow {
  strike: number;
  oi: number;
  /** OI at the session open — the old book before today's new participants. */
  oi_open?: number | null;
  /** current OI minus session-open OI (contracts). */
  new_oi?: number | null;
  new_oi_pct?: number | null;
  ltp?: number | null;
  erosion_5m?: number | null;
  erosion_15m?: number | null;
  erosion_30m?: number | null;
  erosion_60m?: number | null;
  /** Erosion velocity, fraction of OI per minute (negative = unwinding). */
  erosion_rate_30m?: number | null;
  vol_5m?: number | null;
  vol_30m?: number | null;
  /** 5-minute volume as a multiple of its own 30-minute baseline. */
  vol_mult?: number | null;
  /** Same-side ATM premium change over 5 minutes, fraction. */
  prem_chg_5m?: number | null;
  /** Same-side premium change over 15 / 30 minutes, fraction. */
  prem_chg_15m?: number | null;
  prem_chg_30m?: number | null;
  flow?: WallsFlow | null;
  /** BREACHED/ERODING = wall is failing; BUILDING = wall is firming. */
  status?: WallsStatus;
  /** 0-100 "how imminent is the break" — NOT a P&L number. */
  fuel_score?: number;
  fuel_parts?: WallsFuelParts | null;
  time_to_break_min?: number | null;
  oi_history?: number[];
  /** Same-side LTP per minute for the last 30 tape minutes; nulls are gaps. */
  ltp_history?: (number | null)[];
  /** Backend flags the nearest call/put wall so the UI can pin it. */
  nearest?: boolean;
  distance_pts?: number | null;
  distance_pct?: number | null;
  tracked?: boolean;
}

export interface WallsHistoryPoint {
  t: string;
  spot: number;
  max_pain: number;
  call_oi?: number | null;
  put_oi?: number | null;
  net_gex?: number | null;
  flip?: number | null;
}

/**
 * Strike x time OI-change grid for the expanded wall map.
 * `call_delta[strikeIndex][timeIndex]` is the fractional change vs the first
 * minute in the window (negative = erosion, positive = build).
 */
export interface WallsMap {
  strikes: number[];
  times: string[];
  call_delta: (number | null)[][];
  put_delta: (number | null)[][];
  /** Same grid measured from the session open instead of the window start. */
  call_delta_open?: (number | null)[][] | null;
  put_delta_open?: (number | null)[][] | null;
  /** Exact OI per strike per minute; powers the hover/pin preview bars. */
  call_oi?: number[][] | null;
  put_oi?: number[][] | null;
  call_now: number[];
  put_now: number[];
  /** Session-open OI per strike; old/new split on the current bars. */
  call_open?: number[] | null;
  put_open?: number[] | null;
  /** Top call/put strike per minute; the migration ribbon. */
  top_call?: (number | null)[] | null;
  top_put?: (number | null)[] | null;
  spot: number[];
  max_pain: number[];
  flip: (number | null)[];
  /** Max pain ± half a strike gap, per minute (backend-owned). */
  pin_band?: { low: number[]; high: number[] } | null;
}

export interface WallsAlert {
  symbol: string;
  wall: number;
  spot: number;
  erosion_30m: number | null;
  put_build_30m: number | null;
  max_pain_drift: number;
  max_pain: number;
  at: string;
  cooldown_min: number;
  reasons: string[];
}

export interface WallsEvent {
  at: string;
  kind: "TOUCH" | "BREAK" | string;
  wall: number;
  spot: number;
  erosion_30m: number | null;
  put_build_30m: number | null;
  max_pain_drift: number;
  max_pain: number;
}

export interface WallsPayload {
  symbol: string;
  date: string;
  expiry: string | null;
  dte: number | null;
  spot: number;
  max_pain: number;
  max_pain_drift: number;
  atm: number;
  net_gex: number | null;
  flip: number | null;
  /** Spot vs flip: SHORT Γ below the flip, LONG Γ above it. */
  regime?: "LONG" | "SHORT" | null;
  /** Backend-computed one-line story for the current frame. */
  read?: string | null;
  gex_degraded: boolean;
  pin_distance_pts: number;
  pin_distance_pct: number;
  state: "QUIET" | "WATCH" | "PIN_RISK" | "BREAK" | "FADE" | "WALL_WATCH" | string;
  expiry_day: boolean;
  alert_eligible: boolean;
  alert: WallsAlert | null;
  reasons: string[];
  call_wall: { strike: number | null; oi: number; oi_open?: number | null; new_oi?: number | null; new_oi_pct?: number | null; ltp?: number | null; distance_pts?: number | null; distance_pct?: number | null };
  put_wall: { strike: number | null; oi: number; oi_open?: number | null; new_oi?: number | null; new_oi_pct?: number | null; ltp?: number | null; distance_pts?: number | null; distance_pct?: number | null };
  tracked_call_erosion_30m: number | null;
  tracked_call_erosion_5m: number | null;
  tracked_put_build_30m: number | null;
  near: boolean;
  cross: boolean;
  calls: WallsRow[];
  puts: WallsRow[];
  /** Backend-picked nearest walls; absent on older snapshots. */
  nearest_call?: WallsRow | null;
  nearest_put?: WallsRow | null;
  events: WallsEvent[];
  history: WallsHistoryPoint[];
  /** Strike x time erosion/build grid; absent on old snapshots. */
  wall_map?: WallsMap | null;
  freshness: {
    last_t: string;
    age_sec: number;
    stale: boolean;
    rows: number;
    gaps: { from: string; to: string; seconds: number }[];
  };
  window_min: number;
  top: number;
  /** False only on the backend's 200-empty absence envelope (no tape recorded
   *  for the date / cutoff); `fetchOptionsWalls` maps that to null. */
  available?: boolean;
}

/** `GET /api/reports/options/{symbol}/walls` — null on any failure, and null
 *  on the backend's 200-empty absence envelope (`available: false` — no tape
 *  recorded for the date / cutoff), so the walls card keeps its quiet
 *  no-walls fallback instead of painting a zeroed payload. */
export async function fetchOptionsWalls(
  symbol: string,
  date?: string,
  at?: string,
  signal?: AbortSignal,
  includeMap = false,
): Promise<WallsPayload | null> {
  try {
    const params = new URLSearchParams();
    if (date) params.set("date", date);
    if (at) params.set("at", at);
    if (includeMap) params.set("map", "1");
    const qs = params.toString();
    const response = await fetchWithAuth(`${optionsApiBase(symbol)}/walls${qs ? `?${qs}` : ""}`, {
      signal,
    });
    if (!response.ok) {
      // The decision strip's walls come from here: a 500 rendered as "no walls",
      // which is indistinguishable from a quiet chain.
      if (!isMissingResource(response.status)) {
        reportFetchFailure(`options walls (${symbol})`, null, response.status);
      }
      return null;
    }
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if ((data as { available?: unknown }).available === false) return null;
    return data as WallsPayload;
  } catch (error) {
    if (!isAbortError(error)) reportFetchFailure(`options walls (${symbol})`, error);
    return null;
  }
}
