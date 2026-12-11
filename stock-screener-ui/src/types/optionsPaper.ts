/**
 * UI contract for the options paper book.
 *
 * A position is a multi-leg option structure owned by the logged-in user.
 * `source: "replay"` means the entry was backdated from a recorded chain and
 * committed at replay start; it is a real paper position from that moment on.
 */

export type OptionPaperSource = "live" | "replay";
export type OptionPaperStatus = "open" | "closed" | "expired";
export type OptionAction = "BUY" | "SELL";
export type OptionType = "CE" | "PE";

export interface OptionPaperLegInput {
  action: OptionAction;
  opt: OptionType;
  /** Absolute strike or a reference such as ATM / ATM+1 resolved by the server. */
  strike: number | string;
  lots: number;
  instrumentKey?: string;
  /** Only sent when adding a leg to an existing position (staggered entries). */
  entryTs?: string;
  /** ATM IV in vol points, carried across the dock→replay navigation. */
  atmIv?: number | null;
}

export interface OptionPaperOrderRequest {
  underlying: string;
  expiry: string;
  source: OptionPaperSource;
  /** ISO timestamp, required when source is "replay". */
  entryTs?: string;
  /** Optional close bound for the replay preview; the order endpoint ignores it. */
  endTs?: string;
  legs: OptionPaperLegInput[];
  slippageTicks?: number;
  name?: string;
  notes?: string;
  comment?: string;
  dryRun?: boolean;
}

/** Dock preview payload; ``atmIv`` is UI-only and ignored by the order API. */
export interface OptionPaperPendingOrder extends OptionPaperOrderRequest {
  atmIv?: number | null;
}

export interface OptionPaperLeg {
  id: number;
  positionId: number;
  action: OptionAction;
  optType: OptionType;
  strike: number;
  lots: number;
  qty: number;
  instrumentKey: string | null;
  /** Per-leg entry time; null/absent means inherited from the parent position. */
  entryTs?: string | null;
  entryPremium: number;
  markPremium: number;
  markTs: string | null;
  exitPremium: number | null;
  /** Backend-booked entry costs and fill provenance; absent on legacy payloads. */
  entryCosts?: number | null;
  costsVersion?: string | null;
  entryCostBreakdown?: Record<string, number>;
  fillTime?: string | null;
  markSource?: string | null;
  markStale?: boolean;
  markAgeSec?: number | null;
  spotObservedAt?: string | null;
}

export interface OptionPaperPosition {
  id: number;
  uuid: string;
  userId: number;
  source: OptionPaperSource;
  status: OptionPaperStatus;
  underlying: string;
  expiry: string;
  name: string;
  entryTs: string;
  entrySpot: number;
  lots: number;
  netDebit: number;
  costsEst: number;
  maxProfit: number;
  maxLoss: number;
  breakevens: number[];
  realizedPnl: number;
  closeReason: string | null;
  closedAt: string | null;
  notes: string;
  comment: string;
  legs: OptionPaperLeg[];
  /** Live mark-to-market P&L, supplied by the list/detail readers. */
  unrealizedPnl: number;
  totalPnl: number;
  markSpot: number;
  markTs: string | null;
  dte: number;
  createdAt: string;
  updatedAt: string;
  /** Slippage booked on the order, when the backend carries it. */
  slippageTicks?: number | null;
  slippagePoints?: number | null;
}

export interface OptionPaperOrderResult {
  dryRun: boolean;
  position: OptionPaperPosition | null;
  replay: OptionReplayResult | null;
}

export interface ReplayCoverage {
  frames: number;
  first: string | null;
  last: string | null;
  gaps: number;
  /** Unpriced-after-fill frame times, when the backend carries them. */
  gapList?: string[];
  /** Expected one-minute frames for the window, when the backend sends it. */
  expectedFrames?: number | null;
  /** Recording cadence in seconds, when the backend sends it. */
  cadenceSec?: number | null;
  /** Distinct recording days in the window, when the backend sends it. */
  distinctDays?: number | null;
  /** Calendar span of the window in days, when the backend sends it. */
  spanDays?: number | null;
  /** Frames per IST day (`YYYY-MM-DD` → count), when the backend sends it. */
  perDay?: Record<string, number>;
}

/** Backend-booked per-leg P&L at one frame; absent on legacy payloads. */
export interface ReplayLegFramePnl {
  grossPnl?: number | null;
  entryCostsBooked?: number | null;
  netPnl?: number | null;
}

