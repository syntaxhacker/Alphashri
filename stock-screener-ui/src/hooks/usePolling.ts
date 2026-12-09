import { createEffect, onCleanup } from "solid-js";

import { PollTimer, type PollTimerOptions } from "@/utils/timer";

export interface UsePollingOptions {
  /** Whether polling is active. Defaults to true. */
  enabled?: boolean;
  /** Invoke the callback once immediately on mount. Defaults to false. */
  immediate?: boolean;
  /** Pause the interval while the tab is hidden and resume on visible. Defaults to false. */
  pauseWhenHidden?: boolean;
  /** Skip a tick if the previous async invocation is still in flight. Defaults to true. */
  skipIfRunning?: boolean;
}

/**
 * Shared replacement for ad-hoc `setInterval` loops.
 *
 * - Only sets an interval when `enabled && ms > 0`.
 * - Clears the interval on unmount and whenever `enabled`/`ms` change.
 * - `immediate` invokes `fn` once after mount (and whenever the effect re-arms).
 * - `pauseWhenHidden` pauses while the tab is hidden, with a catch-up tick on resume.
 * - `skipIfRunning` prevents overlapping async invocations.
 *
 * `fn` is held in a ref so replacing it never restarts the clock.
 * The timer mechanics themselves live in `PollTimer` (`@/utils/timer`),
 * shared with framework-free stores.
 */
export function usePolling(
  fn: () => void | Promise<void>,
  ms: number,
  opts: UsePollingOptions = {},
): void {
  const {
    enabled = true,
    immediate = false,
    pauseWhenHidden = false,
    skipIfRunning = true,
  } = opts;

  const fnRef = { current: fn };
  fnRef.current = fn;
  const timer = new PollTimer(() => fnRef.current(), {
    skipIfRunning,
    pauseWhenHidden,
    isEnabled: () => enabled,
  } satisfies PollTimerOptions);

  createEffect(() => {
    timer.start(ms);
  });
  onCleanup(() => timer.stop());

  createEffect(() => {
    if (!enabled || !immediate) return;
    timer.tick();
  });
}
