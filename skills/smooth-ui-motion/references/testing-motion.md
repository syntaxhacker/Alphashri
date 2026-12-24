# Testing motion

The principle: **stub the platform, control time, assert observable behavior,
and keep pixels for the browser or a human.**

Motion is hard to test because it is time-dependent and visual. Split it:

| Layer | Proves | Cost |
| --- | --- | --- |
| Unit tests on pure math | spring integration, pattern detection, formatting | instant |
| jsdom smoke test | lifecycle, gating, no crashes, no NaN geometry | ~1 s |
| Playwright rAF test | real timing, real canvas, real CSS, real events | seconds |
| Screenshot diff | visual regressions across themes/breakpoints | seconds, flaky-prone |
| Performance trace | no jank, no long tasks | manual |
| axe / keyboard pass | accessibility | seconds + manual |

Two layers cover most components: a jsdom smoke test for logic and a
Playwright test for rendering. Do not try to prove visuals in jsdom, and do
not try to prove spring math in a browser.

## Layer 1 · jsdom smoke test

jsdom is a DOM without a rendering engine. It gives elements, events, and
`document`, but no layout, no canvas, no CSS cascade. Stub the missing
platform pieces, then run the component's script yourself.

```js
const { JSDOM } = require('jsdom');
const html = fs.readFileSync('index.html', 'utf8');
const app = fs.readFileSync('app.js', 'utf8');

const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
window.eval(app); // after the stubs are installed
```

`runScripts: 'outside-only'` prevents the page's own script tags from
running, so the test controls when the app boots.

### The standard stubs

| Stub | Gives the component |
| --- | --- |
| `matchMedia` | reduced-motion state you can toggle |
| `ResizeObserver` | an immediate fake size callback |
| `IntersectionObserver` | immediate `isIntersecting: true` |
| `getBoundingClientRect` | a fixed, non-zero rect |
| `devicePixelRatio = 2` | exercises the DPR cap |
| `canvas.getContext` | a recording no-op context |
| `requestAnimationFrame` | a manual queue instead of real time |

### Control time

A real animation never settles in a test. Replace rAF with a queue and a
fake clock, then run frames on demand:

```js
const queue = new Map();
let id = 0;
let clock = 0;
window.requestAnimationFrame = (cb) => { queue.set(++id, cb); return id; };
window.cancelAnimationFrame = (id) => queue.delete(id);

function flush(frames = 1, dt = 16.7) {
  for (let i = 0; i < frames; i++) {
    if (!queue.size) break;
    const pending = [...queue.values()];
    queue.clear();
    clock += dt;
    for (const cb of pending) cb(clock);
  }
}
```

`flush(90, 16.7)` now means "exactly 90 frames", which makes spring
assertions deterministic.

### A canvas stub that catches bad math

```js
const ctx = new Proxy({}, {
  get(target, prop) {
    if (prop === 'measureText') return (text) => ({ width: String(text).length * 6 });
    if (prop === 'createLinearGradient') return () => ({ addColorStop() {} });
    if (prop in target) return target[prop];
    return (...args) => {
      for (const arg of args) {
        if (typeof arg === 'number' && !Number.isFinite(arg)) badArgs.push(`${prop}(${args})`);
      }
    };
  },
  set(target, prop, value) { target[prop] = value; return true; },
});
```

Every drawing call is a no-op except that `NaN`/`Infinity` coordinates are
recorded. You cannot see the drawing, but you can prove it is geometrically
sane.

### What to assert in jsdom

- Boot data: rendered labels, counts, summaries.
- Canvas backing-store math: `width === cssWidth * expectedDpr`.
- Settling: after N frames the final text is correct **and** the rAF queue
  is empty (the loop idled out).
- Interaction restarts the loop, and it settles again.
- Hidden-tab gating: override `document.hidden`, dispatch
  `visibilitychange`, assert the queue empties; restore and assert it
  restarts.
- Pause cancels frames; resume restarts them.
- Invariants: no non-finite canvas args, no runtime errors.
- Reduced motion: final values are present on the first frame.

What jsdom cannot tell you: whether the pixels look right, whether the CSS
theme applied, whether real rAF timing is smooth, whether focus works.

## Layer 2 · Playwright rAF test

A real browser gives you real `requestAnimationFrame`, a real canvas, real
computed styles, and real input events. The trick is to instrument rAF
before the app loads:

```js
await page.addInitScript(() => {
  window.__rafCount = 0;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => { window.__rafCount++; cb(t); });
});
```

Now you can observe the loop from outside:

- **Runs**: the counter grows after load.
- **Settles**: sample the counter until it stops changing; this proves springs
  settle and the loop idles out.
- **Replay/interaction restarts**: counter grows again after a click.
- **Pause stops**: counter is frozen for 600 ms.
- **Hidden-tab gating**: `Object.defineProperty(document, 'hidden', { get: () => true })`,
  dispatch `visibilitychange`, assert frozen; restore.
- **Reduced motion**: launch a context with `reducedMotion: 'reduce'` and
  assert the counter stays tiny while the final text is already correct.

### Prove the canvas is real

jsdom only checks that drawing calls got sane numbers. A browser can read the
actual pixels:

```js
const painted = await page.evaluate(() => {
  const canvas = document.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let opaque = 0;
  const colors = new Set();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 0) { opaque++; colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`); }
  }
  return { opaque, colors: colors.size };
});
```

Assert `opaque > 1000` and more than one color. That catches a blank canvas,
a broken clip, or a chart drawn off-screen.

### Prove the theme actually applied

`getComputedStyle(document.documentElement).getPropertyValue('--paper')`
should match the expected palette. jsdom would return an empty string.

### Screenshots

`await page.screenshot({ path, fullPage: true })` for normal and reduced
motion. Review them by eye, or compare with a snapshot test in CI.

### Running

Use the Playwright install that already exists in the project. In the
Alphashri repo it lives under `stock-screener-ui`:

```sh
NODE_PATH=/workspaces/Alphashri/stock-screener-ui/node_modules node raf-test.cjs
```

Or run the test from inside that package with its test runner. Browsers are
already installed in `~/.cache/ms-playwright`.

Start from `templates/raf-test.cjs`.

### Flakiness rules

- Sample a counter once per assertion; never read it twice in one expression
  (it moves between reads).
- Prefer "wait until stable" over fixed sleeps, but do use a timeout budget.
- Assert thresholds with slack (`> 2` frames, not `=== 6`).
- A transient Chromium renderer crash is infrastructure, not a product bug:
  retry once, then investigate.
- Run scenarios in fresh contexts so state does not leak.

## Layer 3 · Performance

Tests prove behavior, not smoothness. Record a DevTools performance trace
while the component animates, then look for:

- long tasks on the main thread,
- layout or paint entries inside the loop,
- dropped frames while scrolling or resizing,
- the same trace at 4× CPU throttle.

The target is not "60 fps on my machine"; it is "no avoidable work per frame".

## Layer 4 · Accessibility

- Run `axe-core` (`@axe-core/playwright` or injected) on the page.
- Keyboard-only pass: every control reachable, `:focus-visible` visible,
  pause control works.
- Confirm the component still communicates its state under reduced motion
  and without color.