export interface ReplayFrame {
  t: string;
  spot: number;
  marks: Record<string, number>;
  /** Legs already entered at this frame (staggered entries). */
  active?: Record<string, boolean>;
  priced: boolean;
  grossPnl: number;
  netPnl: number;
  netDebit: number;
  equity: number;
  /** Entry charges booked by the backend up to this frame; null/absent on legacy payloads. */
  chargesBooked?: number | null;
  /** Running drawdown computed by the backend; null/absent on legacy payloads. */
  maxDrawdown?: number | null;
  /** Per-leg booked P&L keyed by the leg's backend `key`; absent on legacy payloads. */
  legs?: Record<string, ReplayLegFramePnl>;
  /** When the carried spot was actually observed; null when never observed. */
  spotObservedAt?: string | null;
  /**
   * When each leg's carried mark was last observed (per-leg ISO map on the
   * current backend; a scalar string is passed through from older shapes).
   */
  markObservedAt?: Record<string, string | null> | string | null;
  /** Mark provenance (scalar, or per-leg map when the backend sends one). */
  markSource?: string | Record<string, string | null> | null;
}

/** One replay leg with its backend-booked entry costs; cost fields absent on legacy payloads. */
export interface OptionReplayLeg {
  key?: string | null;
  action: OptionAction;
  opt: OptionType;
  strike: number;
  lots: number;
  qty: number;
  entryPremium: number;
  entryTime?: string | null;
  fillTime?: string | null;
  entryCosts?: number | null;
  entryCostBreakdown?: Record<string, number>;
  costsVersion?: string | null;
}

/** 5-minute real OHLC for one leg; gaps are omitted by the backend. */
export interface ReplayLegCandle {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface OptionReplayResult {
  positionId: number | null;
  underlying: string;
  expiry: string;
  source: OptionPaperSource;
  /** Raw provider source as sent by the backend (e.g. snapshot/file), never remapped. */
  rawSource?: string | null;
  /** Requested/signal entry time of the replay, when the backend carries it. */
  entryTime?: string | null;
  /** First fill time across legs, when the backend carries it. */
  fillTime?: string | null;
  /** Echo of the requested close bound, when one was supplied. */
  endTs?: string | null;
  /** Per-leg candles keyed like the marks: `${strike}-${CE|PE}`. */
  legCandles?: Record<string, ReplayLegCandle[]>;
  frames: ReplayFrame[];
  legs: OptionReplayLeg[];
  netDebit: number;
  summary: {
    realized: number;
    unrealized: number;
    total: number;
    maxDrawdown: number;
    costs: number;
    /** Backend-booked entry costs; falls back to legacy `costs` in the normalizer. */
    entryCosts?: number | null;
    costsVersion?: string | null;
    /** Close-bound fields: present only when the request supplied `endTs`. */
    closedAt?: string | null;
    markAt?: string | null;
    exitCosts?: number | null;
    netIfClosed?: number | null;
    /** Per-leg close-bound values keyed by backend leg key; absent on legacy payloads. */
    exitCostsByLeg?: Record<string, number | null>;
    netIfClosedByLeg?: Record<string, number | null>;
  };
  coverage: ReplayCoverage;
  payoff: {
    spots: number[];
    expiry: number[];
    /** Null survives normalization (unbounded side); never coerced to 0. */
    maxProfit?: number | null;
    maxLoss?: number | null;
    maxProfitUnbounded?: boolean;
    maxLossUnbounded?: boolean;
  };
  breakevens: number[];
  /** Null when that payoff side is unbounded; never 0-coerced. */
  maxProfit: number | null;
  maxLoss: number | null;
  maxProfitUnbounded?: boolean;
  maxLossUnbounded?: boolean;
  skipped: string | null;
  /** Machine code behind `skipped` (e.g. `no_fill_bar`), when the backend sends it. */
  skippedCode?: string | null;
}

export interface ReplaySession {
  underlying: string;
  expiry: string;
  date: string;
  source: "snapshot" | "chain10s" | "upstox";
  frames: number;
  /** Frames usable for this expiry (backend); absent on older payloads. */
  usableFrames?: number;
  firstTs?: string | null;
  lastTs?: string | null;
}

export interface ChainSnapshotLeg {
  strike: number;
  ceLtp: number;
  peLtp: number;
  ceOi: number;
  peOi: number;
}

export interface ChainSnapshot {
  t: string;
  spot: number;
  expiry: string;
  legs: ChainSnapshotLeg[];
  source: string;
  gaps: number;
}
