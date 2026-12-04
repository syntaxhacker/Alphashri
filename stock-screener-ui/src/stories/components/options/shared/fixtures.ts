import type { OptionContract } from "@/api/upstoxOptions";
import type { PayoffLeg as TrackerLeg } from "@/components/options/PremiumTracker/payoff";
import { todaySessionDate, type PaperTrade } from "@/components/options/PremiumTracker/paperTrades";
import type { PaperSetup, SetupLeg } from "@/components/options/PremiumTracker/strategies";
import type { WorkbenchLeg } from "@/components/options/PayoffWorkbench";
import type { PayoffLeg as HeatmapLeg } from "@/components/options/payoffHeatmapOption";
import type { PositioningData, PositioningStrikeRow } from "@/utils/positioning";

/** Frozen NIFTY chain specimen — 24 DEC 2026 weekly, spot 24,350, 50-point step. */
export const UNDERLYING = "NIFTY";
export const EXPIRY = "2026-12-24";
export const EXPIRY_LABEL = "24DEC";
export const SPOT = 24350;
export const LOT_SIZE = 75;

function contract(
  strike: number,
  type: "CE" | "PE",
  index: number,
  withGreeks = true,
): OptionContract {
  const distance = (strike - SPOT) / 50;
  const iv = Math.max(11.2, 13.8 + Math.abs(distance) * 0.42);
  const isCE = type === "CE";
  const oi = (isCE ? 18400 : 21300) + Math.max(0, 7 - Math.abs(distance)) * 2850 + index * 310;
  const prevOi = oi - ((index % 4) - 1) * 1240;
  return {
    instrument_key: `NSE_OPTIDX|${EXPIRY}|${strike}|${type}`,
    trading_symbol: `NIFTY${EXPIRY.replaceAll("-", "")}${type}${strike}`,
    strike_price: strike,
    expiry: EXPIRY,
    instrument_type: type,
    lot_size: LOT_SIZE,
    option_greeks: withGreeks
      ? {
          delta: isCE
            ? Math.max(0.04, Math.min(0.96, 0.5 - distance * 0.07))
            : Math.min(-0.04, Math.max(-0.96, -0.5 - distance * 0.07)),
          gamma: 0.00012,
          vega: 14.2,
          theta: -2.4,
          iv,
        }
      : undefined,
    market_data: {
      ltp: Math.max(0.55, (isCE ? 142.5 : 136.8) - distance * (isCE ? 4.2 : -4.2) + index * 0.35),
      volume: 9200 + Math.max(0, 6 - Math.abs(distance)) * 3100 + index * 220,
      oi,
      prev_oi: prevOi,
      bid_price: Math.max(0.5, (isCE ? 142 : 136.3) - distance * (isCE ? 4.2 : -4.2)),
      ask_price: Math.max(0.6, (isCE ? 143 : 137.3) - distance * (isCE ? 4.2 : -4.2)),
      bid_qty: 180,
      ask_qty: 210,
    },
    sentiment:
      index % 5 === 0
        ? { type: "LB", color: "success", label: "LB" }
        : index % 5 === 3
          ? { type: "SB", color: "error", label: "SB" }
          : { type: "Neutral", color: "default", label: "Neutral" },
  };
}

export interface ChainFixtureRow {
  strike: number;
  ce: OptionContract | null;
  pe: OptionContract | null;
}

/** 15 strikes, 24,000–24,700. ATM is 24,350; two rows carry a missing quote. */
export const CHAIN_ROWS: ChainFixtureRow[] = Array.from({ length: 15 }, (_, index) => {
  const strike = 24000 + index * 50;
  return {
    strike,
    ce: index === 1 ? null : contract(strike, "CE", index, index !== 12),
    pe: index === 13 ? null : contract(strike, "PE", index, index !== 4),
  };
});

export const CHAIN_SUMMARY = {
  pcr: 1.14,
  max_pain: 24200,
  expected_move: { lower: 24110, upper: 24590, range: 480 },
  total_ce_oi: CHAIN_ROWS.reduce((sum, row) => sum + (row.ce?.market_data?.oi ?? 0), 0),
  total_pe_oi: CHAIN_ROWS.reduce((sum, row) => sum + (row.pe?.market_data?.oi ?? 0), 0),
  dte: 27,
  atm_iv: 13.8,
};

/** Two-leg 24,350/24,500 CE debit spread, one NIFTY lot. */
export const HEATMAP_LEGS: HeatmapLeg[] = [
  { action: "BUY", opt: "CE", strike: 24350, premium: 142.5, qty: LOT_SIZE },
  { action: "SELL", opt: "CE", strike: 24500, premium: 68.2, qty: LOT_SIZE },
];

