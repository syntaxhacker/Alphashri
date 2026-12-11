# Market → Vis — FINAL independent visual verdict (64-PNG evidence set)

**Role:** independent visual verifier — separate session; authored none of the changed UI, styles, configs, tests, manifest or PNGs. Read-only on the repo: no source/test/PNG/manifest/git edit, no server, no build, no browser session was run.
**Method:** opened and looked at **all 64 PNGs** in `docs/screenshots/market-vis/` (32 states × 1600×1000 and 390×844). Three suspect 390 legends were additionally magnified 3× into `/tmp/opencode/crop-*.png` (derivative copies only; originals untouched) to settle the `≥` glyph and clamp-note question. `/tmp/opencode/market-vis-64-metrics.json` and the manifest were read as supporting data (`overflow: 0`, `violations: []` on every entry); every defect below comes from what is visible in the pixels.
**Rule source:** `UI_RULES.md` §7.2–§7.4 (seven dimensions, caps, **zero-defect/zero-suggestion A+**, no averaging). `reports/MARKET_VIS_AUDIT/{source-audit,pixel-verdict,final-pixel-verdict}.md` were treated as history only.
**Scope + HEAD:** manifest head `ec244617cc420a60653ddae368bc45d559aa6620` · `/screener?view=vis` · 32 states · 64 PNGs · `source: mixed-live-and-route-mocks` · `configIsolated: true`.

---

## 1. How to read (§7.3 — one sentence per chart)

- **Heatmap** — "Tile area = market cap (or the selected size metric), tile colour = position in the 52-week range; the largest names sit top-left." — naive first read: checked.
- **Sector treemap** — "Each sector is a block sized by market cap; its coloured tiles are stocks by 52-week range position and dark blocks print member counts." — naive first read: checked at 1600; at 390 the `position in range, not gain/loss` descriptor is missing (P2-04).
- **Money flow** — "Each sector is a radial arc whose rail width is the signed-turnover proxy and whose arrow is direction; the cards print the signed proxy figures and median change." — naive first read: checked (ring labels are short and non-overlapping; values are printed).
- **Themes** — "Rows are themes ranked by period change (1D or 1W); bar length is |change|, H/L are shares near highs/lows, and the detail pane lists members." — naive first read: checked.
- **52-week range** — "The histogram shows where the universe sits in its 52-week range; the list names stocks nearest the high with distance to high and position." — naive first read: checked.
- **Sector 52W breadth** — "Sectors are ranked by the share of their names near a 52-week high (or near a low); bar length is that share." — naive first read: checked.
- **RSI × ADX** — "Each square is a stock at (RSI, ADX), colour is 1D change and area is √market cap; dashed rules are the 50/70 and 20/25 thresholds." — naive first read: checked (all four thresholds are printed in-plot).
- **Trend alignment** — "Names are sorted by moving-average alignment then 1D change; green/red dots count MAs above/below price." — naive first read: checked.
- **Relative volume** — "Names are ranked by today's volume multiple; the dot is read against the 2× reference and the 1D column prints change." — naive first read: checked.
- **Sector × period** — "Rows are sectors, columns are 1D/1W/1M; each printed number and cell colour is the median change, n is quoted names." — naive first read: checked at 1600; at 390 two row labels split inside words (P2-03).
- **Correlation** — "This is a 10×10 sector correlation matrix; each printed number/colour is correlation, −1 inverse and +1 co-movement." — naive first read: **direction checked, column identity fails** — all ten headers read `NIFTY …` (P2-01).

---

## 2. Verification of the previously closed findings (from pixels)

