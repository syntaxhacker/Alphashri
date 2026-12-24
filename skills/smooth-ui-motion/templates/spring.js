/* Smooth UI Motion · reusable helpers
 *
 * ES module. No dependencies.
 *
 *   import { Spring, createFrameLoop, watchReducedMotion } from './spring.js';
 *
 *   const reduced = watchReducedMotion();
 *   const x = new Spring(0, { stiffness: 220, damping: 30 });
 *   const loop = createFrameLoop({
 *     element: document.querySelector('.widget'),
 *     onFrame(dt) {
 *       x.step(dt, reduced());
 *       el.style.transform = `translateX(${x.value}px)`;
 *     },
 *   });
 *   loop.start();
 */

/**
 * A damped spring integrated with semi-implicit Euler.
 * Position and velocity persist across retargets, so interruptions
 * keep momentum instead of restarting an easing curve.
 */
export class Spring {
  /**
   * @param {number} value initial value
   * @param {{ stiffness?: number, damping?: number, settle?: number }} [options]
   */
  constructor(value = 0, { stiffness = 170, damping = 26, settle = 0.0005 } = {}) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.k = stiffness;
    this.c = damping;
    this.settle = settle;
  }

  /** Point the spring at a new value. Keeps velocity. */
  set(target) {
    this.target = target;
  }

  /** Jump to the target and kill velocity. */
  snap() {
    this.value = this.target;
    this.velocity = 0;
  }

  /**
   * Advance the spring. Call once per frame with clamped dt.
   * @param {number} dt seconds, ideally <= 1/30
   * @param {boolean} [reduced] snap instead of integrating
   */
  step(dt, reduced = false) {
    if (reduced) {
      this.snap();
      return;
    }

    // Four substeps keep stiff springs stable at a 33 ms worst case.
    const h = dt / 4;
    for (let i = 0; i < 4; i++) {
      const accel = -this.k * (this.value - this.target) - this.c * this.velocity;
      this.velocity += accel * h;
      this.value += this.velocity * h;
    }

    const epsilon = this.settle * Math.max(1, Math.abs(this.target));
    if (Math.abs(this.value - this.target) < epsilon && Math.abs(this.velocity) < epsilon) {
      this.snap();
    }
  }

  get settled() {
    return this.value === this.target && this.velocity === 0;
  }
}

/**
 * One requestAnimationFrame loop with clamped delta time, gated by
 * IntersectionObserver and document.hidden.
 *
 * @param {{
 *   onFrame: (dt: number, now: number) => void,
 *   element?: Element,
 *   clamp?: number,
 * }} options
 */
export function createFrameLoop({ onFrame, element, clamp = 0.033 }) {
  let raf = 0;
  let last = 0;
  let running = false;
  let visible = true;

  const frame = (now) => {
    const dt = last ? Math.min(clamp, Math.max(0.001, (now - last) / 1000)) : 1 / 60;
    last = now;
    onFrame(dt, now);
    raf = requestAnimationFrame(frame);
  };

  const sync = () => {
    const shouldRun = running && visible && !document.hidden;
    if (shouldRun && !raf) {
      last = 0; // never inject a huge dt after a pause
      raf = requestAnimationFrame(frame);
    } else if (!shouldRun && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };

  const observer = element
    ? new IntersectionObserver((entries) => {
        visible = entries[0]?.isIntersecting ?? true;
        sync();
      })
    : null;
  observer?.observe(element);
  document.addEventListener('visibilitychange', sync);

  return {
    start() { running = true; sync(); },
    stop() { running = false; sync(); },
    dispose() {
      running = false;
      sync();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', sync);
    },
  };
}

/**
 * Tracks prefers-reduced-motion and returns a getter that stays current.
 * @returns {() => boolean}
 */
export function watchReducedMotion() {
  const query = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = query.matches;
  query.addEventListener?.('change', (event) => { reduced = event.matches; });
  return () => reduced;
}
