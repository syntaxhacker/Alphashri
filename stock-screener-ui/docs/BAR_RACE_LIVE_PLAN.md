# Bar race in Live (Market → Vis) — plan

Status: WIRED (prototype built + registered in `VIS_OPTIONS`/`VIS_RENDERERS`
as `race`, scope derived `"universe"`; Storybook story exists). Dataset-encode
variant deferred — see §7 risk 1 update.
User brief: "we need it so in live we can see which is moving faster like rel vol
such increase etc — plan which is good while in live", component reference:
ECharts `bar-race-country`
(<https://echarts.apache.org/examples/en/editor.html?c=bar-race-country>).

## 0. Reference, and what it actually does

The editor URL returns only the JS shell in a plain fetch. The example source
was read at `https://echarts.apache.org/examples/examples/js/bar-race-country.js`
and the ECharts Handbook "Bar Racing" guide
(<https://echarts.apache.org/handbook/en/how-to/chart-types/bar/bar-race/>):

- `series.realtimeSort: true`, horizontal bars, `yAxis: { type:'category',
  inverse:true, max:10, animationDuration:300, animationDurationUpdate:300 }`
  — `max = displayedCount − 1` shows only the top-N ticks.
- `xAxis.max: 'dataMax'`; `animationDuration: 0` (no entrance grow),
  `animationDurationUpdate: updateFrequency` (2000 ms in the country example),
  `animationEasingUpdate: 'linear'`.
- `label: { position:'right', valueAnimation:true }` — the number counts
  between frames instead of snapping.
- Drive: the country example schedules one `setTimeout` per data year and
  calls `setOption` with that year's whole dataset; the Handbook variant uses
  `setInterval(run, 3000)` with `animationDurationUpdate: 3000`. Either way:
  **frame period = tween duration**, values are replaced wholesale per frame,
  ECharts diffs by category and animates length + tick order.
- Colour is a **stable per-entity map** (`countryColors[name]`) so a racer
  keeps its colour while it moves.
- A big ghost `graphic` text shows the current frame key (year) — the analogue
  here is a small "as of HH:MM:SS" stamp, not a watermark.

Our data differs in one load-bearing way: the example has a full time series
(1800→2020) preloaded. Live here has **discrete snapshots every ~5 s and no
per-stock series** (see §1.2). A live race is therefore *rank transitions
between successive snapshots*, tweened — never invented intra-poll motion.

## 1. Audit (evidence)

### 1.1 Registry — a new Vis option is a 2-line data change

- `src/components/market/MarketMapView.tsx:105-117` — `VIS_OPTIONS` lists 11
  modes (`heatmap … corrmatrix`); `:118` derives `VisMode` from it.
- `:128-133` — `VIS_DATA_SCOPE` is *derived* from `VIS_OPTIONS` (only `themes`
  is `"overall"`, everything else `"universe"`), so a new mode gets a scope
  automatically and cannot silently omit one.
- `:135,143-145` — `VIS_IDS`/`normalizeVis`: unknown ids fall back to the
  first option (`heatmap`), so `?vis=race` works once registered.
- `:167-179` — `VIS_RENDERERS[mode]` maps a mode to a component receiving
  `VisRenderProps` (`:147-165`: `rows`, optional `overallRows`,
  `onSymbolClick`, `currency`).
- `src/components/market/MarketMapView.test.tsx:674-748` pins the exact
  option order/labels, renderer coverage and scope coverage — registering
  `race` **must** update that test's expected lists (order + label).

### 1.2 Live data path — 5 s snapshots, not a series

- `src/components/market/useMarketSnapshotSolid.ts:17` —
  `MARKET_LIVE_POLL_MS = 5_000`; `:23` closed-market re-check is 60 s and
  never fetches (`:121-126`); `:117-120` hidden tabs skip the fetch;
  `:265` exposes `rows()` from the latest snapshot only. There is no history
  buffer to replay — frame *k* and frame *k+1* are all that exist.
- Every poll delivers a fresh `MarketRow[]` for the selected universe
  (`src/components/market/MarketScreenerPanel.tsx:794` calls the hook;
  renderers receive those rows via `VisRenderProps.rows`).

Fields available on every row (`src/types/marketScreener.ts:50-124`, mapped in
`src/api/marketScreener.ts:256-328`):

| Field | Line (type / mapping) | Race-worthy? |
|---|---|---|
| `relativeVolume` | types:66 / map:282 | **Yes — default.** Dimensionless ×, rises as today's volume accumulates vs trailing average; differential accumulation is exactly "moving faster". |
| `change` (day %) | types:60 / map:279 | Yes, as `\|change\|` (signed bars break top-N sorting; see §4.3). |
| `valueTraded` ("turnover") | types:117 / map:321 | Yes, second metric. Cumulative, so ranks move slowly and large caps anchor the top — honest but less lively. Currency-aware formatting required. |
| `change1m` / `change5m` | types:62-64 | Not in v1. Plausible velocity metrics, but coverage/null rate unverified; candidate for a later metric only after L3 live observation. |
| `perf1m` (1-month %) | types:82 / map:295 | **No.** Near-static intraday; a race that never moves. Excluded. |
| `marketCapCr` | types:68 / map:285 | **No.** Static, and `null` for USD rows (`marketCapCr: currency === "USD" ? null : …`). Never a race metric. |
| `sector`, `symbol`, `name`, `currency` | types:51-72 | Identity/labels/colour grouping. |

### 1.3 Existing ranked-bar precedents — all DOM, all snap (no motion)

- `src/components/market/RelVolView.tsx:39-72` — top-50 by `relativeVolume`
  (symbol tie-break), `:196-259` renders DOM `<button>` rows with a track +
  dot positioned by % of max; `:120` colours track/dot by **day change** via
  the P&L ramp, not by the raced metric. No CSS transition: a poll swap is an
  instant re-render. Testids: `relvol-row-{symbol}` (`:201`).
- `src/components/market/Sector52BreadthView.tsx:87-140` — DOM ranked bars,
  one row per sector, `%` width of extent (`:132`), `VisFrame`/`VisToolbar`
  chrome, empty state via `VisEmpty`.
- `src/components/market/ThemeBoard.tsx` — DOM board rows (wide/narrow column
  templates `:27-31`), instant updates. Same pattern.
- Shared chrome worth reusing: `src/components/market/vis/VisFrame.tsx:12-62`
  (`VisFrame`, `VisTitle`, `VisToolbar`, `VisEmpty`/`VIS_EMPTY_CLASS`).

**House animation precedent is against motion on poll** — and the race must
justify itself as a deliberate, narrow exception:

- `src/components/sector/history/visuals/core/chartBase.ts:37-43`:
  "no entrance animation (the panels re-render on a poll)".
- `animation: false` is the default in ~30 chart builders (grep
  `animation:\s*false` in `src/`), e.g. RSI×ADX
  (`RsiAdxScatterView.tsx:250`, with the comment at `:255-256` that
  `animation:false` keeps zoom/poll updates instant).
- `MarketMapView.tsx:517-519`: treemap sets `animationDurationUpdate: 0`
  because per-frame relayout produced 50–150 ms longtasks. A 20-bar chart is
  far cheaper than a 3,602-tile treemap relayout, but this is why §7 requires
  measured frame cost, not an assumption.
- The one existing `animationDurationUpdate` non-zero is therefore *none* in
  `src/` (grep hits are `0` or absent); there is **no existing `realtimeSort`
  usage in `src/` at all**.

Reduced-motion machinery already exists and must be reused:
`src/pages/options-replay/replayMotion.ts:42-61` (`prefersReducedMotion()`,
`reducedMotionClass()`) plus `motion-reduce:` CSS guards
(`src/tailwind.css:232`, `src/style.css:111,144`). Its rule (`:4-5`): animate
`transform`/`opacity` only, never geometry — for canvas this translates to
"durations to 0", for DOM to "no transition".

Canvas-owner precedent (if ECharts): `RsiAdxScatterView.tsx:404-454` — pure
option builder exported for tests, a small owner component that `init`s once,
re-`setOption`s with merge (stable series `id`) on poll, `ResizeObserver` +
rAF-coalesced resize, dispose on cleanup; `:487-489` caches the option so an
identical poll returns the same reference and skips the rebuild. The race
should copy this shape verbatim.

### 1.4 ECharts version and `realtimeSort` availability

- `package.json:96` — `"echarts": "^6.0.0"` (installed tree inspected).
- `node_modules/echarts/types/src/chart/bar/BarSeries.d.ts:39` —
  `realtimeSort?: boolean` on `BarSeriesOption`. Present in v6 types.
- `node_modules/echarts/types/src/scale/Ordinal.d.ts:17-63` documents the
  mechanism: series data pairs an ordinal category with a value; with
  `realtimeSort` the ordinal scale re-sorts ticks by value each frame, so
  bar *identity follows the category*, not the slot. Data items therefore
  need stable names (`{ name: symbol, value }` or `[symbol, value]` /
  dataset `encode`), and the category axis must contain every candidate —
  including ones currently below the displayed top-N (see §4.2 candidate pool).

## 2. Approaches

### A. ECharts native bar race (`realtimeSort`)

Horizontal `bar` series, `yAxis.inverse:true`, `yAxis.max = N−1`,
`xAxis.max:'dataMax'`, `label.valueAnimation:true`, driven by the existing
5 s poll: each settled snapshot → one `setOption` (merge, stable series id,
per the RSI×ADX owner pattern). Tween budget inside the 5 s period:
series `animationDurationUpdate ≈ 1600 ms` (length + label counting),
`yAxis.animationDurationUpdate ≈ 300–600 ms` (tick reorder, per Handbook),
then a **static hold for the remaining ~3.4 s** — deliberately unlike the
example's tween-for-the-whole-period, because live values must be readable
and inspectable between polls. Candidate pool = top-40 rows in the option,
display = top-20 ticks, so entrants slide up from just below the fold and
leavers slide out instead of popping.

Pros: the overtaking motion (length morph while ticks cross, counting
labels) is the library's proven core case; pure builder is trivially
unit-testable (option object in/out); matches the reference the user picked.
Cons: canvas is opaque to screen readers (mitigate: ECharts `aria` +
a visually-hidden ordered list of the settled frame, §4.6); hysteresis can
only be applied to *membership* in the builder, not to ECharts' internal
sort; `realtimeSort` + changing category sets is the least-used corner of
the API (spike required, §6 L1); hover-pause must be built in the wrapper
(buffer latest frame while held).

### B. DOM animated ranked bars (FLIP-lite)

Top-N rows as DOM buttons (RelVolView precedent), container
`position:relative` with fixed height `N × rowH`; each row is absolutely
positioned at `transform: translateY(rank × rowH)` and the fill at
`transform: scaleX(value/max)` (origin left) — both `transition: transform
1600ms`, i.e. transform-only per `replayMotion.ts:4-5`. Rank-delta arrows
(`▲2`/`▼1`, tabular) and per-row value labels are free DOM. Enter/exit:
newcomer starts at rank N (clipped, opacity 0), leaver exits the same way.
No measuring pass needed because rank → Y is arithmetic (that is what makes
it FLIP-*lite*).

Pros: accessible list semantics natively; full control of hysteresis
(displayed order only changes past a threshold); per-row hover/focus pause
is natural; trivially cheap at 20 rows; testids per symbol like RelVolView.
Cons: custom motion code owns all edge cases (Solid keyed reconciliation of
fresh row objects each poll — identity must be keyed by symbol string, not
object reference; enter/exit bookkeeping; reduced-motion is a class toggle
that must be applied *before* first paint to avoid a flash of motion).
Highest implementation risk of the three for a result that reinvents A.

### C. Hybrid: canvas bars + visible DOM rail (RSI×ADX style)

ECharts canvas for the race plus a visible ranked list beside it (the
RSI×ADX view pairs a canvas with a selection list).

Verdict up front: **overkill for v1.** It duplicates the ranking in two
places that can disagree mid-tween, halves the width available to bars at
390 px, and doubles the testid/state surface. The accessibility need behind
C is met more cheaply by A's visually-hidden list (§4.6). Revisit only if
L3 verifier screenshots show the canvas value labels are not legible at 390.

### Scoring (5 = best; weighted for this use-case)

| Criterion (weight) | A: ECharts race | B: DOM FLIP-lite | C: Hybrid |
|---|---|---|---|
| Overtaking-motion fidelity — "who is moving faster" (30%) | 5 — crossing + counting labels, library-proven | 4 — same geometry, hand-rolled | 5 |
| Live legibility at 5 s cadence / anti-jitter (20%) | 3 — membership hysteresis only; tiny-delta swaps still cross | 5 — full hysteresis + dwell on displayed order | 3 |
| Accessibility (15%) | 2 — canvas; needs sr-only rail mitigation | 5 — native buttons/list | 4 |
| Implementation risk (15%) | 4 — spike-gated `realtimeSort` quirk risk (§6) | 2 — keyed-list/enter-exit edge cases in Solid | 2 — both A and B problems |
| Perf at top-20 (10%) | 4 — canvas redraw during 1.6 s tween; must measure (§7) | 5 — 20 transform transitions | 3 |
| Testability (10%) | 5 — pure option builder, snapshot assertions | 4 — DOM structure + transform assertions | 3 |
| 390 px fit (5%→ shown for completeness) | 4 — full-width canvas | 5 — full-width rows | 1 — two columns do not fit |
| **Weighted total** | **≈ 4.1** | **≈ 3.8** | **≈ 3.2** |

B wins legibility/accessibility outright; A wins on the defining criterion
(motion fidelity) and on risk/testability, and its two weak cells
(accessibility, jitter) both have concrete mitigations in §4. That is the
honest margin: narrow, and it depends on the L1 spike (§6).

## 3. Recommendation

**Adopt A (ECharts native `realtimeSort`), spike-gated, with B as the named
fallback if the spike fails.** The race's entire value is watching bars
cross while their lengths morph — that is `realtimeSort`'s one proven job,
the repo already bundles ECharts 6 with the type present, and the
RSI×ADX owner/builder shape gives a tested lifecycle to copy. B remains a
good view; it is not a good first build, because it spends the budget
rebuilding crossover animation and keyed-list edge cases instead of
measuring whether live patients even swap ranks often enough to watch.

Defaults: metric = **Relative volume**, display **top-20** from a
**top-40 candidate pool**, tween **1600 ms of each 5000 ms poll** then hold.

## 4. Spec

### 4.1 Registration

- `VIS_OPTIONS` (`MarketMapView.tsx:105-117`): insert
  `{ value: "race", label: "Bar race" }` immediately after `relvol`
  (thematic neighbour; keeps selector grouping sensible). `VIS_DATA_SCOPE`,
  `VIS_IDS`, `normalizeVis` require **no edits** (derived, §1.1).
- `VIS_RENDERERS` (`:167-179`): add
  `race: (props) => <BarRaceView {...props} />`.
- Update the exact-order registry test (`MarketMapView.test.tsx:675-700`)
  and the "seven new views" loops (`:709-718`) to include `race`.
- Scope is `"universe"` (reads `props.rows` only, like RelVolView); no
  `overallRows`, no new fetch, no backend change.

### 4.2 Files

- `src/components/market/BarRaceView.tsx` — everything, following the
  RSI×ADX single-file shape (`RsiAdxScatterView.tsx:404`): pure exported
  builder `buildBarRaceOption(frame, opts)` + `selectRaceFrame(rows, metric,
  prevFrame)` (eligibility, sort, sticky membership, candidate pool), a
  small canvas owner (init once, merge `setOption`, `ResizeObserver`,
  dispose), and `BarRaceView` (toolbar + frame + sr-only list).
- `src/components/market/BarRaceView.test.tsx` — builder/selector unit tests
  + composed render tests (mock only the echarts loader, per repo pattern).
- No new palette entries: bars use `VIZ_SCALE_PNL` stops (see §4.5); text
  uses `VIZ_TEXT`/`VIZ_MUTED`/`VIZ_UP`/`VIZ_DOWN` from `src/ui/palette.ts`.

### 4.3 Metrics

Metric selector (segmented control, `data-testid="race-metric-select"`),
persisted only in component state for v1 (no URL/config wiring):

| id | Label | Field | Sort key | Label format |
|---|---|---|---|---|
| `relvol` (default) | Rel vol | `relativeVolume` | value desc | `3.4×` (1 dp, cf. `RelVolView.tsx:81-83`) |
| `change` | Day change | `change` | `abs(change)` desc | signed `+2.4%` / `−1.1%` |
| `turnover` | Turnover | `valueTraded` | value desc | currency-compact from the row's `currency` (₹ cr / $ m) — never `marketCapCr` (null for USD, types:68) |

Eligibility: finite metric value (and, for `relvol`, `>= 0` — reuse the
guard shape of `hasRelVol`, `RelVolView.tsx:50-58`); symbol non-empty.
`perf1m`, `marketCapCr`, `pos52w` are **not** offered (§4.8).

Signed `change` sorting on raw value is rejected: negatives would pile at
zero-length at the bottom and `realtimeSort` would rank a −0.1% name above
a −5% name for the wrong reason. `abs()` + signed label/colour keeps the
"biggest movers" reading truthful.

### 4.4 Cadence, tween, hysteresis, pause

- **Frame = one settled poll.** The builder consumes `props.rows` per poll
  (5 s, `useMarketSnapshotSolid.ts:17`). No timers of our own; no
  interpolation *between* polls beyond the tween of the transition itself.
- **Tween:** on a changed frame, `setOption` merge with
  `animationDuration: 0`, series `animationDurationUpdate: 1600`,
  `animationEasingUpdate: 'linear'`; `yAxis.animationDurationUpdate: 600`
  (reorder slightly faster than length morph, per Handbook's 300 ms
  reorder / update-frequency length split, scaled to our hold pattern).
  Hold static until the next poll. If the option is identical to the last
  applied frame (closed market / unchanged poll), skip `setOption`
  entirely (cached-reference pattern, `RsiAdxScatterView.tsx:487-489`) —
  a closed market must be a still picture, not a perpetual subtle redraw.
- **Reset, don't tween, on context change:** universe switch, metric
  change, or top-N change applies the new frame with durations 0 and clears
  the previous frame (frame key = `metric + topN`). Cross-universe racing
  would animate one market's names into another's — a lie. Universe is not
  in `VisRenderProps`, so implemented reset signals are: (a) pool overlap —
  if the new candidate pool overlaps the previous pool by <50%, drop
  hysteresis/deltas/categories and snap (`contextReset` on the frame);
  (b) `props.currency` change (INR↔USD) with the same treatment. Both are
  unit-tested (pool-overlap pure tests + currency-flip component test).
- **Bounded category prune (implemented):** stable axis categories are
  first-seen order with a consecutive-absence counter per symbol. A symbol
  absent from the candidate pool for **K=3 consecutive frames** is dropped,
  but only from the trailing suffix of the order — suffix-only pruning
  never shifts surviving indices (bar identities) and pruned symbols are
  outside today's pool, hence never displayed, so displayed order is
  untouched. Middle-order stale symbols are retained (`-` value); growth
  is thereby bounded by the universe size within a context and resets on
  any context reset above.
- **Membership hysteresis (anti-thrash at the fold):** an incumbent in the
  displayed top-N is retained while a challenger outside fails to beat the
  lowest incumbent by the margin — `relvol`/`turnover`: challenger must
  exceed incumbent by **≥3% relative**; `change`: **≥0.2 pp**. The builder
  is stateful across frames for exactly this (`prevFrame` in, frame out);
  first frame has no incumbents and is a pure top-N. Rank swaps *inside*
  the top-N still follow values truthfully (that is the race), but entry/
  exit at the fold — the most jitter-prone boundary — cannot flap on a
  0.1× rounding difference poll-to-poll.
- **Pause/hold:** hovering or focusing anywhere in the race panel, or
  pressing the Hold toggle (`data-testid="race-hold-toggle"`), freezes
  frame application: the latest polled frame is buffered, a
  `data-testid="race-held"` chip shows `Held · as of HH:MM:SS` (the last
  *applied* frame's snapshot time — rows carry no timestamp, so stamp at
  apply time), and release applies the buffered frame with the normal
  tween. Keyboard: the panel container is `tabIndex={0}` with an
  aria-label; focusin/focusout drive the same hold. (Hidden-tab pausing is
  already handled upstream, `useMarketSnapshotSolid.ts:117-120`.)
- **Reduced motion:** `prefersReducedMotion()`
  (`replayMotion.ts:45-52`) → all durations 0, `label.valueAnimation:false`.
  Checked at frame-build time (not just mount) so an OS toggle mid-session
  is honoured on the next poll.

### 4.5 Colour rule

**Gain/loss ramp, not identity colour.** Fill = `VIZ_SCALE_PNL` stop mapped
from the row's signed day `change` (extent = max `abs(change)` in frame),
exactly as RelVolView colours its track/dot (`RelVolView.tsx:120`). Legend
states "colour = day change" and names the raced metric separately.

Rejected alternative — stable per-symbol/sector identity (the country
example's `countryColors`): there are ~3,600 symbols and only 10
`VIZ_CATEGORICAL` stops (`palette.ts:538-541`); sector-hashed colour would
paint several racers identically, so it cannot actually identify a racer,
while costing the free second signal (direction). In this chart the
*travelling y-axis label* is the identity; colour is freed to encode
direction. Values crossing zero flip hue — accepted, it is true, and the
legend owns it.

### 4.6 Accessibility and states

- Canvas wrapper: `role="img"` + `aria-label` summarising metric, top name
  and value, refreshed per settled frame; option carries ECharts `aria`
  (precedent `chartBase.ts:50-53`).
- Visually-hidden ordered list (`race-sr-list`) of the settled frame:
  rank, symbol, formatted value, signed change — updated per applied
  frame, `aria-live="off"` (no chatter every 5 s; the Hold control and
  list are reachable by keyboard on demand).
- Loading: no `isLoading` in `VisRenderProps`; rows empty ⇒ empty state
  (below). First paint after a cached snapshot is instant (hook restores
  from sessionStorage, `useMarketSnapshotSolid.ts:80-82`) — the race simply
  starts from that frame with durations 0 (no entrance grow, cf. example
  `animationDuration: 0`).
- Empty: `VisEmpty` (`race-empty`, `VisFrame.tsx:51-62`) — "No live
  {metric} data in this view." when zero eligible rows. Partial eligibility
  (e.g. 7 rows) renders a 7-bar race; `yAxis.max = min(19, pool−1)`.
- Error: no fetch of our own ⇒ no new error surface; a failed poll leaves
  `rows` unchanged upstream and the race holds its last frame. Toolbar
  shows the panel's existing stale affordance unchanged.

### 4.7 Layout

Fixed-height container (no CLS): the canvas box is `flex-1 min-h-0` inside
`VisFrame` like other Vis views, with a **minimum height derived from the
row count** (`20 × 26px + axis ≈ 560px` desktop) so switching 15/20/25
never resizes mid-race — top-N is a segmented choice with fixed options
15/20/25, default 20; on narrow (<sm) the default clamps to 15 and row
height is driven by the container, labels outside bars (right, per
example) so nothing is painted on a saturated fill (contrast rule:
text ≥4.5:1 — value labels sit on `VIZ_BG`, `pickTextColor` not needed
because never on fill).

Wireframes (ASCII):

Desktop 1600 (race in the Vis tab main column, other chrome unchanged):

```
┌ Market screener ─ universe [Nifty 500 ▾] ───────────────────────────────┐
│ Vis: [Heatmap|…|Relative volume|Bar race|…]        ₹ / Live ● 14:32:05    │
├──────────────────────────────────────────────────────────────────────────┤
│ Bar race   [Rel vol|Day chg|Turnover]  [15|20|25]   [Hold]  as of 14:32:05│
│ 1 RELIANCE  ████████████████████████ 4.1×  ▲1                            │
│ 2 HDFCBANK  █████████████████████     3.8×  ▼1                            │
│ 3 SBIN      ██████████████████        3.2×  ▲4   ← counting labels,      │
│ …                                              bars cross mid-tween     │
│ 20 TATAMOTORS ██████                    1.9×  ●new (slid up from 21–40)  │
│ colour = day change (red←→green) · raced metric: rel vol · top 20 of 40  │
└──────────────────────────────────────────────────────────────────────────┘
```

Narrow 390 (full-width bars, labels outside, toolbar wraps):

```
┌──────────────────────────────┐
│ Bar race        as of 14:32  │
│ [Rel vol|Day chg|Turnover]   │
│ [15|20|25] [Hold]            │
│ RELIANCE █████████ 4.1× ▲1   │
│ HDFCBANK ████████  3.8× ▼1   │
│ SBIN     ███████   3.2× ▲4   │
│ … (15 rows, no scroll)       │
│ colour = day change          │
└──────────────────────────────┘
```

Row click → `props.onSymbolClick(symbol)` (canvas click handler per
RSI×ADX owner, `RsiAdxScatterView.tsx:417-422`); SR list items are plain
text (the canvas + Hold are the keyboard path; do not fake per-bar focus
on canvas).

### 4.8 Explicit non-goals ("what NOT to do")

- **No fake intra-poll interpolation.** Polls are 5 s snapshots
  (`MARKET_LIVE_POLL_MS`); tweening frame *k→k+1* over 1.6 s is presentation
  of a real transition. Inventing 60 fps data points between polls, or
  running an internal `setInterval` race independent of polls (the
  Handbook pattern), would fabricate motion that never happened.
- **No whole-universe race.** Display ≤25, candidate pool ≤40 (80 max for
  the 25 setting, pool = 2×N). A 3,602-row `realtimeSort` is unreadable,
  and its ordinal-scale cost is unbounded. Eligibility filtering happens
  in the pure selector, never in ECharts.
- **No animation under reduced motion** (§4.4) — durations 0, labels snap.
  This mirrors, and must not regress, the `animation:false` house rule;
  the race is an opt-in exception because motion *is* the encoding here.
- **No cumulative-metric races that cannot go down, presented as if they
  can** — turnover/valueTraded is cumulative intraday and mostly monotonic;
  it is offered only as the third metric with its label exactly as-is
  (ranks still change by differential accumulation; lengths rarely shrink).
  `perf1m`/`marketCapCr` (static) are excluded rather than padded with
  noise. If a metric's frame-to-frame rank churn proves ~zero in L3, drop
  it from the selector instead of animating harder.
- No ghost-year watermark, no replay/history mode, no URL/config
  persistence in v1, no second fetch (do not add an `all_equity` call;
  scope stays `"universe"`).
- No colour literals outside `palette.ts`; no per-symbol colour tables.

### 4.9 Testids (conventions: kebab, `{view}-…`, cf. `relvol-row-{symbol}`)

`race-view`, `race-toolbar`, `race-metric-select`, `race-topn-select`,
`race-hold-toggle`, `race-held`, `race-canvas`, `race-sr-list`,
`race-empty`, `race-legend`, `race-count` ("top 20 · pool 40 · as of …").
Per-bar testids are impossible on canvas — tests assert the *option*
(`yAxis.max`, series data order/names, durations) and the SR list/DOM
chrome, not pixels.

## 5. Acceptance metrics

- **Correctness (unit):** selector output order/values equal a hand-sorted
  fixture for all 3 metrics (incl. null/NaN rows, ties → symbol asc);
  hysteresis: challenger within margin does not displace incumbent, beyond
  margin does; context reset (<50% symbol overlap) zeroes durations;
  reduced-motion option has all durations 0 + `valueAnimation:false`;
  identical frame ⇒ builder returns previous option reference (no redraw).
- **Registry (unit):** `VIS_OPTIONS` order/labels include `race` after
  `relvol`; every option has a renderer and a scope (existing tests,
  updated).
- **Perf (L3, measured not asserted):** during a tween, no longtask
  >50 ms attributable to the race canvas (PerformanceObserver sampling
  over ≥2 live polls); container height delta = 0 across metric/top-N
  switches (no CLS); option-build cost for a 3,602-row input <16 ms
  (filter+sort of one array — assert in a perf-marked unit test only if
  trivially measurable, else record the L3 number in the PR).
- **Visual (verifier A+ gate, repo rule):** 1600×1000 and 390×844 PNGs for
  each metric, hold state, empty state; labels legible (no clipped value
  at 390), plausible values read back by eye (a `4.1×` leader, not all
  bars equal — the hl
  lesson: distrust uniform-looking frames).

## 6. Implementation lanes

- **L1 — pure selector/builder + spike (no UI).** `selectRaceFrame` +
  `buildBarRaceOption` in `BarRaceView.tsx` (or a sibling pure module if
  the file grows), unit tests for §5 correctness. **Spike gate:** a
  throwaway harness (test or story, not shipped UI) proving v6
  `realtimeSort` with (a) a 40-category axis + `yAxis.max=19` shows exactly
  the top-20 ticks, (b) a rank-25 candidate crosses into view animated,
  (c) merge-mode `setOption` each poll preserves bar identity by symbol,
  (d) `label.valueAnimation` counts. If (a)–(c) fail → stop, fall back to
  approach B (§2) with the same selector (the selector is renderer-
  agnostic; only the owner/render changes).
- **L2 — component + registry.** Canvas owner (RSI×ADX shape), toolbar
  (metrics, top-N, Hold), sr-only list, empty state, `VIS_OPTIONS`/
  `VIS_RENDERERS` + registry-test updates, composed render tests
  (mock loader only), lint/typecheck/targeted tests.
- **L3 — verifier.** Independent visual pass: 1600/390 × {3 metrics, held,
  empty, reduced-motion-emulated}, ≥2 live poll cycles observed with the
  app running (market open; if closed, record that limitation honestly —
  a static closed-market frame must still screenshot correctly), frame-cost
  numbers per §5, A+ grade before any commit (repo UI gate).

## 7. Risks

1. **`realtimeSort` quirks in ECharts 6** (top risk): category-set changes
   per frame (pool membership churn) may reset ordinal sorting or make
   entrants pop instead of slide, especially combined with `yAxis.max` +
   `inverse`. The option must always carry the *same category universe*
   (the pool) with values, never a bare top-20 array, or identity breaks.
   Mitigated by the L1 spike gate with B as fallback — do not discover
   this in L2.
   **Spike outcome (prototype):** the `dataset`+`encode:{y:'symbol'}`
   variant renders blank on the app's modular ECharts build —
   `DatasetComponent` is not registered in `src/utils/echartsRegistration.ts`.
   The shipped form is series-data + stable first-seen `yAxis.data` with
   `-` for absent symbols (suffix-pruned per §4.4), which renders settled
   frames correctly in Storybook and in the app. Dataset-encode remains
   deferred pending a registration change (outside this lane's ownership).
2. **Poll jitter/thrash:** at the open and around news, relVol ranks can
   swap every poll; 1.6 s tweens + 3.4 s hold + fold hysteresis (§4.4)
   bound the visual churn, but if L3 shows continuous crossing, lengthen
   the hold (shorten tween) rather than adding smoothing that lags truth.
3. **Universe switching mid-race:** covered by the context-reset rule
   (§4.4); the <50% overlap heuristic needs its unit test — a universe
   switch to a near-identical list (e.g. Nifty 500 → all-equity subset) is
   the hard case.
4. **US universe:** `currency:"USD"` rows have `marketCapCr:null`
   (types:68) — turnover formatting must read per-row currency, and no
   metric may touch `marketCapCr`. Labels use `displaySymbol` (cf.
   `RelVolView.tsx:209`).
5. **Canvas label collisions at 390:** 15 rows × ~26 px in a short panel;
   if value labels clip, drop the rank-delta from the label (keep it in
   the SR list/tooltip) before shrinking type below the 12 px floor.
6. **Bundle:** ECharts is already a dependency and lazy-loaded by other Vis
   views (`loadEcharts`, `RsiAdxScatterView.tsx:426`); reuse that loader —
   no new chunk strategy, but confirm `race` does not pull ECharts into an
   eager path.