| Previously closed item | Now closed? | Exact evidence |
|---|---|---|
| Money-flow `proxy` on every signed figure | **CLOSED** | `market-vis-money-flow-1600.png`: all 21 cards print `inflow (proxy)` / `outflow (proxy)` beside signed ₹ figures; legend: `loss ← change → gain · inflow · outflow`, `arc radius ∝ turnover · rail width ∝ signed turnover (proxy) · arrow = direction`, `Signed turnover is Σ(value traded × sign(change)) — a directional proxy, not measured buy/sell flow.` `market-vis-money-flow-390.png` and `market-vis-money-flow-empty-390.png`: every visible card carries `(proxy)`. |
| No blended KPI | **CLOSED** | `market-vis-money-flow-1600.png` / `-390.png`: centre reads `₹1.1LCr SESSION` (a session total), not a net/blended flow. |
| Static rails, width + arrow, no speed claim | **SATISFIED (static)** | Both money-flow PNGs: rails have visibly different widths and arrowheads; legend says `rail width ∝ …`, never `speed`. Motion itself is not observable in a PNG. |
| 21 tiles at 1600 | **CLOSED** | `market-vis-money-flow-1600.png`: 21 sector cards counted (Finance … Unclassified), last row fully inside the panel. |
| 260px ring at 390, one cue, no clipped header | **CLOSED** | `market-vis-money-flow-390.png`: 260×260 ring with short labels (`Finance`, `Utilities`, `Transport`, `Retail`, `Energy`) and no overlap; header reads `Money flow  21 sectors · 3602 stocks · ↓ scroll` with the cue complete inside the 358px panel. `market-vis-money-flow-empty-390.png`: `0 sectors · 4 stocks · ↓ scroll` complete. The earlier F-01 clip is gone. |
| RSI legend no duplicated thresholds | **CLOSED** | `market-vis-rsi-adx-1600.png` / `-390.png`: legend is exactly `loss ← change → gain · area ∝ √market cap`; four in-plot labels (`RSI 50 · weak`, `RSI 70 · overbought`, `ADX 25 · trend`, `ADX 20`) with scrims, none clipped. |
| Themes detail-open border/divider | **CLOSED** | `market-vis-themes-detail-1600.png`: one thin vertical divider between board and detail pane, selected row outlined. `market-vis-themes-detail-390.png`: one horizontal divider above the detail card, board intact below; no nested bordered card. |
| All empty states show real messages, no blank canvas, no `undefined`/`NaN`/`-0.0%` | **CLOSED** | `No stocks to map` (heatmap), `No sector data in the current filter.` (treemap, money flow), `No sector correlation data.`, `No RSI/ADX data in the current filter.`, `No 52-week breadth data.`, `No 52-week data in the current filter.`, `No moving-average data.`, `No relative-volume data in the current filter.`, `No sector period data.` Error states: `Sector correlation request failed (503)` + `Retry`, `Deliberate evidence mock` + `Retry`. No `undefined`, `NaN` or `-0.0%` in any of the 64 PNGs (the `0.00%` / `0.0%` values are legitimate zeros). |
| Every 390 label unclipped | **CLOSED for glyph clipping** | No label is cut mid-character at 390. Ellipses (`Health Technolo…`, `NIFTY …`) and word wraps are intentional; the three remaining 390 issues are indistinguishability (P2-01), mid-word splits (P2-03) and an omitted note (P2-04). The earlier F-02 `of high` occlusion is closed: `market-vis-range52-390.png` / `-empty-390.png` now put `of high` on its own line, fully readable. |

## 3. Verification of the six new selector states (genuine change, not a renamed default)

| State | Verdict | Exact evidence |
|---|---|---|
| `heatmap-size-relvol` | **GENUINE** | `market-vis-heatmap-size-relvol-1600.png` / `-390.png`: `Size by Rel Volume` active; count changes `3602 stocks` → `3587 stocks`; tiles are completely redistributed (ELMDIV `1961.4x`, DODLA `240.5x`); legend `Rel Volume … 0.0x ≥ 2.5x≥`. |
| `themes-period-1w` | **GENUINE** | `market-vis-themes-period-1w-1600.png` / `-390.png`: `Period 1W` active; legend `bar = 1W change · length = |change|`; values/order change (Sugar & Ethanol `+6.10%` vs `+4.92%`, CDMO/CRDMO rises to 3rd, Private Banks enters). |
| `range52-within5` | **GENUINE** | `market-vis-range52-within5-1600.png` / `-390.png`: `within 5%` chip active; `337 stocks · median 89%` vs `3598 stocks · median 36%`; count `150 of 337`; histogram shifted to the high end. |
| `sector52-near-low` | **GENUINE** | `market-vis-sector52-near-low-1600.png` / `-390.png`: `Near low` chip active; bars turn red and values change (Miscellaneous `28.5%` vs `41.7%`, Communications `33.3%` vs `11.1%`). |
| `relvol-ge2` | **GENUINE (chip)** | `market-vis-relvol-ge2-1600.png` / `-390.png`: `≥2×` chip highlighted and `All` de-highlighted. Visible rows are the same as the `All` default because the top 50 by relative volume are all ≥2× — a data outcome, not a fake capture; caption still `showing 50 of 50`. |
| `trend-3of3` | **GENUINE (chip)** | `market-vis-trend-3of3-1600.png` / `-390.png`: `3/3` chip highlighted and `All` de-highlighted. Visible rows match the default because the top-150 default rows are already all `3/3` — same benign coincidence as above. |

