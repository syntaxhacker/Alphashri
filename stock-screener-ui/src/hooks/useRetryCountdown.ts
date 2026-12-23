import { createEffect, createSignal, onCleanup } from "solid-js";
import { formatRetryWait } from "@/api/apiError";

/**
 * Countdown for a 429's Retry-After. The source is the error's `retryAfterMs`
 * (null when there is no 429); the countdown re-arms whenever a new value
 * arrives, so a Retry stays disabled until the server's wait has elapsed
 * instead of firing into the same limit again.
 */
export interface RetryCountdown {
  blocked: () => boolean;
  remainingMs: () => number;
  /** Whole seconds left, rounded up. */
  remainingSec: () => number;
  /** Button label: the idle label, or "Retry in 12s" while blocked. */
  label: (idle?: string) => string;
}

export function createRetryCountdown(retryAfterMs: () => number | null): RetryCountdown {
  const [now, setNow] = createSignal(Date.now());
  let armedFor: number | null = null;
  let armedAt = 0;

  const deadline = (): number | null => {
    const wait = retryAfterMs();
    if (wait == null || wait <= 0) {
      armedFor = null;
      return null;
    }
    // A fresh 429 value starts a fresh wait; the same value keeps its
    // original deadline so re-renders cannot extend the block forever.
    if (wait !== armedFor) {
      armedFor = wait;
      armedAt = Date.now();
    }
    return armedAt + wait;
  };

  const remainingMs = (): number => {
    const end = deadline();
    // The clock signal may predate arming by a few ms; clamp it to armedAt so
    // the first read is the full wait (10s, not a rounded-up 11s).
    return end == null ? 0 : Math.max(0, end - Math.max(now(), armedAt));
  };

  createEffect(() => {
    const left = remainingMs();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(left, 1000));
    onCleanup(() => clearTimeout(timer));
  });

  return {
    blocked: () => remainingMs() > 0,
    remainingMs,
    remainingSec: () => Math.ceil(remainingMs() / 1000),
    label: (idle = "Retry") =>
      remainingMs() > 0 ? `Retry in ${formatRetryWait(remainingMs())}` : idle,
  };
}
