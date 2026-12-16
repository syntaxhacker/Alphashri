import { RouterContext } from "@solidjs/router";
import { createSignal, type JSX } from "solid-js";
import { __analyticsCache, analyticsCacheKey, setOptionsAnalyticsState } from "@/state/optionsAnalytics";
import type { DockLeg } from "@/state/optionsDock";
import { resetOptionsPaper, setPendingOrder, setReplay } from "@/state/optionsPaper";
import { createOptionsWorkspace } from "@/state/optionsWorkspace";
import type { AnalyticsLegInput, OptionsAnalytics } from "@/api/optionsAnalytics";
import type { ChainRow as DockChainRow } from "@/api/optionsDock";
import type { LegGreeks } from "@/components/options/workspace/build/payoffModel";
import type { LegEditorStore } from "@/components/options/workspace/common/LegEditor";
import type { StrategyPickerStore } from "@/components/options/workspace/common/StrategyPicker";
import type {
  OptionPaperLeg,
  OptionPaperPendingOrder,
  OptionPaperPosition,
  OptionReplayResult,
} from "@/types/optionsPaper";
import type {
  OptionLeg,
  OptionsWorkspaceState,
  OptionsWorkspaceStore,
} from "@/types/optionsWorkspace";
import type { ChainRow as StrategyChainRow } from "@/utils/optionsStrategies";
import { Box, Text, UIProvider } from "@/ui";
import * as palette from "@/ui/palette";

/** Frozen specimen: NIFTY 24,150 as of 2026-11-20 09:15 IST, 26-Nov expiry. */
export const WS_SYMBOL = "NIFTY";
export const WS_SPOT = 24150;
export const WS_EXPIRY = "2026-11-26";
export const WS_NEXT_EXPIRY = "2026-12-24";
export const WS_AS_OF = "2026-11-20 09:15 IST";
export const WS_LOT = 75;
export const WS_IV = 0.15;
export const WS_DTE = 6;
export const DESKTOP = 1600;
export const NARROW = 390;
/**
 * Deliberate frame widths, taken from the real layouts (not invented):
 * - dock rail: `clamp(480px, 36vw, 620px)` in SymbolDockProvider — 576px at a
 *   1600px viewport, 480px minimum, 620px maximum.
 * - workspace shell: `max-w-[1440px]` with `lg:grid-cols-[264px_minmax(0,1fr)_440px]`
 *   (left picker rail, centre pane, right chain/legs/order rail) in
 *   OptionsWorkspaceShell; the centre column is ~720px at the 1440px cap.
 * - tables: full page width (1280px specimen inside the 1600px canvas).
 */
export const DOCK_W_MIN = 480;
export const DOCK_W = 576;
export const DOCK_W_MAX = 620;
export const WS_PAGE_W = 1440;
export const WS_LEFT_W = 264;
export const WS_CENTER_W = 720;
export const WS_RIGHT_W = 440;
export const TABLE_W = 1280;

export function bearPutLegs(): OptionLeg[] {
  return [
    {
      id: "leg-bp-long",
      symbol: WS_SYMBOL,
      expiry: WS_EXPIRY,
      strike: 24200,
      right: "P",
      side: "buy",
      qty: 1,
      entryPrice: 168,
      multiplier: WS_LOT,
    },
    {
      id: "leg-bp-short",
      symbol: WS_SYMBOL,
      expiry: WS_EXPIRY,
      strike: 24000,
      right: "P",
      side: "sell",
      qty: 1,
      entryPrice: 72,
      multiplier: WS_LOT,
    },
  ];
}

