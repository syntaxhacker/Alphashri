/**
 * Notifier transport adapter (polling -> SSE).
 *
 * The store owns events/unread/toast state; transports only deliver. Both
 * transports share one `pollNow` manual-refresh path (the store's poll core:
 * newest events page + authoritative unread count, merged/deduped there),
 * so `pollNow()` behaves identically in either mode.
 *
 * SSE transport choice: `fetch` + `ReadableStream` via `fetchWithAuth`
 * (bearer + proactive/401 refresh, `chartPatterns.ts` stream idiom) — never
 * `EventSource`, which cannot send `Authorization`. Reconnect backoff mirrors
 * `LivePriceUpdater.tsx:23-25,122-138,174-175` (abortable sleep, 1 s doubling
 * to a 30 s cap); that component uses raw `fetch` + `getAccessToken()`, but
 * `fetchWithAuth` already returns the raw `Response` (stream-capable) with
 * refresh handling, so the stream goes through it instead.
 *
 * Assumed backend contract (`api/notifier/stream.py`, DESIGN §3.2):
 * `event: connected` (`data: {"cursor": …}`, `id:` = head cursor),
 * `event: notifier` (`data:` = EventOut, `id:` = per-event cursor),
 * `event: heartbeat` (`data: {}` every 15 s), `event: resync`
 * (`data: {"reason": …}` then close). Gate off answers HTTP 404.
 */

import { isAbortError } from "../api/apiError";
import {
  normalizeNotifierEvent,
  notifierStreamUrl,
  type NotifierEvent,
} from "../api/notifier";
import { readSseStream, type SseFrame } from "../api/sse";
import { fetchWithAuth } from "./auth";

export type NotifierTransportStatus =
  | "connecting"
  | "live"
  | "backoff"
  | "polling"
  | "fallback"
  | "stopped";

export interface NotifierTransportOpts {
  /** Resume cursor for the stream; transports may advance it internally. */
  cursor: string | null;
  /** One normalized notifier event; `frameCursor` is the frame `id:` if sent. */
  onEvent: (evt: NotifierEvent, frameCursor?: string | null) => void;
  onConnected: (cursor: string | null) => void;
  onResyncNeeded: () => void;
  onStatus: (state: NotifierTransportStatus) => void;
}

export interface NotifierTransport {
  start(opts: NotifierTransportOpts): void;
  stop(): void;
  pollNow(): Promise<void>;
}

/** Capped exponential backoff, mirroring LivePriceUpdater precedent. */
export const NOTIFIER_SSE_BASE_BACKOFF_MS = 1_000;
export const NOTIFIER_SSE_MAX_BACKOFF_MS = 30_000;
/** Consecutive failed attempts before handing back to polling. */
export const NOTIFIER_SSE_MAX_ATTEMPTS = 5;
/** 3x the 15 s server heartbeat: silence past this means a dead socket. */
export const NOTIFIER_SSE_IDLE_TIMEOUT_MS = 45_000;
/** Polling cadence while visible (detector tick is 30 s). */
export const NOTIFIER_POLL_INTERVAL_MS = 15_000;

export interface SseTransportDeps {
  fetchStream?: (url: string, init?: RequestInit) => Promise<Response>;
  streamUrlForCursor?: (cursor: string | null) => string;
  /** Manual-refresh path (`pollNow`); the store's poll core. */
  pollOnce?: () => Promise<void>;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  idleTimeoutMs?: number;
}

/**
 * SSE-first transport. Reconnects with backoff after drops/errors; after
 * `maxAttempts` consecutive failures (or immediately on HTTP 404, the
 * gate-off signal) it reports `fallback` and stops trying — the store then
 * switches to `PollingTransport`.
 */
export class SseTransport implements NotifierTransport {
  private readonly fetchStream: NonNullable<SseTransportDeps["fetchStream"]>;
  private readonly streamUrlForCursor: NonNullable<SseTransportDeps["streamUrlForCursor"]>;
  private readonly pollOnce: () => Promise<void>;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly idleTimeoutMs: number;

