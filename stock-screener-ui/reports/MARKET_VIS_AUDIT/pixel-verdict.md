# Market → Vis — independent PIXEL verdict (final evidence set)

**Role:** independent visual verifier — separate session, authored none of the changed files, read-only on source/tests/CSS/configs/PNGs. No build, server, browser session or git command was run.
**Method:** opened and looked at **all 38 PNGs** in `docs/screenshots/market-vis/` with the image tool (1600×1000 and 390×844). `/tmp/opencode/market-vis-final-metrics.json` was read as supporting data only — every verdict below comes from what is actually visible in the pixels. Rule sources: `UI_RULES.md` §7.2–§7.4, `docs/SCREENSHOT_EVIDENCE.md` §2–3, `docs/UX_PRINCIPLES.md`, and the 17 P1s in `reports/MARKET_VIS_AUDIT/source-audit.md`.

**Money-flow PNGs graded (explicit):** `docs/screenshots/market-vis/market-vis-money-flow-1600.png` and `docs/screenshots/market-vis/market-vis-money-flow-390.png`. These were the only two money-flow files in the folder at review time; no replacement capture from the parallel ring-label lane was present.

---

## 1. How to read (§7.3, one sentence per chart)

- **Heatmap / sector treemap** — "Tile area = market cap, tile colour = position in the 52-week range; the largest names sit top-left." — naive first read: checked.
- **Money flow** — "Each sector is a radial arc whose fill is median change, radius is turnover, and inner rail direction is the signed-flow proxy; the cards print the signed figures." — naive first read: **needs the legend and is still ambiguous where ring labels collide** (fail).
- **Themes** — "Rows are themes ranked by 1D change; bar length is |change| and H/L is the share of members near highs/lows." — naive first read: checked.
- **52-week range** — "The histogram shows where the universe sits in its 52-week range; the list names the stocks nearest the high with their distance." — naive first read: checked.
- **Sector 52W breadth** — "Sectors are ranked by the share of their names near a 52-week high; bar length is that share." — naive first read: checked.
- **RSI × ADX** — "Each square is a stock at (RSI, ADX), colour is 1D change and area is √market cap; dashed rules are the 50/70 and 20/25 thresholds." — naive first read: checked.
- **Trend alignment** — "Names are sorted by moving-average alignment then 1D change; green dots count the MAs above price." — naive first read: checked.
- **Relative volume** — "Names are ranked by today's volume multiple; the dot on each track is read against the 2× reference." — naive first read: checked.
- **Sector × period** — "Rows are sectors, columns are 1D/1W/1M; the printed number and cell colour are the median change, n is quoted names." — naive first read: checked.
- **Correlation** — "This is a 10×10 sector correlation matrix; each printed number/colour is correlation, −1 inverse and +1 co-movement." — naive first read: checked for direction, **column headers are indistinguishable** (see P2-01).

---

## 2. Per-view table

`PASS` in the verdict column means the **view-specific checks named in the brief are satisfied by the pixels**. It does **not** mean A+ for the set — the global caps in §5 still block every view from shipping.

| View | Score /10 | P0 | P1 | Verdict |
|---|---:|---:|---:|---|
| Heatmap (`market-vis-heatmap-1600/390.png`) | 9 | 0 | 0 | PASS |
| Money flow (`market-vis-money-flow-1600/390.png`) | 4 | 0 | 2 | **FAIL — blocking P1** |
| Themes (`market-vis-themes-1600/390.png` + loading/error ×2) | 8 | 0 | 1 | FAIL (detail-card border unreviewed) |
| 52-week range (`market-vis-range52-1600/390.png` + empty ×2) | 9 | 0 | 0 | PASS |
| Sector 52W breadth (`market-vis-sector52-1600/390.png`) | 7 | 0 | 0 | PASS |
| RSI × ADX (`market-vis-rsi-adx-1600/390.png`) | 7 | 0 | 1 | FAIL (duplicated thresholds) |
| Trend alignment (`market-vis-trend-1600/390.png` + empty ×2) | 9 | 0 | 0 | PASS |
| Relative volume (`market-vis-relvol-1600/390.png` + empty ×2) | 8 | 0 | 0 | PASS |
| Sector × period (`market-vis-sector-period-1600/390.png`) | 8 | 0 | 0 | PASS |
| Sector treemap (`market-vis-sector-treemap-1600/390.png`) | 8 | 0 | 0 | PASS |
| Correlation (`market-vis-corrmatrix-*` ×8) | 8 | 0 | 0 | PASS on named checks; P2 column headers |
| Shared loading/error/empty states (themes + correlation) | 8 | 0 | 0 | PASS |

