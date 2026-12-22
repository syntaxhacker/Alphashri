import { onCleanup } from "solid-js";

export interface RafLatchOptions {
  /**
   * Run synchronously when `requestAnimationFrame` is unavailable (SSR, a test
   * shim, an exotic host). Defaults to `true`; pass `false` to keep a site that
   * has never run without rAF from gaining a new synchronous path.
   */
  fallbackSync?: boolean;
}

export interface RafLatch<T> {
  /** Record the newest value (optional) and request one frame. */
  schedule(value?: T): void;
  /** Drop the pending value and cancel the queued frame. */
  cancel(): void;
  /** True while a value is waiting for its frame. */
  pending(): boolean;
}

/**
 * Coalesce a burst of events into at most one callback per animation frame.
 *
 * - At most one frame is queued; repeated `schedule` calls keep the newest
 *   value, so the frame always sees the final state.
 * - `requestAnimationFrame` is resolved on every `schedule`, never captured at
 *   module load, so a test that stubs it after import still wins.
 * - `onCleanup(cancel)` is registered on the current owner (component/hook
 *   scope); outside an owner the latch has no automatic cleanup and the caller
 *   must call `cancel()`.
 */
export function createRafLatch<T = void>(
  run: (value: T) => void,
  options: RafLatchOptions = {},
): RafLatch<T> {
  const fallbackSync = options.fallbackSync ?? true;
  let frame = 0;
  let hasFrame = false;
  let pendingValue: T | undefined;
  let hasPending = false;

  const cancel = () => {
    if (hasFrame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
    frame = 0;
    hasFrame = false;
    hasPending = false;
    pendingValue = undefined;
  };

  const tick = () => {
    frame = 0;
    hasFrame = false;
    if (!hasPending) return;
    const value = pendingValue as T;
    hasPending = false;
    pendingValue = undefined;
    run(value);
  };

  const schedule = (value?: T) => {
    pendingValue = value;
    hasPending = true;
    if (hasFrame) return;
    if (typeof requestAnimationFrame !== "function") {
      if (fallbackSync) tick();
      else cancel();
      return;
    }
    hasFrame = true;
    // A synchronous rAF shim (tests, exotic hosts) runs the callback before
    // requestAnimationFrame returns; storing its id afterwards would leave
    // `hasFrame` stuck true and wedge every later schedule.
    let ranSync = false;
    const id = requestAnimationFrame(() => {
      ranSync = true;
      tick();
    });
    if (ranSync) return;
    frame = id;
  };

  onCleanup(cancel);

  return { schedule, cancel, pending: () => hasPending };
}
