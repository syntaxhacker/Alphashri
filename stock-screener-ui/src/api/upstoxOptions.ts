import { fetchWithAuth } from "../state/auth";

import { API_BASE } from "@/api/config";
import { ApiError, apiErrorFromResponse } from "./apiError";
import { dedupeInFlight } from "./requestDedupe";

export interface OptionGreeks {
  delta: number;
  gamma: number;
  vega: number;
  theta: number;
  iv: number;
  pop?: number;
}

export interface MarketData {
  ltp: number;
  volume: number;
  oi: number;
  bid_price: number;
  ask_price: number;
  prev_oi: number;
  close_price?: number;
  bid_qty?: number;
  ask_qty?: number;
  /** Backend per-leg OI change; null when prev_oi was not served (unknown, not 0). */
  oi_change?: number | null;
  oi_change_pct?: number | null;
}

export interface OptionContract {
  instrument_key: string;
  trading_symbol: string;
  strike_price: number;
  expiry: string;
  instrument_type: string;
  lot_size?: number;
  tick_size?: number;
  weekly?: boolean;
  market_data?: MarketData;
  /** Backend per-leg OI change (mirrored inside market_data); null = unknown. */
  oi_change?: number | null;
  oi_change_pct?: number | null;
  option_greeks?: OptionGreeks;
  sentiment?: {
    type: string;
    color: string;
    label: string;
  };
}

export interface Underlying {
  symbol: string;
  name: string;
  instrument_key: string;
  lot_size: number;
  tick_size: number;
}

export interface Expiry {
  date: string;
  weekly: boolean;
  days_to_expiry: number;
}

export interface OptionChainSummary {
  /** Null when there is no CE OI to divide by — never a 0 sentinel. */
  pcr: number | null;
  /** Null when no OI means no pain level — never a 0 sentinel. */
  max_pain: number | null;
  expected_move: {
    upper: number;
    lower: number;
    range: number;
  } | null;
  total_ce_oi: number;
  total_pe_oi: number;
  dte: number;
  atm_iv?: number | null;
}

export interface OptionChainWall {
  strike: number;
  side?: string | null;
  strength?: number | null;
  oi?: number | null;
}

export interface OptionChainLevels {
  spot?: number | null;
  step?: number | null;
  call_wall?: OptionChainWall | null;
  put_wall?: OptionChainWall | null;
  call_walls?: OptionChainWall[] | null;
  put_walls?: OptionChainWall[] | null;
  max_pain?: { strike: number; side?: string | null; strength?: number | null; payout?: number | null } | null;
}

export interface StrikeRow {
  strike: number;
  ce: OptionContract | null;
  pe: OptionContract | null;
  pcr?: number | null;
}

export interface OptionChainResponse {
  status: string;
  underlying: string;
  expiry: string;
  spot: number;
  timestamp?: string;
  chain: StrikeRow[];
  summary?: OptionChainSummary;
  levels?: OptionChainLevels | null;
}

export interface FyersSymbolResponse {
  symbol: string;
  fyToken: number | string | null;
  oi?: number | null;
  oich?: number | null;
}

export interface SpotPriceResponse {
  status: string;
  underlying: string;
  spot: number;
}

export interface Position {
  instrument_key: string;
  trading_symbol: string;
  quantity: number;
  average_price: number;
  current_price?: number;
  pnl?: number;
  option_type: "CE" | "PE";
  strike_price: number;
  expiry: string;
}

export interface PositionsResponse {
  status: string;
  positions: Position[];
}

export type {
  PositioningBiggestMove,
  PositioningData,
  PositioningMode,
  PositioningStrikeRow,
  PositioningVerdict,
  PositioningView,
} from "../utils/positioning";
export type PositioningResponse = import("../utils/positioning").PositioningData & {
  mode?: string;
};

/** Kept as a named export for existing panels; now a shared-contract subclass. */
export class PositioningApiError extends ApiError {
  declare readonly status: number;

  constructor(
    message: string,
    status: number,
    retryAfterMs: number | null = null,
    code: string | null = null,
  ) {
    super(message, status, retryAfterMs, undefined, code);
    this.name = "PositioningApiError";
  }
}