**Totals from the pixels: 0 P0 · 4 P1 · 5 P2.** The source-level B's 17 P1s are **mostly closed in the pixels** — see §6 for the per-P1 disposition.

---

## 3. Seven-dimension scorecard

| §7.3 dimension | Score /10 | Evidence that proves the score |
|---|---:|---|
| First read / How to read | **5** | Direct labels present in heatmap (`RELIANCE ₹18.9T`, `HDFCBANK ₹13.4T`), themes, range52, trend, relvol, sector×period (every cell printed), RSI×ADX (in-plot threshold labels with scrims). Fails on money flow: ring labels are superimposed at both widths, so the reader cannot name the sectors without hovering; correlation column headers are all `NIFTY …`. |
| Usefulness | **8** | Real research questions answered with real symbols and values; sample sizes and units shown (`3602 stocks`, `20 sectors · 3602 stocks`, `n = 91`, `3598 stocks · median 36%`, `as of 10:18`, `₹13.4T`, `₹27.6KCr`). No BUY/forecast callouts. Docked for the unqualified signed-flow figures in money flow. |
| Hierarchy & spacing | **7** | Consistent 8pt rhythm, one border per section, charts fill their panels; toolbar is two bounded rows at 390 with a visible scroll cue. Docked for money-flow crowding, `Producer Manufacturin g` / `Communicatio ns` mid-word wraps in `market-vis-sector-period-390.png`, and the cramped `of high` token in `market-vis-range52-390.png`. |
| Chart choice | **8** | ECharts scatter for RSI×ADX, treemap for cap-weighted maps, printed-number matrix for correlation, custom radial for sector flow — each is defensible; no 10-line bump chart, no >6-colour memory matrix (cell values are printed). |
| States | **4** | Themes and correlation have loaded/loading/error/empty at both widths with the state's own signal primary; range52/trend/relvol have loaded + empty. **Capped:** heatmap, sector treemap, RSI×ADX, money flow, sector52 and sector×period have no loading/error/empty capture, and every view shows only its default selector option. §7.2/§7.4 → **max B**. |
| Accessibility | **5** | Visible contrast aids are present (scrims behind correlation/heatmap numbers and RSI threshold labels, `scroll horizontally →` cues, `Refresh`/`Retry` buttons). Static PNGs cannot exercise keyboard/focus/hover titles, so those aspects are unreviewed; the unqualified colour encoding in money flow and the indistinguishable correlation column headers also fail the "no colour-only meaning" intent. |
| Data honesty | **6** | Strong denominators and caveats (`showing 150 of 3602 · load more`, `median by sector · n = quoted names`, `position in range, not gain/loss`, `correlation, not gain/loss`, `−1 inverse · +1 co-movement`, `as of`, `STALE` badge). Fails on money flow: signed `inflow/outflow` figures carry **no visible `proxy` qualifier** at either width. |

**No dimension is certified at A+.** States is explicitly capped at B; First read and Data honesty are capped by the blocking findings below; the remaining four are not certifiable while the set has missing states and four open P1s.

---

## 4. Findings (PNG filename + what I actually saw)

### P1 — blocking

