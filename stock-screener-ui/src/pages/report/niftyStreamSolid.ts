/**
 * Solid port of src/hooks/useNiftyReportStream.ts + niftyStreamCore.ts
 * (both still React) — identical semantics, accessor-based API:
 * `report()`, `tape()`, `sensex()`, `connected()`, `error()` and
 * `useNiftySpotTick()`.
 *
 * The tick store is module-level, same as the React original, so parity
 * tests that drive `setLiveTick(...)` see the same frames.
 */
import { batch, createEffect, createSignal, onCleanup } from "solid-js";
import { API_BASE } from "@/api/config";
import { normalizeReport, normalizeSensex, normalizeTapeRow, normalizeBurst } from "@/api/reportNifty";
import { getAccessToken } from "@/state/auth";
import type { NiftyReport, NiftySensex, NiftyTape } from "@/types/niftyReport";

const MIN_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 15_000;

function backoffMs(attempt: number): number {
  return Math.min(MIN_RECONNECT_MS * 2 ** attempt, MAX_RECONNECT_MS);
}

export interface NiftySpotTick {
  spot: number;
  ts: string | null;
  change_pct: number | null;
}

let liveTick: NiftySpotTick | null = null;
const tickListeners = new Set<() => void>();

function emitTick(): void {
  // A frame reaches every subscriber as one commit, not one DOM pass each.
  batch(() => {
    for (const listener of tickListeners) listener();
  });
}

export function setLiveTick(tick: NiftySpotTick | null): void {
  liveTick = tick;
  emitTick();
}

function subscribeTick(listener: () => void): () => void {
  tickListeners.add(listener);
  return () => {
    tickListeners.delete(listener);
  };
}

export function useNiftySpotTick() {
  const [tick, setTick] = createSignal<NiftySpotTick | null>(liveTick);
  createEffect(() => {
    const unsubscribe = subscribeTick(() => setTick(liveTick));
    onCleanup(unsubscribe);
  });
  return tick;
}

export interface NiftyStreamHandlers {
  onFrame: (frame: unknown) => void;
  onOpen?: () => void;
  onReconnect?: () => void;
  onDisconnect?: () => void;
  /** Terminal server rejection (close 1008): no reconnect follows. */
  onTerminalError?: (message: string) => void;
}

function useNiftyStreamCore(args: {
  url: () => string;
  enabled: () => boolean;
  handlers: NiftyStreamHandlers;
}): void {
  const handlerRef = { current: args.handlers };
  handlerRef.current = args.handlers;

  createEffect(() => {
    const enabled = args.enabled();
    const { onFrame, onOpen, onReconnect, onDisconnect, onTerminalError } = handlerRef.current;

    if (!enabled || typeof WebSocket === "undefined") {
      onDisconnect?.();
      return;
    }

    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      timer = undefined;
      let socket: WebSocket;
      try {
        // Re-evaluate per attempt so a reconnect after login/token refresh
        // sends the current access token (the handshake now requires it).
        socket = new WebSocket(args.url());
      } catch {
        attempt += 1;
        timer = setTimeout(connect, backoffMs(attempt));
        return;
      }
      ws = socket;

      socket.onopen = () => {
        if (closed) return;
        attempt = 0;
        onOpen?.();
      };

      socket.onmessage = (event) => {
        try {
          onFrame(JSON.parse(String(event.data)));
        } catch {
        }
      };

      const scheduleReconnect = () => {
        if (closed || timer !== undefined) return;
        attempt += 1;
        timer = setTimeout(connect, backoffMs(attempt));
        onReconnect?.();
      };
      socket.onclose = (event) => {
        if (event?.code === 1008) {
          // Policy violation (bad tf/token): the server rejects every retry
          // identically, so this close is terminal — cancel any reconnect a
          // preceding onerror already scheduled instead of looping forever.
          closed = true;
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
          onTerminalError?.("websocket closed by server (1008: policy violation)");
          onDisconnect?.();
          return;
        }
        scheduleReconnect();
      };
      socket.onerror = scheduleReconnect;
    };

    connect();

    onCleanup(() => {
      closed = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      const socket = ws;
      ws = null;
      if (socket) {
        socket.onclose = null;
        socket.onerror = null;
        try {
          socket.close();
        } catch {
        }
      }
      onDisconnect?.();
    });
  });
}

export function reportWsUrl(
  base: string,
  opts: { expiry?: string; tf?: string; token?: string | null } = {},
): string {
  const wsBase = base.replace(/^http/, "ws");
  const params = new URLSearchParams();
  if (opts.expiry) params.set("expiry", opts.expiry);
  // 1m is the backend default: omit it so the default URL stays byte-identical.
  if (opts.tf && opts.tf !== "1m") params.set("tf", opts.tf);
  if (opts.token) params.set("token", opts.token);
  const qs = params.toString();
  return `${wsBase}/ws/nifty/report${qs ? `?${qs}` : ""}`;
}

function normalizeAuxTape(raw: unknown): NiftyTape {
  const r = (raw ?? {}) as Record<string, unknown>;
  const toNum = (v: unknown, fallback = 0): number =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;
  const tape: NiftyTape = {
    date: String(r.date ?? ""),
    interval_sec: toNum(r.interval_sec ?? r.intervalSec, 60),
    rows: (Array.isArray(r.rows) ? r.rows : []).map((row) =>
      normalizeTapeRow((row ?? {}) as Record<string, unknown>),
    ),
  };
  const baseline = r.baseline_t ?? r.baselineT;
  if (typeof baseline === "string" && baseline) tape.baseline_t = baseline;
  return tape;
}

