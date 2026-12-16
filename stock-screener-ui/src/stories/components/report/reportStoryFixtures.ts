/**
 * Deterministic fixtures for the Index Report stories, copied in shape from
 * the existing report specs (`src/pages/report/*.test.*`, `*fixtures*`) so a
 * story never imports a vitest helper or calls a live endpoint. Dates are
 * frozen IST instants; no `Date.now()` / randomness anywhere below.
 */
import type { BreadthPayload, WallsPayload } from "@/api/reportNifty";
import type {
  NiftyFutures,
  NiftyGex,
  NiftyIntradayCandle,
  NiftyItmPeFlow,
  NiftyOptionSide,
  NiftyPositioningBlock,
  NiftyRegimeBlock,
  NiftyReport,
  NiftySensex,
  NiftyStrike,
  NiftyTapeChainTuple,
  NiftyTapeRow,
} from "@/types/niftyReport";
import type { PreMoveScore } from "@/pages/report/niftyPreMove";
import type { SetupRead } from "@/pages/report/niftySetup";
import type { FlowTapeRow } from "@/pages/report/niftyFlowStrip";
import type { ParticipantFlowRow } from "@/pages/report/niftyParticipantFlow";
import type { WallMigrationRow } from "@/pages/report/niftyWallMigration";
import type { NiftyVolumeTapeRow } from "@/pages/report/niftyVolumeProfile";
import type { OiPoint } from "@/pages/report/niftyFlowRead";
import type { NiftyIntel } from "@/pages/report/niftyIntel";
import type { ReplayCandle } from "@/types/replay";

export const FROZEN_LABEL = "frozen NIFTY desk snapshot · 2026-10-21 09:15–15:29 IST";
export const SPOT = 25_750;