---

## 4. Per-view table

`PASS` = the view-specific checks named in the brief are satisfied by the pixels; it does **not** override the set-wide caps in §6. `PASS (P2)` = a suggestion remains open. `FAIL` = a P1 blocks this view.

| View · states captured | Score /10 | P0 | P1 | P2 | Verdict |
|---|---:|---:|---:|---:|---|
| Correlation — `corrmatrix`, `-empty`, `-error`, `-loading` × 1600/390 (8 PNGs) | 7 | 0 | 0 | 1 | PASS (P2-01) |
| Heatmap — `heatmap`, `-empty`, `-size-relvol` × 2 (6) | 9 | 0 | 0 | 0 | PASS |
| Money flow — `money-flow`, `-empty` × 2 (4) | 9 | 0 | 0 | 0 | PASS |
| 52-week range — `range52`, `-empty`, `-within5` × 2 (6) | 8 | 0 | 0 | 1 | PASS (P2-02) |
| Relative volume — `relvol`, `-empty`, `-ge2` × 2 (6) | 8 | 0 | 0 | 0 | PASS |
| RSI × ADX — `rsi-adx`, `-empty` × 2 (4) | 9 | 0 | 0 | 0 | PASS |
| Sector × period — `sector-period`, `-empty` × 2 (4) | 7 | 0 | 0 | 1 | PASS (P2-03) |
| Sector treemap — `sector-treemap`, `-empty` × 2 (4) | 8 | 0 | 0 | 1 | PASS (P2-04) |
| Sector 52W breadth — `sector52`, `-empty`, `-near-low` × 2 (6) | 9 | 0 | 0 | 0 | PASS |
| Themes — `themes`, `-detail`, `-error`, `-loading`, `-period-1w` × 2 (10) | 9 | 0 | 0 | 0 | PASS |
| Trend alignment — `trend`, `-empty`, `-3of3` × 2 (6) | 8 | 0 | 0 | 0 | PASS |
| **Set-wide state coverage** | **7** | 0 | 1 (F-05 carried over) | 0 | **FAIL → max B** |

**Totals from the pixels: 0 P0 · 1 carried-over P1 (partly closed) · 4 P2 (all four still open).** No P0 was seen: no crash, blank canvas, fabricated value or misleading frame.

---

## 5. Seven-dimension scorecard (§7.3)

