# Performance checklist

Run through this before calling an animated component done. A checked box
means "verified", not "assumed".

## Motion

- [ ] Only `transform`, `opacity` and `filter` animate per frame (no width,
      height, top, left, margin).
- [ ] Interruptible motion uses springs, not fixed-duration easings.
- [ ] `dt` is clamped (33 ms), and the integrator is substepped.
- [ ] Springs snap when settled (or when reduced motion is on).
- [ ] Retargeting mid-flight does not restart from zero.
- [ ] Layout changes use FLIP instead of animated layout properties.

## Loop hygiene

- [ ] One rAF loop per component; no nested or duplicate loops.
- [ ] The loop is gated by `IntersectionObserver` and `document.hidden`.
- [ ] The `last` timestamp resets when the loop restarts.
- [ ] No `getBoundingClientRect`, `offsetWidth`, or `getComputedStyle` inside
      the loop.
- [ ] DOM text is written only when the formatted value changes.
- [ ] Transform writes are guarded by a rounded-value comparison.
- [ ] Lists are capped (rows, particles, points).
- [ ] Intervals and timeouts are cleared on pause and teardown.
- [ ] Observers and event listeners are disconnected on teardown.

## Rendering

- [ ] Canvas backing-store DPR capped at 2 and by a total pixel budget.
- [ ] `setTransform` re-applied after every resize.
- [ ] Width/height measured in `ResizeObserver` only.
- [ ] Gradients and paths reused where practical.
- [ ] No `shadowBlur`, canvas filters, or text shaping in the hot loop.
- [ ] Complex scenes clipped with `ctx.clip()`.
- [ ] WebGL context loss handled, drawing buffer capped.

## Styling

- [ ] `will-change` only on the handful of elements that actually move.
- [ ] `font-variant-numeric: tabular-nums` on changing numbers.
- [ ] Layout uses grid/flex; animations never trigger reflow.
- [ ] Heavy SVG filters are static, not animated per frame.
- [ ] Hover transitions are 120–160 ms on color/opacity.

## Accessibility

- [ ] `prefers-reduced-motion` handled in both CSS and JS (snap, not slow).
- [ ] Auto-updating or looping content has a pause control (WCAG 2.2.2).
- [ ] Chatty feeds are not live regions; a summary lives in `.sr-only`.
- [ ] State is not conveyed by color alone (sign, label, or arrow).
- [ ] Focus is visible (`:focus-visible`), and controls are real buttons.
- [ ] Text contrast holds on the chosen palette.
- [ ] Touch targets are at least 44×44 px.

## Verification passes

- [ ] jsdom smoke test passes (see `references/testing-motion.md`).
- [ ] Playwright rAF test passes: loop runs, settles, pauses, hidden-tab
      gating works, reduced motion starts no continuous loop.
- [ ] Canvas pixel probe is non-blank and multi-color.
- [ ] Screenshots reviewed in every supported theme.
- [ ] Normal run: 60 fps while animating.
- [ ] Reduced motion: no slides, rolls, or pulses; content still updates.
- [ ] Hidden tab for 10 s, then return: no jump, no physics explosion.
- [ ] Resize from wide to 320 px: canvas re-measures, layout reflows.
- [ ] 4× CPU throttle: still responsive, no long tasks in the loop.
- [ ] Zoom to 200%: text scales, no clipped controls.
- [ ] Pause and resume: timers stop and restart exactly once.
