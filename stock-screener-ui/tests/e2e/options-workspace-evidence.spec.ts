/**
 * Route-level screenshot evidence for the unified options workspace (`/options`).
 *
 * State matrix — one test per state, both viewports inside that test:
 *   build-loaded   · loaded chain + a two-leg spread built by clicking strikes  · 1600×1000, 390×844
 *   strategy-picker· template catalogue visible in the left rail               · 1600×1000, 390×844
 *   order          · ticket filled for the selected leg, never submitted        · 1600×1000, 390×844
 *   positions      · paper book with one open NIFTY spread                     · 1600×1000, 390×844
 *   replay         · loaded dry-run preview with frames, scrubber and Greeks   · 1600×1000, 390×844
 *   replay-no-session · sessions [] → workspace empty state (no self-link CTA)  · 1600×1000, 390×844
 *   analytics      · skew/smile from a mocked NIFTY analytics payload          · 1600×1000, 390×844
 *   loading        · chain held open until the loading surface is captured     · 1600×1000, 390×844
 *   error          · chain 500 + visible Retry action                          · 1600×1000, 390×844
 *   empty          · chain 200 with zero strikes                               · 1600×1000, 390×844
 *   build-heatmap  · P&L heatmap cells + LOSS/FLAT/PROFIT key (no runtime err) · 1600×1000, 390×844
 *   build-table    · P&L table with priced cells                               · 1600×1000, 390×844
 *   replay-path    · replay P&L path chart + compact controls                  · 1600×1000, 390×844
 *   replay-controls· playback + SPOT RANGE / IV controls, both viewports      · 1600×1000, 390×844
 *   analytics-iv   · term structure + strike×expiry IV surface                · 1600×1000, 390×844
 *   analytics-positioning · probability cone + scenario metrics               · 1600×1000, 390×844
 *   positions-closed · CLOSED book filter with a realised position             · 1600×1000, 390×844
 *   template-applied · Long Strangle priced from the chain before bounds      · 1600×1000, 390×844
 *
 * Mocked endpoints (reason: broker OAuth is unavailable in E2E, and the live
 * Upstox chain cannot produce the frozen as-of/statuses this evidence needs):
 *   - GET /api/options/underlying/NIFTY — setupOptionsMocks covers only the
 *     plural /underlyings and /expiries routes, which this container never calls.
 *     Local fulfilment supplies spot 24,150, expiry 2026-12-03, lot 75, tick 0.05.
 *   - GET /api/options/chain/NIFTY?expiry=2026-12-03 — locally overridden with a
 *     frozen NIFTY chain so loaded/loading/error/empty are deterministic.
 *   - GET /api/options/analytics/NIFTY?expiries=… — not in setupOptionsMocks;
 *     the Analytics tab calls it on first show.
 *   - GET /api/options-paper/positions — not in setupOptionsMocks; the Positions
 *     tab fetches the open book on mount.
 *   - GET /api/options-paper/replay/sessions — the replay tab now resolves its
 *     entry time only from a recorded session; a deterministic chain10s session
 *     on 2026-12-03 is supplied. The no-session state returns [].
 *   - POST /api/options-paper/orders — answered only for `dryRun: true`; the
 *     preview is built from the parsed request body (underlying, expiry, legs,
 *     entryTs), never from a fixed sample. A non-dry-run body is a spec failure
 *     and is rejected with 500, so no position can be published by a capture.
 *   - App-shell auth/news/ticker/screener calls use setupApiMocks +
 *     loginAsTestUser, as in the other evidence specs.
 *   - GET /api/options-paper/replay/{id} is not called: replay uses the dry-run
 *     preview path, not a committed position id.
 *
 * Shape mismatch accommodated: the workspace pending order carries action/opt/
 * strike/lots (and instrumentKey) but no per-leg premium, so the preview mock
 * fills any absent premium from the same frozen chain fixture the strikes were
 * clicked from. A request-supplied premium always wins.
 *
 * Deterministic as-of: 2026-11-26T11:20:00+05:30, spot 24,150 index points,
 * expiry 2026-12-03 (7 DTE — the hero Today/Target curves need actual DTE > 0), 50-point strike ladder, premiums in ₹/unit,
 * open interest in contracts, IV in vol points (%), greeks per unit, P&L in ₹,
 * lot size 75. No live prices and no broker token are used.
 *
 * This spec writes PNGs only. The main agent owns the manifest and recaptures
 * the whole matrix after every UI lane reports VISUAL FREEZE.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import {
  loginAsTestUser,
  setupApiMocks,
  setupOptionsMocks,
} from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import { waitForSettled } from "./helpers/evidenceFast";

const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";
const REPO_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const EVIDENCE_DIR = process.env.OPTIONS_WORKSPACE_EVIDENCE_DIR
  ? path.resolve(process.env.OPTIONS_WORKSPACE_EVIDENCE_DIR)
  : path.join(REPO_ROOT, "docs", "screenshots", "options-workspace");

const VIEWPORTS = [
  { width: 1600, height: 1000 },
  { width: 390, height: 844 },
] as const;

const EXPIRY = "2026-12-03";
/** Mirrors dataRead.expiryLabel(iso, null) — unpadded day, e.g. `3 DEC` for EXPIRY. */
function expiryShortLabel(iso: string): string {
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const [, month, day] = iso.split("-");
  return `${Number(day)} ${months[Number(month) - 1] ?? month}`;
}
const EXPIRY_SHORT = expiryShortLabel(EXPIRY);
/** `03 Dec` segment of the replay chip's fmtDay text (ICU comma placement varies by host). */
const EXPIRY_MONTH = EXPIRY_SHORT.split(" ")[1];
const EXPIRY_DAY_MONTH = `${EXPIRY.slice(8, 10)} ${EXPIRY_MONTH.charAt(0)}${EXPIRY_MONTH.slice(1).toLowerCase()}`;
const AS_OF = "2026-11-26T11:20:00+05:30";
const SPOT = 24_150;
const LOT_SIZE = 75;
const TICK_SIZE = 0.05;

type WorkspaceView = "build" | "positions" | "replay" | "analytics";
type ChainMode = "ready" | "loading" | "error" | "empty";

interface WorkspaceControl {
  mode: ChainMode;
  /** While set, the chain route holds its response open (loading state capture). */
  hold: Promise<void> | null;
  release: (() => void) | null;
  sessions: "recorded" | "none";
  /** Every POST body seen by the spec; replay captures must be dry runs only. */
  orderBodies: Array<Record<string, unknown>>;
  /** Console errors + uncaught exceptions, collected for the heatmap guard. */
  consoleErrors: string[];
}

interface QuoteSeed {
  ltp: number;
  oi: number;
  iv: number;
  delta: number;
}

const CHAIN_SEED: ReadonlyArray<{ strike: number; ce: QuoteSeed; pe: QuoteSeed }> = [
  { strike: 23_950, ce: { ltp: 210.5, oi: 12_000, iv: 19.8, delta: 0.92 }, pe: { ltp: 4.2, oi: 34_000, iv: 21.4, delta: -0.05 } },
  { strike: 24_000, ce: { ltp: 165.3, oi: 18_000, iv: 19.5, delta: 0.87 }, pe: { ltp: 7.6, oi: 42_000, iv: 21.0, delta: -0.08 } },
  { strike: 24_050, ce: { ltp: 124.8, oi: 25_000, iv: 19.2, delta: 0.78 }, pe: { ltp: 12.4, oi: 51_000, iv: 20.6, delta: -0.14 } },
  { strike: 24_100, ce: { ltp: 92.5, oi: 34_000, iv: 18.9, delta: 0.63 }, pe: { ltp: 19.8, oi: 64_000, iv: 20.1, delta: -0.28 } },
  { strike: 24_150, ce: { ltp: 66.4, oi: 42_000, iv: 18.6, delta: 0.52 }, pe: { ltp: 31.5, oi: 72_000, iv: 19.8, delta: -0.42 } },
  { strike: 24_200, ce: { ltp: 46.5, oi: 38_000, iv: 18.4, delta: 0.37 }, pe: { ltp: 46.5, oi: 68_000, iv: 19.5, delta: -0.55 } },
  { strike: 24_250, ce: { ltp: 31.2, oi: 29_000, iv: 18.3, delta: 0.26 }, pe: { ltp: 67.4, oi: 55_000, iv: 19.7, delta: -0.68 } },
  { strike: 24_300, ce: { ltp: 19.8, oi: 21_000, iv: 18.5, delta: 0.18 }, pe: { ltp: 94.6, oi: 41_000, iv: 20.0, delta: -0.79 } },
  { strike: 24_350, ce: { ltp: 12.4, oi: 15_000, iv: 18.8, delta: 0.12 }, pe: { ltp: 126.5, oi: 30_000, iv: 20.4, delta: -0.87 } },
];

