# Market → Vis — independent source-level UX audit (pre-screenshot)

**Role:** independent verifier — read-only, authored none of the changed files.
**Method:** source review of the files listed in the brief against `UI_RULES.md` §7,
`docs/UX_PRINCIPLES.md`, `UI_CHECKLIST.md`, `TABLE_CHECKLIST.md` (alignment only),
`docs/DESIGN_SYSTEM_A_PLUS_GATE.md`. No server, browser, Playwright, build or git was run.
**Consequence:** this is a *source* grade, not a §7 visual verdict. No PNG has been opened,
so under §7.2 no A+ can be certified from this document. The "verdict" column below is the
source-level readiness verdict only.

---

## 1. Per-view scorecard

| View | Score /10 | P0 | P1 | P2 | Verdict |
|---|---:|---:|---:|---:|---|
| `Range52View` | 7 | 0 | 2 | 1 | not A+ |
| `Sector52BreadthView` | 6 | 0 | 1 | 2 | not A+ |
| `RsiAdxScatterView` | 5 | 0 | 4 | 2 | not A+ (blocked — 4 known defects owned by the in-flight RSI lane) |
| `TrendAlignmentView` | 7 | 0 | 2 | 2 | not A+ |
| `RelVolView` | 6 | 0 | 2 | 2 | not A+ |
| `SectorPeriodView` | 7 | 0 | 1 | 1 | not A+ |
| `CorrelationMatrixView` | 5 | 0 | 3 | 3 | not A+ |
| `ThemeBoard` (incl. new 52W breadth row) | 8 | 0 | 1 | 3 | not A+ (the new H/L row itself is structurally sound at 390) |
| `MarketMapView` / heatmap | 7 | 0 | 1 | 2 | not A+ |
| Vis toolbar chrome (`MarketScreenerPanel` 1548–1613) | 9 | 0 | 0 | 1 | not A+ (informational only) |

**Source-level totals: 0 P0 · 17 P1 · 19 P2.** No view is A+ at source level.

Good practices worth preserving (verified in source): no hardcoded hex, no `styles={{}}`,
no private font sizes (all `typeSize("micro")` = 12 px / `size="xs"` → 12 px), no
`symbol`-only composite keys, abort+sequence guards and Retry in both fetched views
(`CorrelationMatrixView` 100–148, `ThemeBoard` 146–224), direct numeric labels in every
matrix cell, `pickTextColor`/scrim contrast handling in `SectorPeriodView` 115–121, correct
`<Dynamic>` renderer instantiation in `MarketScreenerPanel` 1598–1613, and a scrollable
10-mode selector with a labelled cue (1567–1576).

---

## 2. Findings (severity · file:line · failure mode · exact fix)

### P1 — must be fixed before the screenshot pass