export function ironCondorLegs(): OptionLeg[] {
  return [
    { id: "leg-ic-p1", symbol: WS_SYMBOL, expiry: WS_EXPIRY, strike: 23800, right: "P", side: "sell", qty: 1, entryPrice: 48, multiplier: WS_LOT },
    { id: "leg-ic-p2", symbol: WS_SYMBOL, expiry: WS_EXPIRY, strike: 23600, right: "P", side: "buy", qty: 1, entryPrice: 18, multiplier: WS_LOT },
    { id: "leg-ic-c1", symbol: WS_SYMBOL, expiry: WS_EXPIRY, strike: 24400, right: "C", side: "sell", qty: 1, entryPrice: 55, multiplier: WS_LOT },
    { id: "leg-ic-c2", symbol: WS_SYMBOL, expiry: WS_EXPIRY, strike: 24600, right: "C", side: "buy", qty: 1, entryPrice: 20, multiplier: WS_LOT },
  ];
}

export interface StoreSeed {
  legs?: OptionLeg[];
  name?: string;
  view?: OptionsWorkspaceState["view"];
  chart?: OptionsWorkspaceState["chart"];
  whatIf?: Partial<OptionsWorkspaceState["whatIf"]>;
  selection?: OptionsWorkspaceState["selection"];
}

/** `persist:false` + `urlEncoded:null` keeps local storage and the URL untouched. */
export function workspaceStore(seed: StoreSeed = {}): OptionsWorkspaceStore {
  const legs = seed.legs ?? bearPutLegs();
  const state: OptionsWorkspaceState = {
    strategy: {
      id: "story-strategy",
      name: seed.name ?? "Bear put spread",
      underlying: WS_SYMBOL,
      legs,
    },
    view: seed.view ?? "build",
    chart: seed.chart ?? "payoff",
    whatIf: { dteDays: WS_DTE, ivPct: WS_IV * 100, rangePct: 10, ...seed.whatIf },
    selection: seed.selection ?? { legId: legs[0]?.id },
  };
  return createOptionsWorkspace({ initialState: state, persist: false, urlEncoded: null });
}

export const GREEKS_BY_LEG: Readonly<Record<string, LegGreeks>> = {
  "leg-bp-long": { delta: -0.42, gamma: 0.0018, theta: -18.4, vega: 62.5 },
  "leg-bp-short": { delta: 0.38, gamma: -0.0016, theta: 12.6, vega: -54.2 },
};

export function greeksByLeg(leg: OptionLeg): LegGreeks {
  return GREEKS_BY_LEG[leg.id] ?? {
    delta: leg.right === "P" ? -0.35 : 0.35,
    gamma: 0.0014,
    theta: leg.side === "buy" ? -14 : 10,
    vega: leg.side === "buy" ? 50 : -45,
  };
}

/** 17 strikes around ATM; IV in vol points, OI in contracts, premium in ₹/unit. */
export function strategyChainRows(): StrategyChainRow[] {
  const rows: StrategyChainRow[] = [];
  for (let offset = -8; offset <= 8; offset += 1) {
    const strike = WS_SPOT + offset * 50;
    const iv = 15 + Math.abs(offset) * 0.45;
    const oi = 18000 + Math.max(0, 8 - Math.abs(offset)) * 1800 + (offset + 8) * 120;
    rows.push({
      strike,
      ce: { ltp: Number(Math.max(0.6, 162 - offset * 7.4).toFixed(2)), oi, iv: Number(iv.toFixed(2)) },
      pe: { ltp: Number(Math.max(0.6, 150 + offset * 7.1).toFixed(2)), oi: oi + 640, iv: Number((iv + 0.3).toFixed(2)) },
    });
  }
  return rows;
}

/** Chain-grid quote shape: bid/ask in ₹/unit, OI in contracts, IV in vol points. */
export function chainGridRows() {
  return strategyChainRows().map((row) => ({
    strike: row.strike,
    ce: { bid: row.ce.ltp - 0.5, ask: row.ce.ltp + 0.5, last: row.ce.ltp, oi: row.ce.oi, iv: row.ce.iv },
    pe: { bid: row.pe.ltp - 0.5, ask: row.pe.ltp + 0.5, last: row.pe.ltp, oi: row.pe.oi, iv: row.pe.iv },
  }));
}