function contract(right: "CE" | "PE", strike: number, quote: QuoteSeed) {
  return {
    instrument_key: `NSE_FO|NIFTY26NOV${strike}${right}`,
    trading_symbol: `NIFTY26NOV${strike}${right}`,
    strike_price: strike,
    expiry: EXPIRY,
    instrument_type: right,
    lot_size: LOT_SIZE,
    tick_size: TICK_SIZE,
    market_data: {
      ltp: quote.ltp,
      oi: quote.oi,
      prev_oi: Math.round(quote.oi * 0.92),
      volume: 8_000 + (strike % 7) * 500,
      bid_price: Math.round((quote.ltp - 0.25) * 100) / 100,
      ask_price: Math.round((quote.ltp + 0.25) * 100) / 100,
    },
    option_greeks: {
      delta: quote.delta,
      gamma: 0.0018,
      theta: -4.2,
      vega: 11.5,
      iv: quote.iv,
      pop: 0.48,
    },
    sentiment: { type: "Long Buildup", color: "green", label: "LB" },
  };
}

function chainBody() {
  const chain = CHAIN_SEED.map((row) => ({
    strike: row.strike,
    ce: contract("CE", row.strike, row.ce),
    pe: contract("PE", row.strike, row.pe),
  }));
  const totalCeOi = chain.reduce((sum, row) => sum + row.ce.market_data.oi, 0);
  const totalPeOi = chain.reduce((sum, row) => sum + row.pe.market_data.oi, 0);
  return {
    status: "ok",
    underlying: "NIFTY",
    expiry: EXPIRY,
    spot: SPOT,
    // Hero day-change segment (toolbar `options-toolbar-spot-change`); the
    // chain normalizer reads the top-level snake_case field.
    spot_change_pct: 0.42,
    timestamp: AS_OF,
    summary: {
      pcr: Number((totalPeOi / totalCeOi).toFixed(3)),
      max_pain: SPOT,
      expected_move: { upper: 24_420, lower: 23_880, range: 270 },
      total_ce_oi: totalCeOi,
      total_pe_oi: totalPeOi,
      // AS_OF 2026-11-26 → EXPIRY 2026-12-03 is 7 calendar days.
      dte: 7,
      atm_iv: 18.6,
    },
    chain,
    levels: {
      spot: SPOT,
      step: 50,
      thin: false,
      call_wall: { strike: 24_250, side: "above", strength: 0.62, oi: 29_000 },
      put_wall: { strike: 24_100, side: "below", strength: 0.58, oi: 64_000 },
      max_pain: { strike: SPOT, side: "at", strength: 0.5, payout: 1_850 },
      gex: {
        support: { strike: 24_050, side: "below", strength: 0.45, net_gex: 0.8 },
        resistance: { strike: 24_300, side: "above", strength: 0.55, net_gex: -1.1 },
        flip: SPOT,
        regime: "short",
        degraded: false,
      },
    },
  };
}

const UNDERLYING_BODY = {
  symbol: "NIFTY",
  exchange: "NSE_INDEX",
  fno: true,
  instrument_key: "NSE_INDEX|Nifty 50",
  spot: SPOT,
  default_expiry: EXPIRY,
  market_state: "closed",
  expiries: [
    // Toolbar DTE reads this listing field (expiryMeta().dteDays in the
    // container), not the chain summary: 2026-11-26 → 2026-12-03 is 7d.
    { date: EXPIRY, weekly: true, dte_days: 7, lot_size: LOT_SIZE, tick_size: TICK_SIZE },
    { date: "2026-12-31", weekly: false, dte_days: 35, lot_size: LOT_SIZE, tick_size: TICK_SIZE },
  ],
};

function analyticsBody() {
  const strikes = [23_950, 24_050, 24_150, 24_250, 24_350];
  /** Three real expiries: a term structure needs >=2 points and the surface
   *  heatmap needs more than one row to be more than a single stripe. */
  const ladder = [
    { date: EXPIRY, dte: 7, shift: 0 },
    { date: "2026-12-10", dte: 14, shift: 0.6 },
    { date: "2026-12-17", dte: 21, shift: 1.2 },
  ];
  const ivFor = (shift: number) =>
    strikes.map((strike, index) => {
      const off = Math.abs(strike - SPOT) / 100;
      const delta = Number(Math.max(0.05, 0.62 - index * 0.14).toFixed(2));
      return {
        strike,
        ceIv: Number((18.6 + shift + off * 0.3).toFixed(2)),
        peIv: Number((19.1 + shift + off * 0.4).toFixed(2)),
        ceDelta: delta,
        peDelta: -delta,
        ceOi: 12_000 + index * 8_000,
        peOi: 34_000 - index * 5_000,
      };
    });
  return {
    symbol: "NIFTY",
    spot: SPOT,
    asOf: AS_OF,
    quotesLive: false,
    marketState: "closed",
    sessionDate: EXPIRY,
    warnings: [],
    expiries: ladder.map(({ date, dte, shift }, index) => ({
      date,
      dteDays: dte,
      spot: SPOT,
      atmIv: Number((18.6 + shift).toFixed(2)),
      metrics: { rr25: -1.8, fly25: 0.4, slope: -0.03, r2: 0.93, n: strikes.length * 2 },
      iv: ivFor(shift),
      ...(index === 0
        ? {
            levels: {
              call_wall: { strike: 24_250, side: "above", strength: 0.62 },
              put_wall: { strike: 24_100, side: "below", strength: 0.58 },
              max_pain: { strike: SPOT, side: "at", strength: 0.5 },
              gex: {
                support: { strike: 24_050, side: "below", strength: 0.45 },
                resistance: { strike: 24_300, side: "above", strength: 0.55 },
                fuel_up: null,
                fuel_down: null,
              },
            },
          }
        : {}),
    })),
    term: ladder.map(({ dte, shift }) => ({
      dte,
      atmIv: Number((18.6 + shift).toFixed(2)),
      rr25: -1.8,
      bf25: 0.4,
    })),
    surface: {
      strikes,
      expiries: ladder.map(({ date }) => date),
      iv: ladder.map(({ shift }) => ivFor(shift).map((row) => row.ceIv)),
      missing: ladder.map(() => strikes.map(() => false)),
    },
    probability: {
      model: "flat-vol-lognormal",
      flat_pop: 0.48,
      skew_pop: 0.46,
      expected_pnl: 0,
      sigma: 118,
      density: strikes.map((strike, index) => ({
        spot: strike,
        prob: Number((0.06 + Math.exp(-Math.pow(index - 2, 2) / 3) * 0.12).toFixed(4)),
      })),
      quantiles: { p05: 23_880, p25: 24_050, p50: SPOT, p75: 24_280, p95: 24_420 },
      cone: [{ dte: 0, p05: 23_880, p25: 24_050, p50: SPOT, p75: 24_280, p95: 24_420 }],
    },
  };
}

/**
 * One open 24100/24200 CE debit spread: 46 × 75 = ₹6,900 debit, ₹8,100 max
 * profit, ₹6,900 max loss, ₹24,146 breakeven; premiums ₹/unit and P&L ₹.
 */