| Dimension | Score /10 | Evidence that proves the score |
|---|---:|---|
| First read / How to read | **7** | Direct values in heatmap (`RELIANCE ₹18.9T`), treemap (sector headings + counts), money-flow cards, themes (`+4.92% 8 · 8/0 H 13% · L 0%`), range52 (`0.0% to high 100%`), sector52, RSI×ADX in-plot labels, trend (`3/3` + dots), relvol (`1961.4x`, `+2.12%`), sector×period printed cells. Docked for the indistinguishable `NIFTY …` column headers (P2-01) and `Manufacturin g` / `Communicatio ns` (P2-03). |
| Usefulness | **8** | Real symbols, units, denominators and as-of/coverage stamps throughout (`3,602 stocks`, `20 sectors · 3602 stocks`, `n = 91`, `showing 150 of 3602`, `as of 12:37`, `₹1.1LCr SESSION`, `Coverage: Low field coverage …`). Money-flow's proxy caveat explicit. No BUY/forecast calls. Docked for the duplicate reveal affordance (P2-02). |
| Hierarchy & spacing | **7** | Consistent 8pt rhythm, one border per section, charts fill their panels, bounded toolbar rows at 390, themes detail has one divider. Docked for P2-03 mid-word wraps, P2-04 omitted legend descriptor and P2-02 duplicate control. |
| Chart choice | **8** | ECharts scatter for RSI×ADX with area ∝ √cap, treemaps for cap-weighted maps, printed-number matrix for correlation, radial rail chart for signed turnover — each defensible; no >6-line series and no colour-memory matrix (every correlation cell prints its number). |
| States | **7** | Loaded + empty at both widths for nine views; themes error/empty via `Deliberate evidence mock`; loading/error for themes and correlation; themes detail-open; six genuine selector alternates. **Capped at B:** no loading/error captures for heatmap, treemap, money flow, RSI×ADX, sector52, sector×period, range52, trend or relvol, and no `themes-empty` PNG (F-05, carried over). |
| Accessibility | **7** | Contrast scrims behind printed values and RSI labels; exactly one `Scroll horizontally →` cue per matrix scroller; `↓ scroll` cue on money-flow 390; `Refresh` / `Retry` buttons; semantic text beside colour in every list. Keyboard/focus/hover cannot be exercised from static PNGs. Docked for position-only column identity (P2-01) and the broken row labels (P2-03). |
| Data honesty | **8** | Units, denominators, `n`, as-of and coverage warnings (`position in range, not gain/loss`, `correlation, not gain/loss`, `−1 inverse · +1 co-movement`, `STALE`, `saturates past bounds` at 1600, money-flow proxy definition). Docked because `market-vis-sector-treemap-390.png` omits the `position in range, not gain/loss` descriptor that `market-vis-heatmap-390.png` retains (P2-04). |

**No dimension is certified at A+**, and no averaging is applied.

---

## 6. Findings (exact PNG filename + what I saw)

### P1 — carried over from the previous round, still partly open

- **F-05 · Loading/error state coverage is still incomplete across the set.**
  - Present: `market-vis-themes-loading-1600/390.png`, `market-vis-themes-error-1600/390.png`, `market-vis-corrmatrix-loading-1600/390.png`, `market-vis-corrmatrix-error-1600/390.png`.
  - Absent from the 64-PNG folder: `market-vis-heatmap-loading-*`, `market-vis-sector-treemap-loading-*`, `market-vis-money-flow-loading-*`, `market-vis-rsi-adx-loading-*`, `market-vis-sector52-loading-*`, `market-vis-sector-period-loading-*`, `market-vis-range52-loading-*`, `market-vis-trend-loading-*`, `market-vis-relvol-loading-*` (and their `-error-*` counterparts), plus `market-vis-themes-empty-*`.
  - The six new selector states close the alternate-option half of F-05; the loading/error half does not. The manifest records no evidenced reason that these states are unproducible. §7.4 "missing loaded/loading/error/empty/selector state → max B" therefore still applies.

### P2 — suggestions; each one still fails A+ under §7.4

- **P2-01 · Correlation column headers remain indistinguishable.**
  - `market-vis-corrmatrix-1600.png`: all ten headers render `NIFTY ...`; rows are named (`NIFTY 50`, `NIFTY BANK`, …) but columns cannot be identified without hover. The matrix also occupies only ~490px of the 1172px panel.
  - `market-vis-corrmatrix-390.png`: headers read `NIFTY ... NIFTY ... NIFTY I NIFTY ... NIFT` and are cut by the scrollport. Required: unique short header tokens and wider/scrollable columns.

- **P2-02 · Duplicate `load more` affordance.**
  - `market-vis-range52-1600.png` and `market-vis-range52-390.png`: count line reads `showing 150 of 3602 · load more` **and** a separate `Load more` button sits at the right. Same duplicate in `market-vis-range52-within5-1600.png` / `-390.png` (`showing 150 of 337 · load more` + `Load more`). Required: one reveal affordance, not two. (The earlier F-02 `of high` occlusion is genuinely fixed — it now wraps to its own line.)