  private opts: NotifierTransportOpts | null = null;
  private cursor: string | null = null;
  private running = false;
  private stopped = true;
  private loopController: AbortController | null = null;
  private connectionController: AbortController | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveFailures = 0;
  private currentBackoffMs: number;

  constructor(deps: SseTransportDeps = {}) {
    this.fetchStream = deps.fetchStream ?? fetchWithAuth;
    this.streamUrlForCursor = deps.streamUrlForCursor ?? notifierStreamUrl;
    this.pollOnce = deps.pollOnce ?? (async () => {});
    this.maxAttempts = deps.maxAttempts ?? NOTIFIER_SSE_MAX_ATTEMPTS;
    this.baseBackoffMs = deps.baseBackoffMs ?? NOTIFIER_SSE_BASE_BACKOFF_MS;
    this.maxBackoffMs = deps.maxBackoffMs ?? NOTIFIER_SSE_MAX_BACKOFF_MS;
    this.idleTimeoutMs = deps.idleTimeoutMs ?? NOTIFIER_SSE_IDLE_TIMEOUT_MS;
    this.currentBackoffMs = this.baseBackoffMs;
  }

  start(opts: NotifierTransportOpts): void {
    if (this.running) return;
    this.opts = opts;
    this.cursor = opts.cursor;
    this.stopped = false;
    this.running = true;
    this.consecutiveFailures = 0;
    this.currentBackoffMs = this.baseBackoffMs;
    this.loopController = new AbortController();
    void this.runLoop().finally(() => {
      this.running = false;
    });
  }

  stop(): void {
    this.stopped = true;
    this.clearIdleWatchdog();
    this.loopController?.abort();
    this.connectionController?.abort();
    this.opts?.onStatus("stopped");
  }

  /** Manual refresh in SSE mode = the store's newest-page poll core. */
  async pollNow(): Promise<void> {
    await this.pollOnce();
  }