function positionsBody() {
  return {
    status: "ok",
    positions: [
      {
        id: 1,
        uuid: "11111111-1111-4111-8111-111111111111",
        user_id: 1,
        source: "live",
        status: "open",
        underlying: "NIFTY",
        expiry: EXPIRY,
        name: "NIFTY 24100/24200 CE bull call spread",
        entry_ts: "2026-11-26T09:45:00+05:30",
        entry_spot: SPOT,
        lots: 2,
        net_debit: 6_900,
        costs_est: 120,
        max_profit: 8_100,
        max_loss: 6_900,
        breakevens: [24_146],
        unrealized_pnl: 2_100,
        total_pnl: 2_100,
        realized_pnl: 0,
        mark_spot: SPOT,
        mark_ts: AS_OF,
        dte: 7,
        created_at: "2026-11-26T09:45:00+05:30",
        updated_at: AS_OF,
        legs: [
          {
            id: 1,
            position_id: 1,
            action: "BUY",
            opt_type: "CE",
            strike: 24_100,
            lots: 2,
            qty: 2,
            instrument_key: "NSE_FO|NIFTY26NOV24100CE",
            entry_ts: "2026-11-26T09:45:00+05:30",
            entry_premium: 92.5,
            mark_premium: 100.5,
            mark_ts: AS_OF,
          },
          {
            id: 2,
            position_id: 1,
            action: "SELL",
            opt_type: "CE",
            strike: 24_200,
            lots: 2,
            qty: 2,
            instrument_key: "NSE_FO|NIFTY26NOV24200CE",
            entry_ts: "2026-11-26T09:45:00+05:30",
            entry_premium: 46.5,
            mark_premium: 40.5,
            mark_ts: AS_OF,
          },
        ],
      },
      {
        id: 2,
        uuid: "22222222-2222-4222-8222-222222222222",
        user_id: 1,
        source: "live",
        status: "closed",
        underlying: "NIFTY",
        expiry: EXPIRY,
        name: "NIFTY 24200 PE long (closed)",
        entry_ts: "2026-11-26T10:05:00+05:30",
        entry_spot: SPOT,
        lots: 1,
        net_debit: 3_487.5,
        costs_est: 30,
        max_profit: 24_150,
        max_loss: 3_487.5,
        breakevens: [24_246.5],
        unrealized_pnl: 0,
        total_pnl: 862.5,
        realized_pnl: 862.5,
        mark_spot: SPOT,
        mark_ts: AS_OF,
        dte: 7,
        close_reason: "Target hit",
        closed_at: "2026-11-26T14:10:00+05:30",
        created_at: "2026-11-26T10:05:00+05:30",
        updated_at: AS_OF,
        legs: [
          {
            id: 3,
            position_id: 2,
            action: "BUY",
            opt_type: "PE",
            strike: 24_200,
            lots: 1,
            qty: 1,
            instrument_key: "NSE_FO|NIFTY26NOV24200PE",
            entry_ts: "2026-11-26T10:05:00+05:30",
            entry_premium: 46.5,
            mark_premium: 58,
            mark_ts: AS_OF,
          },
        ],
      },
    ],
  };
}

interface PreviewLeg {
  action: "BUY" | "SELL";
  opt: "CE" | "PE";
  strike: number | string;
  lots: number;
  premium?: number;
  instrumentKey?: string;
}

interface PreviewRequest {
  underlying: string;
  expiry: string;
  source: string;
  entryTs?: string;
  dryRun?: boolean;
  legs: PreviewLeg[];
}

function premiumFor(strike: number | string, opt: "CE" | "PE"): number {
  const row = CHAIN_SEED.find((candidate) => candidate.strike === Number(strike));
  const premium = row?.[opt === "CE" ? "ce" : "pe"].ltp;
  if (typeof premium !== "number" || !Number.isFinite(premium)) {
    throw new Error(`No fixture premium for ${strike} ${opt}`);
  }
  return premium;
}

function markFor(premium: number, opt: "CE" | "PE", strike: number, spot: number): number {
  const slope = Math.min(0.92, Math.max(0.08, 0.5 + (opt === "PE" ? strike - spot : spot - strike) / 200));
  const shift = (spot - SPOT) * slope;
  return Math.round(Math.max(0.5, opt === "CE" ? premium + shift : premium - shift) * 100) / 100;
}

/** Mirrors the POST body; only premiums absent from it come from the chain fixture. */
function previewFrom(body: PreviewRequest) {
  if (!Array.isArray(body.legs) || body.legs.length === 0) {
    throw new Error("Dry-run preview request has no legs");
  }
  const legs = body.legs.map((leg) => ({
    action: leg.action === "SELL" ? "SELL" : "BUY",
    opt: leg.opt === "PE" ? "PE" : "CE",
    strike: Number(leg.strike),
    lots: Number(leg.lots),
    qty: Number(leg.lots) * LOT_SIZE,
    entryPremium:
      typeof leg.premium === "number" && Number.isFinite(leg.premium) && leg.premium > 0
        ? leg.premium
        : premiumFor(leg.strike, leg.opt === "PE" ? "PE" : "CE"),
  }));
  const netDebit = Math.round(
    legs.reduce(
      (sum, leg) => sum + (leg.action === "BUY" ? 1 : -1) * leg.entryPremium * leg.qty,
      0,
    ) * 100,
  ) / 100;
  const costs = 120;
  const times = [
    `${EXPIRY}T09:47:00+05:30`,
    `${EXPIRY}T10:15:00+05:30`,
    `${EXPIRY}T11:20:00+05:30`,
    `${EXPIRY}T14:30:00+05:30`,
  ];
  const spots = [24_138.4, 24_150, 24_162.8, 24_148.2];
  const frames = times.map((t, index) => {
    const spot = spots[index];
    const marks: Record<string, number> = {};
    let grossPnl = 0;
    for (const leg of legs) {
      const mark = markFor(leg.entryPremium, leg.opt, leg.strike, spot);
      marks[`${leg.strike}-${leg.opt}`] = mark;
      grossPnl += (leg.action === "BUY" ? 1 : -1) * (mark - leg.entryPremium) * leg.qty;
    }
    const netPnl = Math.round((grossPnl - costs) * 100) / 100;
    return {
      t,
      spot,
      marks,
      priced: true,
      gross_pnl: Math.round(grossPnl * 100) / 100,
      net_pnl: netPnl,
      net_debit: netDebit,
      equity: Math.round((netDebit + netPnl) * 100) / 100,
    };
  });

  const payoffSpots = CHAIN_SEED.map((row) => row.strike);
  const payoffAt = (spot: number) =>
    Math.round(
      legs.reduce((sum, leg) => {
        const intrinsic =
          leg.opt === "CE" ? Math.max(0, spot - leg.strike) : Math.max(0, leg.strike - spot);
        return sum + (leg.action === "BUY" ? 1 : -1) * leg.qty * (intrinsic - leg.entryPremium);
      }, 0) * 100,
    ) / 100;
  const payoffs = payoffSpots.map(payoffAt);
  const breakevens: number[] = [];
  for (let index = 1; index < payoffs.length; index += 1) {
    const before = payoffs[index - 1];
    const after = payoffs[index];
    if ((before < 0 && after > 0) || (before > 0 && after < 0)) {
      const weight = Math.abs(before) / (Math.abs(before) + Math.abs(after));
      breakevens.push(
        Math.round((payoffSpots[index - 1] + weight * (payoffSpots[index] - payoffSpots[index - 1])) * 100) / 100,
      );
    }
  }
  const last = frames[frames.length - 1];

  return {
    dry_run: true,
    position: null,
    replay: {
      position_id: null,
      underlying: String(body.underlying).toUpperCase(),
      expiry: String(body.expiry).slice(0, 10),
      source: "replay",
      frames,
      legs,
      net_debit: netDebit,
      summary: {
        realized: 0,
        unrealized: last.net_pnl,
        total: last.net_pnl,
        max_drawdown: Math.min(0, ...frames.map((frame) => frame.net_pnl)),
        costs,
      },
      coverage: { frames: frames.length, first: frames[0].t, last: last.t, gaps: 0 },
      payoff: { spots: payoffSpots, expiry: payoffs },
      breakevens,
      max_profit: Math.max(...payoffs),
      max_loss: Math.min(...payoffs),
      skipped: null,
    },
  };
}

