# Market → Vis "Trend alignment" — as a visualization (design spec)

Working document. This is the design record for making the Trend tab viewable
as a chart instead of only as a table/dot-matrix. An implementation lane runs
in parallel; this doc changes no code. Every factual claim cites `file:line`
in the working tree; design judgements are labelled as such, and anything not
verified is listed as an open question (§6) rather than stated as fact.

> Filename note: this file kept its originally requested
> `MARKET_VIS_DASHBOARD_PLAN.md` name. The single-viewport dashboard idea is
> now only an appendix outline (§5); the body is the Trend-as-visualization
> spec the user clarified.

## 1. Current state (verified)

### 1.1 How Trend is mounted

- `trend` is one of 13 values in `VIS_OPTIONS`
  (`src/components/market/MarketMapView.tsx:129-143`, trend at `:136`) and one
  entry in `VIS_RENDERERS` (`MarketMapView.tsx:217-231`, trend at `:224`).
- The panel mounts exactly one renderer at a time via Solid `<Dynamic>`
  (`src/components/market/MarketScreenerPanel.tsx:3125-3141`), passing
  `rows={filteredRows()}`, `overallRows`, `hasActiveFilters`, `onSymbolClick`,
  `currency`, `sizeBy`, `aggregates`, `asOf`. A comment there records that
  `Dynamic` re-instantiates only when `visMode` changes
  (`MarketScreenerPanel.tsx:3101-3106`) — relevant to toggle persistence (§3.3).
- `VIS_DATA_SCOPE` (`MarketMapView.tsx:154-159`) makes every mode read the
  selected universe except `themes`, which reads `overall`. Trend therefore
  reads `props.rows` only; it has no fetch of its own.
- Height contract: `VIS_FILL_HEIGHT_MODES` (`MarketScreenerPanel.tsx:197-204`)
  is `heatmap, rsiadx, race, connections, flow, swing`. Trend is **not** in
  it, so the panel wrapper is content-sized (`flex-none … max-h-full`,
  `MarketScreenerPanel.tsx:3117-3123`) and Trend's own body scrolls. Any
  canvas form must bring its own height floor (§3.4).

### 1.2 The current table/dot-matrix form

`TrendAlignmentView` (`src/components/market/TrendAlignmentView.tsx`) is, by
its own header, a D3-gallery dot-matrix/heatmap form (`:1-9`): one row per
stock, three MA-status dots, a rank count, a signed day change.

- **Row derivation (pure, reusable by a chart):** `toAlignmentRow` maps each
  `MarketRow` to `{symbol, logoid, change, states[3], count, label, hasData}`
  from `close` vs `sma20/sma50/sma200` (`TrendAlignmentView.tsx:38-51,65-79`);
  `maState` returns `above|below|null` (`:58-63`). A missing MA counts as
  neither above nor below (`:46-47`).
- **Ordering:** count desc, then day change desc, then symbol
  (`sortTrendRows`, `:82-90`).
- **Filters:** chip signal `all | 3/3 | 2+ | below200` (`:24,31-36`), held in a
  session-local `createSignal` (`:134`), rendered as `aria-pressed` buttons
  with live counts (`:211-227`), predicate in `filterTrendRows` (`:92-105`).
- **Caps:** incremental reveal starts at `TREND_ROW_LIMIT = 150` (`:27`) and
  stops at a hard ceiling `TREND_ROW_MAX = 600` (`:29`); footer "Load more"
  advances by 150 (`:447-457`) and discloses the ceiling (`:178-186`). The
  tests pin both numbers (`TrendAlignmentView.test.tsx:315,412`).
- **Rows are DOM buttons:** each row is a native `<button>` that calls
  `props.onSymbolClick` (`:325-333`, click at `:332`); dots carry
  `role="img"` + `aria-label` text alternatives (`:356-374`); logos are
  `SymbolAvatar` with the stored/symbol logo resolution (`:334-340`,
  `hasLogo`/`symbolLogoUrl` at `:14`). This is why the 150/600 cap exists —
  it bounds DOM rows and logo images.
