/**
 * Live Fyers tick stream for the chart's last candle.
 *
 * Contract (api/reports_api/fyers_ws.py):
 *   GET /ws/fyers/ticks?symbol=NIFTY[&token=<app JWT>]
 *   {"type":"tick","symbol":"NIFTY50-INDEX","requested_symbol":"NIFTY","data":{"ltp":...},"ts":...}
 *   {"type":"status","state":...,"reason":...,"detail"?,"market_open":...}
 *
 * One socket per symbol (the backend opens one hub subscription per client);
 * a module-level manager ref-counts consumers so a second mount of the same
 * symbol never opens a second socket. The broker token is resolved server-side
 * from the DB; the app JWT is required by the backend handshake and sent as
 * the `token` query param — the same mechanism the nifty report/burst
 * streams use (re-read on every reconnect so a refreshed token is picked up).
 *
 * Poll precedence (for the chart lane): while `isLive()` is true the stream is
 * authoritative and the poll must be suppressed; on disconnected / reconnecting /
 * market_closed the poll is the fallback. This module never starts a poll.
 *
 * State is per consumer, not one global aggregate: each hook mount aggregates
 * only the sessions it holds, so a second chart lane's connected socket (or a
 * sibling's market_closed) cannot mask the lane whose feed is actually down.
 * The socket-level aggregate stays available as `aggregateState()`.
 */
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { API_BASE } from "@/api/config";
import { finiteNumber } from "@/api/wireParse";
import { getAccessToken } from "@/state/auth";

const WS_PATH = "/ws/fyers/ticks";
const MIN_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 15_000;

export function fyersBackoffMs(attempt: number): number {
  return Math.min(MIN_RECONNECT_MS * 2 ** attempt, MAX_RECONNECT_MS);
}

/** App JWT goes in the `token` query param, mirroring the nifty WS streams. */
export function buildFyersTicksUrl(base: string, symbol: string, token?: string | null): string {
  const wsBase = base.replace(/^http/, "ws").replace(/\/+$/, "");
  const params = new URLSearchParams({ symbol });
  if (token) params.set("token", token);
  return `${wsBase}${WS_PATH}?${params.toString()}`;
}

export interface FyersTick {
  /** Requested symbol, e.g. NIFTY — the key callers look up. */
  symbol: string;
  /** Hub/app symbol the backend routes, e.g. NIFTY50-INDEX. */
  brokerSymbol: string;
  ltp: number;
  ts: string | number | null;
  raw: Record<string, unknown>;
}

export type FyersStreamState =
  | "connecting"
  | "connected"
  | "market_closed"
  | "market_open"
  | "reconnecting"
  | "disconnected"
  | "error";

const STATES: readonly string[] = [
  "connecting",
  "connected",
  "market_closed",
  "market_open",
  "reconnecting",
  "disconnected",
  "error",
];
function isStreamState(value: unknown): value is FyersStreamState {
  return typeof value === "string" && STATES.includes(value);
}

// Aggregate precedence: a single live feed beats a closed/market-open sibling.
const PRIORITY: readonly FyersStreamState[] = [
  "connected",
  "market_open",
  "connecting",
  "reconnecting",
  "market_closed",
  "error",
  "disconnected",
];

interface Session {
  symbol: string;
  socket: WebSocket | null;
  timer?: ReturnType<typeof setTimeout>;
  retryCount: number;
  clients: number;
  state: FyersStreamState;
  detail?: string;
  closing: boolean;
}

interface SymbolState {
  state: FyersStreamState;
  detail?: string;
}

interface Snapshot {
  ticks: Record<string, FyersTick>;
  /** Latest state of each symbol's own subscription. */
  states: Record<string, SymbolState>;
  /** Socket-level aggregate across every mounted subscription. */
  state: FyersStreamState;
  detail?: string;
}

const sessions = new Map<string, Session>();
let ticks: Record<string, FyersTick> = {};
let streamState: FyersStreamState = "disconnected";
let streamDetail: string | undefined;
const subscribers = new Set<() => void>();

function notify(): void {
  for (const listener of subscribers) listener();
}

function snapshot(): Snapshot {
  const states: Record<string, SymbolState> = {};
  for (const [symbol, session] of sessions) {
    states[symbol] = { state: session.state, detail: session.detail };
  }
  return { ticks, states, state: streamState, detail: streamDetail };
}

