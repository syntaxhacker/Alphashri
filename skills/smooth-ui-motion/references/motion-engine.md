# The motion engine

Why the recipe in `SKILL.md` looks the way it does. Read this before changing
spring constants, the integrator, or the loop lifecycle.

## 1. Spring vs easing

An easing curve is a function of time: `value = f(t / duration)`. If the
target changes halfway through, you either let the old animation finish or
restart from zero, and both look wrong.

A spring is a function of state:

```
m·x'' + c·x' + k·(x − target) = 0
```

It integrates position and velocity toward whatever the target is *now*.
Retargeting preserves momentum, which is why interruptions look physical.

With mass `m = 1`:

- natural frequency `ω₀ = √k`
- damping ratio `ζ = c / (2·√k)`
- `ζ = 1` is critical damping (fastest settle with no overshoot)
- `ζ < 1` overshoots slightly; `ζ > 1` settles slowly

| k | c | ζ | result |
| --- | --- | --- | --- |
| 220 | 30 | 1.01 | quick response, no overshoot |
| 150 | 22 | 0.90 | a little bounce |
| 80 | 18 | 1.01 | calm, slow settle |

## 2. The integrator

Semi-implicit (symplectic) Euler, four substeps per frame:

```js
const h = dt / 4;
for (let i = 0; i < 4; i++) {
  const a = -k * (x - target) - c * v;
  v += a * h;
  x += v * h;
}
```

- Explicit Euler (`x += v·h` before the velocity update) gains energy and can
  explode.
- Semi-implicit Euler updates velocity first and stays stable over a much
  wider range.
- Rule of thumb: keep `h·√k < 0.5` for margin. At `dt = 33 ms`, four
  substeps gives `h = 8.25 ms`; with `k = 220`, `h·√k ≈ 0.12`.
- Clamp `dt` to 33 ms so a background tab, a debugger pause, or a long task
  cannot inject a huge step.

Optional settle shortcut: when `|x − target|` and `|v|` are both below a
small epsilon (scaled to the value's magnitude), snap `x = target`, `v = 0`.

## 3. Loop lifecycle

```
visible (IntersectionObserver) AND not hidden (visibilitychange)
        │
        ├─ yes → requestAnimationFrame(frame)
        └─ no  → cancelAnimationFrame, reset last = 0
```

Reset `last` when restarting, otherwise the first `dt` after a pause is
enormous. `dt` is clamped as a second line of defense.

Keep one loop per component. Multiple loops are fine when they are
independent and individually gated; multiple loops racing over the same
state are not.

## 4. Writing to the DOM

Every DOM write can cost style, layout, paint, and composite. Per frame:

```js
const text = fmt(value);
if (text !== lastText) { lastText = text; el.textContent = text; }
```

- Format once, compare strings, write only on change.
- Prefer `textContent` over `innerHTML`.
- For transforms, write only when the rounded value changes.
- Use `tabular-nums` so number glyph widths do not change.
- Never read layout (`getBoundingClientRect`, `offsetWidth`) after writing
  style in the same frame; that forces synchronous layout.

## 5. Rendering

- Canvas cost scales with `dpr²`. Cap the DPR at 2 *and* cap total pixels
  (`sqrt(budget / area)`), so high-DPI screens get a sane backing store.
- `canvas.width = …` resets the context state; call `setTransform` after
  every resize.
- Draw in CSS pixels; the transform applies the device scale.
- Size with `ResizeObserver`; store width/height and reuse them.
- Avoid `shadowBlur`, canvas filters, and text shaping in hot loops.
- Prefer `ctx.clip()` over manual clipping math for complex scenes.
- For WebGL, cap the drawing buffer the same way and handle context loss.

## 6. Choosing the tool

| Thing | Best tool |
| --- | --- |
| Hover, focus, color, tiny reveals | CSS transition |
| Pop, stamp, checkmark, row entry | WAAPI |
| Interruptible physical motion | Spring in JS |
| Continuous simulation, many objects | Canvas / WebGL (WASM for heavy math) |
| Layout changes | FLIP |
| Scroll-linked effects | Scroll-driven CSS, or cached scroll reads in rAF |

Mixing is normal: springs in JS, canvas for continuous scenes, WAAPI for
accents, CSS for micro-states. The mistake is using one tool for everything.

## 7. Interrupting animations

- **Springs**: just retarget. Velocity is preserved.
- **WAAPI**: `animation.cancel()` then start the new one, or read the current
  computed style and use it as the first keyframe so there is no jump.
- **CSS transitions**: they interrupt naturally from the current computed
  value, but they cannot preserve velocity. For flings and gestures, switch
  to a spring.

## 8. FLIP for layout changes

Animate a layout change without animating layout:

1. **First**: read the rect before the change.
2. **Last**: make the change, read the new rect.
3. **Invert**: apply a `transform` mapping the new rect onto the old one,
   with transitions disabled.
4. **Play**: enable the animation and clear the transform.

Layout happens once; the movement is composited.

## 9. Reduced motion

`prefers-reduced-motion: reduce` means *remove non-essential motion*, not
"make it slower".

- Springs: snap to target.
- WAAPI: do not start; apply the end state.
- Canvas: keep drawing static content, skip pulsing or decorative loops.
- CSS: set animation and transition durations to ~0 in a media query.
- Keep color changes and layout updates: those carry information.

## 10. Measuring

- DevTools Performance: record, then look for long tasks, layout/paint
  entries inside the loop, and dropped frames.
- Paint flashing highlights repaint regions; a good loop repaints only the
  canvas or a promoted layer.
- Rendering → Frame Rendering Stats shows FPS while interacting.
- Throttle the CPU 4× and test again; smooth at full speed is the easy part.