function gate(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function setupWorkspaceMocks(page: Page, control: WorkspaceControl): Promise<void> {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupOptionsMocks(page);

  // Every navigation starts from the same store, even when two viewport arms
  // share one isolated Playwright page.
  await page.addInitScript(() => {
    localStorage.removeItem("options.workspace.v1");
    localStorage.removeItem("options.workspace.migrated.v1");
  });

  // Registered after the shared mocks so these frame-specific routes win.
  await page.route(apiRoute("options/underlying/**"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(UNDERLYING_BODY),
    });
  });

  await page.route(apiRoute("options/chain/**"), async (route) => {
    if (control.hold) await control.hold;
    const status = control.mode === "error" ? 500 : 200;
    const body =
      control.mode === "error"
        ? { detail: { code: "upstream_unavailable", detail: "Chain upstream unavailable" } }
        : control.mode === "empty"
          ? { ...chainBody(), chain: [] }
          : chainBody();
    try {
      await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    } catch {
      // A navigation between viewport arms can cancel a held response.
    }
  });

  await page.route(apiRoute("options/analytics/**"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(analyticsBody()),
    });
  });

  await page.route(apiRoute("options-paper/positions"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(positionsBody()),
    });
  });

  await page.route(apiRoute("options-paper/replay/sessions"), async (route) => {
    const sessions = control.sessions === "none"
      ? []
      : [
          {
            underlying: "NIFTY",
            expiry: EXPIRY,
            date: EXPIRY,
            source: "chain10s",
            frames: 4,
          },
        ];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions }),
    });
  });

  await page.route(apiRoute("options-paper/orders"), async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    control.orderBodies.push(body);
    if (body.dryRun !== true) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Evidence spec rejects non-dry-run orders" }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(previewFrom(body as unknown as PreviewRequest)),
    });
  });
}

const REPORTED_OUTSIDE_SCROLLERS = new Set<string>();

/** Page-level overflow guard for 390: document must not scroll sideways and
 * the options workspace must own exactly one top-level vertical scroller. The
 * app shell's own scrollers live outside the route and are reported, not gated. */
async function assertNarrowLayout(page: Page): Promise<void> {
  const layout = await page.evaluate(() => {
    const describe = (element: Element) => {
      const testId = element.getAttribute("data-testid");
      const tag = element.tagName.toLowerCase();
      const id = element.id ? `#${element.id}` : "";
      const classes = (element.getAttribute("class") ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 4);
      const className = classes.length ? `.${classes.join(".")}` : "";
      return {
        tag,
        id: id || null,
        class: className || null,
        label: testId ?? `${tag}${id}${className}`,
      };
    };
    const doc = document.documentElement;
    const topLevelScrollers = Array.from(document.querySelectorAll("body *")).filter((element) => {
      const style = getComputedStyle(element);
      if (style.overflowY !== "auto" && style.overflowY !== "scroll") return false;
      for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const parentStyle = getComputedStyle(parent);
        if (parentStyle.overflowY === "auto" || parentStyle.overflowY === "scroll") return false;
      }
      return true;
    });
    const pageScrollers: ReturnType<typeof describe>[] = [];
    const outsideScrollers: ReturnType<typeof describe>[] = [];
    for (const element of topLevelScrollers) {
      // The route root is `display: contents`, but closest() still scopes it.
      if (element.closest('[data-testid="options-workspace-page"]')) {
        pageScrollers.push(describe(element));
      } else {
        outsideScrollers.push(describe(element));
      }
    }
    const content = document.querySelector('[data-testid="options-workspace-content"]');
    return {
      viewportWidth: window.innerWidth,
      docScrollWidth: doc.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      pageScrollers,
      outsideScrollers,
      contentOverflowY: content ? getComputedStyle(content).overflowY : "missing",
    };
  });

  for (const scroller of layout.outsideScrollers) {
    const key = JSON.stringify(scroller);
    if (!REPORTED_OUTSIDE_SCROLLERS.has(key)) {
      REPORTED_OUTSIDE_SCROLLERS.add(key);
      console.info(`[options-workspace-evidence] outside-route scroll container (ignored): ${key}`);
    }
  }

  expect(layout.docScrollWidth, "document must not overflow horizontally at 390").toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.bodyScrollWidth, "body must not overflow horizontally at 390").toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.contentOverflowY, "shell content is the page scroll container").toBe("auto");
  expect(
    layout.pageScrollers.map((scroller) => scroller.label),
    "exactly one vertical scroll container inside the options workspace; extra ones are real nesting bugs",
  ).toEqual(["options-workspace-content"]);
}

async function assertShell(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="options-workspace-page"]')).toHaveCount(1);
  await expect(page.getByTestId("options-workspace-shell")).toBeVisible();
  await expect(page.getByTestId("options-view-tabs")).toBeVisible();
  // Segmented underlying tabs + expiry select live in the hero toolbar on
  // every view (the old underlying Select is gone).
  await expect(page.getByTestId("workspace-underlying-tab-NIFTY")).toBeVisible();
  await expect(page.getByTestId("workspace-expiry-select")).toBeVisible();
}

interface ChartPaintState {
  painted: boolean;
  reason: "painted" | "no-canvas" | "size-only" | "no-2d" | "tainted" | "no-pixels";
  canvasCount: number;
  rootRect: { x: number; y: number; width: number; height: number } | null;
  canvasRect: { x: number; y: number; width: number; height: number } | null;
  sampled: number;
  nonTransparent: number;
  bright: number;
  contrast: number;
  stride: number;
  error: string | null;
}

interface ChartSampleArgs {
  id: string;
  key: string;
  allowSizeFallback: boolean;
}

/**
 * Size alone is not proof of paint: ECharts applies setOption on a later frame.
 * Sample the 2D canvas on a capped coarse grid and require real, lit pixels.
 */
async function expectChartPainted(
  page: Page,
  testId: string,
  allowSizeFallback = false,
): Promise<void> {
  const key = `__evidenceChartSample_${testId.replace(/[^a-zA-Z0-9_]/g, "_")}`;
  const sample = (args: ChartSampleArgs): boolean => {
    const round = (value: number) => Math.round(value * 10) / 10;
    const rectOf = (element: Element) => {
      const r = element.getBoundingClientRect();
      return { x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height) };
    };
    const root = document.querySelector(`[data-testid="${args.id}"]`);
    const rootRect = root ? rectOf(root) : null;
    const canvases = root ? Array.from(root.querySelectorAll("canvas")) : [];
    const sized = canvases.find((canvas) => {
      const r = canvas.getBoundingClientRect();
      return r.width > 100 && r.height > 80;
    });
    const canvas = sized ?? canvases[0] ?? null;
    const state: ChartPaintState = {
      painted: false,
      reason: canvases.length === 0 ? "no-canvas" : "no-2d",
      canvasCount: canvases.length,
      rootRect,
      canvasRect: canvas ? rectOf(canvas) : null,
      sampled: 0,
      nonTransparent: 0,
      bright: 0,
      contrast: 0,
      stride: 0,
      error: null,
    };
    const samples = window as unknown as Record<string, ChartPaintState>;

    if (!canvas) {
      if (args.allowSizeFallback && rootRect && rootRect.width > 100 && rootRect.height > 80) {
        state.painted = true;
        state.reason = "size-only";
      }
      samples[args.key] = state;
      return state.painted;
    }

    let context: CanvasRenderingContext2D | null = null;
    try {
      context = canvas.getContext("2d");
    } catch (error) {
      state.error = String(error);
      samples[args.key] = state;
      return false;
    }
    if (!context) {
      samples[args.key] = state;
      return false;
    }

    const width = canvas.width || Math.max(1, Math.round(state.canvasRect?.width ?? 1));
    const height = canvas.height || Math.max(1, Math.round(state.canvasRect?.height ?? 1));
    // Cap the work: ~6k sampled pixels regardless of a 1600px-wide canvas.
    const stride = Math.max(1, Math.ceil(Math.sqrt((width * height) / 6_000)));
    state.stride = stride;
    try {
      const pixels = context.getImageData(0, 0, width, height).data;
      let sampled = 0;
      let nonTransparent = 0;
      let bright = 0;
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (let y = 0; y < height; y += stride) {
        for (let x = 0; x < width; x += stride) {
          const offset = (y * width + x) * 4;
          sampled += 1;
          if (pixels[offset + 3] === 0) continue;
          nonTransparent += 1;
          const sum = pixels[offset] + pixels[offset + 1] + pixels[offset + 2];
          if (sum > 60) bright += 1;
          min = Math.min(min, sum);
          max = Math.max(max, sum);
        }
      }
      state.sampled = sampled;
      state.nonTransparent = nonTransparent;
      state.bright = bright;
      state.contrast = nonTransparent > 0 ? max - min : 0;
      state.painted = nonTransparent >= 20 && bright >= 20;
      state.reason = state.painted ? "painted" : "no-pixels";
    } catch (error) {
      state.reason = "tainted";
      state.error = String(error);
    }
    samples[args.key] = state;
    return state.painted;
  };

  const args: ChartSampleArgs = { id: testId, key, allowSizeFallback };
  await expect(page.locator(`[data-testid="${testId}"]`)).toBeVisible();
  try {
    await page.waitForFunction(sample, args, { polling: 250, timeout: 20_000 });
  } catch {
    await page.evaluate(sample, args).catch(() => undefined);
    const state = await page.evaluate(
      (sampleKey) => (window as unknown as Record<string, ChartPaintState>)[sampleKey] ?? null,
      key,
    );
    throw new Error(
      `canvas exists but never painted pixels (${testId}): ${JSON.stringify(state)}`,
    );
  }
}

