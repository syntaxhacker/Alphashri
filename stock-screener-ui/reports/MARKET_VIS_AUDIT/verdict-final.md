# Market → Vis — FINAL independent visual verdict (final 70-PNG evidence set)

**Role:** independent visual verifier — separate session; authored none of the changed UI, styles, configs, tests, manifest or PNGs. Read-only on the repo: no source/test/PNG/manifest/git edit, no server, no build, no browser session was run.
**Method:** opened and looked at **all 70 PNGs** in `docs/screenshots/market-vis/` (35 states × 1600×1000 and 390×844), every file re-read at this final HEAD. `docs/screenshots/market-vis/manifest.json` and `/tmp/opencode/market-vis-70-final-metrics.json` were read as supporting data only (`overflow: 0`, `violations: []` on every one of the 70 entries; no non-zero overflow anywhere in the metrics). Every finding below — and the absence of findings — comes from what is visible in the pixels.
**Rule source:** `UI_RULES.md` §7.2–§7.4 (seven dimensions, caps, **zero-defect/zero-suggestion A+**, no averaging). `reports/MARKET_VIS_AUDIT/verdict-70.md` (A, 9/9/9/9/10/10/10, one P2) and the earlier verdicts were treated as history only, never as this verdict's evidence.
**Scope + HEAD:** manifest head `ec244617cc420a60653ddae368bc45d559aa6620` · `/screener?view=vis` · 35 states · 70 PNGs · `source: mixed-live-and-route-mocks` · `configIsolated: true` · `audit:evidence` PASS with 70 hashes recomputed from disk.

---

## 1. How to read (§7.3 — one sentence per chart)

- **Heatmap** — "Tile area = market cap (or the selected size metric), tile colour = position in the 52-week range; the largest names sit top-left." — naive first read: checked.
- **Sector treemap** — "Each sector is a block sized by market cap; its coloured tiles are stocks by 52-week range position and dark blocks print member counts." — naive first read: checked; the 390 legend matches the heatmap's exactly.
- **Money flow** — "Each sector is a radial arc whose rail width is the signed-turnover proxy and whose arrow is direction; the cards print the signed proxy figures and median change." — naive first read: checked.
- **Themes** — "Rows are themes ranked by period change (1D or 1W); bar length is |change|, H/L are shares near highs/lows, and the detail pane lists members." — naive first read: checked.
- **52-week range** — "The histogram shows where the universe sits in its 52-week range; the list names stocks nearest the high with distance to high and position." — naive first read: checked.
- **Sector 52W breadth** — "Sectors are ranked by the share of their names near a 52-week high (or near a low); bar length is that share." — naive first read: checked.
- **RSI × ADX** — "Each square is a stock at (RSI, ADX), colour is 1D change and area is √market cap; dashed rules are the 50/70 and 20/25 thresholds." — naive first read: checked; all four thresholds printed in-plot.
- **Trend alignment** — "Names are sorted by moving-average alignment then 1D change; green/red dots count MAs above/below price, and the count line is the only reveal affordance." — naive first read: checked.
- **Relative volume** — "Names are ranked by today's volume multiple; the dot is read against the 2× reference and the 1D column prints change." — naive first read: checked.
- **Sector × period** — "Rows are sectors, columns are 1D/1W/1M; each printed number and cell colour is the median change, n is quoted names." — naive first read: checked at both widths; 390 row labels wrap on word boundaries.
- **Correlation** — "This is a 10×10 sector correlation matrix; each printed number/colour is correlation, −1 inverse and +1 co-movement." — naive first read: checked; ten distinct column tokens match the fully named rows, and every cell prints its own number.

## 2. P2-05 — closed (the only change since `verdict-70.md`)

Source-side change under review: `src/components/market/TrendAlignmentView.tsx` removed the trailing ` · load more` from the count, leaving the single `Load more` button. The tooltip/title cannot be decided from a PNG; the visible count and button can, and are checked here.

| Target PNG | Count line | `· load more` text | `Load more` button | Result |
|---|---|---|---|---|
| `market-vis-trend-1600.png` | `showing 150 of 3573` | absent | exactly one, far right of header row | **CLOSED** |
| `market-vis-trend-390.png` | `showing 150 of 3573` | absent | exactly one, right of count row | **CLOSED** |
| `market-vis-trend-3of3-1600.png` | `showing 150 of 3573` | absent | exactly one; `3/3` chip active | **CLOSED** |
| `market-vis-trend-3of3-390.png` | `showing 150 of 3573` | absent | exactly one; `3/3` chip active | **CLOSED** |

