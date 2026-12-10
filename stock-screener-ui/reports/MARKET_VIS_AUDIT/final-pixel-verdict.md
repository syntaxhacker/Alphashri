# Market → Vis — FINAL independent pixel verdict

**Role:** independent visual verifier — separate session; authored none of the changed UI, tests, styles, manifest or captures. Read-only on source/tests/PNGs; no build, server, browser session or git command was run.
**Method:** opened and looked at **all 52 PNGs** in `docs/screenshots/market-vis/` (26 states × 1600×1000 and 390×844) with the image tool. Three suspect regions were re-opened as magnified crops in `/tmp/opencode/market-vis-crops/` to settle clipping/overlap questions. `/tmp/opencode/market-vis-final-metrics.json` was read as supporting data only (`overflow: 0`, `violations: []` on every entry); every verdict below comes from what is visible in the pixels.
**Rule sources:** `UI_RULES.md` §7.2–§7.4 (seven dimensions, caps, A+ rule), `docs/SCREENSHOT_EVIDENCE.md` §2–3, and the earlier `pixel-verdict.md` / `source-audit.md` treated as prior history only.
**Scope / HEAD:** `/screener?view=vis`, manifest head `ec244617cc420a60653ddae368bc45d559aa6620`, 26 states, 52 SHA-256 entries.

---

## 1. Closure check on the earlier pixel verdict

| Earlier finding | Closed from pixels? | Exact evidence |
|---|---|---|
| P1-01 Money-flow ring labels overlap at both widths | **CLOSED** | `market-vis-money-flow-1600.png`: labels are now short tokens (`Tech Services`, `Cons Durables`, `Utilities`, `Misc`, `Cons Non-Dur`, `Transport`, `Energy`, `Comm`, `Retail`, `Cons Services`, `Health Services`, `Unclassified`, `Finance`) and no pair crosses in the zoomed ring crop. `market-vis-money-flow-390.png`: only six short tokens are drawn (`Finance`, `Utilities`, `Transport`, `Energy`, `Retail`) with clear gaps; no superimposed cluster. |
| P1-02 Signed money-flow figures lack `proxy` | **CLOSED** | `market-vis-money-flow-1600.png`: every one of the 21 cards prints `inflow (proxy)` / `outflow (proxy)` beside the signed ₹ figure; legend reads `signed turnover (proxy)`, `rail width ∝ signed turnover (proxy) · arrow = direction` and `Signed turnover is Σ(value traded × sign(change)) — a directional proxy, not measured buy/sell flow.` `market-vis-money-flow-390.png`: same qualifier on each visible card and in the bottom note. |
| (brief) no animation / rails carry width + arrowheads / legend says "rail width", not speed / no blended KPI | **SATISFIED STATICALLY** | `market-vis-money-flow-1600.png` and `-390.png`: radial bars have visibly different widths with arrowheads; the legend says `rail width ∝ …`, never `speed`; the centre KPI is `₹1.1LCr SESSION` (a total, not a blended net flow). Motion itself is not observable in a static PNG — graded on the static encoding only, as the brief directs. |
| (brief) all 21 tiles at 1600, no clip | **CLOSED** | `market-vis-money-flow-1600.png`: 21 sector cards counted (Finance … Unclassified), last row fully inside the panel. |
| (brief) 390 ring ≈260px, short labels, 2-column tiles, single cue, first rows visible, no page overflow | **PARTLY CLOSED** | `market-vis-money-flow-390.png`: ring container 260×260 with short labels; cards are 2-column; the first two rows are visible. **But the panel's scroll hint is clipped** — see F-01. |
| P1-03 RSI×ADX duplicated legend thresholds | **CLOSED** | `market-vis-rsi-adx-1600.png` / `-390.png`: legend is exactly `loss ← change → gain · area ∝ √market cap` — no `thresholds:` line. Four in-plot labels (`RSI 50 · weak`, `RSI 70 · overbought`, `ADX 25 · trend`, `ADX 20`) are present with scrims and unclipped at both widths. |
| P1-04 Themes detail-open unreviewed | **CLOSED** | `market-vis-themes-detail-1600.png`: one thin vertical divider between the board and the detail pane; no nested card border. `market-vis-themes-detail-390.png`: one horizontal divider above the detail card, selected row still outlined, board list intact below. |
| P1-05 Missing states / selector variants | **PARTLY CLOSED** | All eight empty states are now present and correct (`market-vis-heatmap-empty-*`, `market-vis-sector-treemap-empty-*`, `market-vis-money-flow-empty-*`, `market-vis-rsi-adx-empty-*`, `market-vis-sector52-empty-*`, `market-vis-sector-period-empty-*`, `market-vis-range52-empty-*`, `market-vis-trend-empty-*`, `market-vis-relvol-empty-*`). Loading/error exist only for themes and correlation; no selector-option captures exist for any view. Still open — see F-05. |
| P2-01 Correlation column headers indistinguishable | **STILL OPEN** | `market-vis-corrmatrix-1600.png`: all ten headers read `NIFTY …`; matrix uses ~490px of the 1172px panel. `market-vis-corrmatrix-390.png`: headers `NIFTY …` / `NIF…` are unidentifiable. |
| P2-02 Range52 crowding / duplicate affordance | **STILL OPEN (worse at 390)** | `market-vis-range52-1600.png`: `of high showing 150 of 3602 · load more` plus a separate `Load more` button. `market-vis-range52-390.png` / `-empty-390.png`: the `of` in `of high` is occluded by the filter chip group — see F-02. |
| P2-03 Sector×period mid-word wraps | **STILL OPEN** | `market-vis-sector-period-390.png`: `Producer Manufacturin g` and `Communicatio ns` break inside words. |
| P2-04 RelVol 1D text colour | **NOT CERTIFIABLE FROM PNGs** | `market-vis-relvol-1600.png` / `-390.png`: 1D numerals are semantic-looking (green/red/grey) but the token cannot be proved from pixels. Not counted as a defect; noted as an unverified static aspect. |
| P2-05 Treemap clamp-note asymmetry | **STILL OPEN (minor)** | `market-vis-heatmap-390.png` shows `saturates past bounds`; `market-vis-sector-treemap-390.png` does not. |