- **Scroll body + side rail:** the list scrolls inside its own box
  (`:286-289`); at `lg` a fixed 300px rail shows alignment breadth bars and
  "how to read" (`:234,460-569`). Empty states: no MA data (`:269-274`) and
  no matches for the filter (`:279-284`).
- **No own fetch, no ECharts.** The component imports no chart library and
  reads only `props.rows` (`:137-143`). This is the key difference from the
  candidate chart forms (§2), which are canvas-based.

### 1.3 Data available to a chart form — `VisRenderProps` + `MarketRow`

`VisRenderProps` (`MarketMapView.tsx:181-215`) gives a renderer: `rows`,
`overallRows?` (overall scope only), `hasActiveFilters?`, `onSymbolClick?`,
`currency?`, `sizeBy?`/`colorBy?`, `aggregates?`, `asOf?`. Trend today uses
only `rows` and `onSymbolClick`.

The fields a Trend chart needs already exist on `MarketRow`
(`src/types/marketScreener.ts:66-155`):

| Need | Field | Evidence |
|---|---|---|
| % vs an MA (chart X, form A) | `close`, `sma20`, `sma50`, `sma200` — all `number \| null` | `marketScreener.ts:74,92-94`. The percentage itself is **not** a field; it must be derived — precedent formula in §2A |
| Day change % (chart Y) | `change: number \| null` | `marketScreener.ts:76` |
| Alignment count 0–3 (colour) | derived by `toAlignmentRow` (existing) | `TrendAlignmentView.tsx:65-79`. Backend also ships optional `aboveSma20/50/200` + `smaCount` (`marketScreener.ts:150-154`), but Trend recomputes from raw values today — keep one source |
| Point size ∝ market cap | `marketCapCr` (₹ cr, null for USD rows), `marketCapUsdB` ($bn, null for INR rows) | `marketScreener.ts:83-88`. Sizing precedent flaws this exposes are in §2A/OQ2 |
| Logo overlay | `logoid?: string \| null` | `marketScreener.ts:69`; resolved via `hasLogo`/`logoUrl`/`symbolLogoUrl` (`TrendAlignmentView.tsx:14`, used at `:337`) |
| Identity/tooltip | `symbol`, `name`, `sector`, `exchange` | `marketScreener.ts:67-72` |

Not available: any precomputed "% vs SMA200" / extension field, and no
intraday series. Form A therefore derives its X value client-side, exactly as
Swing derives extension vs SMA20.

### 1.4 How the vis choice itself persists today (and internal controls)

- **URL only.** The shell owns `?vis=`: `marketVis()` normalizes the param
  (`src/components/screener/ScreenerPage.tsx:198`), passes it in as
  `initialVis` (`ScreenerPage.tsx:518`), and writes changes back with
  `setSearchParams({ vis: … null when default })`
  (`ScreenerPage.tsx:520-523`). Unknown ids fall back to the first registry
  option (`normalizeVis`, `MarketMapView.tsx:175-179`; legacy `sector →
  heatmap` at `:168`). Tab-leave strips owned params
  (`ownedParams: ["view","vis","sector"]` for market, `ScreenerPage.tsx:134`).
- **Explicitly not a saved config.** The panel comment states the vis choice
  "is still never a saved config" (`MarketScreenerPanel.tsx:1111-1114`), and
  `MarketConfigValue` has no vis field (`src/components/market/useMarketConfig.ts:46-70`).
  By contrast `sizeBy` **is** saved (field at `useMarketConfig.ts:56-62`,
  serialized at `:303-309`, restored at `MarketScreenerPanel.tsx:1213-1215`).
- **Sibling internal controls persist nowhere.** Trend's own filter is a bare
  signal (`TrendAlignmentView.tsx:134`); the same pattern holds for other
  vis-local controls (e.g. RelVol's filter signal,
  `src/components/market/RelVolView.tsx:116`). A grep for `localStorage`/
  `useSearchParams` across `src/components/market/*.tsx` vis files returns no
  hits. So any form-toggle persistence (§3.3) is a new, deliberate mechanism,
  not an existing convention inside Vis.