/** Same ladder with the full dock quote shape (bid/ask/greeks included). */
export function dockChainRows(): DockChainRow[] {
  return strategyChainRows().map((row, index) => ({
    strike: row.strike,
    ce: {
      ltp: row.ce.ltp,
      oi: row.ce.oi,
      prevOi: row.ce.oi - 1200,
      volume: 9200 + index * 210,
      iv: row.ce.iv,
      delta: Number(Math.max(0.04, Math.min(0.96, 0.5 - (row.strike - WS_SPOT) / 350)).toFixed(3)),
      gamma: 0.0016,
      theta: -12.4,
      vega: 58,
      pop: null,
      bid: Number((row.ce.ltp - 0.5).toFixed(2)),
      ask: Number((row.ce.ltp + 0.5).toFixed(2)),
      instrumentKey: `NSE_OPTIDX|${WS_EXPIRY}|${row.strike}|CE`,
    },
    pe: {
      ltp: row.pe.ltp,
      oi: row.pe.oi,
      prevOi: row.pe.oi - 980,
      volume: 8800 + index * 180,
      iv: row.pe.iv,
      delta: Number(Math.min(-0.04, Math.max(-0.96, -0.5 - (row.strike - WS_SPOT) / 350)).toFixed(3)),
      gamma: 0.0015,
      theta: -11.8,
      vega: 56,
      pop: null,
      bid: Number((row.pe.ltp - 0.5).toFixed(2)),
      ask: Number((row.pe.ltp + 0.5).toFixed(2)),
      instrumentKey: `NSE_OPTIDX|${WS_EXPIRY}|${row.strike}|PE`,
    },
  }));
}

export const LEG_EXPIRIES: readonly string[] = [WS_EXPIRY, WS_NEXT_EXPIRY];
export const LEG_STRIKES: readonly number[] = strategyChainRows().map((row) => row.strike);

export function dockLegs(): DockLeg[] {
  return bearPutLegs().map((leg) => ({
    key: `${leg.expiry}-${leg.right === "P" ? "PE" : "CE"}-${leg.strike}`,
    side: leg.side,
    type: leg.right === "P" ? "PE" : "CE",
    strike: leg.strike,
    premium: leg.entryPrice ?? 0,
    lots: leg.qty,
    lotSize: leg.multiplier,
    expiry: leg.expiry,
    fromPreset: true,
  }));
}

/** Quote overrides keyed by workspace leg id: ₹/unit, tick 0.05, lot 75. */
export const ORDER_QUOTES: Readonly<Record<string, { ltp: number; bid: number; ask: number; lotSize: number }>> = {
  "leg-bp-long": { ltp: 168, bid: 167.5, ask: 168.5, lotSize: WS_LOT },
  "leg-bp-short": { ltp: 72, bid: 71.5, ask: 72.5, lotSize: WS_LOT },
  "leg-ic-p1": { ltp: 48, bid: 47.5, ask: 48.5, lotSize: WS_LOT },
  "leg-ic-p2": { ltp: 18, bid: 17.5, ask: 18.5, lotSize: WS_LOT },
  "leg-ic-c1": { ltp: 55, bid: 54.5, ask: 55.5, lotSize: WS_LOT },
  "leg-ic-c2": { ltp: 20, bid: 19.5, ask: 20.5, lotSize: WS_LOT },
};

function paperLeg(
  id: number,
  positionId: number,
  action: "BUY" | "SELL",
  optType: "CE" | "PE",
  strike: number,
  entryPremium: number,
  markPremium: number,
  exitPremium: number | null = null,
): OptionPaperLeg {
  return {
    id,
    positionId,
    action,
    optType,
    strike,
    lots: 1,
    qty: WS_LOT,
    instrumentKey: null,
    entryTs: null,
    entryPremium,
    markPremium,
    markTs: "2026-11-20T09:15:00+05:30",
    exitPremium,
  };
}

interface PaperPositionFields {
  name: string;
  netDebit: number;
  maxProfit: number;
  maxLoss: number;
  breakevens: number[];
  realizedPnl?: number;
}