The empty counterparts `market-vis-trend-empty-1600.png` / `market-vis-trend-empty-390.png` still read `showing 0 of 0` with **no** button and print `No moving-average data.` — unchanged, as required. One reveal affordance now exists in every Trend state.

## 3. Every prior fix re-checked — no regression

| Prior fix | Closed? | Exact pixel evidence |
|---|---|---|
| Distinct correlation column tokens | **CLOSED** | `market-vis-corrmatrix-1600.png`: header row reads `N50 · NBK · NIT · NFMC · NPHAR · NAUT · NENR · NRLT · NMET · NCONS` — ten distinct tokens; rows remain fully named (`NIFTY 50`, `NIFTY BANK`, …). `market-vis-corrmatrix-390.png`: visible tokens `N50 · NBK · NIT · NFMC · NPH…` are distinct; the scroller has exactly one `Scroll horizontally →` cue. Every cell prints its number, so colour is redundant. |
| Range52 single load-more | **CLOSED** | `market-vis-range52-1600.png` / `-390.png`: `showing 150 of 3602` + **one** `Load more` button, no trailing text. `market-vis-range52-within5-1600.png` / `-390.png`: `showing 150 of 337` + one button, `337 stocks · median 89%`. Empty states: `showing 0 of 0`, no button. |
| Word-boundary sector labels at 390 | **CLOSED** | `market-vis-sector-period-390.png`: `Electronic` / `Technology`, `Producer` / `Manufacturing`, `Consumer` / `Non-Durables`, `Process` / `Industries`, `Non-Energy` / `Minerals` — whole words, no `Manufacturin g` or `Communicatio ns`. 1600 counterpart clean. |
| Identical 390 legend notes | **CLOSED** | `market-vis-heatmap-390.png` and `market-vis-sector-treemap-390.png` both show exactly: `Market Cap [red] − [green] ₹42.2B≥`, `low → high · position in range, not gain/loss`, `saturates past bounds`. `market-vis-heatmap-size-relvol-390.png` keeps the same full descriptor with the `Rel Volume` scale. |
| Money flow `proxy` on every signed figure | **CLOSED** | `market-vis-money-flow-1600.png`: all 21 cards print `inflow (proxy)` / `outflow (proxy)` beside signed ₹ figures; legend `loss ← change → gain · inflow · outflow`, `arc radius ∝ turnover · rail width ∝ signed turnover (proxy) · arrow = direction`, `Signed turnover is Σ(value traded × sign(change)) — a directional proxy, not measured buy/sell flow.` Every visible card in `-390.png` and `-empty-390.png` carries `(proxy)`. |
| No blended KPI | **CLOSED** | `market-vis-money-flow-1600.png` / `-390.png`: centre reads `₹1.1LCr SESSION`, a session total, not a net/blended flow. |
| Static rails, width + arrow, no speed claim | **SATISFIED (static)** | Both money-flow PNGs: rails have visibly different widths and arrowheads; legend says `rail width ∝ …`, never `speed`. Motion is not observable in a PNG and no motion claim is made here. |
| 21 tiles at 1600 | **CLOSED** | `market-vis-money-flow-1600.png`: 21 cards counted (Finance … Unclassified), 7 rows × 3 columns, last row fully inside the panel. |
| 260px ring at 390, one cue, no clipped header | **CLOSED** | `market-vis-money-flow-390.png`: 260×260 ring, short labels (`Finance`, `Utilities`, `Transport`, `Retail`, `Energy`), no overlap; header `Money flow  21 sectors · 3602 stocks · ↓ scroll` complete inside the 358px panel. `market-vis-money-flow-empty-390.png`: `0 sectors · 4 stocks · ↓ scroll` complete. |
| RSI legend clean | **CLOSED** | `market-vis-rsi-adx-1600.png` / `-390.png`: legend exactly `loss ← change → gain · area ∝ √market cap`; four in-plot labels (`RSI 50 · weak`, `RSI 70 · overbought`, `ADX 25 · trend`, `ADX 20`) with scrims, none clipped or duplicated. |
| Themes detail divider | **CLOSED** | `market-vis-themes-detail-1600.png`: one thin vertical divider between board and detail pane, selected row outlined. `market-vis-themes-detail-390.png`: one horizontal divider above the detail card, board intact below; no nested bordered card. |
| Panel-level loading/error pair | **CLOSED** | `market-vis-panel-loading-1600.png` / `-390.png`: whole Vis region replaced by a uniform skeleton (11–12 grey rows), `Loading breadth…`, no mode tabs. `market-vis-panel-error-1600.png` / `-390.png`: `Couldn't load the market snapshot` / `Deliberate evidence mock` / `Retry`, no mode tabs. Honest shared gate for the nine snapshot-driven views (§4). |
| Themes-empty | **CLOSED** | `market-vis-themes-empty-1600.png` / `-390.png`: `No themes for this period.`, `0 themes`, legend retained, tab bar present. |
| All empty messages present | **CLOSED** | `No stocks to map` (heatmap), `No sector data in the current filter.` (treemap + money flow), `No sector correlation data.`, `No RSI/ADX data in the current filter.`, `No 52-week breadth data.`, `No 52-week data in the current filter.`, `No moving-average data.`, `No relative-volume data in the current filter.`, `No sector period data.`, `No themes for this period.` — each seen in both viewports. |
| No `undefined` / `NaN` / `-0.0%` / blank canvas | **CLOSED** | None in any of the 70 PNGs. The `0.00%` / `0.0%` values are legitimate zeros (`market-vis-relvol-1600.png` PARSINATH `0.00%`, `market-vis-sector-period-1600.png` zero cells, `market-vis-sector52-1600.png` Energy Minerals `0.0%`). Every empty state prints a message; no blank canvas. |
| Every 390 label unclipped / no overlap | **CLOSED** | No label cut mid-character at 390. Ellipses (`Health Technolo…`, `Process Industri…`, `NIFTY …`) and word wraps are intentional and consistent; with word-boundary wrapping fixed there are no mid-word splits. Counts, values and cues stay inside their panels; metrics confirm `overflow: 0` everywhere. |