1. **P1-01 · Money-flow ring labels overlap at both widths (the known open item).**
   - `market-vis-money-flow-1600.png`: near the top of the ring the rotated labels `Electronic Tech`, `Health Tech` and `Construction` cross one another; on the left `Tech Services` and `Producer Mfg` crowd into the same band.
   - `market-vis-money-flow-390.png`: the top cluster `Electronic Tech` / `Health Tech` / `Utilities` / `Construction` is visibly superimposed, and the lower-right `Ind Services` / `Cons Services` / `Retail` labels run together.
   - Per the brief this stays a blocking P1 **until replacement PNGs are in the folder**. Required: landing of the parallel lane's fix, recapture of both files, and a fresh read-back.

2. **P1-02 · The signed money-flow figures have no visible `proxy` qualifier.**
   - `market-vis-money-flow-1600.png` and `market-vis-money-flow-390.png`: the sector cards read `0.00% / outflow −₹9.6KCr / turnover ₹27.6KCr`, `+0.57% / inflow +₹5.8KCr / turnover ₹13.3KCr`, `−0.13% / inflow +₹3KCr / turnover ₹4.9KCr` etc. The word `proxy` does not appear on any signed figure or in the `Sector heatmap · median change · same order as the ring (turnover desc)` legend. If it exists only in a hover `title`, that is not visible evidence. Required: render the qualifier on every signed figure.

3. **P1-03 · RSI × ADX thresholds are duplicated in the legend.**
   - `market-vis-rsi-adx-1600.png`: the four in-plot labels `RSI 50 · weak`, `RSI 70 · overbought`, `ADX 25 · trend`, `ADX 20` are all correct with scrims and clear of the x ticks, but the bottom legend reprints `thresholds: RSI 50/70 · ADX 20/25`.
   - `market-vis-rsi-adx-390.png`: the second legend line repeats the same `thresholds: RSI 50/70 · ADX 20/25`.
   - The brief requires **no duplicated legend thresholds**; source P1-04 demanded deleting them. Required: keep one set only.

4. **P1-04 · Themes detail-card border is unreviewed.**
   - `market-vis-themes-1600.png` and `market-vis-themes-390.png` show only the board; no capture in the 38-file set has the detail card open. The `H 13% · L 0%` row itself is clean at 390 (`market-vis-themes-390.png`: full text, bar intact, no truncation), but the second half of the check — "detail card has one border" — has no evidence. §7.2: unreviewed state → max B. Required: capture detail-open at 1600 and 390.

5. **P1-05 · Set-wide missing states / selector variants.**
   - No loading, error or empty PNG exists for heatmap, sector treemap, RSI × ADX, money flow, sector 52W breadth or sector × period; every view shows only its default selector option (`Size by Market Cap` only, `Period 1D` only, range52 `All` only, trend `All` only, relvol `All` only, sector52 `Near high` only). This is the "missing/unreviewed evidence → max B" cap. Required: the full capture matrix in `source-audit.md` §3.

### P2 — suggestions (still fail A+ under §7.4)

- **P2-01 · Correlation column headers are indistinguishable.** `market-vis-corrmatrix-1600.png` shows ten headers all rendered as `NIFTY …`; `market-vis-corrmatrix-390.png` likewise. Rows are named (`NIFTY 50`, `NIFTY BANK`, …) but the columns cannot be identified without hover, and the matrix occupies only ~490px of the 1172px panel at 1600. Required: widen columns or use unique short header tokens.
- **P2-02 · Range52 minor crowding / duplicate affordance.** `market-vis-range52-390.png` shows `of high` hard against `within 10%` at the right edge of the filter row; `market-vis-range52-1600.png` shows both `load more` in the count and a separate `Load more` button.
- **P2-03 · Sector × period mid-word wraps.** `market-vis-sector-period-390.png`: `Producer Manufacturin g`, `Communicatio ns`, `Consumer Non-Durables` break inside words. The `median by sector · n = quoted names` note is fully visible at 390 — that check passes.
- **P2-04 · RelVol 1D text colour needs confirmation.** In `market-vis-relvol-1600.png` / `market-vis-relvol-390.png` the 1D numerals look magnitude-tinted (small moves greyed, larger ones brighter green/red) rather than uniformly semantic ink. Static pixels cannot prove which token is used; confirm the text path is not the ramp. The `2x` reference label is fully visible at both widths and the `showing 50 of 50` count is intact.
- **P2-05 · Treemap clamp note asymmetry.** `market-vis-heatmap-390.png` shows `saturates past bounds`; `market-vis-sector-treemap-390.png` hides it (responsive choice, not a blocker).