| # | file:line | Failure mode | Exact fix for the owning lane |
|---|---|---|---|
| P1-01 | `Range52View.tsx:178–212` (`clip` at 181, count at 204–211) | Toolbar is `wrap={false} clip` with a 12px title + 4 chips + "of high" + a nowrap `showing X of Y` count. At 390 the left cluster is unshrinkable and `overflow-hidden` silently eats the count — an unreadable state with no reveal. | Drop `clip`, set `wrap`, and move the chips into a `SegmentedControl scrollable` with `scrollLabel` exactly as `MarketScreenerPanel.tsx:1567–1576` does; or hide "of high" and put the count on a second row below `sm`. |
| P1-02 | `Range52View.tsx:29,146,210` | `MAX_ROWS = 150` cap with `showing 150 of 3602` and **no** `[load more]`/auto-extend. Violates `UX_PRINCIPLES.md` §3 "no dead ends" (the footer names what is hidden but not how to reveal it). | Add a `load more` button that raises the visible cap and auto-extend when the list scrolls within one viewport of the end; label the footer `showing 150 of 3602 · load more`. |
| P1-03 | `Sector52BreadthView.tsx:168,172,183–199` | At 390 the row is `w-[140px]` label + `w-12` pct + a `flex-shrink-0` trailing `n · near-low x%` (~130–145px) + gaps/padding. Fixed total ≈356px of 356px usable → the `flex-1 min-w-0` **bar collapses to ~0px**. The primary visual disappears. | Make the label responsive (`w-[96px] sm:w-[140px]`) with `truncate` + `title`; hide the trailing `n · near-low` text below `sm` (it already exists in the row `title` at 152–154); give the bar `min-w-[48px]` and keep `flex-1`. |
| P1-04 | `RsiAdxScatterView.tsx:184–187`, `:134`, `:281–283`, `:322–328` | The four known defects: markLine labels `position:"start"` collide with x ticks; ADX labels clip at the left edge; the count is inside a `clip` toolbar; and all four threshold texts are duplicated in a second `clip` legend. | **Owner: the in-flight RSI lane — do not re-dispatch.** Move markLine labels to `position:"insideEndTop"`/`insideEndBottom` (or drop markLine labels and keep one labelled legend); widen `grid.left` to ≥64 and clamp label x; remove `clip` from the toolbar (`:272`) or shorten the count to `300 / 3602`; delete the four duplicated legend texts at `:322–328`. |
| P1-05 | `TrendAlignmentView.tsx:129–158` (clip at 132, count at 155–157) | Same clipping pattern as P1-01: four nowrap filter chips + `showing X of Y` in a 40px `clip` row; at 390 the count tail is hidden. | Use `wrap` (or a scrollable segmented control) and move the count to its own band on narrow; never rely on `overflow-hidden` to hide a count. |
| P1-06 | `TrendAlignmentView.tsx:20,121,155` | `TREND_ROW_LIMIT = 150` with `showing X of Y` and no reveal path — same §3 dead end. | Add `[load more]` + scroll auto-extension and name the cap (`top 150 by alignment · load more`). |
| P1-07 | `RelVolView.tsx:77–83` → used at `:245` | `relVolColor()` returns `VIZ_SCALE_PNL[1..5]`, measured at **3.64–4.14:1 on `VIZ_BG`** (neutral stop `#646C78` = 3.64:1). It is applied directly as `style.color` on the 1D change text → fails the 4.5:1 text floor. (Ramp use on dots/tracks only is fine.) | Keep the ramp for the dot/track; for the text use `VIZ_UP` / `VIZ_DOWN` / `VIZ_TEXT` as `Range52View.tsx:163–166` already does, or pass the fill through `pickTextColor(fill, VIZ_TEXT, VIZ_BG)`. Add every new pair to `src/test/contrast.test.ts`. |
| P1-08 | `SectorPeriodView.tsx:267–286` (clip at 270) | Legend is `w-24` gradient + `loss ← 0 → gain` + `median by sector · n = quoted names` (~470px) inside `overflow-hidden`; the right-hand denominator note is clipped at 390 — the view's only explanation of `n`. | Stack the legend on narrow (two lines, exactly as `ThemeBoard.tsx:449–472` does) or move the `n` note into the toolbar `title`; remove `clip`. |
| P1-09 | `CorrelationMatrixView.tsx:97,104–142` | `market()` is derived from `props.currency`, but `load()` runs only on mount and on Refresh. `MarketScreenerPanel.tsx:1604–1613` uses `<Dynamic>` keyed by `visMode()` only, so switching India → US does **not** remount. A stale Indian correlation matrix keeps rendering under a US universe — a data-honesty defect. | Add `createEffect(on(() => market(), () => void load()))` (the existing `requestSeq` + `AbortController` guard at 100–148 already makes this safe), or key the renderer by currency. Then add the abort/stale regression test the brief calls for. |
| P1-10 | `CorrelationMatrixView.tsx:165–196` (button at 187–195, clip at 168) | `Refresh` is `shrink-0` at the right end of a `clip` toolbar; title + count + nowrap `updated YYYY-MM-DD` push it past 390px → the primary retry action is invisible/unclickable. | Remove `clip` and move Refresh to a second band below `sm`; shorten `updated` to `as of 28 Nov` on narrow; keep the button `shrink-0`. |
| P1-11 | `CorrelationMatrixView.tsx:331–358` (clip at 334) | `w-32` scale + `correlation, not gain/loss` + `−1 inverse · +1 co-movement` ≈520px inside `overflow-hidden` → both captions clipped at 390, losing the "not gain/loss" warning. | Stack into two lines on narrow: gradient + `−1 / 0 / +1` on line 1, captions on line 2 (pattern at `ThemeBoard.tsx:454–471`); remove `clip`. |
| P1-12 | `MarketMapView.tsx:251–318` | Legend has ~6 nowrap items plus a 120px gradient and optional clamp note, with **no** wrap/clip/scroll at all: it overflows the panel at 390 (and the clamped note is the explanation of the bounds). | Give the legend `flex-wrap` + `h-auto min-h-8` and hide `size:`/`saturates past bounds` into `title` below `sm`; keep the numeric range visible. |
| P1-13 | `ThemeBoard.tsx:442,687,690,695,702` | `{barChart()}`, `{boardView()}`, `{detailView()}` are component-shaped functions **called in JSX** — exactly the `UX_PRINCIPLES.md` §10 anti-pattern. They re-run when `rows()`/`selected()`/`desktop()` change, recreate DOM nodes and drop keyboard focus from the focused row/detail button on every poll. `MarketScreenerPanel.tsx:1598–1603` documents the same fix already. | Inline the returned JSX into the parent render tree or convert to real components (`<BarChart rows={rows()} … />`, `<DetailView … />`) so Solid reuses nodes; re-run the keyboard-walkthrough check after. |