- Panel presets do not store vis either: `applyPreset` patches filter state
  and forces the table view when a sort is present
  (`MarketScreenerPanel.tsx:1153-1175`).

## 2. Chart-form options

Scoring below is design judgement against four criteria: **information
density** (variables/readings per glance), **reuse** (how much of the two
shipped scatter views can be copied), **null handling**, and **perf at
universe scale** (the filtered snapshot can hold the whole selected
universe; the table form caps DOM at 600 rows, §1.2).

The two reuse donors, verified in code:

- **`RsiAdxScatterView`** — pure option builder `buildRsiAdxOption`
  (`src/components/market/RsiAdxScatterView.tsx:197`), two-series ECharts
  scatter (circles `:353-397`, logo overlay `:398-407`), canvas owned by
  `RsiAdxCanvas` (`lib.init` `:438`, `ResizeObserver` + rAF resize
  `:442-454`, merge `setOption` `:458-464`, click guard `:427-432`), points
  capped largest-first at `MAX_RSI_ADX_POINTS = 300` (`:32`,
  `selectRsiAdxRows` `:120-129`), size `∝ √cap` with fixed fallback
  (`rsiAdxSize` `:113-117`), logo tiers 1–40/41–150/151+ (`:41-46,227-236`),
  poll-signature option cache (`:498-518`), 320px host floor (`:479`), and a
  ranked DOM rail *instead of* in-canvas labels (`:586-592` comment, rail
  `:589-620`).
- **`SwingScatterView`** — pure point builder `buildSwingPoints`
  (`src/components/market/SwingScatterView.tsx:601-648`), extension formula
  vs SMA20 (`swingExtension` `:453-460`), display clamp to ±15
  (`SWING_EXTENSION_LIMIT` `:33`, `clampSwingExtension` `:463-467`),
  deterministic wall-jitter for clamped points (`:685-714`), extreme-only
  labels capped at `SWING_LABEL_LIMIT = 12` (`:34,649-684`), DOM-chip label
  projection + de-overlap (`projectSwingLabels` `:381-…`,
  `resolveSwingLabelOverlaps` `:267-368`), logo overlay gated to the
  `SWING_LOGO_LIMIT = 300` largest caps (`:51,974`), excluded-count disclosure
  (`:598-604`), same canvas/ResizeObserver ownership (`:1181-1192`).

### Form A — Scatter: X = % vs SMA200, Y = day change %, colour = alignment count, size = mcap *(recommended)*

- **Encoding:** X `(close − sma200)/sma200 × 100` (formula precedent
  `swingExtension`, `SwingScatterView.tsx:453-460`, with `sma200` substituted);
  Y = `change`; colour = count 0–3 from the existing `toAlignmentRow`;
  diameter `∝ √marketCapCr` (`rsiAdxSize` `RsiAdxScatterView.tsx:113-117` /
  `swingPointSize` `SwingScatterView.tsx:517-526`). Zero lines on both axes
  divide the four quadrants (above/below 200D × up/down today). Tooltip:
  symbol, % vs 20/50/200, count, change, cap — all fields in §1.3.
- **Density: high.** Four variables per point plus identity on hover. It is
  the only form that shows *distance* from the 200D (how far above/below),
  not just the above/below state the table already shows.
- **Reuse: high.** Clone `RsiAdxCanvas` ownership (init/resize/merge/click)
  and Swing's point-builder shape; logo overlay from either donor; the
  pure-builder pattern (`buildRsiAdxOption` comment `:192-196`) keeps mapping
  unit-testable. Threshold/markLine idiom copies from RSI×ADX
  (`RsiAdxScatterView.tsx:362-396`).
