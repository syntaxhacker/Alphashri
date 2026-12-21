/**
 * Framework-free polling timer core shared by `usePolling` (Solid) and
 * plain stores. Semantics mirror the original hook exactly:
 *
 * - `start(ms)` clears any previous interval first, then arms only when
 *   enabled and `ms` is finite and > 0.
 * - `tick()` is a no-op while disabled; with `skipIfRunning` (default) a
 *   tick arriving while a previous async invocation is in flight is
 *   skipped. Sync throws and async rejections are swallowed so a failed
 *   tick never kills the timer.
 * - `pauseWhenHidden` pauses the interval while the document is hidden
 *   and fires one catch-up tick on becoming visible, then re-arms.
 * - `stop()` clears the interval and detaches the visibility listener.
 */
export interface PollTimerOptions {
  /** Skip a tick if the previous async invocation is still in flight. Defaults to true. */
  skipIfRunning?: boolean;
  /** Pause while the tab is hidden; catch-up tick on visible. Defaults to false. */
  pauseWhenHidden?: boolean;
  /** Live enabled check consulted on every tick/arm. Defaults to always true. */
  isEnabled?: () => boolean;
}

export class PollTimer {
  readonly #fn: () => void | Promise<void>;
  readonly #skipIfRunning: boolean;
  readonly #pauseWhenHidden: boolean;
  readonly #isEnabled: () => boolean;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running = false;
  #lastMs = 0;
  #listening = false;

  constructor(fn: () => void | Promise<void>, opts: PollTimerOptions = {}) {
    this.#fn = fn;
    this.#skipIfRunning = opts.skipIfRunning ?? true;
    this.#pauseWhenHidden = opts.pauseWhenHidden ?? false;
    this.#isEnabled = opts.isEnabled ?? (() => true);
  }

  /** Clear any previous interval, then arm at `ms` when enabled and valid. */
  start(ms: number): void {
    this.#clearIntervalOnly();
    this.#lastMs = ms;
    this.#ensureVisibilityListener();
    if (!this.#isEnabled() || !Number.isFinite(ms) || ms <= 0) return;
    // A mount in a background tab must not arm: the visibility listener is
    // already attached, and becoming visible fires the catch-up tick + re-arm.
    if (
      this.#pauseWhenHidden &&
      typeof document !== "undefined" &&
      document.hidden
    ) {
      return;
    }
    this.#timer = setInterval(this.tick, ms);
  }

  /** Clear the interval and detach the visibility listener. */
  stop(): void {
    this.#clearIntervalOnly();
    if (this.#listening) {
      document.removeEventListener("visibilitychange", this.#onVisibilityChange);
      this.#listening = false;
    }
  }

  /** Invoke now, subject to the enabled / skip-if-running guards. */
  tick = (): void => {
    if (!this.#isEnabled()) return;
    if (this.#skipIfRunning && this.#running) return;
    let result: void | Promise<void>;
    try {
      result = this.#fn();
    } catch {
      return;
    }
    if (result instanceof Promise) {
      if (this.#skipIfRunning) {
        this.#running = true;
        result
          .finally(() => {
            this.#running = false;
          })
          .catch(() => {
            // Swallow rejections so a failed tick never blocks subsequent polls.
          });
      } else {
        // No running latch to release, but the rejection must still be
        // handled: it would otherwise surface as an unhandled page error.
        void result.catch(() => {});
      }
    }
  };

  #clearIntervalOnly(): void {
    const id = this.#timer;
    if (id !== null) {
      clearInterval(id);
      this.#timer = null;
    }
  }

  #ensureVisibilityListener(): void {
    if (!this.#pauseWhenHidden || this.#listening) return;
    document.addEventListener("visibilitychange", this.#onVisibilityChange);
    this.#listening = true;
  }

  #onVisibilityChange = (): void => {
    if (document.hidden) {
      this.#clearIntervalOnly();
    } else {
      this.tick();
      this.#clearIntervalOnly();
      if (this.#isEnabled() && this.#lastMs > 0) {
        this.#timer = setInterval(this.tick, this.#lastMs);
      }
    }
  };
}
