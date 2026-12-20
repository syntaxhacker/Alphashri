/**
 * Update-motion policy for the Market → Vis "Money flow" chart.
 *
 * The view is fed fresh snapshot arrays on every stream tick, so a naive
 * pipeline would hand ECharts a new option per tick and hard-cut the bars.
 * Two pieces keep that real-time safe:
 *
 *  - the ECharts option enables its own update animation (bar length, rank
 *    reorder, axis extent) with a short duration; ECharts cancels the
 *    in-flight tween itself whenever a newer option arrives;
 *  - this gate coalesces a burst of ticks into at most one applied option per
 *    window, always the newest target, so superseded targets never animate.
 *
 * Durations stay well under the 5s live poll (and any future sub-second
 * tick) so the painted value always settles before the next frame.
 */

/** Bar/axis value tween, also the coalescing window. */
export const FLOW_TWEEN_MS = 300;
/** Rank/category reorder tween. */
export const FLOW_REORDER_MS = 300;
/** One applied option per window: the tween budget. */
export const FLOW_UPDATE_WINDOW_MS = FLOW_TWEEN_MS;

type TimerHandle = ReturnType<typeof setTimeout>;

export interface FlowUpdateGateOptions {
  /** Coalescing window; defaults to `FLOW_UPDATE_WINDOW_MS`. */
  windowMs?: number;
  /** Live reduced-motion check: true applies every value directly. */
  reduced?: () => boolean;
  now?: () => number;
  schedule?: (run: () => void, delayMs: number) => TimerHandle;
  cancel?: (handle: TimerHandle) => void;
}

export interface FlowUpdateGate<T> {
  /**
   * Queue a target. The first target (or one outside the window) applies
   * immediately; targets inside the window replace each other so only the
   * newest one is ever animated.
   */
  push(value: T, opts?: { immediate?: boolean }): void;
  /** Apply the queued target now, if any. */
  flush(): void;
  /** Drop the queued target and its timer. */
  cancel(): void;
  /** Record that the current target is already on screen (initial render). */
  markApplied(): void;
  /** The queued target, or undefined when nothing is waiting. */
  pending(): T | undefined;
  /** Cancel and stop accepting pushes (unmount). */
  dispose(): void;
}

/**
 * Leading-edge coalescer: the first update applies immediately, a burst
 * inside the window collapses to one trailing update carrying the latest
 * value. Reduced motion bypasses the queue entirely (values land directly).
 * Timers are injectable so tests drive the clock deterministically.
 */
export function createFlowUpdateGate<T>(
  apply: (value: T) => void,
  options: FlowUpdateGateOptions = {},
): FlowUpdateGate<T> {
  const windowMs = Math.max(0, options.windowMs ?? FLOW_UPDATE_WINDOW_MS);
  const reduced = options.reduced ?? (() => false);
  const now = options.now ?? (() => Date.now());
  const schedule =
    options.schedule ?? ((run: () => void, delayMs: number) => setTimeout(run, delayMs));
  const cancel = options.cancel ?? ((handle: TimerHandle) => clearTimeout(handle));

  let timer: TimerHandle | undefined;
  let pendingValue: T | undefined;
  let hasPending = false;
  let lastAppliedAt = Number.NEGATIVE_INFINITY;
  let disposed = false;

  const clearTimer = () => {
    if (timer !== undefined) {
      cancel(timer);
      timer = undefined;
    }
  };

  const dropPending = () => {
    clearTimer();
    pendingValue = undefined;
    hasPending = false;
  };

  const applyNow = (value: T) => {
    lastAppliedAt = now();
    apply(value);
  };

  const flush = () => {
    clearTimer();
    if (!hasPending) return;
    const value = pendingValue as T;
    pendingValue = undefined;
    hasPending = false;
    applyNow(value);
  };

  return {
    push(value, opts) {
      if (disposed) return;
      if (opts?.immediate || reduced() || windowMs === 0) {
        dropPending();
        applyNow(value);
        return;
      }
      const elapsed = now() - lastAppliedAt;
      if (elapsed >= windowMs) {
        dropPending();
        applyNow(value);
        return;
      }
      // Supersede the queued target: only the newest value animates, and the
      // single shared timer keeps the cadence at one tween per window.
      pendingValue = value;
      hasPending = true;
      timer ??= schedule(flush, windowMs - elapsed);
    },
    flush,
    cancel: dropPending,
    markApplied() {
      lastAppliedAt = now();
    },
    pending: () => (hasPending ? pendingValue : undefined),
    dispose() {
      disposed = true;
      dropPending();
    },
  };
}