**Every required empty state has the correct message and no blank canvas:** `No stocks to map` (heatmap), `No sector data in the current filter.` (treemap, money flow), `No RSI/ADX data in the current filter.`, `No sector period data.`, `No 52-week breadth data.`, `No 52-week data in the current filter.`, `No moving-average data.`, `No relative-volume data in the current filter.`, `No sector correlation data.` No `undefined`, `NaN` or `-0.0%` appears in any of the 52 PNGs (`0.00%` / `0.0%` values are legitimate zeros).

---

## 2. Per-state table (view · score · P0 · P1 · verdict)

`PASS` = the view-specific checks named in the brief are satisfied by the pixels; it does **not** override the set-wide caps in §5. `PASS (P2)` = checks pass with an open suggestion. `FAIL` = a material P1 blocks this state.

| View / state | Score /10 | P0 | P1 | Verdict |
|---|---:|---:|---:|---|
| Correlation — loaded (`market-vis-corrmatrix-1600/390.png`) | 8 | 0 | 0 | PASS (P2-01) |
| Correlation — empty (`...-empty-1600/390.png`) | 9 | 0 | 0 | PASS |
| Correlation — error (`...-error-1600/390.png`) | 9 | 0 | 0 | PASS |
| Correlation — loading (`...-loading-1600/390.png`) | 9 | 0 | 0 | PASS |
| Heatmap — loaded (`market-vis-heatmap-1600/390.png`) | 9 | 0 | 0 | PASS |
| Heatmap — empty (`...-empty-1600/390.png`) | 9 | 0 | 0 | PASS |
| Money flow — loaded 1600 (`market-vis-money-flow-1600.png`) | 9 | 0 | 0 | PASS |
| Money flow — loaded 390 (`market-vis-money-flow-390.png`) | 6 | 0 | 1 | **FAIL — F-01** |
| Money flow — empty 1600 (`...-empty-1600.png`) | 9 | 0 | 0 | PASS |
| Money flow — empty 390 (`...-empty-390.png`) | 6 | 0 | 1 | **FAIL — F-01** |
| 52-week range — loaded 1600 (`market-vis-range52-1600.png`) | 8 | 0 | 0 | PASS (P2-02) |
| 52-week range — loaded 390 (`market-vis-range52-390.png`) | 6 | 0 | 1 | **FAIL — F-02** |
| 52-week range — empty 1600 (`...-empty-1600.png`) | 8 | 0 | 0 | PASS (P2-02) |
| 52-week range — empty 390 (`...-empty-390.png`) | 6 | 0 | 1 | **FAIL — F-02** |
| Relative volume — loaded (`market-vis-relvol-1600/390.png`) | 8 | 0 | 0 | PASS (P2-04) |
| Relative volume — empty (`...-empty-1600/390.png`) | 9 | 0 | 0 | PASS |
| RSI × ADX — loaded (`market-vis-rsi-adx-1600/390.png`) | 9 | 0 | 0 | PASS |
| RSI × ADX — empty (`...-empty-1600/390.png`) | 9 | 0 | 0 | PASS |
| Sector × period — loaded 1600 (`market-vis-sector-period-1600.png`) | 8 | 0 | 0 | PASS |
| Sector × period — loaded 390 (`market-vis-sector-period-390.png`) | 8 | 0 | 0 | PASS (P2-03) |
| Sector × period — empty (`...-empty-1600/390.png`) | 9 | 0 | 0 | PASS |
| Sector treemap — loaded 1600 (`market-vis-sector-treemap-1600.png`) | 9 | 0 | 0 | PASS |
| Sector treemap — loaded 390 (`market-vis-sector-treemap-390.png`) | 8 | 0 | 0 | PASS (P2-05) |
| Sector treemap — empty (`...-empty-1600/390.png`) | 9 | 0 | 0 | PASS |
| Sector 52W breadth — loaded (`market-vis-sector52-1600/390.png`) | 8 | 0 | 0 | PASS |
| Sector 52W breadth — empty (`...-empty-1600/390.png`) | 9 | 0 | 0 | PASS |
| Themes — loaded (`market-vis-themes-1600/390.png`) | 8 | 0 | 0 | PASS |
| Themes — detail-open (`market-vis-themes-detail-1600/390.png`) | 9 | 0 | 0 | PASS |
| Themes — error (`market-vis-themes-error-1600/390.png`) | 9 | 0 | 0 | PASS |
| Themes — loading (`market-vis-themes-loading-1600/390.png`) | 9 | 0 | 0 | PASS |
| Trend alignment — loaded (`market-vis-trend-1600/390.png`) | 9 | 0 | 0 | PASS |
| Trend alignment — empty (`...-empty-1600/390.png`) | 9 | 0 | 0 | PASS |

