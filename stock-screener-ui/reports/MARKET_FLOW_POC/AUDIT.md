# Market Money Flow POC — independent audit

**Auditor:** independent visual/engineering reviewer (did not build the POC).
**Scope:** `index.html`, `build_payload.py`, `payload.json`, `README.md`, screenshots
`/tmp/opencode/market-flow-{1600,390}.png`, and the app's visual language
(`ThemeBoard.tsx`, `Range52View.tsx`, `RsiAdxScatterView.tsx`, `ui/palette.ts`).
**Method:** read the source rather than the README, recomputed every aggregate from
`payload.json`, measured WCAG contrast with the standard relative-luminance formula,
and rendered the prototype from `file://` in an isolated Playwright browser (the live
browser was not touched).

## Scores

| Dimension | Score | Rationale |
|---|---:|---|
| Data honesty | **4/10** | The blend is disclosed in the badge but not on the KPI it corrupts; a weekend cache is unflagged; "net flow" overclaims a sign-proxy. |
| Visual hierarchy / legibility | **5/10** | Strong KPI hierarchy and a clean 3-column layout; the ring and treemap spend most of their ink on elements that cannot be read. |
| Colour semantics | **5/10** | Direction colour is consistent within the legend, but node colour encodes a different variable and particle colour disagrees with particle direction when pinned to 5m. |
| Motion | **6/10** | Direction and magnitude are genuinely encoded by particle count/speed/size; the 10s blend makes it read as breathing, and cost is unmeasured. |
| Accessibility | **2/10** | Canvas-only data, no keyboard path, mouse-only tooltip, ignored reduced-motion, 9–10px type. The frame toggle is the sole accessible control. |
| Medium fitness (canvas vs SVG) | **4/10** | Canvas is carrying ~21 static rails, labels and 220 rects that would be stronger as DOM/SVG; only ~120 particles need a canvas. |
| Engineering hygiene | **5/10** | Clean offline self-containment and honest README, but unescaped innerHTML, no visibility/idle bailout, palette and type floor diverge from the app. |

**Overall: 4/10 as a communication artifact.** The POC is a competent animation
experiment; it is not yet a trustworthy analytical view.

## P0 — must fix before any user sees this

**P0-1 · The KPI lies during the auto blend.**
`updateKpis()` sets `el("kNetSub").textContent = mix > 0.5 ? "signed by 5m change" :
"signed by session change"` while the displayed number is `blend(t.net, t.f5, mix)`.
With session `+₹7,644 cr` and 5m `−₹6,182 cr`:

| mix | displayed | sublabel |
|---:|---:|---|
| 0.00 | +₹7,644 cr | "signed by session change" ✓ |
| 0.22 | **+₹4,634 cr** | "signed by session change" ✗ (78% session / 22% 5m) |
| 0.50 | +₹731 cr | "signed by session change" ✗ |
| 0.51 | +₹593 cr | "signed by 5m change" ✗ (51% session / 49% 5m) |
| 1.00 | −₹6,182 cr | "signed by 5m change" ✓ |

The 1600 screenshot captures the 22% frame (₹4,634 cr); the 390 screenshot the 15%
frame (₹5,506 cr). Both are labelled as pure session. Fix: either print the blend
percentage on the KPI, or stop blending the headline number and animate only the
ring/treemap colours.

**P0-2 · Particle colour contradicts particle direction.**
`drawRing()` chooses direction and spawn weight from `flowOf(s)` (the blended flow),
but colours every particle from `s.f` (the *session* flow), line 351:
`const col = s.f >= 0 ? POS : NEG;`. With 5m pinned, **10 of 21 sectors** carry a
particle whose colour means the opposite of its travel direction — Producer Mfg,
Non-Energy Min, Electronic Tech, Utilities, Cons Non-Dur, Ind Services, Retail travel
**outward in green**; Health Tech, Transport, Health Services travel **inward in red**.
The legend ("inflow" green / "outflow" red) then actively misleads. Fix: derive colour
from `flowOf(s)` too, or make colour explicitly mean "session sign" and direction
explicitly mean "5m sign" with a legend that says so.