export async function getPositioning(
  underlying: string,
  expiryDate: string,
  mode = "since_open",
): Promise<PositioningResponse> {
  const key = `positioning\u0000${underlying.toUpperCase()}\u0000${expiryDate}\u0000${mode}`;
  const result = await dedupeInFlight(key, async (signal) => {
    const params = new URLSearchParams({ expiry: expiryDate, mode });
    const res = await fetchWithAuth(
      `${API_BASE}/api/options/positioning/${underlying}?${params.toString()}`,
      { signal },
    );
    if (!res.ok) {
      const err = await apiErrorFromResponse(res, "Failed to fetch positioning");
      throw new PositioningApiError(err.message, err.status ?? res.status, err.retryAfterMs, err.code);
    }
    return (await res.json()) as PositioningResponse;
  });
  // A caller that aborted its own signal never observes a flight result; the
  // component's cancelled guard already handles that path.
  if (result === null) throw new PositioningApiError("Positioning request cancelled", 0);
  return result;
}

export async function getUnderlyings(): Promise<Underlying[]> {
  const res = await fetchWithAuth(`${API_BASE}/api/options/underlyings`);
  if (!res.ok) throw await apiErrorFromResponse(res, "Failed to fetch underlyings");
  const data = await res.json();
  return data.underlyings || [];
}

export async function getExpiries(underlying: string): Promise<Expiry[]> {
  const res = await fetchWithAuth(`${API_BASE}/api/options/expiries/${underlying}`);
  if (!res.ok) throw await apiErrorFromResponse(res, "Failed to fetch expiries");
  const data = await res.json();
  return data.expiries || [];
}

export async function getOptionChain(
  underlying: string,
  expiryDate: string,
): Promise<OptionChainResponse> {
  // Dock and workspace chain consumers can load the same (underlying, expiry)
  // at the same time; the store's generation guard keeps the newest result,
  // this keeps the duplicate request from being sent at all.
  const result = await dedupeInFlight(
    `option-chain\u0000${underlying}\u0000${expiryDate}`,
    async () => {
      const res = await fetchWithAuth(
        `${API_BASE}/api/options/chain/${underlying}?expiry=${expiryDate}`,
      );
      if (!res.ok) throw await apiErrorFromResponse(res, "Failed to fetch option chain");
      return (await res.json()) as OptionChainResponse;
    },
  );
  if (result === null) throw new Error("Option chain request cancelled");
  return result;
}

export async function getFyersSymbol(
  underlying: string,
  expiry: string,
  strike: number,
  optionType: string,
): Promise<FyersSymbolResponse> {
  const params = new URLSearchParams({
    underlying,
    expiry,
    strike: String(strike),
    option_type: optionType,
  });
  const res = await fetchWithAuth(`${API_BASE}/api/options/fyers-symbol?${params.toString()}`);
  if (!res.ok) throw await apiErrorFromResponse(res, "Failed to resolve Fyers symbol");
  return res.json();
}

export async function getSpotPrice(underlying: string): Promise<SpotPriceResponse> {
  const res = await fetchWithAuth(`${API_BASE}/api/options/spot/${underlying}`);
  if (!res.ok) throw await apiErrorFromResponse(res, "Failed to fetch spot price");
  return res.json();
}

/** How long a known broker-auth failure short-circuits positions reads. */
export const POSITIONS_AUTH_RETRY_MS = 5 * 60_000;

let positionsAuthBlockedUntil = 0;

/** Test-only teardown for the auth latch below (`__resetX` convention). */
export function __resetPositionsAuthLatch(): void {
  positionsAuthBlockedUntil = 0;
}

/**
 * Broker-not-connected is a normal state for this analytics-only app: the
 * portfolio read needs an OAuth token it does not have, so the endpoint 401s
 * (`upstox_auth_required`) while chain reads succeed. Surface it as quiet
 * empty positions and latch the failure — every retry would otherwise repeat
 * the 401 (and its browser console noise) on each Options mount. The latch
 * expires after {@link POSITIONS_AUTH_RETRY_MS} so a reconnected broker is
 * picked up without a reload. The backend keeps its structured 401 contract.
 */
export async function getPositions(): Promise<PositionsResponse> {
  if (Date.now() < positionsAuthBlockedUntil) {
    return { status: "ok", positions: [] };
  }
  const res = await fetchWithAuth(`${API_BASE}/api/options/positions`);
  if (!res.ok) {
    const err = await apiErrorFromResponse(res, "Failed to fetch positions");
    if (err.code === "upstox_auth_required") {
      positionsAuthBlockedUntil = Date.now() + POSITIONS_AUTH_RETRY_MS;
      return { status: "ok", positions: [] };
    }
    throw err;
  }
  return res.json();
}
