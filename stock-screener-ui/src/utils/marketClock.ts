/**
 * Exchange session clocks (IST for NSE, ET for US venues).
 *
 * Holidays are deliberately *not* modelled here: the replay-dates endpoint
 * only lists days that actually recorded snapshots, so a holiday resolves to
 * the last real session. This helper answers the simpler question — "is the
 * exchange open right now?" — which decides whether the report should open on
 * Live or on the newest recorded day, and whether a screen should auto-poll.
 * Holiday awareness for the Indian session lives in `state/holidays.ts`.
 */

/** 09:15 IST — continuous trading starts. */
export const SESSION_START_MIN = 9 * 60 + 15;
/** 15:30 IST — cash-market session close (15:15–15:30 is the closing auction). */
export const MARKET_CLOSE_MIN = 15 * 60 + 30;
/** 15:29 IST — last recorded minute for cash replay (15:30 is closing auction). */
export const SESSION_END_MIN = MARKET_CLOSE_MIN - 1;
/** Replay session length in minutes: 09:15 → 15:29 inclusive = 375 minutes. */
export const SESSION_MINUTES = SESSION_END_MIN - SESSION_START_MIN + 1;

/** 15:40 IST — equity derivatives (index + stock F&O) session close. */
export const DERIVATIVES_CLOSE_MIN = 15 * 60 + 40;
/** Derivatives session length in minutes: 09:15 → 15:40 = 6h25 = 385 minutes. */
export const DERIVATIVES_SESSION_MINUTES = DERIVATIVES_CLOSE_MIN - SESSION_START_MIN;

// One formatter per zone, built lazily: constructing `Intl.DateTimeFormat`
// resolves locale data and is far more expensive than `formatToParts`, and
// these clocks are read on every poll/tick. Options are fixed, so reuse is
// exact.
let istClockFormat: Intl.DateTimeFormat | null = null;
let etClockFormat: Intl.DateTimeFormat | null = null;

function clockFormatter(timeZone: string, current: Intl.DateTimeFormat | null): Intl.DateTimeFormat {
  return (
    current ??
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
  );
}

/** IST weekday + minute-of-day for `now`. */
export function istClock(now: Date = new Date()): { weekday: string; minutes: number } {
  istClockFormat = clockFormatter("Asia/Kolkata", istClockFormat);
  const parts = istClockFormat.formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const hour = Number(pick("hour")) % 24;
  const minute = Number(pick("minute"));
  return {
    weekday: pick("weekday"),
    minutes: (Number.isFinite(hour) ? hour : 0) * 60 + (Number.isFinite(minute) ? minute : 0),
  };
}

/**
 * Session-clock primitive: Mon–Fri 09:15–15:30 IST, weekends excluded but the
 * exchange holiday calendar *not* modelled. Not a trading gate — user-facing
 * gates use `isMarketOpenNow()` from `state/holidays.ts`; keep this for pure
 * session/derivatives window maths only.
 */
export function isMarketOpenIst(now: Date = new Date()): boolean {
  const { weekday, minutes } = istClock(now);
  if (weekday === "Sat" || weekday === "Sun") return false;
  return minutes >= SESSION_START_MIN && minutes < MARKET_CLOSE_MIN;
}

/** True on Mon–Fri between 09:15 and 15:40 IST (holidays excluded). */
export function isDerivativesOpenIst(now: Date = new Date()): boolean {
  const { weekday, minutes } = istClock(now);
  if (weekday === "Sat" || weekday === "Sun") return false;
  return minutes >= SESSION_START_MIN && minutes < DERIVATIVES_CLOSE_MIN;
}

/** 09:30 ET — US regular-session open. */
export const US_SESSION_START_MIN = 9 * 60 + 30;
/** 16:00 ET — US regular-session close. */
export const US_MARKET_CLOSE_MIN = 16 * 60;
/** 04:00 ET — US pre-market opens (quotes stream before the regular open). */
export const US_PREMARKET_START_MIN = 4 * 60;
/** 20:00 ET — US after-hours ends. */
export const US_AFTERHOURS_END_MIN = 20 * 60;

/** ET (America/New_York) weekday + minute-of-day for `now`, DST-aware. */
export function etClock(now: Date = new Date()): { weekday: string; minutes: number } {
  etClockFormat = clockFormatter("America/New_York", etClockFormat);
  const parts = etClockFormat.formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  // `hour12: false` renders midnight as "24" in some ICU versions.
  const hour = Number(pick("hour")) % 24;
  const minute = Number(pick("minute"));
  return {
    weekday: pick("weekday"),
    minutes: (Number.isFinite(hour) ? hour : 0) * 60 + (Number.isFinite(minute) ? minute : 0),
  };
}

/** True on Mon–Fri between 09:30 and 16:00 ET (no holiday calendar). */
export function isUsMarketOpen(now: Date = new Date()): boolean {
  return usSessionPhase(now) === "regular";
}

/**
 * Which US session `now` is in: the regular 09:30–16:00 ET window, the
 * 04:00–09:30 pre-market or the 16:00–20:00 after-hours window on weekdays,
 * else closed. Quotes stream through all three, so a binary open/closed badge
 * claims "closed" while prices still move; holidays are not modelled here
 * (same convention as the other clocks).
 */
export function usSessionPhase(now: Date = new Date()): "regular" | "pre" | "post" | "closed" {
  const { weekday, minutes } = etClock(now);
  if (weekday === "Sat" || weekday === "Sun") return "closed";
  if (minutes >= US_SESSION_START_MIN && minutes < US_MARKET_CLOSE_MIN) return "regular";
  if (minutes >= US_PREMARKET_START_MIN && minutes < US_SESSION_START_MIN) return "pre";
  if (minutes >= US_MARKET_CLOSE_MIN && minutes < US_AFTERHOURS_END_MIN) return "post";
  return "closed";
}