**P0-3 · "NET FLOW" is not a flow measurement.**
`build_payload.py:91` computes `net_flow = Σ value_traded × sign(change)`. Every rupee
of a stock's turnover is counted as inflow if the stock is up 0.01%, and as outflow if
it is down 9%. The result is a *directional-turnover proxy* dominated by high-turnover
near-flat names (HDFCBANK alone contributes −₹2,825 cr at −0.55%). There is no tick
rule, delta-OI, or bid/ask data. The KPI's small "signed by session change" is a partial
disclosure, but the headline "NET FLOW ₹7,644 cr" reads as observed capital movement.
Fix: rename to "signed turnover" / "directional turnover" everywhere, including the
sector table header and README.

## P1 — fix before shipping

**P1-1 · Saturday cache is not flagged in the UI.**
`as_of = 2026-11-28T07:53:09+05:30` is a Saturday before market open — the "session"
is at best the previous trading day. The header prints `AS OF ... IST` with no
`CACHED` / `STALE` / `WEEKEND` chip; the KPI card repeats it as "DATA FRAME". The
README discloses this (line 35), but the artifact a user opens does not. Add a visible
stale badge and state which session the numbers belong to.

**P1-2 · No keyboard or touch path to any data point.**
Both `<canvas>` elements have `aria-label` but no `role="img"` and no text fallback.
Sector and stock values are reachable only through a `mousemove` tooltip
(`tree.addEventListener("mousemove" …)`, `mouseleave`); there is no `focus`, `click`,
or touch handler, and no `tabindex`. Screen-reader and keyboard users get the KPIs and
top-6 tables, but not the 21 sectors or 220 stocks the view is about. The frame badge
(`role="button"`, `tabindex="0"`, Enter/Space) is the one correct control.

**P1-3 · `prefers-reduced-motion` is ignored.**
No `matchMedia` call anywhere. Particles spawn continuously, the treemap outlines
pulse, and the centre disc pulses every 10s. Reduced-motion users get the full effect.

**P1-4 · The treemap's 220 tiles do not earn their space.**
At 1600, roughly the right half of the map is 2–8px-wide vertical strips; at 390 the
entire map is ~60px tall and reads as a colour texture. Only tiles with `t.w > 46 &&
t.h > 24` get text — about 30 of 220 — so ~190 tiles are hover-only. The area encoding
is correct, but the information density is below the legibility threshold. Options:
cap at ~60 tiles, group the tail into "Other" with a drilled-in view, or make the
treemap zoomable.

**P1-5 · Ring labels truncate or vanish.**
`fitText(ctx, s.s, 46)` ellipsises **9 of the 11 labelled sectors** ("Producer…",
"Tech Serv…", "Non-Energ…", "Electro…", "Cons Dur…", "Health T…", "Process I…",
"Ind Servi…", "Unclassified…"). Since labels are drawn only for `s.t >= medianT`
(₹4,435 cr), **10 of 21 sectors have no label at all**.

## P2 — worth fixing

**P2-1 · Measured contrast gaps.**
| Pair | Measured | Required | Verdict |
|---|---:|---:|---|
| Body / muted / ring label text on panel | 16.08 / 6.07 / 9.30:1 | 4.5:1 | pass |
| `--pos #26d08a` and `--neg #ff5666` on KPI surface | 8.82 / 5.71:1 | 4.5:1 | pass |
| Ring neutral node `#4e5c70`@0.92 over page | **2.65:1** | 3:1 (graphic) | fail |
| White tile label on strong green fill (`#26d08a`@0.61) | **4.19:1** | 4.5:1 (text) | fail |
| Faint tile (\|change\|≈0.05, alpha .135) vs panel | **1.26:1** | 3:1 (graphic) | fail |