function paperPosition(
  id: number,
  status: "open" | "closed",
  legs: OptionPaperLeg[],
  totalPnl: number,
  fields: PaperPositionFields,
): OptionPaperPosition {
  const isOpen = status === "open";
  return {
    id,
    uuid: `story-position-${id}`,
    userId: 1,
    source: "live",
    status,
    underlying: WS_SYMBOL,
    expiry: WS_EXPIRY,
    name: fields.name,
    entryTs: "2026-11-20T09:15:00+05:30",
    entrySpot: WS_SPOT,
    lots: 1,
    netDebit: fields.netDebit,
    costsEst: 60,
    maxProfit: fields.maxProfit,
    maxLoss: fields.maxLoss,
    breakevens: fields.breakevens,
    realizedPnl: fields.realizedPnl ?? 0,
    closeReason: isOpen ? null : "target",
    closedAt: isOpen ? null : "2026-11-20T12:30:00+05:30",
    notes: "Frozen story fixture",
    comment: "",
    legs,
    unrealizedPnl: isOpen ? totalPnl : 0,
    totalPnl,
    markSpot: WS_SPOT + 25,
    markTs: "2026-11-20T09:15:00+05:30",
    dte: WS_DTE,
    createdAt: "2026-11-20T09:15:00+05:30",
    updatedAt: "2026-11-20T09:15:00+05:30",
  };
}

/**
 * Premiums/P&L are arithmetic-checked at 75 units/lot (spot 24,150):
 * - 901 bear put: debit (168−72)×75 = 7,200; max profit (200−96)×75 = 7,800;
 *   breakeven 24,200−96 = 24,104. Marks 176/64 give +1,200 gross.
 * - 902 bull put credit: credit (72−48)×75 = 1,800 (netDebit −1,800);
 *   max profit 1,800, max loss (200−24)×75 = 13,200; breakeven 24,000−24 = 23,976.
 *   Marks 66/40 give +990 after the 60 costs estimate.
 * - 903 closed iron condor: credit (48+55−18−20)×75 = 4,875 (netDebit −4,875);
 *   max profit 4,875, max loss (200−65)×75 = 10,125; breakevens 23,800−65 / 24,400+65.
 *   Exits 30/12/38/19 (sell PE / buy PE / sell CE / buy CE) realise +2,100 gross.
 */
export const PAPER_POSITIONS: OptionPaperPosition[] = [
  paperPosition(
    901,
    "open",
    [paperLeg(1, 901, "BUY", "PE", 24200, 168, 176), paperLeg(2, 901, "SELL", "PE", 24000, 72, 64)],
    1200,
    { name: "Bear put spread", netDebit: 7200, maxProfit: 7800, maxLoss: 7200, breakevens: [24104] },
  ),
  paperPosition(
    902,
    "open",
    [paperLeg(3, 902, "SELL", "PE", 24000, 72, 66), paperLeg(4, 902, "BUY", "PE", 23800, 48, 40)],
    990,
    { name: "Bull put spread", netDebit: -1800, maxProfit: 1800, maxLoss: 13200, breakevens: [23976] },
  ),
  paperPosition(
    903,
    "closed",
    [
      paperLeg(5, 903, "SELL", "PE", 23800, 48, 30, 30),
      paperLeg(6, 903, "BUY", "PE", 23600, 18, 12, 12),
      paperLeg(7, 903, "SELL", "CE", 24400, 55, 38, 38),
      paperLeg(8, 903, "BUY", "CE", 24600, 20, 19, 19),
    ],
    2100,
    { name: "Iron condor", netDebit: -4875, maxProfit: 4875, maxLoss: 10125, breakevens: [23735, 24465], realizedPnl: 2100 },
  ),
];