interface CaptureStateOptions {
  state: string;
  view: WorkspaceView;
  ready: string;
  verify?: (page: Page, width: number) => Promise<void>;
  beforeGoto?: () => void;
  afterCapture?: () => void;
}

async function captureState(page: Page, options: CaptureStateOptions): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  for (const { width, height } of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    options.beforeGoto?.();
    await page.goto(
      `/options?underlying=NIFTY&expiry=${EXPIRY}&view=${options.view}`,
      { waitUntil: "domcontentloaded" },
    );
    await assertShell(page);
    await waitForSettled(page, options.ready);
    await options.verify?.(page, width);
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, `options-workspace-${options.state}-${width}.png`),
      fullPage: false,
    });
    options.afterCapture?.();
  }
}

/**
 * Narrow-ladder quote pick at 390 via its native button. At 390 the ladder
 * viewport (`chain-narrow-scroll`, 304px) overflows the right slot's 628px
 * row and lower rows paint underneath the strategy picker (left slot,
 * order-3): pointer clicks there are intercepted at every outer-scroll
 * position, and the inner ladder has no scroll range in this fixture
 * (scrollHeight == clientHeight). Keyboard activation (focus + Enter) is
 * the remaining visible-control path to the same button.
 */
async function clickNarrowQuote(page: Page, strike: number): Promise<void> {
  const quote = page.getByTestId(`chain-narrow-${strike}-last`);
  await expect(quote).toBeVisible();
  await quote.focus();
  await expect(quote).toBeFocused();
  await page.keyboard.press("Enter");
}

async function pickSpread(page: Page, width: number): Promise<void> {
  if (width === 390) {
    // Narrow ladder (OptionChainGrid `chain-grid-narrow`, md:hidden): one
    // side at a time via `chain-side-PE/CE`, quote testids drop the side
    // (`chain-narrow-<strike>-last`). The wide `chain-<strike>-PE-last`
    // buttons exist in the DOM but are hidden below md.
    await expect(page.getByTestId("chain-side-PE")).toBeVisible();
    await page.getByTestId("chain-side-PE").click();
    await expect(page.getByTestId("chain-side-PE")).toHaveAttribute("aria-pressed", "true");
    await clickNarrowQuote(page, 24_100);
    await clickNarrowQuote(page, 24_200);
  } else {
    await expect(page.getByTestId("chain-24100-PE-last")).toBeVisible();
    await page.getByTestId("chain-24100-PE-last").click();
    await expect(page.getByTestId("chain-24200-PE-last")).toBeVisible();
    await page.getByTestId("chain-24200-PE-last").click();
  }
  const chips = page.locator('[data-testid^="leg-chip-"]');
  await expect(chips).toHaveCount(2);
  // Both picks are longs; short the lower strike to leave a defined-risk bear
  // put spread (long 24200 PE / short 24100 PE) for the payoff and preview.
  await chips.first().click();
  await page.getByTestId("leg-side-sell").click();
  await expect(page.getByTestId("leg-side-sell")).toHaveAttribute("aria-pressed", "true");
}

async function pickSingleLeg(page: Page, width: number): Promise<void> {
  if (width === 390) {
    // Narrow ladder defaults to CE, but select it explicitly so the pick
    // does not depend on the toggle's initial state.
    await expect(page.getByTestId("chain-side-CE")).toBeVisible();
    await page.getByTestId("chain-side-CE").click();
    await clickNarrowQuote(page, 24_150);
  } else {
    await expect(page.getByTestId("chain-24150-CE-last")).toBeVisible();
    await page.getByTestId("chain-24150-CE-last").click();
  }
  await expect(page.locator('[data-testid^="leg-chip-"]')).toHaveCount(1);
}

function evidenceTest(
  name: string,
  run: (page: Page, control: WorkspaceControl) => Promise<void>,
): void {
  test(name, async ({ page }) => {
    test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
    const control: WorkspaceControl = {
      mode: "ready",
      hold: null,
      release: null,
      sessions: "recorded",
      orderBodies: [],
      consoleErrors: [],
    };
    page.on("console", (message) => {
      // ECharts logs "Can't get DOM width or height" as a warning, not an
      // error. Collect both so the guard below cannot silently hide it.
      const type = message.type();
      if (type === "error" || type === "warning") {
        control.consoleErrors.push(`console ${type}: ${message.text()}`);
      }
    });
    page.on("pageerror", (error) => {
      control.consoleErrors.push(`pageerror: ${error.message}`);
    });
    await setupWorkspaceMocks(page, control);
    await run(page, control);
  });
}

/**
 * The heatmap used to throw `Heatmap must use with visualMap` and render a
 * blank canvas. Fail the capture on that exact runtime error (or ECharts'
 * zero-size warning) instead of hiding it behind a screenshot that only proves
 * pixels exist.
 */
function expectNoChartRuntimeError(control: WorkspaceControl): void {
  const fatal = control.consoleErrors.filter((entry) =>
    /heatmap must use with visualmap|can't get dom width or height/i.test(entry),
  );
  expect(fatal, `heatmap/ECharts runtime errors: ${fatal.join(" | ") || "none"}`).toEqual([]);
}

