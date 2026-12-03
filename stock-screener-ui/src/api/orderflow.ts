import { apiGet, apiPost } from "./utils";

export interface OrderFlowLevel {
  price: number;
  buy: number;
  sell: number;
  unknown: number;
}

export interface OrderFlowBar {
  t: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number;
  buy: number;
  sell: number;
  unknown: number;
  delta: number;
  cvd: number;
  coalesced: number;
  levels: OrderFlowLevel[];
}

export interface OrderFlowBookLevel {
  price: number;
  quantity: number;
  orders?: number;
}

export interface OrderFlowBook {
  t: string | null;
  bids: OrderFlowBookLevel[];
  asks: OrderFlowBookLevel[];
}

export interface OrderFlowBookSnapshot {
  t: string;
  b: [number, number, number][];
  a: [number, number, number][];
}

export interface OrderFlowBigPrint {
  t: string;
  price: number;
  qty: number;
  side: number;
}

export interface OrderFlowSessionStats {
  first_ts: string | null;
  last_ts: string | null;
  open: number | null;
  high: number | null;
  low: number | null;
  last: number | null;
  prev_close: number | null;
  change_pct: number;
  volume: number;
  day_volume: number;
  buy: number;
  sell: number;
  unknown: number;
  delta: number;
  cvd: number;
  prints: number;
  coalesced: number;
  unknown_pct: number;
}

export interface OrderFlowCapabilities {
  depth_levels: number;
  has_order_counts: boolean;
  prints: boolean;
  side_inferred: boolean;
  feed?: string;
}

export interface OrderFlowPayload {
  symbol: string;
  contract: string;
  feed: string;
  live: boolean;
  market_open: boolean;
  reason?: string;
  capabilities: OrderFlowCapabilities;
  session?: OrderFlowSessionStats | null;
  bars: OrderFlowBar[];
  profile: { price: number; buy: number; sell: number; unknown: number; total: number }[];
  big_prints?: OrderFlowBigPrint[];
  book: OrderFlowBook | null;
  book_series?: OrderFlowBookSnapshot[];
  limits?: Record<string, string>;
  meta?: Record<string, unknown>;
}

/** Server response when there is neither a live buffer nor a recorded file. */
export interface OrderFlowEmpty {
  live: false;
  session: null;
  symbol: string;
  reason: string;
  market_open: boolean;
  capabilities: OrderFlowCapabilities;
}

export interface OrderFlowSessionInfo {
  date: string;
  symbol: string;
  contract: string | null;
  bytes: number;
  started_at: string | null;
}

export interface OrderFlowStatus {
  running: boolean;
  symbol: string;
  underlying: string;
  contract: string | null;
  broker_symbol: string | null;
  expiry: string | null;
  feed: string;
  date: string | null;
  started_at: string | null;
  last_tick: string | null;
  ticks: number;
  records: number;
  last_error: string | null;
  file: string | null;
  market_open: boolean;
  capabilities: OrderFlowCapabilities;
  sessions: OrderFlowSessionInfo[];
  underlyings: string[];
  data_root: string;
}

export interface StartOrderFlowBody {
  underlying: string;
  feed?: string;
  contract?: string;
}

export function getOrderFlowStatus(): Promise<OrderFlowStatus> {
  return apiGet<OrderFlowStatus>("/api/orderflow/status");
}

export function startOrderFlow(body: StartOrderFlowBody): Promise<Record<string, unknown>> {
  return apiPost<Record<string, unknown>>("/api/orderflow/start", body);
}

export function stopOrderFlow(): Promise<Record<string, unknown>> {
  return apiPost<Record<string, unknown>>("/api/orderflow/stop");
}

export function getOrderFlowSession(params: {
  date?: string;
  symbol?: string;
  include_series?: boolean;
  minutes?: number;
  signal?: AbortSignal;
}): Promise<OrderFlowPayload | OrderFlowEmpty> {
  const { signal, ...rest } = params;
  return apiGet<OrderFlowPayload | OrderFlowEmpty>("/api/orderflow/session", rest, signal ? { signal } : undefined);
}

export function isOrderFlowEmpty(
  payload: OrderFlowPayload | OrderFlowEmpty | null | undefined,
): payload is OrderFlowEmpty {
  return !!payload && (payload as OrderFlowEmpty).session === null;
}