export function replayResult(): OptionReplayResult {
  const costsVersion = "upstox-2026-10-21-v2";
  const frames = [
    {
      t: "2026-11-20T09:47:00+05:30",
      spot: 24150,
      marks: { "24200-PE": 168, "24000-PE": 72 },
      active: { "24200-PE": true, "24000-PE": true },
      priced: true,
      grossPnl: 0,
      chargesBooked: 60,
      netPnl: -60,
      netDebit: 7200,
      equity: -60,
      maxDrawdown: 60,
      legs: {
        "24200-PE": { grossPnl: 0, entryCostsBooked: 36, netPnl: -36 },
        "24000-PE": { grossPnl: 0, entryCostsBooked: 24, netPnl: -24 },
      },
    },
    {
      t: "2026-11-20T10:47:00+05:30",
      spot: 24080,
      marks: { "24200-PE": 205, "24000-PE": 94 },
      active: { "24200-PE": true, "24000-PE": true },
      priced: true,
      grossPnl: 1900,
      chargesBooked: 60,
      netPnl: 1840,
      netDebit: 7200,
      equity: 1840,
      maxDrawdown: 0,
      legs: {
        "24200-PE": { grossPnl: 3200, entryCostsBooked: 36, netPnl: 3164 },
        "24000-PE": { grossPnl: -1300, entryCostsBooked: 24, netPnl: -1324 },
      },
    },
    {
      t: "2026-11-20T11:47:00+05:30",
      spot: 24020,
      marks: { "24200-PE": 232, "24000-PE": 112 },
      active: { "24200-PE": true, "24000-PE": true },
      priced: true,
      grossPnl: 3000,
      chargesBooked: 60,
      netPnl: 2940,
      netDebit: 7200,
      equity: 2940,
      maxDrawdown: 0,
      legs: {
        "24200-PE": { grossPnl: 4750, entryCostsBooked: 36, netPnl: 4714 },
        "24000-PE": { grossPnl: -1750, entryCostsBooked: 24, netPnl: -1774 },
      },
    },
  ];
  return {
    positionId: null,
    underlying: WS_SYMBOL,
    expiry: WS_EXPIRY,
    source: "replay",
    frames,
    legs: [
      {
        key: "24200-PE",
        action: "BUY",
        opt: "PE",
        strike: 24200,
        lots: 1,
        qty: WS_LOT,
        entryPremium: 168,
        entryCosts: 36,
        entryCostBreakdown: { brokerage: 24, gst: 11.62, stamp: 0.38, total: 36 },
        costsVersion,
      },
      {
        key: "24000-PE",
        action: "SELL",
        opt: "PE",
        strike: 24000,
        lots: 1,
        qty: WS_LOT,
        entryPremium: 72,
        entryCosts: 24,
        entryCostBreakdown: { brokerage: 16, stt: 5.5, gst: 2.5, total: 24 },
        costsVersion,
      },
    ],
    netDebit: 7200,
    summary: { realized: 0, unrealized: 2940, total: 2940, maxDrawdown: 60, costs: 60, entryCosts: 60, costsVersion },
    coverage: { frames: frames.length, first: frames[0].t, last: frames[frames.length - 1].t, gaps: 0 },
    // Expiry payoff of the bear put spread (debit 96/unit × 75): capped at
    // +7,800 at/below 24,000, −3,450 at the 24,150 entry spot, −7,200 at/above 24,200.
    payoff: {
      spots: [23800, 24000, 24150, 24200, 24400],
      expiry: [7800, 7800, -3450, -7200, -7200],
      maxProfit: 7800,
      maxLoss: 7200,
      maxProfitUnbounded: false,
      maxLossUnbounded: false,
    },
    breakevens: [24104],
    maxProfit: 7800,
    maxLoss: 7200,
    maxProfitUnbounded: false,
    maxLossUnbounded: false,
    skipped: null,
  };
}

/** Matching preview + recorded replay: the panel short-circuits on mount, no API. */
export function pendingOrder(): OptionPaperPendingOrder {
  return {
    underlying: WS_SYMBOL,
    expiry: WS_EXPIRY,
    source: "replay",
    entryTs: "2026-11-20T09:47:00+05:30",
    legs: [
      { action: "BUY", opt: "PE", strike: 24200, lots: 1 },
      { action: "SELL", opt: "PE", strike: 24000, lots: 1 },
    ],
    atmIv: 15,
  };
}