- **P2-03 · Mid-word wraps in sector × period at 390.**
  - `market-vis-sector-period-390.png`: `Producer Manufacturin g` and `Communicatio ns` split inside words; `Consumer Non-Durables` wraps at its hyphen (acceptable). `market-vis-sector-period-1600.png` is clean, and both `-empty` PNGs show `No sector period data.` with the `median by sector · n = quoted names` denominator note intact. Required: shorten the labels or force whole-word wrapping below 390px.

- **P2-04 · 390 legend asymmetry is still open, but its manifestation changed.**
  - Earlier claim that `market-vis-heatmap-390.png` shows `saturates past bounds` while `market-vis-sector-treemap-390.png` does **not** is no longer true: 3× magnified crops show the trailing glyph is `≥` (`₹42.2B≥`), and **neither** 390 legend prints `saturates past bounds` (both 1600 legends do: `saturates past bounds`).
  - A real asymmetry remains: `market-vis-heatmap-390.png` prints `Market Cap low → high · position in range, not gain/loss` on line 1 and `− [red] [green] ₹42.2B≥` on line 2; `market-vis-sector-treemap-390.png` prints only `Market Cap [red] − [green] ₹42.2B≥` — it drops both `low → high` and the `position in range, not gain/loss` caveat. `market-vis-heatmap-size-relvol-390.png` keeps the full descriptor. Required: render the same legend text in both treemap and heatmap at 390.

### Observations, not counted as defects

- `market-vis-relvol-1600/390.png`: 1D numerals look semantic (green/red/grey), but the exact text token cannot be decided from pixels alone.
- The identical visible rows in `market-vis-relvol-ge2-*` and `market-vis-trend-3of3-*` versus their defaults are explained by the data (all top-50/top-150 rows already satisfy the filter); the chip state genuinely changes.

---

## 7. Caps applied / A+ calculus

- **§7.4 "clipped/unreadable 390px labels → max B"** — triggered by P2-01 (`market-vis-corrmatrix-390.png`: headers reduced to indistinguishable `NIFTY …` / `NIFT`) and P2-03 (`market-vis-sector-period-390.png`: splits inside words).
- **§7.4 "missing loaded/loading/error/empty/selector state → max B"** — triggered by F-05 (no loading/error captures for nine views; no `themes-empty` PNG).
- **§7.2 "missing, unopened or unreviewed evidence → max B"** — triggered by F-05; interaction-only aspects (keyboard/focus/hover, motion, exact text tokens) are unreviewable from static PNGs, so this verdict covers the static encoding only.
- **§7.4 "A+ = all seven dimensions clean, zero defects and zero suggestions"** — not met: 1 P1 + 4 P2 remain, and no dimension scored 10. There is no "strong overall" and no averaging.
- **No max-C cap applies:** no >6-line series hierarchy failure, no >6-colour matrix requiring cross-column matching (every correlation cell prints its value), no misleading or unreadable frame, no P0.
- Honest grade is therefore **B (capped) — FAIL for commit/PR**. A+ cannot be awarded to compensate for the closed findings.

**Required before regrade:** (1) close P2-01 with unique column tokens at both widths; (2) close P2-02 by removing one of the two reveal affordances; (3) close P2-03 by preventing mid-word splits at 390; (4) close P2-04 by showing the same legend descriptor in the treemap at 390 (and decide explicitly whether the clamp note should appear at 390 in both); (5) close F-05 with loading/error captures where the app can produce them, or an evidenced exception in the manifest; then (6) recapture only the affected states and re-read every replacement PNG before a new independent verdict. No commit, push or PR may record A+ before that.

Verifier: final independent visual verifier (read-only; authored no changed file, manifest or PNG).
Screenshots reviewed: all 64 files listed in `docs/screenshots/market-vis/manifest.json`, each at its stated viewport (1600×1000 loaded/empty/error/loading/selector states; 390×844 equivalents).
Rubric: First read 7 · Usefulness 8 · Hierarchy/spacing 7 · Chart choice 8 · States 7 (capped B) · Accessibility 7 · Data honesty 8.

FINAL VERDICT: NOT A+ — SHIP: NO