evidenceTest("build-loaded", async (page) => {
  await captureState(page, {
    state: "build-loaded",
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    verify: async (activePage, width) => {
      // Segmented underlying tabs replace the old underlying Select: switch
      // away and back before picking legs, so the captured frame is NIFTY.
      const niftyTab = activePage.getByTestId("workspace-underlying-tab-NIFTY");
      const bankTab = activePage.getByTestId("workspace-underlying-tab-BANKNIFTY");
      await expect(niftyTab).toHaveAttribute("aria-pressed", "true");
      await expect(bankTab).toHaveAttribute("aria-pressed", "false");
      await bankTab.click();
      await expect(bankTab).toHaveAttribute("aria-pressed", "true");
      await expect(activePage).toHaveURL(/underlying=BANKNIFTY&/);
      await niftyTab.click();
      await expect(niftyTab).toHaveAttribute("aria-pressed", "true");
      await expect(activePage).toHaveURL(/underlying=NIFTY&/);
      await expect(activePage.getByTestId("option-chain-grid")).toBeVisible();

      // Hero toolbar segments from the loaded chain frame.
      await expect(activePage.getByTestId("options-toolbar-spot")).toBeVisible();
      await expect(activePage.getByTestId("options-toolbar-spot-change")).toContainText("+0.42%");
      await expect(activePage.getByTestId("options-toolbar-expiry")).toContainText(EXPIRY_SHORT);
      await expect(activePage.getByTestId("options-toolbar-dte")).toContainText("7d");
      await expect(activePage.getByTestId("options-toolbar-iv")).toContainText("18.6%");

      await pickSpread(activePage, width);

      await expect(activePage.getByTestId("payoff-graph")).toBeVisible();
      // Multi-curve hero legend (Today / Target / Expiry) — needs IV + DTE > 0.
      await expect(activePage.getByTestId("payoff-legend")).toBeVisible();
      await expect(activePage.getByTestId("payoff-legend-today")).toBeVisible();
      await expect(activePage.getByTestId("payoff-legend-target")).toBeVisible();
      await expect(activePage.getByTestId("payoff-legend-expiry")).toBeVisible();
      await activePage.getByTestId("payoff-toggle-heatmap").click();
      await expect(activePage.getByTestId("payoff-heatmap-grid")).toBeVisible();
      await activePage.getByTestId("payoff-toggle-table").click();
      const cells = activePage.locator('[data-testid^="payoff-table-cell-"]');
      await expect(cells.first()).toBeVisible();
      const priced = await cells.evaluateAll(
        (nodes) => nodes.filter((node) => (node.textContent ?? "").trim() !== "—").length,
      );
      expect(priced, "payoff table must show priced cells from the fixture").toBeGreaterThan(0);

      // Max profit lives in the payoff hero strip; the footer RiskStrip grid
      // dedupes it via hideHeroStats, so `risk-max-profit-value` is not
      // rendered in the built workspace.
      await expect(activePage.getByTestId("payoff-hero-max-profit-value")).not.toHaveText("—");
      await expect(activePage.getByTestId("risk-breakevens-value")).toContainText("₹");
      await expect(activePage.getByTestId("risk-delta-value")).not.toHaveText("—");
      // Risk stats live in the payoff footer grid now — the standalone bottom
      // RiskStrip (and its bottom slot) is gone.
      await expect(activePage.getByTestId("payoff-risk-strip")).toBeVisible();
      await expect(
        activePage.getByTestId("payoff-risk-footer").getByTestId("payoff-risk-strip"),
      ).toBeVisible();
      await expect(activePage.getByTestId("risk-strip")).toHaveCount(0);
      await expect(activePage.getByTestId("options-workspace-bottom-slot")).toHaveCount(0);

      // Leave the default payoff chart in the captured frame.
      await activePage.getByTestId("payoff-toggle-payoff").click();
      await expect(activePage.getByTestId("payoff-graph")).toBeVisible();
      await expectChartPainted(activePage, "payoff-graph");
      await waitForSettled(activePage, '[data-testid="payoff-panel"]');
      // The 390 frame that proves the loaded chain is the chain itself: the
      // panel is taller than the 390 content window, so align its top (header
      // + strikes) rather than centring a single cell.
      if (width === 390) {
        await activePage.getByTestId("option-chain-grid").evaluate((el) => {
          const scroller = el.closest<HTMLElement>('[data-testid="options-workspace-content"]');
          if (!scroller) return;
          scroller.scrollTop +=
            el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        });
        await expect(activePage.getByTestId("chain-side-CE")).toBeVisible();
      }
    },
  });
});

evidenceTest("strategy-picker", async (page) => {
  await captureState(page, {
    state: "strategy-picker",
    view: "build",
    ready: '[data-testid="strategy-picker"]',
    verify: async (activePage, _width) => {
      const picker = activePage.getByTestId("strategy-picker");
      await expect(picker).toBeVisible();
      await expect(activePage.getByTestId("strategy-search")).toBeVisible();
      await expect(activePage.getByTestId("strategy-tier-single")).toBeVisible();
      await expect(activePage.getByTestId("strategy-tier-spread")).toBeVisible();
      await expect(activePage.getByTestId("strategy-tier-volatility")).toBeVisible();
      await expect(activePage.getByTestId("strategy-bull_call_spread")).toBeVisible();

      // Real catalogue: 11 dock presets + 3 premium extras (bull-put-spread,
      // bear-call-spread, long-strangle) = 14 buttons. Allow a small margin for
      // a future addition without drifting into an empty-tier assertion.
      const templates = picker.locator('button[aria-label^="Apply "]');
      expect(await templates.count(), "strategy catalogue must show real templates").toBeGreaterThanOrEqual(12);
      await expect(templates.first()).toBeVisible();
      await waitForSettled(activePage, '[data-testid="strategy-picker"]');
    },
  });
});

evidenceTest("order", async (page) => {
  await captureState(page, {
    state: "order",
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    verify: async (activePage, width) => {
      await pickSingleLeg(activePage, width);
      await expect(activePage.getByTestId("workspace-order-ticket")).toBeVisible();
      await expect(activePage.getByTestId("order-ticket-legs")).toBeVisible();

      const lots = activePage.getByTestId("order-lots-input");
      await lots.fill("2");
      await expect(lots).toHaveValue("2");
      const slippage = activePage.getByTestId("order-slippage-input");
      await slippage.fill("1");
      await expect(slippage).toHaveValue("1");
      await expect(activePage.getByTestId("order-estimate")).toContainText("₹");
      await expect(activePage.getByTestId("order-submit")).toBeEnabled();
      // Deliberately no submit: no paper order is booked by this spec.
      await waitForSettled(activePage, '[data-testid="workspace-order-ticket"]');
      await expectChartPainted(activePage, "payoff-graph");
      await expect(activePage.getByTestId("workspace-order-ticket")).toBeVisible();
    },
  });
});

evidenceTest("positions", async (page) => {
  await captureState(page, {
    state: "positions",
    view: "positions",
    ready: '[data-testid="workspace-positions"]',
    verify: async (activePage, width) => {
      await expect(activePage.getByTestId("positions-table")).toBeVisible();
      await expect(activePage.getByTestId("positions-row-1")).toBeVisible();
      await expect(activePage.getByTestId("positions-row-1")).toContainText("NIFTY");
      // "#id · booked" identity line under the underlying/expiry
      // (bookedLabel): desktop "#1 · 2026-11-26 09:45" (IST clock from
      // entry_ts 09:45), compact below 640px drops the year.
      await expect(activePage.getByTestId("positions-booked-1")).toContainText(
        width === 390 ? "#1 · 26 Nov 09:45" : "#1 · 2026-11-26 09:45",
      );
      await expect(activePage.getByTestId("positions-empty")).toHaveCount(0);
      await waitForSettled(activePage, '[data-testid="positions-table"]');
    },
  });
});