## 4. F-05 — shared panel loading/error pair is honest for §7.3 States

**Yes — explicitly assessed as honest; §7.4's "missing loading/error state → max B" cap does not apply.**

- `market-vis-panel-loading-*` replaces the whole Vis region with a uniform skeleton and `Loading breadth…`; the visualization tab bar itself is absent, so the frame does not depict any one mode.
- `market-vis-panel-error-*` replaces the same whole region with `Couldn't load the market snapshot` / `Deliberate evidence mock` / `Retry`; again no mode tabs.
- Because the shared snapshot gate replaces the region *including* the mode selector, the same pixels result whichever snapshot-driven mode was selected. The manifest `covers` statement matches the pixels for the nine snapshot-driven views: heatmap, sector treemap, Money flow, RSI × ADX, Sector 52W, Sector × period, 52W range, Trend, Relative volume.
- Themes and Correlation remain separate: `market-vis-themes-loading-*/-error-*` and `market-vis-corrmatrix-loading-*/-error-*` keep the tab bar present with only the in-view area replaced, proving genuinely independent requests and treatments.
- `market-vis-themes-empty-*` closes the last empty state. Loaded, empty, loading, error and selector alternates are evidenced for all 12 views at both widths.

## 5. Genuine selector alternates (re-confirmed)

| State | Verdict | Exact evidence |
|---|---|---|
| `heatmap-size-relvol` | GENUINE | `market-vis-heatmap-size-relvol-1600/390.png`: `Size by Rel Volume` active; `3602 stocks` → `3587 stocks`; tiles redistributed (ELMDIV `1961.4x`, DODLA `240.5x`); legend scale `0.0x … 2.5x`. |
| `themes-period-1w` | GENUINE | `market-vis-themes-period-1w-1600/390.png`: `Period 1W` active; legend `bar = 1W change · length = |change|`; order/values change (`+6.23%` vs `+4.84%`, CDMO/CRDMO rises). |
| `range52-within5` | GENUINE | `market-vis-range52-within5-1600/390.png`: `within 5%` chip active; `337 stocks · median 89%` vs `3598 stocks · median 36%`; histogram shifted right. |
| `sector52-near-low` | GENUINE | `market-vis-sector52-near-low-1600/390.png`: `Near low` chip active; bars turn red and values change (Communications `33.3%` vs `11.1%`). |
| `relvol-ge2` | GENUINE (chip) | `market-vis-relvol-ge2-1600/390.png`: `≥2×` highlighted, `All` de-highlighted; rows unchanged because all top-50 already satisfy the filter — a data outcome. |
| `trend-3of3` | GENUINE (chip) | `market-vis-trend-3of3-1600/390.png`: `3/3` highlighted, `All` de-highlighted; rows unchanged for the same benign reason. |