**Totals from the pixels: 0 P0 · 3 P1 findings (F-01, F-02, F-05) · 4 P2 findings.** No P1 remains in the "which chart is this / is the data honest" category; the P1s are 390px clipping and missing states.

---

## 3. Seven-dimension scorecard (§7.3)

| Dimension | Score /10 | Evidence that proves the score |
|---|---:|---|
| First read / How to read | **7** | Directly labelled tiles in `market-vis-heatmap-1600.png` (`RELIANCE ₹18.9T`, `HDFCBANK ₹13.4T`), `market-vis-sector-treemap-1600.png` (sector group headings + printed values), `market-vis-themes-1600.png`, `market-vis-range52-1600.png`, `market-vis-trend-1600.png`, `market-vis-relvol-1600.png`, `market-vis-sector-period-1600.png` (every cell printed) and `market-vis-rsi-adx-1600.png` (four in-plot labels). Money-flow ring labels are now short and non-overlapping at both widths. Docked for the indistinguishable `NIFTY …` column headers in `market-vis-corrmatrix-1600/390.png` and the occluded `of high` label in `market-vis-range52-390.png`. |
| Usefulness | **8** | Real symbols, sample sizes, units and as-of stamps throughout (`3,602 stocks`, `20 sectors · 3602 stocks`, `n = 91`, `showing 150 of 3602`, `as of 11:47`, `₹13.4T`, `3602 stocks · 21 sectors`). Money flow's proxy caveat is explicit. No BUY/forecast callouts. Docked for the truncated money-flow scroll hint at 390. |
| Hierarchy & spacing | **7** | Consistent 8pt rhythm, one border per section, charts fill their panels, bounded toolbar rows at 390. Docked for F-01 (`market-vis-money-flow-390.png` header), F-02 (`market-vis-range52-390.png` filter row), and the mid-word wraps in `market-vis-sector-period-390.png`. |
| Chart choice | **8** | ECharts scatter for RSI×ADX with area ∝ √cap; treemaps for cap-weighted maps; printed-number matrix for correlation; radial rail chart for signed turnover — each defensible. No 10-line bump chart; every correlation cell prints its value, so no colour memory is required. |
| States | **6** | Loaded + empty at both widths for all ten views; loading/error at both widths for themes and correlation; themes detail-open at both widths. Correct empty messages, no blank canvases. **Capped:** no loading/error captures for heatmap, treemap, money flow, RSI×ADX, sector52 or sector×period, and only the default selector option is captured for every view (F-05). |
| Accessibility | **7** | Contrast scrims behind printed values and RSI labels; `Scroll horizontally →` cue present once per matrix scroller; `Refresh` / `Retry` buttons; semantic text alongside colour in every list. Keyboard/focus/hover and the relvol 1D text token cannot be exercised from static PNGs. Docked for the indistinguishable correlation column headers (colour/position-only column identity) and the occluded `of` at 390. |
| Data honesty | **9** | Units, denominators, `n`, as-of and coverage warnings throughout (`position in range, not gain/loss`, `correlation, not gain/loss`, `−1 inverse · +1 co-movement`, `STALE`, `Coverage: Low field coverage …`, `reference line at 2x`). Money flow now qualifies every signed figure as a proxy and states it is not measured buy/sell flow. |

