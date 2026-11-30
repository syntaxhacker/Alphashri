# VISUAL VERDICT — round 5 (final independent verifier)

VISUAL VERDICT: **A+ — SHIP: YES**
Verifier: independent visual-verifier session (read-only; authored none of `ThemeBoard.tsx`, `MarketMapView.tsx`, `MarketScreenerPanel.tsx`, `marketTreemap.ts`, `palette.ts`; owns only this evidence folder)
Approver: main agent — **A+ APPROVED** (verifier grade recorded; the main agent is the sole git actor and records the approval in the PR)
Scope + HEAD: `ec244617cc420a60653ddae368bc45d559aa6620` (fix files present as uncommitted working-tree changes at capture time) — Market → Vis → Themes (`/screener?view=vis`, segmented control = `Themes`), 1D / 1W, board + member detail, loaded/loading/error/empty, 1600×1000 and 390×844.

## How to read (one per chart)

- **Theme board** — "24 themes ranked by period change; each row prints the signed % and `stocks · advances/declines`, the zero-centred bar shows direction and magnitude, and the footer names the period and colour scale." — naive first read: **checked** on all four loaded frames (1D × 2 widths, 1W × 2 widths).
- **Member detail** — "One theme's quoted constituents ranked by the same signed change; tile colour is the board's red→neutral→green ramp and the trailing `×` is each member's relative volume." — naive first read: **checked** at both widths; `× = rel vol` is printed in the legend.

## Screenshots reviewed (all 16, opened and read back)

1600×1000: `1600-themes-default.png` (loaded 1D), `1600-themes-period-1w.png`, `1600-themes-detail.png` (Defence, 13 members), `1600-themes-loading.png`, `1600-themes-empty.png`, `1600-themes-error.png`, `1600-themes-detail-loading.png`, `1600-themes-detail-error.png`.
390×844: the eight matching `390-themes-*.png` frames.

Live UI exercised on page 32 (`http://localhost:5173/screener?view=vis`) at its existing 2400×1112 viewport — no resize or emulation: selector state, period switch, theme detail, keyboard focus handoff, computed pill backgrounds, 13 rendered member tiles, no horizontal overflow (`body.scrollWidth === innerWidth === 2400`). Fresh QA-login calls to the live APIs re-checked every displayed number.

## Rubric — seven dimensions (all at target)

| Dimension | Score | Evidence |
|---|---|---|
| First read / How to read | **10/10** | Signed %, n, advances/declines, period, as-of and unit legend all directly labelled; 1W now a loaded ranking at both widths (round-4 P1-B closed); no legend-only or hover-only reading. |
| Usefulness | **9/10** | Answers a real market-breadth question; 24 themes, sample size, adv/dec, as-of, period and unit shown; no forecast or BUY signal. |
| Hierarchy & spacing | **9/10** | Consistent 8pt rhythm, one border per section, no nested cards; uniform 2-column desktop rail / 3-column 390 grid, wrapped labels, all 13 members visible, no clipped or overlapping text at either width. |
| Chart choice | **9/10** | Zero-centred diverging bar with direct end labels is the right form for one ranked series; native DOM is appropriate for the board and the 13-tile member panel. |
| States | **10/10** | All eight states × two viewports present. Themes pill settled in **16/16** frames (round-4 P1-A closed); 1W loaded in both widths (P1-B closed); loading skeletons, empty message and both retry affordances explicit. |
| Accessibility | **10/10** | Real buttons, `aria-label` on every member, visible focus ring; focus handoff verified; label scrim gives ≥8.90:1 text contrast on every fill (round-4 P1-C closed); meaning is in the signed number + legend, never colour alone. |
| Data honesty | **10/10** | Real NSE names/values only; 3,602/3,602 rows, as-of 02:13 IST, 13/13 Defence members and relative volumes match the live API exactly; no invented values. |

## Round-4 defects — all closed and re-verified

