import { TZ_IST } from "@/config/constants";
import { sessionDateKey, toEpochMs } from "@/utils/chart/time";
import { isRecord } from "@/utils/isRecord";

/**
 * Event instant in epoch ms, preferring `occurred_at` over `created_at`.
 * Naive stamps pin to IST (`toEpochMs` default zone), never the host zone.
 * Returns null when neither stamp parses.
 */
export function intradayAlertTimeMs(event: unknown): number | null {
  if (!isRecord(event)) return null;
  for (const stamp of [event.occurred_at, event.created_at]) {
    if (typeof stamp !== "string" || stamp.trim() === "") continue;
    const ms = toEpochMs(stamp, TZ_IST);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function stampOf(event: Record<string, unknown>, ms: number): string {
  for (const stamp of [event.occurred_at, event.created_at]) {
    if (typeof stamp !== "string" || stamp.trim() === "") continue;
    if (toEpochMs(stamp, TZ_IST) === ms) return stamp;
  }
  return new Date(ms).toISOString();
}

/**
 * Today-IST membership: the event's IST session date (`sessionDateKey` in
 * `TZ_IST`) equals today's IST session date, and the instant is not in the
 * future relative to `now`. Invalid stamps never qualify.
 */
export function isIntradayAlertToday(event: unknown, now: Date): boolean {
  const ms = intradayAlertTimeMs(event);
  if (ms === null || !Number.isFinite(now.getTime()) || ms > now.getTime()) return false;
  if (!isRecord(event)) return false;
  const todayKey = sessionDateKey(now.toISOString(), TZ_IST);
  return todayKey !== null && sessionDateKey(stampOf(event, ms), TZ_IST) === todayKey;
}