**No dimension is certified at A+.** `States` is capped at B by §7.4; the three P1 and four P2 findings keep the remaining six below A+.

---

## 4. Findings (exact PNG filename + what I saw)

### P1 — material

- **F-01 · Money-flow 390 scroll hint is clipped at the panel edge.**
  - `market-vis-money-flow-390.png`: the header line reads `Money flow  21 sectors · 3602 stocks · ↓ scroll H` and the text is cut at the right boundary — the magnified crop (`mf390-header.png`) shows `H` sliced by the panel edge and the rest of the hint missing.
  - `market-vis-money-flow-empty-390.png`: the same header reads `0 sectors · 4 stocks · ↓ scroll Hover o…`, again cut at the edge.
  - The panel has exactly one cue, so there is no duplicate; the defect is that the cue's label is clipped. Required: shorten the hint or let it wrap inside the 358px panel, then recapture both 390 states.

- **F-02 · Range52 `of high` label is occluded at 390.**
  - `market-vis-range52-390.png` and `market-vis-range52-empty-390.png`: the filter row renders `52-week range [All | within 2% | within 5% | within 10%] high` — the `of` in `of high` is hidden behind the last chip. The magnified crops (`r52-390-filters.png`, `r52e-390-filters.png`) confirm the chip group overlaps the prefix; the full descriptor of the `Pos` column is therefore unreadable.
  - Required: let `of high` wrap to its own line or shorten the chips at ≤390px, then recapture both 390 states.