The neutral ring nodes and small-move tiles are effectively unpainted. Use
`pickTextColor(fill)` for tile labels and a lighter neutral (the app uses `SURFACE_ALT`
#1F242D for exactly this reason).

**P2-2 · Two variables, one colour vocabulary, no mapping.**
The legend dots say green = inflow / red = outflow, but the ring node fill is
`diverging(changeOf(s), 2.5)` — change, not flow. Health Services reads `+3.70%`
(green node) with `−₹18 cr` (red rail). The diverging scale also saturates at ±2.5%,
so Utilities `+7.61%` and Process Industries `+3.17%` are indistinguishable greens.

**P2-3 · Unescaped innerHTML.**
The tooltip and both flow tables interpolate payload fields directly into `innerHTML`.
The embedded frame is trusted, but `refresh()` feeds the same path from
`/api/market/snapshot`. `RsiAdxScatterView.tsx` in the app has `escapeHtml` for exactly
this — the POC drops it. Low risk on `file://`, real if served over http.

**P2-4 · Frame cost is unmeasured and unbounded.**
One `requestAnimationFrame` loop redraws both canvases every frame: 21 rails, up to
900 particles each with `shadowBlur = 7` (a separate blur pass per particle), and 220
`strokeRect` pulses. Steady-state particle count is ~120 (spawn ≤90/s × ~1.3s life) —
the README's "particles ∝ |net flow|" is accurate, but the "3,600" figure is the row
count, not particles. `renderTable()` also rebuilds 12 DOM rows every 180ms. There is
no pause when hidden or when the frame is pinned. Measure with `perf:chart` methodology
before shipping; a pinned frame needs no rAF at all.

**P2-5 · Divergence from the app's visual language.**
The POC hardcodes `#26d08a`/`#ff5666` while the app's single source uses
`#2FA36B`/`#E5606A`; type is 9–11px throughout against the app's 12px floor. Fine for
a standalone experiment, but it cannot be lifted into the app without a palette pass.
`ThemeBoard.tsx` and `Range52View.tsx` show the house pattern: semantic DOM, full names,
`title` + `aria-label`, focus rings, loading/error/empty states. The POC has none of
these states.

## SVG vs canvas — the concrete split

**SVG wins where the POC currently uses canvas for static or semantic marks:**

- **Ring nodes, rails, labels, centre disc, arrowheads** — 21 arcs + 21 rails is a
  trivial DOM. Per-sector `<title>`, `tabindex="0"`, `:focus-visible`, native hover,
  CSS `stroke-dasharray`/`stroke-dashoffset` for direction and speed, crisp at any DPI,
  inspectable in DevTools, zero per-frame JS.
- **Treemap** — 220 `<rect>` elements are well within SVG's comfortable range. Each
  gets `<title>`, focus, and optional `<text>`; the thin-strip problem becomes a
  zoom/drill interaction instead of an unreadable texture.
- **KPI cards and tables** are already DOM — keep them.

**Canvas wins only for a genuine particle layer** — thousands of glowing points with
per-frame position updates would mean thousands of DOM nodes and attribute writes.
In this POC the real count is ~120 (cap 900), so even that layer is replaceable by
21 CSS dash animations. If particles are retained, overlay a pointer-events-none
`<canvas>` aligned to the SVG `viewBox` and share one layout function for `cx/cy/R`.

**Recommended split:** SVG-first ring + SVG treemap + DOM tables; optional canvas
particle overlay on top of the SVG rails; no JS for the static/dash layers.

## SVG opportunities, ranked (what each reveals)

1. **Radial sector arcs + animated flow dashes** — D3 gallery
   ([Radial Area / Chord family](https://observablehq.com/@d3/gallery)).
   Separates *turnover* (arc radius) from *flow* (dash direction/width) into two
   legible, labelled encodings, and gives every sector a focusable `<title>`. This is
   what `svg-demo.html` proves. **Biggest direct win.**
2. **Zoomable treemap with `<title>`** —
   [zoomable treemap](https://observablehq.com/@d3/zoomable-treemap).
   Click a sector to give its stocks real area and real labels; every tile is named
   and focusable instead of hover-only. **Fixes P1-4.**
3. **Arc diagram / chord-like arc** —
   [arc diagram](https://observablehq.com/@d3/arc-diagram),
   [chord diagram](https://observablehq.com/@d3/chord-diagram).
   Reveals flow *between* sectors — which sectors are funding which — that the current
   sector↔market radial model structurally cannot show. Turns a flow snapshot into a
   rotation read.
4. **Sankey** — [sankey diagram](https://observablehq.com/@d3/sankey-diagram).
   Session turnover → signed in/out → sectors, with width ∝ ₹ cr; value conservation
   makes the +₹7,644 cr headline visually auditable rather than asserted.
5. **Beeswarm / dot plot** — [beeswarm](https://observablehq.com/@d3/beeswarm).
   One dot per sector at (change, signed turnover), size ∝ turnover; exposes decoupled
   cases such as Health Services (+3.70% change, −₹18 cr flow) that the ring's coupled
   encodings hide.
6. **Small multiples** — [small multiples](https://observablehq.com/@d3/small-multiples).
   Per-sector session-vs-5m sparklines reveal the *disagreement between time scales* —
   exactly what the 10-second blend tries and fails to communicate. Needs history the
   snapshot does not contain.
7. **Streamgraph** — [streamgraph](https://observablehq.com/@d3/streamgraph).
   Sector flow over time; reveals regime shifts rather than a single blended instant.
   Also needs multiple frames.
8. **Annotated range plot** — [range plot](https://observablehq.com/@d3/range-plot).
   Per-stock low→high rail with the close marked, like the app's `Range52View` — adds
   the 52-week context this flow-only view entirely lacks.
9. **Chord-like arc on the centre** (variant of #3) — would replace the pulsing
   "MARKET" disc with an explicit in/out balance, removing the centre's decorative
   pulse.

## Prototype: `svg-demo.html`

- **File:** `reports/MARKET_FLOW_POC/svg-demo.html` — **25,878 bytes** (25.3 KB).
- **Contents:** zero `<script>` tags, zero external resources; 21 `<g class="sector">`
  arcs generated offline from the same `payload.json` sector frame; 21 `<title>`
  elements; 21 keyboard-focusable groups; 21 `<path>` rails with CSS
  `stroke-dashoffset` animation whose **width spans 1.41–6.00 px** and whose
  **duration spans 0.45–2.60 s**, both ∝ |session signed turnover|; 21 static arrowheads
  for direction; 21 short labels (no ellipsis); a real 21-row HTML table carrying the
  numbers as text; and an explicit honesty note about the proxy and the Saturday cache.
- **Rendered:** yes, from `file://` in an isolated Playwright Chromium at 1280×900.
  `g.sector = 21`, titles = 21, focusable = 21, `animationName = "dash"` on all rails,
  `document.scrollWidth == clientWidth`, **zero page/console errors**. With
  `reducedMotion: 'reduce'`, `getComputedStyle(rail).animationName === "none"` and all
  21 direction arrowheads remain visible. Screenshot read back:
  `/tmp/opencode/svg-demo-1280.png`.
- **Prototype limitation:** it preserves the two-variable encoding of the original
  (arc fill = change, rail colour = flow sign) and pins session mode so the label
  matches the number. A production version should either map the two variables to
  different visual channels or pick one.

## Verdict

**SVG is the better medium for the ring's semantic layer — arcs, rails, labels,
centre, focus and titles — and for named treemap tiles; canvas is justified only for
a particle overlay, and at ~120 particles even that is replaceable by 21 CSS dash
animations, so this view should be SVG-first with canvas kept strictly optional.**