---

## 5. Caps applied / A+ calculus

- **§7.4 clipped/unreadable 390px labels → max B:** triggered by P1-01 (`market-vis-money-flow-390.png`, overlapping ring labels).
- **§7.4 missing loaded/loading/error/empty/selector state → max B:** triggered by P1-04 and P1-05.
- **§7.4 "A+ = all seven clean, zero defects and zero suggestions":** not met — four P1 and five P2 remain.
- **§7.2 "missing, unopened or unreviewed evidence → max B":** triggered by P1-04 (detail card) and P1-05.
- **No max-C cap applies** (no >6-line hierarchy failure and no >6-colour memory matrix — cell values are printed), so the honest grade is **B (capped), not A+**. B is a FAIL for commit/PR.
- **No P0 was seen:** no blank canvas, no crash, no `undefined`, `NaN` or `-0.0%` in any of the 38 PNGs; every error/empty state shows its own readable signal with a visible `Retry` where relevant.

---

## 6. Disposition of the source-level P1s, checked from pixels

| Source P1 | Pixel result |
|---|---|
| P1-01 Range52 toolbar count clipped at 390 | **Closed** — `showing 150 of 3602 · load more` + `Load more` visible in `market-vis-range52-390.png`. |
| P1-02 Range52 no reveal path | **Closed** — `Load more` button complete at both widths. |
| P1-03 Sector52 bar collapses to 0 at 390 | **Closed** — bars visible (~15–60px) in `market-vis-sector52-390.png`. |
| P1-04 RSI × ADX four defects | Partly closed — in-plot labels, scrim, count and ADX clipping are clean; **threshold duplication remains** (P1-03 above). |
| P1-05 Trend toolbar count clipped | **Closed** — `showing 150 of 3573 · load more` + `Load more` in `market-vis-trend-390.png`. |
| P1-06 Trend no reveal path | **Closed** — `Load more` visible at both widths. |
| P1-07 RelVol 1D text contrast | Not decidable from pixels; **not certified** (P2-04). |
| P1-08 Sector × period legend denominator clipped | **Closed** — `median by sector · n = quoted names` visible at 390. |
| P1-09 Correlation stale on India→US switch | Not a pixel-visible state in this set; **not certified** (no in-flight-switch capture — part of P1-05). |
| P1-10 Correlation Refresh clipped at 390 | **Closed** — `Refresh` visible on its own line in `market-vis-corrmatrix-390.png`. |
| P1-11 Correlation captions clipped at 390 | **Closed** — `correlation, not gain/loss` and `−1 inverse · +1 co-movement` visible at 390. |
| P1-12 Heatmap legend overflow at 390 | **Closed** — two rows, bounded selector with scroll cue, `Size by` on its own row, legend + clamp note visible. |
| P1-13 ThemeBoard function-call remount | Not a pixel-visible defect in static captures; keyboard/focus walkthrough not exercised — **not certified**. |

---

## 7. Verdict

**Grade: B (capped) — NOT A+. SHIP: NO.**
Blocking items for regrade: P1-01 (replacement money-flow PNGs with non-overlapping ring labels), P1-02 (visible `proxy` on signed figures), P1-03 (remove duplicated RSI thresholds), P1-04 (themes detail-open captures), P1-05 (missing states/selector variants). A fresh independent read-back of every recaptured PNG is required; no commit, push or PR may record A+ until then.

VERDICT: NOT A+ — SHIP: NO
