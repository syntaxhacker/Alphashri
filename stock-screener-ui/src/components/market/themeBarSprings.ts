/**
 * Spring bank for the ThemeBoard change bars.
 *
 * Each bar is two full-size half-track elements animated with
 * `transform: scaleX(...)`, so a data update never relayouts the row. One rAF
 * loop integrates every half-bar, gated by the board's IntersectionObserver
 * and `document.hidden`, and it stops requesting frames once all springs settle.
 */

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

/** Three decimals is well below one device pixel on a half-track. */
const SCALE_PRECISION = 1000;

export interface SpringOptions {
  stiffness?: number;
  damping?: number;
  settle?: number;
}

/**
 * A damped spring integrated with semi-implicit Euler. Position and velocity
 * persist across retargets, so an interrupted bar keeps its momentum.
 */
export class Spring {
  value: number;
  target: number;
  velocity = 0;
  readonly stiffness: number;
  readonly damping: number;
  readonly settle: number;

  constructor(value = 0, options: SpringOptions = {}) {
    this.value = value;
    this.target = value;
    this.stiffness = options.stiffness ?? 150;
    this.damping = options.damping ?? 22;
    this.settle = options.settle ?? 0.0005;
  }

  /** Point the spring at a new value. Velocity is kept. */
  set(target: number): void {
    this.target = target;
  }

  /** Jump to the target and kill velocity. */
  snap(): void {
    this.value = this.target;
    this.velocity = 0;
  }

  /** Advance one frame; four substeps stay stable at the 33 ms worst case. */
  step(dt: number, reduced = false): void {
    if (reduced) {
      this.snap();
      return;
    }
    const h = dt / 4;
    for (let i = 0; i < 4; i += 1) {
      const accel = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
      this.velocity += accel * h;
      this.value += this.velocity * h;
    }
    const epsilon = this.settle * Math.max(1, Math.abs(this.target));
    if (Math.abs(this.value - this.target) < epsilon && Math.abs(this.velocity) < epsilon) {
      this.snap();
    }
  }

  get settled(): boolean {
    return this.value === this.target && this.velocity === 0;
  }
}

interface BarEntry {
  element: HTMLElement;
  spring: Spring;
  /** Last rounded scale written, so an idle frame never touches the DOM. */
  written: number;
}

export interface BarSpringBankOptions {
  /** Injected frame scheduler for tests; defaults to the global rAF pair. */
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
  /** Worst-case frame delta integrated in one step (33 ms). */
  clamp?: number;
}

export class BarSpringBank {
  private readonly entries = new Map<string, BarEntry>();
  private readonly targets = new Map<string, number>();
  private readonly requestFrame: (callback: FrameRequestCallback) => number;
  private readonly cancelFrame: (handle: number) => void;
  private readonly clamp: number;
  private raf = 0;
  private last = 0;
  private visible = true;
  private reduced = false;
  private disposed = false;
  private observer: IntersectionObserver | null = null;
  private readonly onVisibilityChange = () => this.sync();

  constructor(options: BarSpringBankOptions = {}) {
    this.requestFrame =
      options.requestFrame ??
      ((callback) =>
        typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : 0);
    this.cancelFrame =
      options.cancelFrame ??
      ((handle) => {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle);
      });
    this.clamp = options.clamp ?? 0.033;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
  }

  /** True while a frame is queued (test/debug hook). */
  get running(): boolean {
    return this.raf !== 0;
  }

  /**
   * Gate the loop on the board's viewport intersection. Without an
   * IntersectionObserver the bank stays visible and only `document.hidden`
   * gates it.
   */
  attach(root: HTMLElement): void {
    this.detach();
    if (typeof IntersectionObserver === "undefined") return;
    this.observer = new IntersectionObserver((entries) => {
      this.visible = entries[0]?.isIntersecting ?? true;
      this.sync();
    });
    this.observer.observe(root);
  }

  detach(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.visible = true;
    this.sync();
  }

  /**
   * Bind one half-bar element. The spring starts at the latest target, so the
   * first paint is correct and only later data updates animate.
   */
  register(key: string, element: HTMLElement, initial = 0): void {
    if (this.disposed) return;
    const target = clamp01(this.targets.get(key) ?? initial);
    this.targets.set(key, target);
    const entry: BarEntry = {
      element,
      spring: new Spring(target),
      written: Math.round(target * SCALE_PRECISION) / SCALE_PRECISION,
    };
    this.entries.set(key, entry);
    element.style.transform = `scaleX(${entry.written})`;
  }

  unregister(key: string, element: HTMLElement): void {
    if (this.entries.get(key)?.element !== element) return;
    this.entries.delete(key);
    this.targets.delete(key);
  }

  /** Retarget one half-bar; under reduced motion it lands synchronously. */
  setTarget(key: string, target: number): void {
    if (this.disposed) return;
    const next = clamp01(target);
    this.targets.set(key, next);
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.spring.set(next);
    if (this.reduced) {
      entry.spring.snap();
      this.write(entry);
      return;
    }
    this.sync();
  }

  /** Reduced motion removes the motion, not the data: every bar snaps. */
  setReduced(reduced: boolean): void {
    if (this.reduced === reduced) return;
    this.reduced = reduced;
    if (reduced) {
      for (const entry of this.entries.values()) {
        entry.spring.snap();
        this.write(entry);
      }
      this.stop();
    } else {
      this.sync();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.detach();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.entries.clear();
    this.targets.clear();
  }

  private readonly frame = (now: number): void => {
    this.raf = 0;
    if (this.disposed || this.reduced || !this.active()) return;
    const dt = this.last
      ? Math.min(this.clamp, Math.max(0.001, (now - this.last) / 1000))
      : 1 / 60;
    this.last = now;
    let moving = false;
    for (const entry of this.entries.values()) {
      entry.spring.step(dt);
      this.write(entry);
      if (!entry.spring.settled) moving = true;
    }
    if (moving && this.active()) {
      this.raf = this.requestFrame(this.frame);
    } else {
      this.last = 0;
    }
  };

  private write(entry: BarEntry): void {
    const rounded = Math.round(entry.spring.value * SCALE_PRECISION) / SCALE_PRECISION;
    if (rounded === entry.written) return;
    entry.written = rounded;
    entry.element.style.transform = `scaleX(${rounded})`;
  }

  private sync(): void {
    const shouldRun =
      !this.disposed && !this.reduced && this.active() && this.hasUnsettled();
    if (shouldRun && this.raf === 0) {
      this.last = 0;
      this.raf = this.requestFrame(this.frame);
    } else if (!shouldRun) {
      this.stop();
    }
  }

  private stop(): void {
    if (this.raf !== 0) {
      this.cancelFrame(this.raf);
      this.raf = 0;
    }
    this.last = 0;
  }

  private active(): boolean {
    return this.visible && !(typeof document !== "undefined" && document.hidden);
  }

  private hasUnsettled(): boolean {
    for (const entry of this.entries.values()) {
      if (!entry.spring.settled) return true;
    }
    return false;
  }
}