- **Nulls:** a point needs finite `close`, positive `sma200`, finite
  `change`. Rows missing any are excluded **and counted visibly** in the
  toolbar/footer count (precedent: Swing `excludedCount`
  `SwingScatterView.tsx:598-604`; RSI count text
  `RsiAdxScatterView.tsx:520-521,541-550`) — never plotted at 0. Rows missing
  only `sma20`/`sma50` still plot (X uses SMA200) with those states showing
  `n/a` in the tooltip, matching today's `null` MA state
  (`TrendAlignmentView.tsx:58-63`). Partial counts (missing MAs don't count,
  `:46-47`) colour such points by count-over-available — flagged in OQ8.
- **Perf:** canvas draws all eligible points as **one** ECharts series — no
  per-point DOM, so the table's 150/600 DOM cap does not apply. Cost drivers
  are the logo overlay series and labels, both capped by donor patterns
  (logos: top-N tiers, RSI×ADX `:41-46` / Swing `:51`; labels: ≤12 extremes,
  Swing `:34`). Two scaling choices, both precedented: plot-all-eligible
  (Swing) vs cap-300-largest (RSI×ADX). §3.2 picks plot-all-circles +
  capped-logos. Poll ticks reuse the signature-cache pattern
  (`RsiAdxScatterView.tsx:498-518`) so unchanged data skips `setOption`.
- **Risks:** X distribution/clamp for SMA200 extension is unmeasured (OQ1);
  USD-universe sizing degrades (OQ2); a 4-step count colour scale needs a
  contrast check (OQ3).

### Form B — Scatter: X = alignment-count tiers (jittered), Y = day change %

- **Encoding:** X ∈ {0,1,2,3} with deterministic per-point jitter inside the
  tier band; Y = `change`; colour redundant with tier or `∝ √cap` size.
- **Density: medium.** The X axis repeats the count the colour/filter chips
  already state; no distance-from-MA information — a stock 0.1% above its
  200D and one 40% above sit in the same column. It visualizes *distribution
  across tiers* well, which the breadth rail (`TrendAlignmentView.tsx:460-569`)
  already does numerically.
- **Reuse: medium.** Canvas ownership copies as in A, jitter copies Swing's
  rank-in-chain scheme (`SwingScatterView.tsx:685-714`, true y/value kept in
  tooltip), but the point builder and tier markLines are new work.
- **Nulls:** same exclusion rule as A for `change`; missing `sma200` demotes
  the tier (count over available) rather than excluding — arguably worse:
  the point's tier is built on partial data with no visual marker.
- **Perf:** same canvas cost as A. Jitter must be stable across poll ticks
  (seeded by symbol/rank, never random) or points will crawl every 2s poll.

### Form C — Grouped bars by count tier

- **Encoding:** four bars (tiers 0–3) of count and/or median day change;
  clicking a bar sets the existing filter chip.
- **Density: low.** Aggregates only — no per-symbol identity, no distance,
  no outliers. It duplicates the breadth rail that already renders beside
  the table (`TrendAlignmentView.tsx:460-569`).
- **Reuse: low** (no donor bar builder needed but nothing to copy either;
  a ranked-bar idiom exists elsewhere in Vis, not verified for this lane).
- **Nulls:** trivially safe (excluded count as footnote).
- **Perf:** trivial. **Verdict:** acceptable as a summary strip inside the
  chart form later; not a standalone "visualization instead of table".

### Form D — Heatmap symbols × MAs (current dot matrix, reframed)

- **Encoding:** today's form is already this: symbol rows × 20/50/200 state
  dots (`TrendAlignmentView.tsx:350-379`). An ECharts-heatmap reframing
  changes rendering technology, not information.