export function seedReplay(loaded: boolean): void {
  resetOptionsPaper();
  if (loaded) {
    setPendingOrder(pendingOrder());
    setReplay(replayResult());
  }
}

export function analyticsFixture(): OptionsAnalytics {
  const rows = dockChainRows();
  const strikes = rows.map((row) => row.strike);
  const pointsFor = (expiry: string, scale: number) =>
    rows.map((row) => {
      const leg = expiry === WS_EXPIRY ? row.pe : row.ce;
      const iv = leg.iv ?? 15;
      return {
        strike: row.strike,
        moneyness: Number(Math.log(row.strike / WS_SPOT).toFixed(4)),
        iv: Number((iv * scale).toFixed(2)),
        delta: leg.delta,
        oi: leg.oi,
      };
    });
  return {
    symbol: WS_SYMBOL,
    spot: WS_SPOT,
    asOf: WS_AS_OF,
    quotesLive: false,
    marketState: "closed",
    sessionDate: "2026-11-20",
    expiries: [
      { date: WS_EXPIRY, dte: WS_DTE, atmIv: 15, rr25: -1.2, bf25: 0.8, slope: -0.4, fitR2: 0.94, n: 12, points: pointsFor(WS_EXPIRY, 1) },
      { date: WS_NEXT_EXPIRY, dte: 34, atmIv: 15.8, rr25: -0.9, bf25: 0.6, slope: -0.3, fitR2: 0.91, n: 10, points: pointsFor(WS_NEXT_EXPIRY, 1.05) },
    ],
    term: [
      { dte: WS_DTE, atmIv: 15, rr25: -1.2, bf25: 0.8 },
      { dte: 34, atmIv: 15.8, rr25: -0.9, bf25: 0.6 },
    ],
    surface: {
      strikes,
      expiries: [WS_EXPIRY, WS_NEXT_EXPIRY],
      iv: [strikes.map((_, index) => 15 + Math.abs(index - 8) * 0.45), strikes.map((_, index) => 15.8 + Math.abs(index - 8) * 0.4)],
      missing: [strikes.map(() => false), strikes.map((_, index) => index === 0)],
    },
    levels: {
      callWall: 24500,
      putWall: 23800,
      maxPain: 24150,
      gex: { support: 23800, resistance: 24500, fuelUp: 24600, fuelDown: 23600 },
      details: {
        callWall: { strike: 24500, side: "above", strength: 0.82 },
        putWall: { strike: 23800, side: "below", strength: 0.74 },
        maxPain: { strike: 24150, side: null, strength: null },
        gex: { support: { strike: 23800, side: "below", strength: 0.6 }, resistance: { strike: 24500, side: "above", strength: 0.7 }, fuelUp: { strike: 24600, side: "above", strength: 0.4 }, fuelDown: { strike: 23600, side: "below", strength: 0.5 } },
      },
    },
    probability: {
      model: "flat-vol lognormal",
      flatPop: 0.58,
      skewPop: 0.55,
      expectedPnl: 420,
      sigma: 320,
      density: strikes.map((spot, index) => ({ spot, prob: Number((0.02 + Math.exp(-Math.pow(index - 8, 2) / 18) * 0.12).toFixed(4)) })),
      quantiles: { p05: 23680, p25: 23970, p50: 24150, p75: 24340, p95: 24620 },
      cone: [
        { dte: WS_DTE, p05: 23680, p25: 23970, p50: 24150, p75: 24340, p95: 24620 },
        { dte: 34, p05: 23250, p25: 23800, p50: 24150, p75: 24520, p95: 25080 },
      ],
    },
    warnings: [{ code: "quotes_not_live", message: "Quotes are not live — values may be stale" }],
  };
}

/**
 * Prime the single-flight cache so the panel's mount effect never fetches.
 * With legs, also prime the legs-aware key a basket-scoped load reads;
 * leg-free calls keep the plain-symbol priming only.
 */
