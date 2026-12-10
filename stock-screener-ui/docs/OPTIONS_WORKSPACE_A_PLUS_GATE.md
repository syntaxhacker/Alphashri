# /options workspace A+ gate

**Last Updated:** 2026-12-10

**Goal:** entire `/options` screen — Build payoff / heatmap / table, Positions, Options replay full-page + tab, Analytics skew / IV / positioning; underlyings = indices + F&O stocks; **1600×1000 + 390×844**; loading / empty / error states — at independent-verifier **A+** with **zero material AND zero minor defects**.

> Wording: user demands **A++ rigor** (zero material + zero minor). Ship gate remains **verifier A+ per [`UI_RULES.md` §7](../UI_RULES.md#7-visual-review-gate-independent-verifier--approver)** — only A+ ships. No self-scoring, no averaging, no median across raters; one independent verifier, approver (main agent) records.

## Evidence

| Item | Location / record |
|---|---|
| Screenshots + manifest | `docs/screenshots/options-workspace-redesign/` (1600×1000 + 390×844, per mode/selector/state) |
| Verdict history | First grade **C (D1–D7)** → fixes below → hard grades in scorecard (2026-12-10) → **pending final recapture + regrade** |
| Rule | [`UI_RULES.md` §7](../UI_RULES.md#7-visual-review-gate-independent-verifier--approver); capture/manifest: [`docs/SCREENSHOT_EVIDENCE.md`](./SCREENSHOT_EVIDENCE.md) |

## Scorecard (2026-12-10 — refreshed grades pending final recapture)

Target for every row: **A+** (clean per §7, zero material + zero minor).

| Surface | Target | Evidence | Current grade | Status |
|---|---|---|---|---|
| Build payoff desktop | A+ | `options-workspace-redesign/` 1600 | A− | OPEN — minor defects remain |
| Build 390 | A+ | `options-workspace-redesign/` 390 | B+ | OPEN |
| Heatmap tab | A+ | `options-workspace-redesign/` 1600/390 | D→B pending recapture | PENDING recapture |
| Table tab | A+ | `options-workspace-redesign/` 1600/390 | B pending recapture | PENDING recapture |
| Positions desktop/390 | A+ | `options-workspace-redesign/` 1600/390 | A− / B | OPEN (390) |
| Close flow | A+ | live + screenshots | B+ pending live confirm test | PENDING live confirm-click |
| Closed filter | A+ | live-verified (5 rows) | A (verified live) | DONE* — pending final recapture in set |
| Replay full-page | A+ | `options-workspace-redesign/` 1600/390 | F→pending recapture post-overhaul | PENDING recapture |
| Replay tab (seeded) | A+ | `options-workspace-redesign/` 1600/390 | F→pending recapture post-overhaul | PENDING recapture |
| Analytics skew | A+ | `options-workspace-redesign/` 1600/390 | B pending recapture | PENDING recapture |
| Analytics IV | A+ | `options-workspace-redesign/` 1600/390 | B pending recapture | PENDING recapture |
| Analytics positioning | A+ | `options-workspace-redesign/` 1600/390 | B pending recapture | PENDING recapture |
| Underlying picker indices | A+ | live picker | B (3 of 5 backend indices) | OPEN — see NEW-1 |
| Underlying picker stocks (search) | A+ | live search (RELIANCE live) | B+ (search works, RELIANCE live) | OPEN — minor only |
| Loading states | A+ | `options-workspace-redesign/` | B (1600 done, 390 pending final capture) | PENDING 390 capture |
| Error states | A+ | `options-workspace-redesign/` | B (1600 done, 390 pending final capture) | PENDING 390 capture |

\* Closed filter grade A is live-verified; it still needs its final in-set recapture before §7 sign-off.

## Defect register

| ID | Surface | Defect | Status | Note |
|---|---|---|---|---|
| D1 | Evidence | Evidence timing | DONE | Recapture in final set |
| D2 | All | Missing 390 states | DONE | Except recaptures (390 final capture pending) |
| D3 | Build | Footer truncate | DONE | — |
| D4 | Build | Toolbar wrap | DONE | See also toolbar meta overlap |
| D5 | Build | Target dash | DONE | — |
| D6 | Build | Dash placeholders | DONE | — |
| D7 | Build | Strangle casing | DONE | — |
| V1 | Heatmap | Heatmap columns | DONE pending recapture | D→B |
| V2 | Positions | Positions compact | DONE pending recapture | — |
| V3 | Analytics | Analytics labels | DONE pending recapture | skew / IV / positioning |
| V4 | Picker stocks | Stock search | DONE | Search works; RELIANCE live |
| — | Build | Legs persist across underlying | DONE | Live-verified: 0 legs after switch |
| — | Positions | Closed fetch | DONE | Live-verified: 5 rows |
| — | Positions | Close confirm | DONE pending live confirm-click | B+ until clicked live |
| — | Build | Footer null-omit | DONE | — |
| — | Build | Footer band | DONE | — |
| — | Analytics | Positioning height | DONE pending recapture | — |
| — | Build | Toolbar meta overlap | DONE pending recapture | — |
| — | Replay | Replay overhaul | DONE pending recapture | F→pending post-overhaul |
| NEW-1 | Picker indices | SENSEX / MIDCPNIFTY picker gap (3 of 5 backend indices) | **OPEN** | Blocker for picker A+ |
| NEW-2 | Store | Store-level `setUnderlying` retag seam | **OPEN-optional** | Non-blocking unless verifier raises |

## Loop

1. **Screenshot-first:** chrome-devtools on agent-created new pages only (never resize/emulate the user's live page); every changed mode/selector + loaded/loading/error/empty at 1600×1000 and 390×844; `read` every PNG back — plausible values, no `undefined`/`NaN`, no blank canvas, no suspiciously small file.
2. **Hard grades only** (table above); no averaging, no self-A+.
3. **Fix immediately via owning lane** — defect returns to its file owner; main agent never quick-fixes (see `AGENTS.md` orchestration rules).
4. **Regrade until clean A+** — independent verifier grades actual PNGs + running UI, fixes/regrades in-session; any UI change voids A+ and forces full recapture of affected states.
5. Main agent (sole git actor) commits/pushes/PR only after A+ recorded; evidence manifest + `bun run audit:evidence` must pass.

## Lanes

| Lane | Owns | Status (2026-12-10) |
|---|---|---|
| Build payoff/heatmap/table | D3–D7, V1, footer null-omit, footer band, toolbar meta overlap | DONE — pending recapture |
| Positions / close / closed | V2, closed-fetch, close-confirm | DONE — pending recapture + live confirm-click |
| Analytics | V3, positioning height | DONE pending recapture |
| Picker | V4, legs-persist | DONE — except NEW-1 OPEN, NEW-2 OPEN-optional |
| Replay | Replay overhaul (full-page + tab) | DONE pending recapture |
| Evidence / verifier | Final 1600/390 capture set, manifest, §7 verdict | PENDING — 1600 done, 390 pending final capture; no A+ claimed |

**OPEN — do not mark finished:** final recapture at HEAD → independent verifier A+ → approver record. Grades above are pre-recapture hard grades, refreshed 2026-12-10.

## Final verdict — 2026-12-10

- Independent verifier regrade #9: **A+ — zero material, zero minor defects** (desktop 1600×1000; mobile waived by explicit user instruction, uncertified).
- Progression: C → C → B → B → B → A (2 minors) → **A+**.
- Final fixes in last round: heatmap label colour static `OPTIONS_TEXT` (ECharts 6 series-label colour is string-only; callback was copied verbatim by `labelStyle.js` and rejected by ZRender painter, painting glyphs in stale cell fill — pixel-verified TEXT cores after fix); SENSEX chain quote columns widened (14.4%) with ATM badge on own line.
- M1 IV footer (`AnalyticsFooter` min-h + `pb-1.5`, `ProbFooter` parity), M2 genuine loading frame (fetch delayed for capture, manifest wording accurate), hero 2-line stability, stats hero `grid-cols-3` + spanned raised cell, table/picker fades, voids (spot strip / positions stretch / replay leg tiles), ₹0 markPoint pill hidden, signed-zero vp normalised.
- Evidence: 14 frames @1600×1000 in `docs/screenshots/options-workspace-redesign/`, manifest sha256 verified; manifest head refreshed at plumbing commits.
- Approver: main agent records A+; shipping via `feat/options-workspace-redesign` PR to develop.