- **F-05 · Set-wide missing loading/error and selector-option states (reopened from the earlier verdict).**
  - Loading and error exist only for themes (`market-vis-themes-loading-*`, `market-vis-themes-error-*`) and correlation (`market-vis-corrmatrix-loading-*`, `market-vis-corrmatrix-error-*`). `market-vis-heatmap-*`, `market-vis-sector-treemap-*`, `market-vis-money-flow-*`, `market-vis-rsi-adx-*`, `market-vis-sector52-*`, `market-vis-sector-period-*`, `market-vis-range52-*`, `market-vis-trend-*` and `market-vis-relvol-*` have loaded (+ empty) only.
  - Every capture shows one selector value only: `Size by Market Cap`, `Period 1D`, range52 `All`, trend `All`, relvol `All`, sector52 `Near high`, theme `Period 1D`. No capture exercises a second option of any selector, and no in-flight market-switch capture exists for correlation.
  - Required: capture loading/error where the live app can produce them and at least one non-default option per selector at both widths (or record an explicit, evidenced reason a state is not producible).

### P2 — suggestions (still fail A+ under §7.4)

- **F-03 · Correlation column headers are indistinguishable.** `market-vis-corrmatrix-1600.png` shows ten headers all rendered `NIFTY …`; `market-vis-corrmatrix-390.png` shows `NIFTY …` / `NIF…`. Rows are named (`NIFTY 50`, `NIFTY BANK`, …) but columns cannot be identified without hover. The matrix also occupies only ~490px of the 1172px panel at 1600.
- **F-04 · Duplicate reveal affordance and mid-word wraps.** `market-vis-range52-1600.png` and `market-vis-range52-390.png` show both `load more` inside the count and a separate `Load more` button. `market-vis-sector-period-390.png` wraps `Producer Manufacturin g` and `Communicatio ns` inside words, and `Consumer Non-Durables` at the hyphen.
- **F-06 · Treemap clamp-note asymmetry.** `market-vis-heatmap-390.png` prints `saturates past bounds`; `market-vis-sector-treemap-390.png` does not. Minor responsive inconsistency.
- **F-07 · RelVol 1D text token not decidable from pixels.** `market-vis-relvol-1600.png` / `-390.png`: the 1D numerals look semantic (green/red/grey), but a static PNG cannot prove the text path is not the magnitude ramp. Listed as an observation, not counted as a defect.

---

## 5. Caps applied / A+ calculus

- **§7.4 "clipped/unreadable 390px labels → max B"** — triggered by F-01 (`market-vis-money-flow-390.png`, `market-vis-money-flow-empty-390.png`) and F-02 (`market-vis-range52-390.png`, `market-vis-range52-empty-390.png`).
- **§7.4 "missing loaded/loading/error/empty/selector state → max B"** — triggered by F-05.
- **§7.4 "A+ = all seven dimensions clean, zero defects and zero suggestions"** — not met: 3 P1 + 4 P2 remain, and no dimension scored 10.
- **§7.2 "missing/unopened/unreviewed evidence → max B"** — triggered by F-05; interaction-only aspects (keyboard/focus/hover, relvol text token) are unreviewable from static PNGs.
- **No max-C cap applies:** no >6-line hierarchy failure, no >6-colour memory matrix needing cross-column matching (every correlation cell prints its value), and no misleading/unreadable frame. No P0 was seen.
- Honest grade is therefore **B (capped)**, which is a FAIL for commit/PR under §7.4. A+ cannot be awarded to compensate for the closed findings.

**Required before regrade:** (1) fix and recapture F-01 at 390 (loaded + empty); (2) fix and recapture F-02 at 390 (loaded + empty); (3) fill F-05 (loading/error for the six remaining views and at least one alternate selector option per view at both widths, with an evidenced exception for any state the app cannot produce); then (4) clear F-03/F-04/F-06 suggestions, since A+ requires zero suggestions; (5) fresh independent read-back of every recaptured PNG. No commit, push or PR may record A+ before that.

---

## 6. Verdict

**Grade: B (capped) — NOT A+. SHIP: NO.**
Verifier: final independent pixel verifier (read-only; authored no changed files, manifest or PNGs).
Scope + HEAD: `ec244617cc420a60653ddae368bc45d559aa6620` · `/screener?view=vis` · 26 states · 52 PNGs, all opened.
Rubric: First read 7 · Usefulness 8 · Hierarchy/spacing 7 · Chart choice 8 · States 6 · Accessibility 7 · Data honesty 9.

FINAL VERDICT: NOT A+ — SHIP: NO