export function primeAnalytics(
  legs?: readonly AnalyticsLegInput[] | null,
  expiriesCount?: number,
): void {
  const data = analyticsFixture();
  __analyticsCache.set(WS_SYMBOL, data);
  if (legs) {
    __analyticsCache.set(analyticsCacheKey(WS_SYMBOL, legs, expiriesCount), data);
  }
  setOptionsAnalyticsState({ symbol: WS_SYMBOL, status: "ready", error: null, data, refreshing: false });
}

/** Drop any primed analytics frame so the next mount really loads. */
export function clearAnalyticsPriming(legs?: readonly AnalyticsLegInput[] | null): void {
  __analyticsCache.delete(WS_SYMBOL);
  if (legs) __analyticsCache.delete(analyticsCacheKey(WS_SYMBOL, legs));
  setOptionsAnalyticsState({ symbol: WS_SYMBOL, status: "idle", error: null, data: null, refreshing: false });
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * Scope a `window.fetch` stub to the analytics GET for the workspace
 * panel's loading/error stories (the F&O screener precedent): "pending"
 * never resolves so the panel holds its loading slot, "error" answers 503
 * so the single-flight load lands in the error slot. No `/api/*` URL ever
 * reaches the network; the caller restores via `onCleanup`.
 */
export function stubAnalyticsFetch(mode: "pending" | "error"): () => void {
  const original = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/options/analytics/")) {
      if (mode === "pending") return new Promise<Response>(() => undefined);
      return jsonResponse({ detail: "Analytics unavailable in this frozen snapshot" }, 503);
    }
    if (url.includes("/api/")) return jsonResponse({ detail: "No API in stories — fetch stubbed" }, 404);
    return original.call(window, input, init);
  }) as typeof fetch;
  return () => {
    window.fetch = original;
  };
}

/** Actions mutate a local leg signal and record the last call for the specimen. */
export function legEditorFixture(initial: OptionLeg[]) {
  const [legs, setLegs] = createSignal<OptionLeg[]>(initial);
  const [last, setLast] = createSignal("no action yet");
  const store: LegEditorStore = {
    updateLeg: (id, patch) => {
      setLast(`updateLeg ${id}`);
      setLegs((current) => current.map((leg) => (leg.id === id ? { ...leg, ...patch } : leg)));
    },
    removeLeg: (id) => {
      setLast(`removeLeg ${id}`);
      setLegs((current) => current.filter((leg) => leg.id !== id));
    },
    addLeg: (leg) => {
      setLast(`addLeg ${leg.strike}${leg.right}`);
      setLegs((current) => [...current, { ...leg, id: `leg-added-${current.length + 1}` }]);
    },
  };
  return { legs, last, store };
}

export function strategyPickerFixture() {
  const [applied, setApplied] = createSignal("no preset applied");
  const store: StrategyPickerStore = {
    applyPreset: (input) => setApplied(`${input.name} → ${input.legs.length} legs`),
  };
  return { applied, store };
}

export function ActionReadout(props: { value: string }): JSX.Element {
  return (
    <Text size="xs" c="muted" className="font-mono tabular-nums">
      {props.value}
    </Text>
  );
}

/** Dark theme without persistence; width bound stands in for a viewport. */
export function Specimen(props: {
  width?: number;
  height?: number;
  children: JSX.Element;
}): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        data-testid={`story-ws-canvas-${props.width ?? DESKTOP}`}
        style={{
          width: `${props.width ?? DESKTOP}px`,
          "max-width": "100%",
          "min-width": 0,
          ...(props.height != null ? { height: `${props.height}px` } : {}),
          background: palette.SURFACE,
        }}
      >
        {props.children}
      </Box>
    </UIProvider>
  );
}

/** ReplayPanel calls `useNavigate()`; a no-op navigator keeps it router-free. */
const NO_ROUTER = { navigatorFactory: () => () => undefined };

export function RouterFallback(props: { children: JSX.Element }): JSX.Element {
  return <RouterContext.Provider value={NO_ROUTER as never}>{props.children}</RouterContext.Provider>;
}