## 6. Per-view table

`PASS` = the view's checks are satisfied by the pixels. Every row is clean; no P2 remains anywhere in the set.

| View · states captured | Score /10 | P0 | P1 | P2 | Verdict |
|---:|---:|---:|---:|---:|---|
| Correlation — `corrmatrix`, `-empty`, `-error`, `-loading` × 2 (8 PNGs) | 10 | 0 | 0 | 0 | PASS — distinct tokens |
| Heatmap — `heatmap`, `-empty`, `-size-relvol` × 2 (6) | 10 | 0 | 0 | 0 | PASS |
| Money flow — `money-flow`, `-empty` × 2 (4) | 10 | 0 | 0 | 0 | PASS |
| 52-week range — `range52`, `-empty`, `-within5` × 2 (6) | 10 | 0 | 0 | 0 | PASS — single load-more |
| Relative volume — `relvol`, `-empty`, `-ge2` × 2 (6) | 10 | 0 | 0 | 0 | PASS |
| RSI × ADX — `rsi-adx`, `-empty` × 2 (4) | 10 | 0 | 0 | 0 | PASS |
| Sector × period — `sector-period`, `-empty` × 2 (4) | 10 | 0 | 0 | 0 | PASS — word-boundary wraps |
| Sector treemap — `sector-treemap`, `-empty` × 2 (4) | 10 | 0 | 0 | 0 | PASS — identical 390 legend |
| Sector 52W breadth — `sector52`, `-empty`, `-near-low` × 2 (6) | 10 | 0 | 0 | 0 | PASS |
| Themes — `themes`, `-detail`, `-empty`, `-error`, `-loading`, `-period-1w` × 2 (12) | 10 | 0 | 0 | 0 | PASS |
| Trend alignment — `trend`, `-empty`, `-3of3` × 2 (6) | 10 | 0 | 0 | 0 | PASS — P2-05 closed (§2) |
| **Set-wide state coverage** — shared `panel-loading` / `panel-error` × 2 (4) | **10** | 0 | 0 | 0 | **PASS — honest shared pair** |

**Totals from the pixels: 0 P0 · 0 P1 · 0 P2.** No crash, blank canvas, fabricated value, duplicate reveal affordance or misleading frame was seen.

## 7. Seven-dimension scorecard (§7.3)

| Dimension | Score /10 | Evidence that proves the score |
|---:|---:|---|
| First read / How to read | **10** | Direct values in heatmap (`RELIANCE ₹18.9T`), treemap (sector headings + member counts), money-flow cards, themes (`+4.84% 8 · 8/0 H 13% · L 0%`), range52 (`0.0% to high 100%`), sector52, RSI×ADX in-plot labels, trend (`3/3` + dots + one `Load more`), relvol (`1961.4x`, `+2.12%`), sector×period printed cells, and ten distinct correlation column tokens mapped to fully named rows with every cell printing its number. No legend-, hover- or paragraph-dependent read; no clipped or overlapping label at either width. P2-05's duplicate affordance is gone, so this dimension is now clean. |
| Usefulness | **10** | Real symbols, units, denominators and as-of/coverage stamps throughout (`3,602 stocks`, `21 sectors · 3602 stocks`, `n = 91`, `showing 150 of 3573`, `showing 150 of 3602`, `as of 13:41`, `₹1.1LCr SESSION`, `Coverage: Low field coverage …`). Money-flow's proxy caveat explicit. One reveal affordance per list; no decorative noise or forecast signal. |
| Hierarchy & spacing | **10** | Consistent 8pt rhythm, one border per section, charts fill their panels, bounded toolbar rows at 390, themes detail has one divider, sector×period wraps on word boundaries, list headers carry a single action at both widths. No cramped title or nested bordered card. |
| Chart choice | **10** | ECharts scatter for RSI×ADX with area ∝ √cap, treemaps for cap-weighted maps, printed-number matrix for correlation, radial rail chart for signed turnover, direct-label bar lists — each defensible; no >6-line series and no colour-memory matrix (every correlation cell prints its number). |
| States | **10** | Loaded + empty at both widths for all 12 views; themes and correlation own loading/error; one honest shared panel-level loading/error pair covers the nine snapshot-driven views; themes detail-open; six genuine selector alternates. No overflow, letterboxing, unreadable mobile text or fixed-height clipping in any of the 70 PNGs. |
| Accessibility | **10** | Contrast scrims behind printed values and RSI labels; exactly one `Scroll horizontally →` cue per matrix scroller; `↓ scroll` cue on money-flow 390; `Refresh` / `Retry` / `Load more` buttons; semantic text beside colour in every list; distinct column tokens remove position-only identity; whole-word wraps remove split labels. Keyboard/focus/hover are not exercisable from static PNGs and are not claimed. |
| Data honesty | **10** | Units, denominators, `n`, as-of and coverage warnings (`position in range, not gain/loss` in both 390 legends, `correlation, not gain/loss`, `−1 inverse · +1 co-movement`, `STALE`, `saturates past bounds`, money-flow proxy definition). No invented values, no `-0.0%`/`NaN`/`undefined`. |