/**
 * Content signature of a raw aux tape, computed *before* normalization.
 * The backend resends aux every `AUX_RESEND_SEC` even when nothing changed, and
 * re-normalizing 375 rows costs ~7 ms; stringify is an order of magnitude cheaper
 * and still covers every field, so an identical payload skips both the normalize
 * and the store write. Returns null when the payload cannot be serialized.
 */
function auxTapeSignature(raw: unknown): string | null {
  try {
    const json = JSON.stringify(raw);
    return typeof json === "string" ? json : null;
  } catch {
    return null;
  }
}

export function useNiftyReportStream(args: { expiry?: string; tf?: string; enabled: boolean }) {
  const [report, setReport] = createSignal<NiftyReport | null>(null);
  const [tape, setTape] = createSignal<NiftyTape | null>(null);
  const [sensex, setSensex] = createSignal<NiftySensex | null>(null);
  const [connected, setConnected] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let lastAuxSignature: string | null = null;
  // This socket already surfaced its terminal error: a following 1008 close
  // must not surface a second (generic) message over the frame's own.
  let errorSurfaced = false;

  createEffect(() => {
    if (!args.enabled) {
      batch(() => {
        setLiveTick(null);
        setReport(null);
        setTape(null);
        setSensex(null);
        setError(null);
      });
      lastAuxSignature = null;
      errorSurfaced = false;
    }
  });

  useNiftyStreamCore({
    url: () =>
      reportWsUrl(API_BASE, { expiry: args.expiry, tf: args.tf, token: getAccessToken() }),
    enabled: () => args.enabled,
    handlers: {
      onOpen: () => {
        // A fresh socket gets a fresh single-surface budget — and no stale
        // error from the previous socket's transient failure.
        errorSurfaced = false;
        setError(null);
        setConnected(true);
      },
      onReconnect: () => setConnected(false),
      onDisconnect: () => setConnected(false),
      onTerminalError: (message) => {
        if (!errorSurfaced) {
          errorSurfaced = true;
          setError(message);
        }
        setConnected(false);
      },
      onFrame: (frame) => {
        const f = frame as {
          type?: string;
          data?: unknown;
          tape?: unknown;
          sensex?: unknown;
          spot?: unknown;
          ts?: unknown;
          change_pct?: unknown;
          message?: unknown;
        };
        if (f.type === "error") {
          // Backend error frames: terminal rejections (bad tf/token, followed
          // by close 1008) and transient compute failures (socket survives,
          // cleared by the next report frame) share this one surface.
          const message =
            typeof f.message === "string" && f.message ? f.message : "report stream error";
          errorSurfaced = true;
          setError(message);
        } else if (f.type === "report" && f.data) {
          errorSurfaced = false;
          setError(null);
          setReport(normalizeReport(f.data as Record<string, unknown>));
        } else if (f.type === "tick") {
          const spot = typeof f.spot === "number" ? f.spot : NaN;
          if (!Number.isFinite(spot)) return;
          const ts = typeof f.ts === "string" && f.ts ? f.ts : null;
          const changePct =
            typeof f.change_pct === "number" && Number.isFinite(f.change_pct)
              ? f.change_pct
              : null;
          setLiveTick({ spot, ts, change_pct: changePct });
        } else if (f.type === "aux") {
          batch(() => {
            if (f.tape !== null && f.tape !== undefined) {
              const signature = auxTapeSignature(f.tape);
              if (signature === null || signature !== lastAuxSignature) {
                lastAuxSignature = signature;
                setTape(normalizeAuxTape(f.tape));
              }
            }
            if (f.sensex !== null && f.sensex !== undefined) {
              setSensex(normalizeSensex(f.sensex as Record<string, unknown>));
            }
          });
        }
      },
    },
  });

  return { report, tape, sensex, connected, error };
}

export function burstWsUrl(
  base: string,
  opts: { token?: string | null } = {},
): string {
  const wsBase = base.replace(/^http/, "ws");
  const params = new URLSearchParams();
  if (opts.token) params.set("token", opts.token);
  const qs = params.toString();
  return `${wsBase}/ws/nifty/bursts${qs ? `?${qs}` : ""}`;
}

export function useNiftyBurstStream(
  onEvent: (burst: import("@/types/niftyReport").NiftyBurst) => void,
  enabled: () => boolean,
): void {
  const cbRef = { current: onEvent };
  cbRef.current = onEvent;

  useNiftyStreamCore({
    url: () => burstWsUrl(API_BASE, { token: getAccessToken() }),
    enabled,
    handlers: {
      onFrame: (frame) => {
        const f = frame as { type?: string; data?: unknown } | null;
        if (!f) return;
        if (f.type === "burst" && f.data) {
          deliver(f.data);
        } else if (f.type === "snapshot" && Array.isArray(f.data)) {
          for (const item of f.data) deliver(item);
        }
      },
    },
  });

  function deliver(raw: unknown) {
    try {
      const parsed = normalizeBurst((raw ?? {}) as Record<string, unknown>);
      if (parsed && parsed.id) cbRef.current(parsed);
    } catch (error) {
      console.warn("[niftyStream] dropped a malformed burst frame", error);
    }
  }
}