export const WORKBENCH_LEGS: WorkbenchLeg[] = [
  { action: "BUY", opt: "CE", strike: 24350, qty: LOT_SIZE, entryPremium: 142.5 },
  { action: "SELL", opt: "CE", strike: 24500, qty: LOT_SIZE, entryPremium: 68.2 },
];

export const TRACKER_LEGS: TrackerLeg[] = [
  { strike: 24350, optionType: "CE", action: "BUY", qty: LOT_SIZE, entry: 142.5 },
  { strike: 24500, optionType: "CE", action: "SELL", qty: LOT_SIZE, entry: 68.2 },
];

const SETUP_LEGS: SetupLeg[] = TRACKER_LEGS.map((leg, index) => ({
  ...leg,
  legId: `fixture-leg-${index + 1}`,
}));

export const SETUP: PaperSetup = {
  id: "fixture-bull-call",
  templateId: "bull-call-spread",
  name: "Bull Call Spread · 24DEC",
  underlying: "NIFTY",
  legs: SETUP_LEGS,
  createdAt: "2026-11-20T09:15:00+05:30",
  closedAt: null,
};

export const OPEN_POSITIONS = [
  {
    instrument_key: "NSE_OPTIDX|2026-12-24|24350|CE",
    trading_symbol: "NIFTY24DEC24350CE",
    option_type: "CE",
    strike_price: 24350,
    quantity: LOT_SIZE,
    average_price: 142.5,
    current_price: 158.2,
    pnl: 1177.5,
  },
  {
    instrument_key: "NSE_OPTIDX|2026-12-24|24250|PE",
    trading_symbol: "NIFTY24DEC24250PE",
    option_type: "PE",
    strike_price: 24250,
    quantity: LOT_SIZE,
    average_price: 96.4,
    current_price: 91.9,
    pnl: -337.5,
  },
];

const TODAY = todaySessionDate();

export const PAPER_TRADES: PaperTrade[] = [
  {
    id: "fixture-trade-1",
    date: TODAY,
    underlying: "NIFTY",
    side: "CE",
    strike: 24350,
    qty: LOT_SIZE,
    entry: 142.5,
    exit: null,
    note: "Bull Call Spread · 24DEC",
    conviction: "MEDIUM",
    plan: "Hold into expiry while spot holds 24,200",
    review: "",
  },
  {
    id: "fixture-trade-2",
    date: TODAY,
    underlying: "NIFTY",
    side: "CE",
    strike: 24500,
    qty: LOT_SIZE,
    entry: 68.2,
    exit: 54.1,
    note: "Bull Call Spread · 24DEC (short leg)",
    conviction: "MEDIUM",
    plan: "Close against the long leg",
    review: "Exit inside the planned window",
  },
  {
    id: "fixture-trade-3",
    date: "2026-11-20",
    underlying: "BANKNIFTY",
    side: "PE",
    strike: 53200,
    qty: 30,
    entry: 118.4,
    exit: 143.7,
    note: "Hedged put spread",
    conviction: "LOW",
    plan: "Short-duration hedge",
    review: "",
  },
];

export const POSITIONING_ROWS: PositioningStrikeRow[] = Array.from({ length: 7 }, (_, index) => {
  const strike = 24050 + index * 100;
  const netCr = 4200 - index * 1850;
  return {
    strike,
    ce_class: index < 3 ? "Long Buildup" : "Short Buildup",
    ce_doi_shares: 1_240_000 + index * 82_000,
    ce_cr: 4100 - index * 1320,
    pe_class: index < 3 ? "Short Covering" : "Long Buildup",
    pe_doi_shares: 980_000 + index * 64_000,
    pe_cr: -900 + index * 740,
    net_cr: netCr,
  };
});

export const POSITIONING_DATA: PositioningData = {
  status: "ok",
  underlying: "NIFTY",
  expiry: EXPIRY,
  spot: SPOT,
  lot_size: LOT_SIZE,
  timestamp: "2026-11-27T09:45:00+05:30",
  baseline: "since_open",
  baseline_note: "Since open 09:15 IST",
  verdict: "bullish",
  initiated_cr: 12480,
  lean_pct: 68.4,
  state: { calls_cr: 14200, puts_cr: -1720, note: "Call OI builds into 24,350" },
  flow: { calls_cr: 9840, puts_cr: -2640, note: "Premium follows call OI" },
  initiated: { bearish_cr: -3840, bullish_cr: 12480, note: "Fresh bullish delta dominates" },
  split: { bearish_cr: -3840, bearish_pct: 23.5, bullish_cr: 12480, bullish_pct: 76.5 },
  read: { pct: 92.1, readable_shares: 9_210_000, total_shares: 10_000_000 },
  biggest_move: {
    strike: 24350,
    side: "CE",
    sentiment: "Long Buildup",
    label: "24,350 CE · Long Buildup",
    cr: 6420,
  },
  rows: POSITIONING_ROWS,
};