### P2 — suggestions / lower-severity defects

| # | file:line | Failure mode | Exact fix |
|---|---|---|---|
| P2-01 | `Range52View.tsx:327–329` | Visible text is `row.symbol` but `title` is `row.name`; hover tooltip does not describe the visible token. | `title={`${row.symbol} · ${row.name}`}`. |
| P2-02 | `Sector52BreadthView.tsx:105–127` | SegmentedControl labels `Near high (≤5%)` / `Near low (≤10%)` sit in a `clip` row; verify at 390, they are close to the 390px budget. | Shorten to `Near high` / `Near low` and move the cutoffs into `aria-label`/`title`, or pass `scrollable`. |
| P2-03 | `Sector52BreadthView.tsx:192–199` | Trailing `n · near-low x%` has no `title` and is `flex-shrink-0`, so it is the element that steals bar width at 390. | Add `title` and hide below `sm` (paired with P1-03). |
| P2-04 | `RsiAdxScatterView.tsx:248` | `style={{ "min-height": "320px" }}` overrides `min-h-0` on a flex child; on a short panel the plot + axis can overflow instead of shrinking. | Remove the fixed min-height; if a floor is required use `min-h-[200px]` and let the panel flex. |
| P2-05 | `RsiAdxScatterView.tsx:249–253` | ECharts canvas has no `role`/`aria-label`/description and points are not keyboard reachable. | Add `role="img"` and an `aria-label` naming both axes, the top-300 rule and the four thresholds; a companion visually-hidden data table would satisfy keyboard parity. |
| P2-06 | `TrendAlignmentView.tsx:252–274` | Legend is `gap-3` + `sorted by alignment, then 1D` + three dot/label pairs with no wrap/clip → overlaps or spills at 390. | `flex-wrap gap-2` and drop the explanatory sentence below `sm`. |
| P2-07 | `TrendAlignmentView.tsx:211,234,237` | `Text` without `span` renders `<p>` inside a `<button>` — invalid button content model, screen readers may break the row name. | Add `span` to those three `Text` usages. |
| P2-08 | `RelVolView.tsx:173–181` | Threshold label uses `-translate-x-1/2` at `left: thresholdPct()`; when the threshold clamps to 0% or 100% (max < 2× or huge max) half the `2×` label is cut off. | Clamp `left` to `[6%,94%]` or switch to edge-aware alignment (`translate-x-0` at 0%, `-translate-x-full` at 100%). |
| P2-09 | `RelVolView.tsx:256–274` | Legend `gradient + loss←change→gain + reference line at 2×` (~400px) has no wrap/clip → spills at 390. | `flex-wrap` / stacked two-line legend on narrow. |
| P2-10 | `SectorPeriodView.tsx:229–232` | `aria-label` on a generic `<Box>` (div) with no `role`; axe may flag a prohibited attribute. `title` is already present. | Add `role="img"` **or** drop `aria-label` and rely on the `title`. |
| P2-11 | `CorrelationMatrixView.tsx:203–216` | `overflow-auto` matrix scrollport has no `tabIndex=0`, `role="region"` or `aria-label`, and no visible scroll cue — keyboard users cannot reach the off-screen columns. | Add `role="region" aria-label="Sector correlation matrix (scrollable)" tabIndex={0}` and exactly one visible horizontal-scroll cue (§7.2). |
| P2-12 | `CorrelationMatrixView.tsx:288–303` | Skeleton pulse has no `prefers-reduced-motion` handling in these files. | Add `motion-reduce:animate-none` at the shared `Skeleton` primitive (owner: UI lane, not the Vis lane). |
| P2-13 | `CorrelationMatrixView.tsx:85–89` | `VIZ_SCALE` has 9 hues; §7.4 caps a colour matrix needing >6 matched colours at max B. Mitigated here because every cell prints its number directly. | Keep the in-cell numerals and confirm at screenshot review; if colours alone carry meaning in the PNG, reduce to ≤6 stops. |
| P2-14 | `ThemeBoard.tsx:311–322` | The new 390px `H/L` line carries `title={medianTip(group)}` (median only) — hovering the H/L figures explains a different metric. The line itself does **not** truncate or push the bar off-card: `w-[110px] flex-shrink-0` keeps the bar's `flex-1` share (~100px at 390). | `title={`${breadthText(group)} · ${medianTip(group)}`}`. |
| P2-15 | `ThemeBoard.tsx:566–628` | Member tiles are 44px tall at 390 with three `overflow-hidden break-words` text runs; long names can clip vertically. The button `title` is complete, so text is escapable, but check the PNG. | Use `lineClamp={2}` on the symbol and keep `change`/`rel vol` on one line, or raise the tile floor to `48px` on narrow. |
| P2-16 | `ThemeBoard.tsx:682–688` | Mobile detail is a bordered card nested inside the board region; §7 / `UI_RULES.md` §4 prefer one border per section. | Replace the card border with a top divider + surface step; keep the border only on the desktop right pane (`:697–703`). |
| P2-17 | `MarketMapView.tsx:247–250` | ECharts canvas has no accessible name/description and no keyboard path to tiles. | Add `role="img"` + `aria-label` naming the size and colour metrics; keep click-through. |
| P2-18 | `MarketMapView.tsx:251` | When `props.stocks.length === 0` the legend simply disappears and the canvas is blank; there is no explicit empty message in this view. | Add a one-line empty overlay (`No stocks to map`) inside the canvas Box; loading/error remain owned by `MarketScreenerPanel.tsx:1488–1517`. |
| P2-19 | `MarketScreenerPanel.tsx:1548–1597` | For `heatmap`/`sector` at 390 the `Size by` label + 128px `Select` wrap into a second toolbar row; verify it stays exactly two rows and the Select is not squeezed. | Informational — measure with `getBoundingClientRect()` during the screenshot pass; if a third row appears, hide the "Size by" label on narrow and keep the `aria-label`. |