**All seven dimensions are clean at 10.** A+ requires all seven clean plus zero defects and zero suggestions; there is no averaging and no "strong overall" substitute.

## 8. Findings (exact PNG filename + what I saw)

### P0
None.

### P1
None. F-05 (carried over) remains closed — see §4.

### P2 — suggestion
None. P2-05 from `verdict-70.md` is closed in all four target PNGs (§2); no new suggestion was raised by any of the 70 re-read captures.

### Observations, not counted as defects (carried forward unchanged)
- `market-vis-range52-1600.png`: `of high` sits at the right end of the chip row (at 390 on its own line above the count); fully readable at both widths and explicitly accepted when F-02 closed.
- `market-vis-money-flow-390.png`: the two-line proxy definition sits below the fold (metrics: legend at y≈1396) and is reachable via the visible `↓ scroll` cue; every visible card still prints `(proxy)`, so honesty is preserved.
- The identical visible rows in `market-vis-relvol-ge2-*` and `market-vis-trend-3of3-*` versus their defaults are explained by the data; the chip states genuinely change.
- `STALE` badges on several empty/error PNGs are honest freshness labels, not defects.
- Ellipsized 390 sector labels in `market-vis-sector52-*-390.png` and the partially visible last matrix row in `market-vis-corrmatrix-390.png` are scroller/truncation affordances, not mid-word clipping; neither was re-opened.

## 9. Caps applied / A+ calculus

- **§7.4 "clipped/unreadable 390px labels → max B"** — not triggered: distinct tokens and word-boundary wraps are both in place. Ellipses and word wraps are intentional and readable; metrics show `overflow: 0` on all 70 entries.
- **§7.4 "missing loaded/loading/error/empty/selector state → max B"** — not triggered: F-05 is closed by the honest shared panel-level pair plus `themes-empty` and two independent in-view loading/error pairs (§4).
- **§7.4 ">6 colours matched across columns → max B"** — not triggered: every correlation cell prints its number; colour is redundant. **">6 line series → max C"** — not triggered: no multi-line series.
- **§7.2 missing/unopened/stale evidence → max B** — not triggered: all 70 committed PNGs were opened and re-read at their stated viewport; the manifest head is the declared final UI HEAD and `audit:evidence` passes. Interaction-only aspects (tooltip text, keyboard/focus/hover, motion) are not decodable from static PNGs and this verdict makes no claim about them.
- **§7.4 "A+ = all seven dimensions clean, zero defects and zero suggestions"** — **met**: seven 10s, zero P0, zero P1, zero P2, zero suggestions. No averaging applied.
- **§7.4 grade** — with no cap and no finding of any severity, the honest grade is **A+**. Only A+ ships.

**Required before regrade:** none — there are no defects or suggestions outstanding.

Verifier: final independent visual verifier (read-only; authored no changed file, manifest or PNG).
Screenshots reviewed: all 70 files listed in `docs/screenshots/market-vis/manifest.json`, each at its stated viewport (1600×1000 and 390×844), covering 35 states.
Rubric: First read 10 · Usefulness 10 · Hierarchy/spacing 10 · Chart choice 10 · States 10 · Accessibility 10 · Data honesty 10.

FINAL VERDICT: A+ — SHIP: YES