/** Same precedence as the old global aggregate, applied to any subset. */
function pickAggregate(entries: readonly SymbolState[]): SymbolState {
  for (const state of PRIORITY) {
    const match = entries.find((entry) => entry.state === state);
    if (match) return { state, detail: match.detail };
  }
  return { state: "disconnected" };
}

function recomputeAggregate(): void {
  const next = pickAggregate(
    [...sessions.values()].map((session) => ({
      state: session.state,
      detail: session.detail,
    })),
  );
  streamState = next.state;
  streamDetail = next.detail;
}

/** Recompute the socket-level aggregate and push a fresh snapshot. */
function publish(): void {
  recomputeAggregate();
  notify();
}

function applyState(
  session: Session,
  state: FyersStreamState,
  detail?: string,
): void {
  if (session.state === state && session.detail === detail) return;
  session.state = state;
  session.detail = detail;
  // Notify on every session change, not only when the aggregate moves: a
  // sibling's state is invisible to the aggregate but not to its consumer.
  publish();
}

function detach(ws: WebSocket): void {
  ws.onopen = null;
  ws.onmessage = null;
  ws.onclose = null;
  ws.onerror = null;
}

function handleFrame(data: unknown, session: Session): void {
  let frame: Record<string, unknown>;
  try {
    frame = (typeof data === "string" ? JSON.parse(data) : data) as Record<
      string,
      unknown
    >;
  } catch {
    return;
  }
  if (!frame || typeof frame !== "object") return;

  if (frame.type === "tick") {
    const payload = frame.data as Record<string, unknown> | null | undefined;
    // Shared wire parser: finite numbers and non-blank numeric strings only.
    // Unlike `Number()`, "" / "  " / true / [42] / null are rejected instead
    // of being coerced to 0 / 1 / 42, so a malformed frame cannot walk the
    // last candle to a bogus price.
    const ltp = finiteNumber(payload?.ltp);
    if (ltp === null) return;
    const brokerSymbol =
      typeof frame.symbol === "string" ? frame.symbol : session.symbol;
    const ts =
      typeof frame.ts === "string" || typeof frame.ts === "number"
        ? frame.ts
        : null;
    ticks = {
      ...ticks,
      [session.symbol]: {
        symbol: session.symbol,
        brokerSymbol,
        ltp,
        ts,
        raw: frame,
      },
    };
    notify();
  } else if (frame.type === "status" && isStreamState(frame.state)) {
    const detail =
      (typeof frame.detail === "string" ? frame.detail : null) ??
      (typeof frame.reason === "string" ? frame.reason : undefined);
    applyState(session, frame.state, detail);
  }
}

function scheduleReconnect(session: Session): void {
  if (session.closing || session.timer !== undefined) return;
  session.retryCount += 1;
  applyState(session, "reconnecting");
  session.timer = setTimeout(() => {
    session.timer = undefined;
    if (session.closing) return;
    const dead = session.socket;
    session.socket = null;
    if (dead) {
      detach(dead);
      try {
        dead.close();
      } catch {
        /* already gone */
      }
    }
    connect(session);
  }, fyersBackoffMs(session.retryCount - 1));
}

function connect(session: Session): void {
  if (session.closing) return;
  // CONNECTING (0) or OPEN (1) means this symbol already has a socket.
  if (session.socket && (session.socket.readyState === 0 || session.socket.readyState === 1)) {
    return;
  }

  let ws: WebSocket;
  try {
    ws = new WebSocket(buildFyersTicksUrl(API_BASE, session.symbol, getAccessToken()));
  } catch {
    scheduleReconnect(session);
    return;
  }
  session.socket = ws;

  ws.onopen = () => {
    if (session.closing || session.socket !== ws) return;
    session.retryCount = 0;
    applyState(session, "connected");
  };

  ws.onmessage = (event: MessageEvent) => {
    if (session.socket === ws) handleFrame(event.data, session);
  };

  ws.onclose = () => {
    if (session.closing || session.socket !== ws) return;
    session.socket = null;
    scheduleReconnect(session);
  };

  // onclose drives the retry; this covers environments that emit an error
  // without ever closing. The timer guard keeps one reconnect per failure.
  ws.onerror = () => {
    if (session.closing || session.socket !== ws) return;
    scheduleReconnect(session);
  };
}

function teardownSession(session: Session): void {
  session.closing = true;
  if (session.timer !== undefined) {
    clearTimeout(session.timer);
    session.timer = undefined;
  }
  const dead = session.socket;
  session.socket = null;
  if (dead) {
    detach(dead);
    try {
      if (dead.readyState !== 3) dead.close();
    } catch {
      /* already gone */
    }
  }
  sessions.delete(session.symbol);
  const { [session.symbol]: _removed, ...rest } = ticks;
  ticks = rest;
  publish();
}