---

## 3. Capture matrix for the main agent

Viewport for every cell: **1600×1000** and **390×844**, viewport screenshots (not full-page),
real market symbols/values only, read each PNG back before attaching. "Default" means data
loaded from a real snapshot. Where a state cannot be produced from live data, use the
existing E2E mock fixtures in `tests/mocks/` and say so in the manifest.

| View / selector | 1600×1000 states | 390×844 states |
|---|---|---|
| `heatmap` (`sizeBy` = day change default) | default · sizeBy = each option that changes area · empty | default · sizeBy = each option · empty · **legend overflow check** |
| `sector` (treemap) | default · empty | default · empty |
| `themes` (`period` 1D → each of 1W/1M/3M/6M/YTD/1Y) | default 1D · alternate period · loading · error (+Retry) · empty · detail pane open · detail loading · detail error | default 1D · alternate period · loading · error · empty · detail card open (above chart) · **H/L row check** (P2-14) · member tiles |
| `range52` (filter All / 2 / 5 / 10) | default · each filter · empty (within 2% / zero-range universe) | default · each filter · empty · **toolbar count visibility** (P1-01) |
| `sector52` (toggle Near high / Near low) | default high · low · empty | default high · low · empty · **bar width measurement** (P1-03) |
| `rsiadx` | default (300 plotted) · empty | default · empty · **markLine tick collision, left-edge ADX labels, count, legend duplication** (P1-04 — recapture after the other lane's fix) |
| `trend` (filters All / 3/3 / 2+ / below200) | default · each filter · empty (no MA data) · empty-filter | default · each filter · both empty states · **toolbar count** (P1-05) |
| `relvol` (filters All / ≥2× / ≥3×) | default · each filter · empty | default · each filter · empty · **1D change text contrast** (P1-07) · **2× label at 0%/100% clamp** (P2-08) |
| `sectorperiod` | default · empty | default · empty · **legend denominator note** (P1-08) |
| `corrmatrix` | loading · error (+Retry) · empty · ready · after Refresh | loading · error · empty · ready · **Refresh button visibility** (P1-10) · **legend captions** (P1-11) · **keyboard scroll of matrix** (P2-11) · **India→US switch while a request is in flight** (P1-09) |
| Vis toolbar chrome | default · heatmap (Size by visible) · narrow | default · heatmap (Size by visible) · selector scroll cue at both ends · measure row count (P2-19) |

Cross-cutting captures required by §7.2 on every state: exactly one visible scroll cue per
horizontal scroller, active-toggle styling, no duplicate/rounded axis ticks, no
`-0.0%`/`NaN`/`undefined`, no blank canvas, no label outside its panel or scrollport.

---

## 4. Verdict

The Vis tab **cannot be called A+ today**, and not merely because screenshots are missing.
Source inspection alone finds 17 P1 defects spread across every one of the nine renderers:
P1-level 390px clipping or zero-width primaries in six views, a 4.5:1 text-contrast failure
in Relative volume, a stale-data path in Correlation when the universe changes, a clipped
Refresh action, and a Solid remount/focus-loss anti-pattern in ThemeBoard. The RSI × ADX
view additionally has four known defects already owned by another lane, so no visual freeze
is possible until that lane reports. Zero of the seven §7.3 dimensions can be certified from
source; under §7.2 "missing or unreviewed evidence → max B" and §7.4 "clipped 390px labels →
max B", the honest source-level grade is **B / not A+ / SHIP: NO**. After the owning lanes
close all 17 P1s, the main agent must produce the full capture matrix above, mechanically
check it, and dispatch a fresh independent verifier with access to the running UI before any
A+ verdict or commit is recorded.