  private clearIdleWatchdog(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private armIdleWatchdog(onTimeout: () => void): void {
    this.clearIdleWatchdog();
    this.idleTimer = setTimeout(onTimeout, this.idleTimeoutMs);
  }

  /** Abortable sleep (LivePriceUpdater.tsx:122-138 precedent). */
  private waitBeforeReconnect(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private handleFrame(frame: SseFrame, connection: AbortController): void {
    const opts = this.opts;
    if (opts === null) return;
    switch (frame.event) {
      case "connected": {
        let cursor: string | null = frame.id ?? this.cursor;
        try {
          const parsed = JSON.parse(frame.data) as { cursor?: unknown };
          if (typeof parsed.cursor === "string") cursor = parsed.cursor;
          else if (parsed.cursor === null) cursor = null;
        } catch {
          // Fall back to the frame id / previous cursor.
        }
        this.cursor = cursor;
        this.consecutiveFailures = 0;
        this.currentBackoffMs = this.baseBackoffMs;
        opts.onConnected(cursor);
        opts.onStatus("live");
        break;
      }
      case "notifier": {
        try {
          const evt = normalizeNotifierEvent(JSON.parse(frame.data) as unknown, 0);
          const frameCursor = frame.id ?? null;
          if (frameCursor !== null) this.cursor = frameCursor;
          opts.onEvent(evt, frameCursor);
        } catch (error) {
          // One malformed frame must not kill the stream.
          console.warn("[notifierTransport] skipping malformed notifier frame", error);
        }
        break;
      }
      case "heartbeat":
        // No-op: the caller's watchdog reset is the liveness signal.
        break;
      case "resync":
        opts.onResyncNeeded();
        connection.abort();
        break;
      case "error":
        connection.abort();
        break;
      default:
        break;
    }
  }

  private async runLoop(): Promise<void> {
    const loopSignal = this.loopController?.signal;
    if (!loopSignal) return;
    try {
      while (!this.stopped) {
        this.opts?.onStatus("connecting");
        const connection = new AbortController();
        this.connectionController = connection;
        let timedOut = false;
        const onIdleTimeout = () => {
          timedOut = true;
          connection.abort();
        };
        try {
          const headers: Record<string, string> = { Accept: "text/event-stream" };
          if (this.cursor) headers["Last-Event-ID"] = this.cursor;
          const response = await this.fetchStream(this.streamUrlForCursor(this.cursor), {
            headers,
            signal: connection.signal,
          });
          if (this.stopped || connection.signal.aborted) break;
          if (response.status === 404) {
            // Gate off: poll-only until the next store start, no hammering.
            this.opts?.onStatus("fallback");
            return;
          }
          if (!response.ok || !response.body) {
            throw new Error(`Notifier SSE failed: HTTP ${response.status}`);
          }
          this.armIdleWatchdog(onIdleTimeout);
          await readSseStream(
            response,
            (frame) => {
              this.armIdleWatchdog(onIdleTimeout);
              this.handleFrame(frame, connection);
            },
            { signal: connection.signal },
          );
          this.clearIdleWatchdog();
          if (this.stopped) break;
          // Clean end, idle abort, resync/error abort: all are drops.
        } catch (error) {
          this.clearIdleWatchdog();
          if (this.stopped || loopSignal.aborted) break;
          if (isAbortError(error) && connection.signal.aborted && !timedOut) break;
          // Fetch/stream errors fall through to the backoff path.
        }
        if (this.stopped) break;
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures >= this.maxAttempts) {
          this.opts?.onStatus("fallback");
          return;
        }
        this.opts?.onStatus("backoff");
        await this.waitBeforeReconnect(this.currentBackoffMs, loopSignal);
        this.currentBackoffMs = Math.min(this.currentBackoffMs * 2, this.maxBackoffMs);
      }
    } catch {
      // The loop must never surface an unhandled rejection to the store.
    } finally {
      this.clearIdleWatchdog();
    }
  }
}

export interface PollingTransportDeps {
  pollOnce: () => Promise<void>;
  intervalMs?: number;
  isHidden?: () => boolean;
}

function defaultIsHidden(): boolean {
  // Same predicate as notifierStore/useMarketSnapshotSolid.
  return (
    typeof document !== "undefined" &&
    (document.hidden === true || document.visibilityState === "hidden")
  );
}

/**
 * The pre-SSE behaviour as a transport: interval poll with hidden-pause and
 * in-flight skip. `start()` does not poll immediately — the store seeds with
 * its first poll before trying SSE, and catch-up-polls when switching here.
 */
export class PollingTransport implements NotifierTransport {
  private readonly pollOnce: () => Promise<void>;
  private readonly intervalMs: number;
  private readonly isHidden: () => boolean;

  private opts: NotifierTransportOpts | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(deps: PollingTransportDeps) {
    this.pollOnce = deps.pollOnce;
    this.intervalMs = deps.intervalMs ?? NOTIFIER_POLL_INTERVAL_MS;
    this.isHidden = deps.isHidden ?? defaultIsHidden;
  }

  start(opts: NotifierTransportOpts): void {
    if (this.timer !== null) return;
    this.opts = opts;
    opts.onStatus("polling");
    this.timer = setInterval(() => {
      if (this.timer === null || this.isHidden() || this.inFlight !== null) return;
      void this.runPoll();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.opts?.onStatus("stopped");
  }

  pollNow(): Promise<void> {
    return this.inFlight ?? this.runPoll();
  }

  private runPoll(): Promise<void> {
    const task = (async () => {
      try {
        await this.pollOnce();
      } catch {
        // Poll cores report errors into the store; never leak a rejection.
      }
    })();
    this.inFlight = task;
    void task.finally(() => {
      if (this.inFlight === task) this.inFlight = null;
    });
    return task;
  }
}