function register(symbol: string): Session {
  let session = sessions.get(symbol);
  if (!session) {
    session = {
      symbol,
      socket: null,
      retryCount: 0,
      clients: 0,
      state: "disconnected",
      closing: false,
    };
    sessions.set(symbol, session);
    connect(session);
  }
  session.clients += 1;
  publish();
  return session;
}

function release(session: Session): void {
  session.clients -= 1;
  if (session.clients <= 0) teardownSession(session);
}

/** Test-only: drop all consumers and connection state between isolated cases. */
export function __resetFyersTickStream(): void {
  for (const session of sessions.values()) teardownSession(session);
  sessions.clear();
  ticks = {};
  streamState = "disconnected";
  streamDetail = undefined;
  notify();
}

export interface UseFyersTickStreamArgs {
  symbols: () => readonly string[];
  enabled?: () => boolean;
}

function normalizeSymbol(symbol: string): string {
  return String(symbol).toUpperCase();
}

export interface FyersTickStreamApi {
  ticks: () => Readonly<Record<string, FyersTick>>;
  lastTick: (symbol: string) => FyersTick | null;
  /** This consumer's state: aggregate over the sessions it holds, nothing else. */
  state: () => FyersStreamState;
  detail: () => string | undefined;
  connected: () => boolean;
  /**
   * Gate for the chart poll: true only when this consumer's feed is
   * authoritative. A sibling lane's connected socket does not count.
   */
  isLive: () => boolean;
  isDisconnected: () => boolean;
  isReconnecting: () => boolean;
  isMarketClosed: () => boolean;
  /** Socket-level aggregate across every mounted consumer (old behaviour). */
  aggregateState: () => FyersStreamState;
  aggregateDetail: () => string | undefined;
  /** Exact state of one symbol's subscription, or null when none exists. */
  stateFor: (symbol: string) => FyersStreamState | null;
  detailFor: (symbol: string) => string | undefined;
}

export function useFyersTickStream(
  args: UseFyersTickStreamArgs,
): FyersTickStreamApi {
  const normalized = (): string[] =>
    args
      .symbols()
      .map(normalizeSymbol)
      .filter(Boolean);
  const enabled = (): boolean => args.enabled?.() ?? true;

  const [view, setView] = createSignal<Snapshot>(snapshot());
  createEffect(() => {
    const unsubscribe = subscribe(() => setView(snapshot()));
    onCleanup(unsubscribe);
  });

  const held = new Map<string, Session>();
  // Reactive mirror of `held` so the per-consumer state memo recomputes when
  // the subscription set changes, not only when a socket state does.
  const [heldSymbols, setHeldSymbols] = createSignal<readonly string[]>([]);
  createEffect(() => {
    const wanted = new Set(enabled() ? normalized() : []);
    for (const [symbol, session] of held) {
      if (!wanted.has(symbol)) {
        release(session);
        held.delete(symbol);
      }
    }
    for (const symbol of wanted) {
      if (!held.has(symbol)) held.set(symbol, register(symbol));
    }
    setHeldSymbols([...held.keys()]);
  });
  onCleanup(() => {
    for (const session of held.values()) release(session);
    held.clear();
  });

  /** State of this consumer's own subscriptions, never a sibling's. */
  const own = createMemo(() =>
    pickAggregate(
      heldSymbols().map(
        (symbol) => view().states[symbol] ?? { state: "disconnected" as const },
      ),
    ),
  );

  return {
    ticks: () => view().ticks,
    lastTick: (symbol: string) => view().ticks[normalizeSymbol(symbol)] ?? null,
    state: () => own().state,
    detail: () => own().detail,
    connected: () => own().state === "connected",
    isLive: () => own().state === "connected",
    isDisconnected: () => own().state === "disconnected" || own().state === "error",
    isReconnecting: () =>
      own().state === "reconnecting" || own().state === "connecting",
    isMarketClosed: () => own().state === "market_closed",
    aggregateState: () => view().state,
    aggregateDetail: () => view().detail,
    stateFor: (symbol: string) => view().states[normalizeSymbol(symbol)]?.state ?? null,
    detailFor: (symbol: string) => view().states[normalizeSymbol(symbol)]?.detail,
  };
}

function subscribe(listener: () => void): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
