import { createEffect, createSignal, onCleanup } from "solid-js";
import { fetchNiftyBlasts } from "@/api/reportNifty";
import type { NiftyBlast } from "@/api/reportNifty";
import { PollTimer } from "@/utils/timer";
import { alertsMuted, flashAlertTitle, playAlertSound } from "./alertSound";

/**
 * Fast-move alerts — the 1-second tape and the 10-second chain.
 *
 * The OI-burst detector is 1-minute by construction, so it cannot see a
 * 15-point sprint or a 12M volume print inside one minute. This polls the
 * unified blast feed (pure file reads, no provider calls) and raises the same
 * sound/title treatment as an OI unwind.
 *
 * Thresholds are adaptive server-side; 8-10 pt moves are deliberately below
 * the gate (they fire dozens of times a session and teach you to ignore it).
 *
 * History is primed on mount: opening the tab mid-session must not replay the
 * morning's blasts as if they just fired.
 */

/**
 * Blast poll cadence. The feed is a lookback window over file reads, not a
 * fire-once queue: a blast stays readable for `lookbackMin` (30 min here), so
 * polling every 5 s loses nothing and still lands inside the 10 s window that
 * raises it. 5 s cuts steady-state requests 40% vs the old 3 s; the poll also
 * pauses while the tab is hidden.
 */
export const BLAST_POLL_MS = 5_000;
const ALERT_TTL_MS = 120_000;

/**
 * Opening-bell guard.
 *
 * The first 15 minutes of the cash session are not a normal tape: the opening
 * gap, auction unwind and pre-positioning produce repeated 25–40 pt / 30 s
 * prints. At 09:16:59 on 2026-11-06 a +34.8 pt / 30 s spot blast is technically
 * true but operationally noise. Keep the feed, raise the gate.
 *
 * Outside the window the server's 15 pt / 10 s and 25 pt / 30 s gates stand.
 * Inside 09:15–09:30 IST require 25 pt / 10 s, 50 pt / 30 s, 4M OI or 30M
 * volume, and at most one audible/title alert per minute. The visual toast is
 * suppressed too, so the open does not become a notification slot machine.
 */
const OPENING_START_MIN = 9 * 60 + 15; // 09:15 IST
const OPENING_END_MIN = 9 * 60 + 30; // 09:30 IST
const OPENING_SPOT_10S_MIN = 25;
const OPENING_SPOT_30S_MIN = 50;
const OPENING_OI_MIN_M = 4.0;
const OPENING_VOL_MIN_M = 30.0;
const ALERT_GAP_MS = 15_000;
const OPENING_ALERT_GAP_MS = 60_000;
const MAX_SEEN_BLASTS = 500;

/** Minutes since midnight in IST, from the blast's ISO timestamp. The server
 *  writes IST offsets; the Intl fallback keeps this correct if the browser is
 *  in another timezone. */
function istMinutes(t: string): number | null {
  const match = t.match(/T(\d{2}):(\d{2})/);
  if (match) return Number(match[1]) * 60 + Number(match[2]);
  const date = new Date(t);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null;
}

function isOpeningWindow(t: string): boolean {
  const minutes = istMinutes(t);
  return minutes !== null && minutes >= OPENING_START_MIN && minutes < OPENING_END_MIN;
}

function windowSeconds(label: string): number | null {
  const match = label.match(/\/\s*(\d+)s/);
  return match ? Number(match[1]) : null;
}

function passesOpeningGate(b: NiftyBlast): boolean {
  if (!isOpeningWindow(b.t)) return true;
  if (b.kind === "spot") {
    const seconds = windowSeconds(b.label) ?? 10;
    return Math.abs(b.delta) >= (seconds >= 30 ? OPENING_SPOT_30S_MIN : OPENING_SPOT_10S_MIN);
  }
  if (b.kind === "oi") return Math.abs(b.delta) >= OPENING_OI_MIN_M;
  return Math.abs(b.delta) >= OPENING_VOL_MIN_M;
}

export interface BlastState {
  blast: () => NiftyBlast | null;
  dismiss: () => void;
}

export interface BlastOptions {
  lookbackMin?: number;
  /** Called once per blast that actually fires (after the opening gate and
   *  cooldown), so the drawer keeps the full session trail even when the
   *  transient toast has expired. */
  onBlast?: (blast: NiftyBlast) => void;
  /** History primed on the first successful poll. Visually seeded into the
   *  drawer only — no sound, no transient toast, no title flash. */
  onSeed?: (blast: NiftyBlast) => void;
}

export function useNiftyBlasts(enabled: () => boolean, opts: BlastOptions = {}): BlastState {
  const [blast, setBlast] = createSignal<NiftyBlast | null>(null);
  const seen = new Set<string>();
  let primed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastAlert = 0;
  const { lookbackMin = 5, onBlast, onSeed } = opts;

  const dismiss = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    setBlast(null);
  };

  createEffect(() => {
    if (!enabled()) return;
    let alive = true;
    const controller = new AbortController();

    const key = (b: NiftyBlast) => `${b.kind}:${b.side ?? ""}:${b.t}`;

    /** Insertion-ordered Set: drop the oldest keys once the cap is hit. */
    const remember = (keys: string[]) => {
      for (const k of keys) seen.add(k);
      while (seen.size > MAX_SEEN_BLASTS) {
        const oldest = seen.values().next().value;
        if (oldest === undefined) break;
        seen.delete(oldest);
      }
    };

    const load = () =>
      fetchNiftyBlasts(lookbackMin, 40, controller.signal).then((rows) => {
        if (!alive) return;
        // Prime on the first successful poll EVEN IF EMPTY: arming on a
        // non-empty list would swallow the first real blast of the session.
        if (!primed) {
          remember(rows.map(key));
          primed = true;
          // Prime the session trail without replaying the morning as if it
          // just fired: no sound, no transient toast, no title flash.
          for (const b of rows.slice(0, 40)) onSeed?.(b);
          return;
        }
        if (rows.length === 0) return;
        const fresh = rows.filter((b) => !seen.has(key(b)));
        remember(rows.map(key));
        if (fresh.length === 0) return;

        // Opening-bell gate: raise spot/OI/volume thresholds and enforce a
        // one-per-minute cue. Suppressed blasts are still marked seen above,
        // so they cannot re-fire after the window ends.
        const gated = fresh.filter(passesOpeningGate);
        if (gated.length === 0) return;
        const latest = gated[gated.length - 1];
        const now = Date.now();
        const gap = isOpeningWindow(latest.t) ? OPENING_ALERT_GAP_MS : ALERT_GAP_MS;
        if (now - lastAlert < gap) return;
        lastAlert = now;

        setBlast(latest);
        onBlast?.(latest);
        if (!alertsMuted()) {
          playAlertSound(latest.severity === "warning" ? "alert" : "critical");
          flashAlertTitle(latest.label);
        }
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          setBlast(null);
        }, ALERT_TTL_MS);
      });

    // One shared timer for the whole loop: it skips a tick while the previous
    // request is in flight and pauses while the tab is hidden (catch-up poll
    // on visible). `document` is absent under node-env unit tests.
    const pollTimer = new PollTimer(load, {
      pauseWhenHidden: typeof document !== "undefined",
    });
    pollTimer.start(BLAST_POLL_MS);
    pollTimer.tick();
    onCleanup(() => {
      alive = false;
      pollTimer.stop();
      controller.abort();
      if (timer) clearTimeout(timer);
      timer = null;
    });
  });

  return { blast, dismiss };
}