evidenceTest("replay", async (page, control) => {
  await captureState(page, {
    state: "replay",
    // Build first: the replay lookup needs legs before it can seed a preview.
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    beforeGoto: () => {
      control.sessions = "recorded";
      control.orderBodies = [];
    },
    verify: async (activePage, width) => {
      await pickSpread(activePage, width);
      await activePage.getByTestId("options-view-tab-replay").click();
      // Fail loudly if the container falls back to the no-session surface.
      await expect(activePage.getByTestId("workspace-replay-empty")).toHaveCount(0);
      await expect(activePage.getByTestId("options-replay-panel")).toBeVisible({ timeout: 20_000 });

      await expect(activePage.getByTestId("replay-symbol-chip")).toContainText("NIFTY");
      await expect(activePage.getByTestId("replay-expiry-chip")).toContainText(EXPIRY_DAY_MONTH);
      await expect(activePage.getByTestId("replay-commit-badge")).toContainText("Preview — not saved");
      // The header exit hint must show its full charges disclaimer (wrap, not clip).
      await expect(activePage.getByTestId("replay-exit-summary")).toContainText("exit charges not included");
      await expect(activePage.getByTestId("replay-exit-summary")).not.toHaveClass(/\btruncate\b/);
      // No static greeks strip and no risk strip in replay: the playhead-driven
      // KPIs below are the source of truth (payoff footer is build-only).
      await expect(activePage.getByTestId("replay-workspace-greeks")).toHaveCount(0);
      await expect(activePage.getByTestId("risk-strip")).toHaveCount(0);
      await expect(activePage.getByTestId("payoff-risk-strip")).toHaveCount(0);

      await expect(activePage.getByTestId("replay-playback")).toBeVisible();
      await expect(activePage.getByTestId("replay-play")).toBeVisible();
      await expect(activePage.getByTestId("replay-scrubber")).toBeVisible();
      // Compact transport (<=479px) swaps replay-clock for the friendly
      // `replay-frame-timestamp` ("09:47 IST…"); desktop keeps replay-clock.
      if (width === 390) {
        await expect(activePage.getByTestId("replay-frame-timestamp")).toBeVisible();
        await expect(activePage.getByTestId("replay-frame-timestamp")).toContainText("IST");
      } else {
        await expect(activePage.getByTestId("replay-clock")).toContainText(EXPIRY);
      }
      await expect(activePage.getByTestId("replay-total")).toBeVisible();
      // Preview replay (no positionId) defaults to the path tab, so select
      // payoff explicitly before asserting its panel/chart.
      await activePage.getByTestId("replay-view-tab-payoff").click();
      await expect(activePage.getByTestId("replay-payoff-panel")).toBeVisible();

      // Both replay charts have stable ids; check the default payoff frame and
      // the path tab, then return to payoff so the capture keeps its frame.
      await expectChartPainted(activePage, "replay-payoff-chart");
      await activePage.getByTestId("replay-view-tab-path").click();
      await expectChartPainted(activePage, "replay-path-chart");
      await activePage.getByTestId("replay-view-tab-payoff").click();
      await expectChartPainted(activePage, "replay-payoff-chart");

      await expect(activePage.getByTestId("replay-empty")).toHaveCount(0);
      await expect(activePage.getByTestId("replay-open-dock")).toHaveCount(0);
      await expect(activePage.getByTestId("replay-error")).toHaveCount(0);
      await expect(activePage.getByTestId("replay-loading")).toHaveCount(0);

      expect(control.orderBodies.length, "expected a dry-run preview POST").toBeGreaterThan(0);
      expect(
        control.orderBodies.every((body) => body.dryRun === true),
        "a capture must never publish a paper position",
      ).toBe(true);
      await waitForSettled(activePage, '[data-testid="options-replay-panel"]');
    },
  });
});

evidenceTest("replay-no-session", async (page, control) => {
  await captureState(page, {
    state: "replay-no-session",
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    beforeGoto: () => {
      control.sessions = "none";
      control.orderBodies = [];
    },
    verify: async (activePage, width) => {
      await pickSpread(activePage, width);
      await activePage.getByTestId("options-view-tab-replay").click();
      await expect(activePage.getByTestId("workspace-replay-empty")).toContainText(
        "No recorded session for NIFTY",
      );
      await expect(activePage.getByTestId("options-replay-panel")).toHaveCount(0);
      await expect(activePage.getByTestId("replay-open-dock")).toHaveCount(0);
      expect(control.orderBodies, "no session must not create a preview order").toEqual([]);
      await waitForSettled(activePage, '[data-testid="workspace-replay-empty"]');
    },
  });
});

evidenceTest("analytics", async (page) => {
  await captureState(page, {
    state: "analytics",
    view: "analytics",
    ready: '[data-testid="workspace-analytics"]',
    verify: async (activePage, _width) => {
      await expect(activePage.getByTestId("analytics-workspace-tablist")).toBeVisible();
      await expect(activePage.getByTestId("analytics-workspace-loading")).toHaveCount(0);
      await expect(activePage.getByTestId("analytics-workspace-error")).toHaveCount(0);
      await expect(activePage.getByTestId("analytics-smile")).toBeVisible();
      await expect(activePage.getByTestId("smile-chart")).toBeVisible();
      await expectChartPainted(activePage, "smile-chart");
      await expect(activePage.getByTestId("smile-wings")).toBeVisible();
      expect((await activePage.getByTestId("smile-wings").textContent())?.trim()).not.toBe("");
      await waitForSettled(activePage, '[data-testid="workspace-analytics"]');
    },
  });
});

evidenceTest("loading", async (page, control) => {
  await captureState(page, {
    state: "loading",
    view: "build",
    ready: '[data-testid="workspace-chain-loading"]',
    beforeGoto: () => {
      control.mode = "loading";
      const held = gate();
      control.hold = held.promise;
      control.release = held.release;
    },
    // The held request is released after each viewport's capture so the next
    // navigation starts from the same loading surface with a fresh gate.
    afterCapture: () => {
      control.release?.();
      control.hold = null;
      control.release = null;
    },
    verify: async (activePage, width) => {
      const grid = activePage.getByTestId("option-chain-grid");
      await expect(activePage.getByTestId("workspace-chain-box")).toBeVisible();
      await expect(activePage.getByTestId("workspace-chain-loading")).toBeVisible();
      await expect(activePage.getByTestId("workspace-chain-loading")).toContainText("Loading chain");
      // Loading keeps the ready box mounted: the grid paints 8 skeleton rows
      // (wide ladder at desktop width, narrow ladder at 390) instead of
      // unmounting, so legs/ticket never jump when the frame arrives.
      const skeletonPrefix = width === 390 ? "chain-narrow-skeleton-row-" : "chain-skeleton-row-";
      const skeletons = activePage.locator(`[data-testid^="${skeletonPrefix}"]`);
      await expect(skeletons).toHaveCount(8);
      await expect(skeletons.first()).toBeVisible();
      await expect(grid).toHaveAttribute("aria-busy", "true");
      // No data rows yet, so no quote button can add a leg while loading.
      await expect(activePage.locator('[data-testid^="chain-row-"]')).toHaveCount(0);
      await expect(activePage.locator('[data-testid^="chain-narrow-row-"]')).toHaveCount(0);
      const enabledLegAddButtons = await grid
        .locator('button[data-testid^="chain-"]')
        .evaluateAll((buttons) =>
          buttons.filter((button) => {
            const testId = button.getAttribute("data-testid") ?? "";
            return /^chain-(?:narrow-)?(?:strike-)?\d/.test(testId) && !button.hasAttribute("disabled");
          }).length,
        );
      expect(enabledLegAddButtons, "loading grid must expose no enabled leg-add quote buttons").toBe(0);
      await expect(activePage.getByTestId("workspace-chain-error")).toHaveCount(0);
    },
  });
});

evidenceTest("error", async (page, control) => {
  control.mode = "error";
  await captureState(page, {
    state: "error",
    view: "build",
    ready: '[data-testid="workspace-chain-error"]',
    verify: async (activePage) => {
      await expect(activePage.getByTestId("workspace-chain-error")).toContainText(
        "Chain upstream unavailable",
      );
      await expect(
        activePage.getByTestId("workspace-chain-error").getByTestId("workspace-state-action"),
      ).toHaveText("Retry");
      await expect(activePage.getByTestId("option-chain-grid")).toHaveCount(0);
      await waitForSettled(activePage, '[data-testid="workspace-chain-error"]');
    },
  });
});

evidenceTest("empty", async (page, control) => {
  control.mode = "empty";
  await captureState(page, {
    state: "empty",
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    verify: async (activePage) => {
      await expect(activePage.getByTestId("chain-empty")).toBeVisible();
      await expect(activePage.getByTestId("workspace-chain-loading")).toHaveCount(0);
      await expect(activePage.getByTestId("workspace-chain-error")).toHaveCount(0);
      await expect(activePage.locator('[data-testid^="chain-row-"]')).toHaveCount(0);
      await waitForSettled(activePage, '[data-testid="option-chain-grid"]');
    },
  });
});

/* ------------------------------------------------------------------------ *
 * Selector / mode evidence. Every state is captured at 1600 and 390 so each
 * non-default branch of a chart/mode selector is graded from a real PNG.
 * ------------------------------------------------------------------------ */