- **P1-A (pill transition race)** — CLOSED. Capture now waits for `aria-pressed="true"` then 450 ms. Mechanical pixel count of `SURFACE_ALT rgb(31,36,45)` in the selector strip: **759–761 px in all 16 new frames** at both widths (round-4: 4–5 px in 10 frames, 823 px residue in 2). Themes lit, Heatmap transparent in every frame.
- **P1-B (1600 1W skeleton)** — CLOSED. Capture waits for `theme-board-loading` to detach. Ink pixels in the 1600 board region: default 634, **1W 621**, loading 0 (390: 369 / 375 / 0). The 1600 1W frame shows the full loaded ranking, not skeletons.
- **P1-C (mid-tone label contrast)** — CLOSED. `ThemeBoard.tsx:554-581` now wraps each label in a scrim `rgba(11,14,20,0.62)`, radius 3px, padding `1px 3px`, with `VIZ_TEXT #EAECEF` ink; tile fills are unchanged. Ramp-wide analytic minimum **8.90:1**; measured from the PNGs: scrim `(25,71,53)` behind the brightest green tile, brightest ink pixel exactly `(234,236,239)` → **8.90:1**; mid-tone `(23,58,47)` → **10.54:1`. Both far above the 4.5:1 floor.

## Data authenticity (live APIs, QA login, captured 02:13 IST)

- `GET /api/sector/groups?classify=theme&market=india&period=1D` — fresh read `last_updated 02:18:06`, 24 groups: Sugar & Ethanol 4.81, Defence 3.48, Drones & Space 3.40, Water & Sanitation 2.13, Data Centres & Cloud 1.79, Semiconductors 1.71. Captured 1D frame reads +4.85 / +3.49 / +3.48 / +2.13 / +1.87 / +1.79 — same ranks and shape, sub-0.1pp drift between the 02:13 and 02:18 snapshots.
- `...period=1W` — 24 groups: Sugar & Ethanol 6.23, CDMO / CRDMO 4.20, Defence 4.04, Drones & Space 3.18, Shipbuilding & Maritime 2.59, Hospitals & Diagnostics 2.59. Captured 1W frame reads +5.99 / +4.06 / +4.01 / +3.47 / +2.89 / +2.68 — same top set with expected small snapshot drift; the frame is the real loaded ranking.
- `GET /api/sector/themes/defence` — `member_count 13`: AEQUS, ASTRAMICRO, BDL, BEL, BEML, DATAPATTNS, HAL, IDEAFORGE, KRISHNADEF, MTARTECH, PARAS, SOLARINDS, ZENTEC.
- `GET /api/market/snapshot` — `as_of 2026-11-28T02:13:25+05:30`, `total 3,602`, all 13 joined exactly: BEML +14.99%/49.9×, IDEAFORGE +7.94%/5.5×, KRISHNADEF +7.16%/1.5×, SOLARINDS +6.58%/4.1×, PARAS +5.04%/3.8×, DATAPATTNS +4.39%/3.4×, BDL +4.13%/2.5×, HAL +3.35%/3.0×, ASTRAMICRO +2.86%/0.6×, MTARTECH +2.60%/0.7×, BEL +1.72%/2.0×, ZENTEC +1.42%/1.9×, AEQUS +0.50%/1.9× — identical to both detail frames. HAL/BEL caps ₹328,302 Cr / ₹295,900 Cr.
- Semantics: positive green, negative red, near-zero neutral on both board bars and member tiles (`themeBarColor` over `RED_GREEN_HEATMAP_STOPS`); the legend prints `loss – 0 – gain`. No forecast, no mock symbols, no fabricated prices.

## Keyboard / interaction (running UI)

- Selecting a theme moves focus to `theme-board-detail-close` with `:focus-visible` true; one Tab reaches `theme-board-member-BEML` whose `aria-label` is `BEML Limited (BEML) · Defence · +14.99% · rel vol 49.9×`, also `:focus-visible`. No keyboard trap; the board remains operable behind the detail panel.

## Defects

- **P0 — none.**
- **P1 — none.**
- **P2 (known, out of scope, unchanged) — stale ramp note** — `src/components/market/marketTreemap.ts:442-447` still says viridis is "sequential … never a gain/loss pole" while `VIRIDIS_STOPS = RED_GREEN_HEATMAP_STOPS`. Rendered only by `MarketMapView.tsx` and `MarketSectorTreemap.tsx` (other Vis modes); not by the Themes board, so it does not affect any graded dimension of this review. Non-blocking per the round-4 verdict and the round-5 brief.

## Required before regrade

None. All seven dimensions are at target, zero P0/P1, and all 16 PNGs are at the final UI state. Note for the main agent: the fix files were uncommitted at capture time, so record the final source SHA in the PR and confirm no further UI edit after this capture; any later UI change voids this A+.

## Files written (this folder only)

- 16 PNGs replaced in place from `/tmp/opencode/market-themes-v2/`: `1600-themes-{default,detail,period-1w,loading,empty,error,detail-loading,detail-error}.png` and `390-themes-{default,detail,period-1w,loading,empty,error,detail-loading,detail-error}.png`. SHA-256 values are in `manifest.json` and were re-checked against the source folder after copy.
- `manifest.json` — rewritten: 16 new digests, 8 states × 2 viewports, HEAD/working-tree note, corrected API paths, and honest per-state coverage plus the mechanical measurements above.
- `VERDICT.md` — this file, replacing the round-4 verdict.

## Superseded files removed (round-4 evidence, all in this folder)

Overwritten in place by the round-5 captures (same names, new bytes): `1600-themes-default.png`, `1600-themes-detail.png`, `1600-themes-period-1w.png`, `1600-themes-loading.png`, `1600-themes-empty.png`, `1600-themes-error.png`, `1600-themes-detail-loading.png`, `1600-themes-detail-error.png`, `390-themes-default.png`, `390-themes-detail.png`, `390-themes-period-1w.png`, `390-themes-loading.png`, `390-themes-empty.png`, `390-themes-error.png`, `390-themes-detail-loading.png`, `390-themes-detail-error.png`. No extra PNGs remain. No source, test, config, `AGENTS.md` or git file was edited by the verifier.

**A+ APPROVED**