- **Density: medium** (exact per-MA state per symbol — keep as the Table
  form's strength), but at universe scale it needs the scroll + 150/600 cap
  (§1.2) and loses logos/legibility as a canvas (DOM `SymbolAvatar` rows at
  `:334-340` would not survive a canvas port).
- **Reuse/nulls/perf:** keeping the DOM implementation is the perf-safe
  choice; a canvas heatmap would need its own label/legibility work for no
  new reading. **Verdict:** keep as-is, renamed "Table" in the toggle.

### Scoring summary (judgement, not measurement)

| Form | Info density | Reuse of scatter infra | Null handling | Perf at universe scale |
|---|---|---|---|---|
| A: %vsSMA200 × change scatter | **High** — distance + count + size + identity | **High** — RSI×ADX canvas/overlay + Swing builder/labels | Exclude + count visible; partial-MA rows plot with n/a tooltip | Canvas points uncapped; logos/labels capped by donor tiers |
| B: tier-jitter × change scatter | Medium — tier distribution only | Medium — new tier builder/jitter | Partial-data tiers silently demoted | Same canvas cost as A; jitter-stability risk |
| C: grouped bars by tier | Low — aggregate only, duplicates rail | Low | Easy (footnote) | Trivial |
| D: symbols×MAs heatmap (= today) | Medium — exact states, no distance | n/a (keep DOM) | Already correct (`null` state) | DOM-capped 150/600 by design |

## 3. Recommendation

### 3.1 Form and toggle

Adopt **Form A as the Chart form, default on**, with a `Table | Chart`
segmented toggle in the existing Trend toolbar (`ToolbarRow`
`TrendAlignmentView.tsx:198-229`). The filter chips stay in both forms and
drive both (one shared `filter` signal, `:134`); the Table form is Form D
unchanged. Segmented-control precedent inside Vis: MarketFlow
(`src/components/market/MarketFlowView.tsx:548`) and Sector 52W breadth
(`src/components/market/Sector52BreadthView.tsx:145`) both put a
`SegmentedControl` in their toolbar. Placement: after the chips box
(`TrendAlignmentView.tsx:207-228`), keeping the toolbar's wrap behaviour so
nothing clips at narrow widths.

### 3.2 Chart-mode spec (Form A)

- **Points:** all rows passing the existing `aligned()` eligibility
  (`:137-143`) **and** finite `close`/`change` with positive `sma200`, after
  the active filter chip. Circles for every plotted point (Swing
  plot-all pattern); excluded count (`rows − plotted`, split by reason if
  cheap) rendered next to the count text — precedent
  `RsiAdxScatterView.tsx:541-550`, `SwingScatterView.tsx:598-604`.
- **Size:** `∝ √marketCapCr` via the donor formula (§2A); null/invalid cap →
  fixed marker size, disclosed in the legend (RSI×ADX footer idiom,
  `RsiAdxScatterView.tsx:631-642`). USD caveat: OQ2.
- **Colour:** count 0–3. Existing tier ink is binary (`tierColor`:
  count ≥ 2 up else down, `TrendAlignmentView.tsx:114-116`; opacity split
  `:118-120`). A 4-step scale needs an implementation decision + contrast
  check against the `VIZ_*` tokens (`src/ui/palette.ts:628-638`); no new hex
  literals in the component (single-source palette rule). See OQ3.
- **Logos/labels:** logo overlay series only for the top-N by cap using the
  donor tier sizes (RSI×ADX `:41-46,227-236` or Swing `:51-53`); in-canvas
  text labels only for extremes via Swing's projection/de-overlap
  (`SwingScatterView.tsx:267-368,381-…`, cap 12 at `:34`). Whether to also
  ship RSI×ADX's ranked side rail (`RsiAdxScatterView.tsx:589-620`) instead
  of/in addition to extreme labels is OQ5 — the rail doubles as the
  keyboard path (§3.5).
- **Axes:** X title "% vs SMA200", Y title "Day change %", zero markLines on
  both; `animation: false` + stable series ids + merge `setOption`
  (donor patterns, `RsiAdxScatterView.tsx:258-266,458-464`). Built-in
  `dataZoom` inside-zoom with a Reset-view affordance copies RSI×ADX
  (`:267-…`, reset `:493-495,530-540`). X domain/clamp: OQ1 (measure the
  SMA200-extension distribution from real rows before fixing; Swing's
  ±15 SMA20 clamp at `:33` must not be copied blindly).

### 3.3 Persistence of the Table|Chart choice

Precedent inside Vis is *none* — sibling internal controls are session-local
signals (§1.4), and the vis choice itself is URL-only by deliberate design
(`MarketScreenerPanel.tsx:1111-1114`). Options:

1. **Session-local signal, default `chart`** — precedent-exact, zero new
   machinery; but the preference dies whenever the user switches vis and
   back (`Dynamic` remounts, `MarketScreenerPanel.tsx:3101-3106`) and on
   reload. Default-Chart still satisfies "viewable as a visualization".
2. **localStorage key** (proposed name `market.vis.trend.form`, values
   `chart|table`, invalid/absent → `chart`) — precedent exists for small UI
   prefs outside Vis: table density persists via
   `localStorage` get/set with try/catch guards (`src/ui/density.tsx:50,89`).
   Survives reload and vis switches; not synced across devices.
3. **URL param** (e.g. alongside `?vis=trend`) — requires shell work:
   adding the key to market's `ownedParams` (`ScreenerPage.tsx:134`),
   canonicalising it in `searchForTab` (`ScreenerPage.tsx:245-253`), and
   plumbing a prop like `initialVis` (`ScreenerPage.tsx:518`). Most
   shareable, heaviest.
4. **Saved user config** — would mean a new field on `MarketConfigValue`
   (`useMarketConfig.ts:46-70`) **and** backend parity in
   `api/user_configs.py` (`MarketFiltersV1`, runtime Literal `:105` and the
   parity tests at `tests/api/test_user_configs.py:924-953`). Heaviest, and
   contradicts the deliberate "vis is never a saved config" rule — not
   recommended for a form toggle.

**Recommendation: option 2** (localStorage, density-style guarded
get/set), with option 1 as the acceptable fallback if reviewers want zero
new persistence surface. The key name above is a proposal, not an existing
API. Open question OQ4 records the decision for the approver.

### 3.4 Height/layout integration

Trend is content-sized in the panel (§1.1), while scatter hosts need a
definite height (320px floors: `RsiAdxScatterView.tsx:479`,
`SwingScatterView.tsx:1222`). Safest: the chart host carries its own
`min-height: 320px` inside the existing region and the panel's
`VIS_FILL_HEIGHT_MODES` set is left alone (it is keyed by mode, not form).
Adding `trend` to that set would stretch the Table form too — rejected
unless the implementation demonstrates otherwise. Chart mode should also
decide the fate of the 300px `lg` rail (`TrendAlignmentView.tsx:234`):
hide it in Chart form (the scatter shows breadth spatially) or keep it —
implementation choice, captured in §4 captures.

### 3.5 Interaction, keyboard, accessibility

- **Click point → symbol:** ECharts `click` resolves the datum's symbol and
  calls `props.onSymbolClick` (RSI×ADX handler with `image://`/`circle`
  guards, `RsiAdxScatterView.tsx:427-432`); the panel already wires that to
  `selectAndOpen(symbol, exchange)` (`MarketScreenerPanel.tsx:3130`), so no
  panel change is needed.
- **Canvas is not keyboard-operable** — points are pixels. The accessible
  equivalent is the Table form (native button rows, `aria-pressed` chips,
  dotted-state text labels, `TrendAlignmentView.tsx:213-227,325-374`), which
  is why Table must remain one toggle away, never removed. Chart host gets
  `role="img"` + a summary `aria-label` (counts by tier/plotted/excluded);
  precedent: heatmap canvas `role="img"` + `aria-label`
  (`MarketMapView.tsx:897-903`).
- **Focus order in Chart form:** filter chips → form toggle → (ranked rail
  buttons if shipped, precedent `RsiAdxScatterView.tsx:599-604`) → footer.
  The canvas itself takes no tab stop.
- **Toggle semantics:** real buttons/`SegmentedControl` with pressed state
  (chip precedent `aria-pressed`, `TrendAlignmentView.tsx:216`); usable by
  keyboard without a mouse.

## 4. Test and perf gates for the implementation PR

No gate below is waived by this doc; bundle with the repo's standing rules
(unit + lint + typecheck, 1600×1000 visual evidence with independent A+
review before commit — `AGENTS.md` PR cycle).

1. **Unit — pure mapping.** New builder (Form A points/option) is pure like
   `buildRsiAdxOption` (`RsiAdxScatterView.tsx:192-196`): tests for
   extension arithmetic, `sma200 ≤ 0`/null/`close` null/`change` null
   exclusion + counts, partial-MA tooltip state, size fallback for null cap,
   colour tier boundaries, clamp behaviour once OQ1 lands. Extend the
   existing helpers suite (`TrendAlignmentView.test.tsx:498`) rather than
   forking fixtures.
2. **Unit — composition.** Render `TrendAlignmentView` with fixture rows:
   default form is Chart; toggle switches to Table and back without losing
   the active filter chip or counts; canvas click dispatches
   `onSymbolClick` (mock the chart lib path as sibling scatter tests do);
   excluded-only dataset shows the empty state, not a blank canvas.
3. **Story frames.** Extend `src/stories/components/charts/TrendAlignmentView.stories.tsx`
   (scenarios `data|empty` at `:10,26-33`) with Chart data, Chart filtered
   (3/3), and Chart excluded-only frames.
4. **E2E.** Add `?view=vis&vis=trend` cases beside the existing vis evidence
   specs (`tests/e2e/market-vis-evidence.spec.ts`,
   `tests/e2e/viz-market-vis-evidence.spec.ts`): chart canvas visible,
   toggle to Table shows `trend-row` buttons, toggle back restores Chart.
   Canvas-coordinate clicks are fragile — assert symbol opening via the
   ranked rail (if shipped) or not at all in E2E, covering click dispatch
   in unit tests instead.
5. **Visual evidence (1600×1000, desktop-only standing rule).** Captures:
   Chart default (full universe), Chart with `3/3` chip, Chart empty/
   excluded-only, Chart narrow-pane, Table unchanged. Read each PNG back;
   reject clipped axes, overlapping labels, blank canvas (standing
   screenshot rules in `AGENTS.md`).
6. **Perf.** The chart harness (`bun run perf:chart`, budgets in
   `perf/chart_ui_budgets.json`, protocol in `docs/CHART_PERFORMANCE.md`)
   measures the `/chart/:symbol` route (methodology
   `docs/CHART_PERFORMANCE.md:102-123`) — it does **not** cover Market Vis
   scatters, so passing it proves only no-regression there. The PR must add
   its own before/after measurement for `vis=trend` Chart: time-to-first-
   paint and poll-tick `setOption` cost at full filtered universe (3+ runs,
   median/p95 per `docs/CHART_PERFORMANCE.md:104-115`), exactly **1** canvas
   node, no per-point DOM, and plotted/excluded counts matching the unit
   fixtures. Do not lower any budget silently (`AGENTS.md` perf policy). A
   reusable `vis=trend` leg in the harness is desirable but is itself an
   open question (OQ7), not a blocker for PR1 if the ad-hoc measurement is
   recorded.

## 5. Appendix — single-viewport dashboard (outline only)

Secondary, retained from the earlier framing; **not** designed here.

- Form A is canvas-and-props only (`rows` in, `onSymbolClick` out), so the
  same builder can later render inside a smaller tile beside other vis
  modes; the Table form's DOM caps (150/600) already suit a tile.
- A future `?vis=all` grid would reuse `VIS_RENDERERS` per tile
  (`MarketMapView.tsx:217-231`) rather than forking renderers; panel
  height modes (`MarketScreenerPanel.tsx:197-204`) would need a tile-local
  height contract instead.
- Tile candidates by current evidence: trend (this spec), `rsiadx` and
  `swing` (existing scatters), `flow` (canvas, no fetch). Data-scope
  exception: `themes` needs `overallRows` (`MarketMapView.tsx:154-159`) —
  a dashboard must decide whether to pay for the all-equity snapshot.
- Any dashboard tile that owns a fetch (themes/range52/connections/
  correlation fetch in-component today) multiplies requests × tiles;
  fetch-free modes are the safe first set.
- Per-tile expand should reuse the existing `?vis=<mode>` URL (§1.4) so
  links/back-button keep working; tile-set persistence would need the same
  decision as OQ4, likely localStorage first.
- Perf budget for N simultaneous ECharts instances is unmeasured — gate any
  dashboard PR on the §4.6-style measurement × tile count.
- Accessibility of a multi-tile grid (landmarks, focus order across tiles)
  is undesigned; the Table-as-accessible-equivalent pattern (§3.5) should
  carry over per tile.

## 6. Open questions / evidence gaps

- **OQ1 — X domain/clamp for % vs SMA200.** Swing clamps SMA20 extension to
  ±15 (`SwingScatterView.tsx:33,463-467`); the SMA200-extension distribution
  over real universes was not measured in this lane. Decide fixed clamp vs
  percentile domain from fixture rows before implementation; wall-jitter
  precedent exists (`:685-714`) if clamping.
- **OQ2 — Point size in USD universe.** Donor sizings read only
  `marketCapCr` (`RsiAdxScatterView.tsx:80-84`, `SwingScatterView.tsx:609-610`),
  which is null for USD rows (`marketScreener.ts:83-86`). Trend Chart must
  choose: currency-aware cap (`marketCapUsdB`), fixed size for USD, or
  disclosed degradation. Not decidable from the donors — they share the flaw.
- **OQ3 — Four-step count colour scale.** Today count ink is binary +
  opacity (`TrendAlignmentView.tsx:114-120`). A 0–3 scale at small point
  sizes needs a contrast/distinguishability check against `VIZ_*` tokens
  (`src/ui/palette.ts:628-638`) before locking hues.
- **OQ4 — Toggle persistence mechanism.** §3.3 recommends localStorage
  (density precedent `src/ui/density.tsx:50,89`), but no Vis-internal
  control persists today (§1.4). Approver to confirm localStorage vs
  session-local vs URL param; saved-config is out (parity cost,
  `api/user_configs.py:105`, `tests/api/test_user_configs.py:924-953`).
- **OQ5 — Ranked rail vs extreme labels in Chart form.** RSI×ADX ships a
  ranked DOM rail instead of in-canvas labels
  (`RsiAdxScatterView.tsx:586-620`); Swing ships ≤12 projected labels
  (`SwingScatterView.tsx:34,267-368`). Trend may need one or both; the rail
  also serves keyboard users (§3.5).
- **OQ6 — Height contract.** §3.4 proposes an in-component 320px floor and
  no `VIS_FILL_HEIGHT_MODES` change; verify at 1600×1000 that the
  content-sized panel region + chart floor + rail combination doesn't
  double-scroll or leave dead space.
- **OQ7 — Perf harness coverage.** `bun run perf:chart` targets
  `/chart/:symbol` (`docs/CHART_PERFORMANCE.md:102-123`); whether to add a
  permanent `vis=trend` matrix leg vs a one-off PR measurement (§4.6) is
  undecided.
- **OQ8 — Partial-MA rows in chart colour.** Eligibility for X needs only
  SMA200, but count colours by count-over-available (`:46-47,65-79`): a row
  above 200D with missing 20/50 colours as "1". Confirm tooltip disclosure
  suffices, or colour by a stricter rule.
- **OQ9 — Point cap.** Plot-all-eligible (Swing) vs cap-300-largest
  (RSI×ADX, `RsiAdxScatterView.tsx:32`) is picked as plot-all-circles in
  §3.2 on precedent strength alone; first-paint measurement (§4.6) may
  overturn it.