evidenceTest("build-heatmap", async (page, control) => {
  await captureState(page, {
    state: "build-heatmap",
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    verify: async (activePage, width) => {
      await pickSpread(activePage, width);
      await activePage.getByTestId("payoff-toggle-heatmap").click();
      await expect(activePage.getByTestId("payoff-surface-heatmap")).toBeVisible();
      await expect(activePage.getByTestId("payoff-heatmap-grid")).toBeVisible();
      // The visible key, not a colour-only encoding.
      const legend = activePage.getByTestId("payoff-surface-heatmap");
      await expect(legend).toContainText("LOSS");
      await expect(legend).toContainText("FLAT");
      await expect(legend).toContainText("PROFIT");
      // Real priced cells, not a blank canvas: sample the 2D pixels.
      await expectChartPainted(activePage, "payoff-heatmap-grid");
      // Fail on the exact error that used to blank this matrix.
      expectNoChartRuntimeError(control);
      await waitForSettled(activePage, '[data-testid="payoff-surface-heatmap"]');
    },
  });
});

evidenceTest("build-table", async (page) => {
  await captureState(page, {
    state: "build-table",
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    verify: async (activePage, width) => {
      await pickSpread(activePage, width);
      await activePage.getByTestId("payoff-toggle-table").click();
      const table = activePage.getByTestId("payoff-surface-table");
      await expect(table).toBeVisible();
      const cells = activePage.locator('[data-testid^="payoff-table-cell-"]');
      await expect(cells.first()).toBeVisible();
      const priced = await cells.evaluateAll(
        (nodes) => nodes.filter((node) => (node.textContent ?? "").trim() !== "—").length,
      );
      expect(priced, "payoff table must show priced cells from the fixture").toBeGreaterThan(0);
      await waitForSettled(activePage, '[data-testid="payoff-surface-table"]');
    },
  });
});

evidenceTest("replay-path", async (page, control) => {
  await captureState(page, {
    state: "replay-path",
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    beforeGoto: () => {
      control.sessions = "recorded";
      control.orderBodies = [];
    },
    verify: async (activePage, width) => {
      await pickSpread(activePage, width);
      await activePage.getByTestId("options-view-tab-replay").click();
      await expect(activePage.getByTestId("options-replay-panel")).toBeVisible({ timeout: 20_000 });
      await activePage.getByTestId("replay-view-tab-path").click();
      await expect(activePage.getByTestId("replay-path-chart")).toBeVisible();
      await expectChartPainted(activePage, "replay-path-chart");
      // Compact range readout and full playback controls are in the frame.
      // replay-range-label was removed in 86ce9b39: the SPOT RANGE slider
      // header is now the single ±% readout (`${testId}-readout`, default ±8%).
      await expect(activePage.getByTestId("replay-range-slider")).toBeVisible();
      await expect(activePage.getByTestId("replay-range-slider-readout")).toContainText("±8%");
      await expect(activePage.getByTestId("replay-play")).toBeVisible();
      await waitForSettled(activePage, '[data-testid="options-replay-panel"]');
    },
  });
});

evidenceTest("replay-controls", async (page, control) => {
  await captureState(page, {
    state: "replay-controls",
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    beforeGoto: () => {
      control.sessions = "recorded";
      control.orderBodies = [];
    },
    verify: async (activePage, width) => {
      await pickSpread(activePage, width);
      await activePage.getByTestId("options-view-tab-replay").click();
      await expect(activePage.getByTestId("options-replay-panel")).toBeVisible({ timeout: 20_000 });
      await expect(activePage.getByTestId("replay-controls")).toBeVisible();
      await expect(activePage.getByTestId("replay-range-controls")).toBeVisible();
      await expect(activePage.getByTestId("replay-scrubber")).toBeVisible();
      // Compact transport (<=479px) uses replay-frame-timestamp, not replay-clock.
      await expect(
        activePage.getByTestId(width === 390 ? "replay-frame-timestamp" : "replay-clock"),
      ).toBeVisible();
      // replay-range-label removed in 86ce9b39; slider header is the readout.
      await expect(activePage.getByTestId("replay-range-slider")).toBeVisible();
      await expect(activePage.getByTestId("replay-range-slider-readout")).toContainText("±8%");
      await expect(activePage.getByTestId("replay-iv-readout")).toBeVisible();
      // Exercise a real control so this state is not a byte-identical copy of
      // the default replay frame (the audit rejects duplicate hashes).
      const speed = activePage.getByTestId("replay-speed").locator("select");
      await speed.selectOption("5");
      await expect(speed).toHaveValue("5");
      await waitForSettled(activePage, '[data-testid="replay-controls"]');
    },
  });
});

evidenceTest("analytics-iv", async (page, control) => {
  await captureState(page, {
    state: "analytics-iv",
    view: "analytics",
    ready: '[data-testid="workspace-analytics"]',
    verify: async (activePage, _width) => {
      await activePage.getByTestId("analytics-workspace-tab-iv").click();
      await expect(activePage.getByTestId("analytics-workspace-loading")).toHaveCount(0);
      await expect(activePage.getByTestId("term-chart")).toBeVisible();
      await expect(activePage.getByTestId("surface-chart")).toBeVisible();
      await expectChartPainted(activePage, "term-chart");
      await expectChartPainted(activePage, "surface-chart");
      // No zero-size init warning on the IV/positioning tab switch.
      expectNoChartRuntimeError(control);
      await waitForSettled(activePage, '[data-testid="workspace-analytics"]');
    },
  });
});

evidenceTest("analytics-positioning", async (page, control) => {
  await captureState(page, {
    state: "analytics-positioning",
    // ProbPanel only draws its cone once the basket has legs; build first,
    // then switch to the analytics view carrying those legs.
    view: "build",
    ready: '[data-testid="option-chain-grid"]',
    verify: async (activePage, width) => {
      await pickSpread(activePage, width);
      await activePage.getByTestId("options-view-tab-analytics").click();
      await expect(activePage.getByTestId("workspace-analytics")).toBeVisible();
      await activePage.getByTestId("analytics-workspace-tab-positioning").click();
      await expect(activePage.getByTestId("analytics-workspace-dte-label")).toBeVisible();
      await expect(activePage.getByTestId("analytics-prob")).toBeVisible();
      await expect(activePage.getByTestId("prob-chart")).toBeVisible();
      // A visible box is not paint: init is deferred until the ResizeObserver
      // reports a real size, and an early capture produced a blank canvas.
      await expectChartPainted(activePage, "prob-chart");
      expectNoChartRuntimeError(control);
      await waitForSettled(activePage, '[data-testid="workspace-analytics"]');
    },
  });
});

evidenceTest("positions-closed", async (page) => {
  await captureState(page, {
    state: "positions-closed",
    view: "positions",
    ready: '[data-testid="workspace-positions"]',
    verify: async (activePage) => {
      await activePage.getByTestId("positions-filter-closed").click();
      await expect(activePage.getByTestId("positions-filter-closed")).toHaveAttribute("aria-pressed", "true");
      await expect(activePage.getByTestId("positions-row-2")).toBeVisible();
      await expect(activePage.getByTestId("positions-row-1")).toHaveCount(0);
      await expect(activePage.getByTestId("positions-empty")).toHaveCount(0);
      await waitForSettled(activePage, '[data-testid="positions-table"]');
    },
  });
});

evidenceTest("template-applied", async (page) => {
  await captureState(page, {
    state: "template-applied",
    view: "build",
    ready: '[data-testid="strategy-picker"]',
    verify: async (activePage, _width) => {
      await expect(activePage.getByTestId("strategy-long-strangle")).toBeEnabled();
      await activePage.getByTestId("strategy-long-strangle").click();
      // Both legs priced from the chain before MAX LOSS / BREAKEVEN are read.
      await expect(activePage.locator('[data-testid^="leg-chip-"]')).toHaveCount(2);
      // Max loss lives in the payoff hero strip (footer grid dedupes it via
      // hideHeroStats); `risk-max-loss-value` is not rendered here.
      await expect(activePage.getByTestId("payoff-hero-max-loss-value")).not.toHaveText("—");
      await expect(activePage.getByTestId("risk-breakevens-value")).toContainText("₹");
      await expect(activePage.getByTestId("risk-entry-warning")).toHaveCount(0);
      await expectChartPainted(activePage, "payoff-graph");
      await waitForSettled(activePage, '[data-testid="payoff-panel"]');
    },
  });
});
