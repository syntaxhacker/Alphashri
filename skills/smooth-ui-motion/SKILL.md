---
name: Smooth UI Motion
description: Build, review or test smooth, high-performance web UI animation with compositor-only properties, spring physics, clamped rAF loops, visibility gating, capped canvas resolution and reduced-motion fallbacks. Use when adding polished motion to a component, verifying animation in jsdom or a real browser with Playwright, or when an existing animation feels janky.
---

# Smooth UI Motion

Motion that stays smooth under real conditions: background tabs, high-DPI
screens, long tasks, and users who ask for less motion.

## Use this skill when

- Adding or reviewing animation in any web UI: drawers, modals, lists,
  counters, progress meters, toggles, canvas or WebGL scenes, micro-interactions.
- An animation stutters, drops frames, or burns CPU.
- Deciding how a transition should be implemented.

## Pick the right tool

| Job | Tool |
| --- | --- |
| Hover, focus, color, small state change | CSS transition |
| One-shot accent (pop, check, stamp, row entry) | Web Animations API |
| Interruptible, physical motion | Spring integrated in JS |
| Continuous simulation, many moving objects | Canvas / WebGL (WASM for heavy math) |
| Layout change (list reorder, expand) | FLIP, or CSS where it can stay on the compositor |
| Scroll-linked motion | Scroll-driven CSS, or a cached scroll value read in rAF |

## The rules

1. **Compositor properties only for continuous motion.** Animate
   `transform`, `opacity` and `filter`. Never animate `width`, `height`,
   `top`, `left` or `margin` per frame. For a growing element, keep its full
   size and scale it (`transform: scaleX(value)`), or use FLIP.
2. **Springs for anything interruptible.** A spring integrates position and
   velocity, so retargeting mid-flight keeps momentum. Use easing curves only
   for one-shot accents.
3. **One rAF loop per component, delta time clamped.** Clamp to 33 ms and
   substep the integrator.
4. **Gate the loop.** Run only while the component is in the viewport
   (`IntersectionObserver`) and the tab is visible (`document.hidden`).
5. **Cap canvas pixels.** `min(devicePixelRatio, 2)` plus a total pixel
   budget, and size from `ResizeObserver`; never measure in the loop.
6. **Write the DOM only when the value changes.** Format, compare with the
   last string, then write. Use `font-variant-numeric: tabular-nums` for
   changing numbers.
7. **Reduced motion is part of the engine.** Snap springs, skip WAAPI, keep
   layout and color. Do not merely slow animations down.
8. **WAAPI for accents, CSS for micro-states.** 130–380 ms pops with an
   overshoot bezier; 120–160 ms hover transitions on color/opacity.
9. **No layout reads in the loop.** Cache rects on resize, not per frame.
10. **Cap lists and timers.** Drop old rows, clear intervals on pause, and
    disconnect observers and listeners on teardown.

## Spring recipe

```js
class Spring {
  constructor(value, stiffness = 170, damping = 26) {
    this.value = value; this.target = value;
    this.velocity = 0; this.k = stiffness; this.c = damping;
  }
  set(target) { this.target = target; }
  step(dt, reduced = false) {
    if (reduced) { this.value = this.target; this.velocity = 0; return; }
    const h = dt / 4;                       // 4 substeps, stable at 33 ms
    for (let i = 0; i < 4; i++) {
      const a = -this.k * (this.value - this.target) - this.c * this.velocity;
      this.velocity += a * h;
      this.value += this.velocity * h;
    }
  }
}
```

Tuning (mass 1, critical damping is `c = 2 * sqrt(k)`):

| Motion | stiffness `k` | damping `c` | feel |
| --- | --- | --- | --- |
| Quick response / counters | 220 | 30 | fast, no overshoot |
| Meters, bars, small pops | 150 | 22 | slight overshoot |
| Layout, camera, large scenes | 80 | 18 | slow, calm |

Lower `c` for more bounce, raise it for a heavier settle.

## Loop skeleton

```js
let raf = 0, last = 0, visible = true;

function frame(now) {
  const dt = last ? Math.min(0.033, Math.max(0.001, (now - last) / 1000)) : 0.016;
  last = now;
  step(dt);                 // springs, simulations
  draw(now);                // canvas + guarded DOM writes
  raf = requestAnimationFrame(frame);
}

function syncLoop() {
  if (visible && !document.hidden) {
    if (!raf) { last = 0; raf = requestAnimationFrame(frame); }
  } else if (raf) {
    cancelAnimationFrame(raf); raf = 0;
  }
}

new IntersectionObserver((entries) => {
  visible = entries[0]?.isIntersecting ?? true;
  syncLoop();
}).observe(rootElement);
document.addEventListener('visibilitychange', syncLoop);
```

## Canvas checklist

```js
const dpr = Math.min(
  window.devicePixelRatio || 1,
  2,
  Math.sqrt(4_000_000 / Math.max(1, width * height)), // pixel budget
);
canvas.width = Math.round(width * dpr);
canvas.height = Math.round(height * dpr);
ctx.setTransform(dpr, 0, 0, dpr, 0, 0); // draw in CSS pixels
```

- Derive `width`/`height` from `getBoundingClientRect()` inside a
  `ResizeObserver` callback only.
- Reuse gradients and paths where practical; avoid `shadowBlur` and heavy
  filters inside the loop.
- Clip complex scenes with `ctx.clip()` instead of manual bounds math.

## Accent recipe (WAAPI)

```js
el.animate(
  [{ scale: '0.84', opacity: 0 },
   { scale: '1.04', opacity: 1, offset: 0.6 },
   { scale: '1', opacity: 1 }],
  { duration: 260, easing: 'cubic-bezier(0.22, 1.4, 0.36, 1)' },
);
```

- `cubic-bezier(.22, 1, .36, 1)` = fast-out, soft settle.
- `cubic-bezier(.22, 1.4, .36, 1)` = the same with overshoot.
- Use `fill: 'forwards'` for state transitions, and cancel or blend from the
  current style when a new animation interrupts the old one.
- Skip animations entirely under reduced motion; never queue them.

## Layout changes: FLIP

When an element changes layout (reorder, expand, move between containers),
animate it without touching layout properties:

1. **First**: read the element's rect before the change.
2. **Last**: make the change, then read the new rect.
3. **Invert**: apply a `transform` that maps the new rect back onto the old
   one, with transitions disabled.
4. **Play**: enable the transition/WAAPI animation and clear the transform.

The browser does layout once; the movement runs on the compositor.

## Accessibility

- Honor `prefers-reduced-motion` in both CSS and JS.
- Give auto-updating or looping content a pause control (WCAG 2.2.2).
- Keep chatty feeds out of live regions (`aria-live="off"`); put a
  human-readable summary in an `.sr-only` element instead.
- Never convey state by color alone: add a sign, label, or arrow.
- Keep touch targets at least 44×44 px; provide visible `:focus-visible`
  outlines.

## Workflow

1. Read `references/motion-engine.md` before writing or changing an engine.
2. Start from `templates/spring.js` for the spring, gated loop, and
   reduced-motion helpers.
3. Review the result against `references/performance-checklist.md`.
4. Verify with two layers (see `references/testing-motion.md`):
   - a jsdom smoke test for logic, gating, settling and lifecycle;
   - a Playwright rAF test from `templates/raf-test.cjs` for real canvas
     pixels, computed styles, pause, hidden-tab gating and reduced motion.
5. Check by hand: reduced motion, hidden tab for 10 s, resize, 320 px width,
   4× CPU throttle.