export function hm(min: number): string {
  const total = 9 * 60 + 15 + min;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function isoAt(min: number): string {
  return `2026-10-21T${hm(min)}:00+05:30`;
}

/** Chain tuple `[ce_ltp, pe_ltp, ce_oi, pe_oi, ce_vol, pe_vol]`. */
export function chainAt(
  strikes: number[],
  ceOi: number,
  peOi: number,
  ceVol = 100,
  peVol = 100,
): Record<string, NiftyTapeChainTuple> {
  const out: Record<string, NiftyTapeChainTuple> = {};
  for (const s of strikes) out[String(s)] = [10, 12, ceOi, peOi, ceVol, peVol];
  return out;
}

export const HEATMAP_STRIKES = [25_650, 25_700, 25_750, 25_800, 25_850];

/** Tape rows shared by heatmap / participant / volume / migration readers. */
export function tapeRows(count = 12): NiftyTapeRow[] {
  return Array.from({ length: count }, (_, i) => ({
    t: isoAt(i * 5),
    spot: SPOT + i * 8,
    call_doi: i === 0 ? 0 : 400_000 + i * 10_000,
    put_doi: i === 0 ? 0 : -250_000 - i * 5_000,
    net: 0,
    net_pct: 0,
    call_tick: 0,
    put_tick: 0,
    pcr_vol: 0.95,
    pcr_oi: 1.12,
    pcr_doi: 0.08,
    spot_flip: null,
    max_pain: 25_700,
    flip: 25_750,
    walls: { call: 25_900, put: 25_600 },
    atm_strike: 25_750,
    atm_ce_ltp: 120 + i,
    atm_pe_ltp: 110 - i,
    net_gex: i % 3 === 0 ? -4 : 3,
    atm_ce_iv: 13,
    atm_pe_iv: 14,
    ce_vol: 1_000 * (i + 1),
    pe_vol: 900 * (i + 1),
    chain: {
      ...chainAt(HEATMAP_STRIKES, 1_000 * (i + 1), 1_200 * (i + 1), 100 * (i + 1), 90 * (i + 1)),
      "25900": [8, 30, 400 * (i + 1), 2_500 * (i + 1), 40, 400 * (i + 1)],
    },
  }));
}

/** Twelve 1-minute tape rows for the full-width tape table (test `tapeRow` shape). */
export function deskTapeRows(): NiftyTapeRow[] {
  return Array.from({ length: 12 }, (_, i) => ({
    t: hm(i),
    spot: SPOT - 35 + i * 6,
    call_doi: 900_000 + i * 420_000,
    put_doi: -380_000 - i * 90_000,
    net: 52_000_000 + i * 9_800_000,
    net_pct: 0.9 + i * 0.13,
    call_tick: 210 + i * 55,
    put_tick: -140 - i * 18,
    pcr_vol: 0.88 + i * 0.01,
    pcr_oi: 1.05 + i * 0.008,
    pcr_doi: 0.04 + i * 0.004,
    spot_flip: i === 0 ? null : 8,
    max_pain: 25_700,
    flip: 25_750,
    walls: { call: 25_900, put: 25_600 },
    atm_strike: 25_750,
    atm_ce_ltp: 118 + i * 2,
    atm_pe_ltp: 126 - i,
    ce_vol: 42_000 + i * 6_500,
    pe_vol: 55_000 + i * 4_200,
  }));
}

/** Same frozen tape under each reader's row type (their `chain` tuples differ
 *  only in nullability, exactly as `ReportAnalytics` casts at its seams). */
export function participantRows(): ParticipantFlowRow[] {
  return tapeRows() as unknown as ParticipantFlowRow[];
}

export function volumeRows(): NiftyVolumeTapeRow[] {
  return tapeRows() as unknown as NiftyVolumeTapeRow[];
}

export function migrationRows(): WallMigrationRow[] {
  return tapeRows() as unknown as WallMigrationRow[];
}

export function tapeRow(overrides: Partial<NiftyTapeRow> = {}): NiftyTapeRow {
  return {
    t: "09:15",
    spot: 25_750.5,
    call_doi: 5_530_000,
    put_doi: -1_200_000,
    net: 170_160_000,
    net_pct: 2.35,
    call_tick: 850,
    put_tick: -400,
    pcr_vol: 0.95,
    pcr_oi: 1.12,
    pcr_doi: 0.08,
    spot_flip: 12,
    max_pain: 25_700,
    flip: 25_762,
    walls: { call: 25_900, put: 25_600 },
    ...overrides,
  };
}

export const breadth: BreadthPayload = {
  available: true,
  count: 5,
  up: 4,
  rows: [
    { label: "NIFTY", last: 24_650, close: 24_450, change_pct: 0.82 },
    { label: "BANK", last: 52_100, close: 51_800, change_pct: 0.58 },
    { label: "MID", last: 58_900, close: 59_300, change_pct: -0.68 },
    { label: "SMALL", last: 18_200, close: 18_420, change_pct: -1.2 },
    { label: "BROAD", last: 5_420, close: 5_390, change_pct: 0.44 },
  ],
};

export const setupArmed: SetupRead = {
  score: 6,
  state: "ARMED",
  gates: [
    { key: "COIL", pass: true, detail: "coiled" },
    { key: "TREND", pass: true, detail: "above twap" },
    { key: "RVOL", pass: true, detail: "3.1x" },
    { key: "LEVEL", pass: true, detail: "at 25,750 pivot" },
    { key: "WALL", pass: true, detail: "25900 30 pts OI 15M" },
    { key: "GAMMA", pass: true, detail: "short gamma" },
    { key: "FUEL", pass: false, detail: "Short Buildup caps it" },
  ],
};

export const preMoveArmed: PreMoveScore = {
  score: 5,
  max: 9,
  state: "armed",
  reasons: ["puts sold", "calls bought"],
  components: [
    { key: "put-writing", label: "puts sold", points: 2, detail: "9/30 of the last 5 min" },
    { key: "call-build", label: "calls bought", points: 2, detail: "CE OI +0.96M / 2m" },
    { key: "iv-rich", label: "IV rich", points: -2, detail: "IV/RV 1.24" },
  ],
};

export function flowStripRows(): FlowTapeRow[] {
  const base = (over: Partial<FlowTapeRow>): FlowTapeRow => ({
    t: hm(0),
    call_doi: 0,
    put_doi: 0,
    max_pain: 25_700,
    atm_strike: 25_750,
    walls: { call: 25_900, put: 25_600 },
    ...over,
  });
  return [
    base({ t: hm(0), put_doi: 20_000_000 }),
    base({ t: hm(1), put_doi: 17_310_000 }),
    base({ t: hm(2), put_doi: 14_580_000, call_doi: 3_140_000 }),
    base({ t: hm(3), put_doi: 14_580_000, call_doi: 9_820_000, max_pain: 25_800 }),
  ];
}

export function oiPoints10s(): OiPoint[] {
  const pt = (t: string, ce: number, pe: number, cePrem: number | null, pePrem: number | null): OiPoint => ({
    t: `2026-10-21T${t}+05:30`,
    ce,
    pe,
    cePrem,
    pePrem,
  });
  return [
    pt("09:53:00", 1_000_000, 1_000_000, 100, 100),
    pt("09:53:10", 1_050_000, 1_500_000, 101, 88),
  ];
}

export function leg(overrides: Partial<NiftyOptionSide> = {}): NiftyOptionSide {
  return {
    ltp: 100,
    close: 98,
    oi: 1_000_000,
    prevOi: 900_000,
    oiChange: 100_000,
    priceChange: 2,
    sentiment: "Neutral",
    volume: 5_000,
    delta: null,
    gamma: null,
    theta: null,
    vega: null,
    iv: 13,
    ...overrides,
  };
}

export function strikeRow(
  value: number,
  ce: Partial<NiftyOptionSide> = {},
  pe: Partial<NiftyOptionSide> = {},
): NiftyStrike {
  return { strike: value, ce: leg(ce), pe: leg(pe) };
}

/** Strikes for IV skew / unusual volume: OTM legs only carry usable IV. */
export const ivStrikes: NiftyStrike[] = [
  strikeRow(25_000, { iv: 24, delta: 0.05, volume: 900 }, { iv: 30, delta: -0.95, volume: 12_000 }),
  strikeRow(25_700, { iv: 18, delta: 0.5, volume: 4_000 }, { iv: 19, delta: -0.5, volume: 5_000 }),
  strikeRow(25_750, { iv: 17.5, delta: 0.55, volume: 6_000 }, { iv: 18.2, delta: -0.45, volume: 7_500 }),
  strikeRow(26_050, { iv: 17, delta: 0.7, volume: 3_000 }, { iv: 17.8, delta: -0.3, volume: 2_000 }),
  strikeRow(27_000, { iv: 40, delta: 0.95, volume: 100 }, { iv: 42, delta: -0.05, volume: 150 }),
];

/**
 * Seventeen strikes at the 50-point step around spot (25,350–26,150) for
 * full-width chain/IV specimens. OI peaks at the 25,900 call wall and the
 * 25,600 put wall; IV smiles away from ATM (25,750).
 */
export const chainStrikes: NiftyStrike[] = Array.from({ length: 17 }, (_, i) => {
  const strike = 25_350 + i * 50;
  const dist = Math.abs(i - 8);
  const putWallBoost = strike === 25_600 ? 0.8 : 0;
  const callWallBoost = strike === 25_900 ? 0.9 : 0;
  const ceOi = Math.round(1_200_000 * (1 - dist * 0.07) + callWallBoost * 9_800_000);
  const peOi = Math.round(1_500_000 * (1 - dist * 0.06) + putWallBoost * 7_600_000);
  const iv = 13.4 + dist * 0.55;
  return strikeRow(
    strike,
    {
      iv,
      delta: Math.max(0.02, 0.52 - dist * 0.11),
      oi: ceOi,
      prevOi: Math.round(ceOi * 0.92),
      oiChange: Math.round(ceOi * 0.08),
      volume: 18_000 + dist * 3_100,
      ltp: Math.max(6, 122 - dist * 17),
    },
    {
      iv: iv + 0.4,
      delta: -Math.max(0.02, 0.52 - dist * 0.11),
      oi: peOi,
      prevOi: Math.round(peOi * 0.94),
      oiChange: Math.round(peOi * 0.06),
      volume: 21_000 + dist * 2_700,
      ltp: Math.max(5, 118 - dist * 16),
    },
  );
});

export const shortGex: NiftyGex = {
  strikes: [
    { strike: 25_100, callGex: -18, putGex: -2, netGex: -20 },
    { strike: 25_600, callGex: -4, putGex: -1, netGex: -5 },
    { strike: 25_700, callGex: 1, putGex: 0, netGex: 1 },
    { strike: 25_760, callGex: 2, putGex: 0, netGex: 2 },
    { strike: 25_900, callGex: 6, putGex: 0, netGex: 6 },
  ],
  netTotal: -12.4,
  regime: "short",
  topPositive: [{ strike: 25_900, netGex: 6 }],
  topNegative: [{ strike: 25_100, netGex: -20 }],
  zeroCross: 25_760,
  levels: {
    support: null,
    resistance: { strike: 25_900, netGex: 6 },
    fuelDown: { strike: 25_100, netGex: -20 },
    fuelUp: null,
  },
};

export const positioning: NiftyPositioningBlock = {
  verdict: "bullish",
  state: 53_185,
  flow: -1_200,
  initiated: 42_371,
  bullCr: 53_185,
  bearCr: 10_814,
  splitPct: 83.1,
  ceDoi: 1_500,
  peDoi: -800,
  lotSize: 75,
  deltaFlip: 25_750,
  strikes: [
    {
      strike: 25_600,
      ce: { class: "CE", doi: 400, initiated: 250 },
      pe: { class: "PE", doi: 1_500, initiated: 1_100 },
      netInitiated: -850,
      netState: -4_500,
    },
    {
      strike: 25_650,
      ce: { class: "CE", doi: 700, initiated: 500 },
      pe: { class: "PE", doi: 600, initiated: 420 },
      netInitiated: 80,
      netState: -2_800,
    },
    {
      strike: 25_700,
      ce: { class: "CE", doi: 1_200, initiated: 900 },
      pe: { class: "PE", doi: -800, initiated: -600 },
      netInitiated: 300,
      netState: -1_200,
    },
    {
      strike: 25_750,
      ce: { class: "CE", doi: 2_400, initiated: 1_800 },
      pe: { class: "PE", doi: -300, initiated: -200 },
      netInitiated: 1_600,
      netState: 16_000,
    },
    {
      strike: 25_800,
      ce: { class: "CE", doi: 600, initiated: 8_000 },
      pe: { class: "PE", doi: -1_100, initiated: -9_000 },
      netInitiated: -1_000,
      netState: 38_385,
    },
    {
      strike: 25_850,
      ce: { class: "CE", doi: 900, initiated: 1_400 },
      pe: { class: "PE", doi: -500, initiated: -350 },
      netInitiated: 1_050,
      netState: 43_500,
    },
    {
      strike: 25_900,
      ce: { class: "CE", doi: 1_800, initiated: 2_200 },
      pe: { class: "PE", doi: -700, initiated: -480 },
      netInitiated: 1_720,
      netState: 47_900,
    },
  ],
};

export const coilRegime: NiftyRegimeBlock = {
  verdict: "range_sell_premium",
  range_pts: 50,
  range_baseline_pts: 100,
  range_pct: 50,
  rv: 13.1,
  iv: 14.8,
  straddle_open: 200,
  straddle_now: 180,
  straddle_pct: -10,
  bars: 45,
  warmup: false,
};

export const expandingRegime: NiftyRegimeBlock = {
  ...coilRegime,
  verdict: "trend_buy",
  range_pts: 180,
  range_pct: 180,
};

export function intradayBars(): NiftyIntradayCandle[] {
  return Array.from({ length: 12 }, (_, i) => ({
    time: isoAt(i * 5),
    open: SPOT - 40 + i * 9,
    high: SPOT - 20 + i * 9,
    low: SPOT - 60 + i * 9,
    close: SPOT - 30 + i * 9,
  }));
}

export function replayCandles(): ReplayCandle[] {
  return intradayBars().map((b) => ({ ...b, volume: 1_000 }));
}

/** Seventy-five 1-minute bars (09:15–10:29) so the chart panel paints a real session arc. */
export function chartCandles(count = 75): NiftyIntradayCandle[] {
  return Array.from({ length: count }, (_, i) => {
    const open = SPOT - 78 + i * 1.7 + (i % 7 === 3 ? -6 : 0);
    const close = open + (i % 5 === 2 ? -4 : 3);
    return {
      time: isoAt(i),
      open,
      high: Math.max(open, close) + 5,
      low: Math.min(open, close) - 5,
      close,
    };
  });
}

/** Minimal full report; overrides keep the typed surface honest. */
export function storyReport(overrides: Partial<NiftyReport> = {}): NiftyReport {
  return {
    mode: "live",
    date: "2026-10-21",
    expiry: "2026-10-27",
    spot: SPOT,
    snapshotAt: "2026-10-21T09:53:00+05:30",
    ohlc: { open: 25_650, high: 25_830, low: 25_620, close: SPOT },
    pcrOi: 1.12,
    pcrVol: 0.95,
    maxPain: 25_700,
    walls: {
      calls: [{ strike: 25_900, oi: 12_400_000 }],
      puts: [{ strike: 25_600, oi: 9_100_000 }],
    },
    wallsNear: {
      calls: [{ strike: 25_850, oi: 5_000_000, distance: 100 }],
      puts: [{ strike: 25_650, oi: 4_000_000, distance: -100 }],
    },
    strikes: ivStrikes,
    timeline: [],
    intraday: intradayBars(),
    candles: replayCandles(),
    gex: shortGex,
    positioning,
    regime: coilRegime,
    vix: { ltp: 13.45, prev_close: 13.2, change_pct: 1.89, day_high: 13.9, day_low: 13.2 },
    strength: {
      verdict: "neutral",
      score: 52,
      ema9: 25_720,
      ema20: 25_700,
      ema50: 25_680,
      rsi: 54,
      pos_in_range: 0.55,
    },
    control: {
      verdict: "call_writers",
      flow_bias: 120,
      ce_doi: 5_530_000,
      pe_doi: -1_200_000,
      atm_ce_iv: 14.8,
      atm_pe_iv: 15.2,
      skew: -2.4,
      put_skew: -2.4,
      gex_regime: "short",
    },
    structure: [
      {
        t: "2026-10-21T13:06:00+05:30",
        kind: "wall_flip",
        detail: "25,700 support became resistance",
        severity: "critical",
        magnitude: 12.3,
        side: "call",
        level: 25_700,
      },
      {
        t: "2026-10-21T13:40:00+05:30",
        kind: "volume_spike",
        detail: "PUT volume 5.7x normal",
        severity: "alert",
        magnitude: 5.7,
        side: "put",
      },
    ],
    market: { is_open: true, session_date: "2026-10-21", as_of: "2026-10-21T09:53:00+05:30" },
    ...overrides,
  };
}

export const sensex: NiftySensex = {
  symbol: "SENSEX",
  spot: 84_120,
  expiry: "2026-10-23",
  pcrOi: 0.98,
  pcrVol: 1.02,
  maxPain: 84_000,
  walls: {
    calls: [{ strike: 84_500, oi: 8_000_000 }],
    puts: [{ strike: 83_800, oi: 7_000_000 }],
  },
  ohlc: { open: 83_900, high: 84_300, low: 83_800, close: 84_120 },
};

/** Trimmed copy of `NiftyWallsCard.fixtures` `walls` (shape-identical). */
export const walls: WallsPayload = {
  symbol: "NIFTY",
  date: "2026-10-21",
  expiry: "2026-10-27",
  dte: 6,
  spot: SPOT,
  max_pain: 25_700,
  max_pain_drift: 100,
  atm: 25_750,
  net_gex: -12.4,
  flip: 25_760,
  gex_degraded: false,
  pin_distance_pts: -50,
  pin_distance_pct: -0.19,
  state: "BREAK",
  expiry_day: false,
  alert_eligible: true,
  alert: {
    symbol: "NIFTY",
    wall: 25_900,
    spot: SPOT,
    erosion_30m: -0.14,
    put_build_30m: 0.42,
    max_pain_drift: 100,
    max_pain: 25_700,
    at: "2026-10-21T09:53:00+05:30",
    cooldown_min: 15,
    reasons: [],
  },
  reasons: ["call wall 25,900", "call wall -13.9% / 60m"],
  call_wall: {
    strike: 25_900, oi: 12_400_000, oi_open: 10_000_000, new_oi: 2_400_000,
    new_oi_pct: 0.24, ltp: 145.35, distance_pts: 150, distance_pct: 0.58,
  },
  put_wall: {
    strike: 25_600, oi: 9_100_000, oi_open: 7_000_000, new_oi: 2_100_000,
    new_oi_pct: 0.3, ltp: 20.1, distance_pts: -150, distance_pct: -0.58,
  },
  tracked_call_erosion_30m: -0.14,
  tracked_call_erosion_5m: -0.02,
  tracked_put_build_30m: 0.42,
  near: true,
  cross: false,
  calls: [
    { strike: 25_850, oi: 11_000_000, oi_open: 9_000_000, new_oi: 2_000_000, new_oi_pct: 0.22, erosion_5m: -0.01, erosion_30m: -0.03, erosion_rate_30m: -0.001, vol_mult: 1.3, prem_chg_5m: 0.012, flow: "WRITERS_COVERING", status: "ERODING", fuel_score: 78, fuel_parts: { erosion: 55, volume: 80, proximity: 75, gamma: 60, flow: 70 }, time_to_break_min: 4, oi_history: [10_800_000, 11_000_000], distance_pct: 0.39, tracked: false, nearest: true },
    { strike: 25_900, oi: 12_400_000, oi_open: 10_000_000, new_oi: 2_400_000, new_oi_pct: 0.24, erosion_5m: -0.08, erosion_30m: -0.14, distance_pct: 0.58, tracked: true },
  ],
  puts: [
    { strike: 25_600, oi: 9_100_000, oi_open: 7_000_000, new_oi: 2_100_000, new_oi_pct: 0.3, erosion_5m: 0.04, erosion_30m: 0.18, distance_pct: -0.58, tracked: true },
    { strike: 25_650, oi: 8_000_000, oi_open: 7_500_000, new_oi: 500_000, new_oi_pct: 0.07, erosion_5m: 0.01, erosion_30m: 0.02, distance_pct: -0.39, tracked: false, flow: "WRITERS_ADDING", status: "ERODING" },
  ],
  events: [
    {
      at: "2026-10-21T09:53:00+05:30", kind: "BREAK", wall: 25_900, spot: SPOT,
      erosion_30m: -0.14, put_build_30m: 0.42, max_pain_drift: 100, max_pain: 25_700,
    },
  ],
  history: [
    { t: "2026-10-21T09:45:00+05:30", spot: 25_720, max_pain: 25_700, call_oi: 11_500_000, put_oi: 8_000_000 },
    { t: "2026-10-21T09:53:00+05:30", spot: SPOT, max_pain: 25_700, call_oi: 12_400_000, put_oi: 9_100_000 },
  ],
  freshness: {
    last_t: "2026-10-21T09:53:00+05:30", age_sec: 60, stale: false, rows: 125, gaps: [],
  },
  window_min: 60,
  top: 3,
};

export const wallsWithMap: WallsPayload = {
  ...walls,
  read: "call wall 25,900 -13.9% / 60m · put wall 25,600 intact",
  regime: "SHORT",
  wall_map: {
    strikes: [25_900, 25_850, 25_650, 25_600],
    times: ["2026-10-21T09:45:00+05:30", "2026-10-21T09:53:00+05:30"],
    call_delta: [[0, -0.05], [0, -0.14], [0, 0.02], [0, 0.1]],
    put_delta: [[0, 0.1], [0, 0.2], [0, 0.02], [0, 0.18]],
    call_delta_open: [[0.1, 0.2], [0.2, 0.3], [0.02, 0.04], [0.1, 0.18]],
    put_delta_open: [[0.1, 0.2], [0.5, 0.9], [0.02, 0.04], [0.18, 0.2]],
    call_oi: [[12_400_000, 12_400_000], [11_000_000, 11_000_000], [8_000_000, 8_000_000], [9_100_000, 9_100_000]],
    put_oi: [[9_100_000, 9_100_000], [8_000_000, 8_000_000], [5_000_000, 5_000_000], [7_000_000, 7_000_000]],
    call_now: [12_400_000, 11_000_000, 8_000_000, 9_100_000],
    put_now: [9_100_000, 8_000_000, 5_000_000, 7_000_000],
    call_open: [10_000_000, 9_000_000, 7_000_000, 7_000_000],
    put_open: [7_000_000, 6_000_000, 5_000_000, 6_000_000],
    top_call: [25_900, 25_900],
    top_put: [25_600, 25_600],
    spot: [25_720, SPOT],
    max_pain: [25_700, 25_700],
    flip: [25_760, 25_760],
    pin_band: { low: [25_650, 25_650], high: [25_750, 25_750] },
  },
};

export const futures: NiftyFutures = {
  symbol: "NIFTY-FUT",
  instrument_key: "NSE_FO|NIFTY26OCTFUT",
  expiry: "2026-10-27",
  series: [
    { t: "2026-10-21T09:15:00+05:30", close: 25_980.5, oi: 11_200_000, volume: 1_200 },
    { t: "2026-10-21T09:30:00+05:30", close: 25_993.1, oi: 11_480_000, volume: 900 },
    { t: "2026-10-21T09:45:00+05:30", close: 26_005.0, oi: 11_650_000, volume: 1_100 },
  ],
  change_pts: 24.5,
  oi_change: 450_000,
  regime: "long_buildup",
  as_of: "2026-10-21T09:45:00+05:30",
};

export const itmFlow: NiftyItmPeFlow = {
  series: [
    { t: "2026-10-21T09:15:00+05:30", itm_pe_vol: 25_000, total_pe_vol: 100_000, share_pct: 25, spot: 25_720 },
    { t: "2026-10-21T09:16:00+05:30", itm_pe_vol: 40_000, total_pe_vol: 100_000, share_pct: 40, spot: SPOT },
  ],
  top: [
    { strike: 25_700, volume: 30_000, oi: 120_000 },
    { strike: 25_600, volume: 50_000, oi: 210_000 },
  ],
  as_of: "2026-10-21T09:53:00+05:30",
};

export const intel: NiftyIntel = {
  date: "2026-10-21",
  expiry: "current_week",
  fii_net: -1_149,
  fii_date: "2026-10-21",
  dii_net: 3_201,
  dii_date: "2026-10-21",
  dce_oi: 96_000_000,
  dpe_oi: 44_000_000,
  top_dce: [{ strike: 26_000, doi: 12_000_000 }],
  top_dpe: [{ strike: 25_500, doi: 9_000_000 }],
  max_pain: 25_700,
  pcr: 0.69,
  news: [
    { heading: "Nifty closes higher", link: "https://example.test/a", published: "10-21 15:29 IST" },
    { heading: "Banks lead the rally", link: "https://example.test/b", published: "10-21 14:02 IST" },
  ],
  unavailable: [],
  as_of: "2026-10-21T20:00:00+05:30",
};

export const intelPartial: NiftyIntel = {
  ...intel,
  fii_net: null,
  dii_net: null,
  dce_oi: null,
  dpe_oi: null,
  max_pain: null,
  pcr: null,
  news: [],
  unavailable: ["fii", "dii"],
};
