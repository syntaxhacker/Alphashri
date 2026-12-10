# 0-DTE pin UI audit — SENSEX 2026-10-29 (did the UI have/alert the 74,000 expiry pin?)

Read-only, app left running. Market closed. Companion pieces (not duplicated here):
`reports/SENSEX_move_2026-10-29.md` (forensic tape table, verdict: 0-DTE amplified but
did not author the move) and `reports/NIFTY_SENSEX_unusual_2026-10-29.md` (cross-market
read, artefact catalogue). This report answers one question: **what did the report UI
know and say BEFORE 14:25, and is there an explicit 0-DTE pin card/alert?**

Sources: `experiments/data/options_tape/SENSEX/2026-10-29.jsonl` (125 rows, from
13:14:47), `options_chain10s/SENSEX/2026-10-29.jsonl` (590 snaps), live APIs
(`.../SENSEX/tape?date=2026-10-29`, `/chain10s?summary=1&limit=2000`,
`/bursts?date=2026-10-29`, `/blasts`, `/live?candles=1`), frontend
`src/pages/report/NiftyReportPanel.tsx` + `niftyPin.ts` / `niftyPreMove.ts` /
`niftySetup.ts` / `niftyOiBursts.ts` / `niftyFlowRead.ts` / `NiftySqueezeRadar.tsx` /
`NiftyOiHeatmap.tsx` / `useNiftyOiAlerts.ts` / `src/api/reportNifty.ts`. Project venv used.

## TL;DR — top findings

1. **All the 0-DTE ingredients were on screen before 14:25; no explicit 0-DTE pin
   card/alert exists.** Expiry (`2026-10-29`, selectable via `nifty-expiry-select`),
   max pain (73,900 → 74,000 with sparkline), ATM premiums, call/put walls (chain
   CW/PW tags + `nifty-stat-call-wall/put-wall` + distance), γ flip, GEX strip,
   positioning verdict, reference block, heatmap with MP + flip overlays — every input
   the verdict needs is rendered. But nothing combines them into "0-DTE pin at
   74,000–74,200, DTE 0, pin distance X" and nothing fires on it.
2. **The existing pin read (`pinRisk`, `nifty-stat-pin`) is a coincident indicator,
   not an advance alert — by construction.** It gates on |spot − maxPain| ≥ 100
   (`PIN_PAIN_PTS`). Recomputed from the tape chain (±300 pts, half-heaviest-OI rule):
   14:04 first touch → HIGH (spot 74,006.9, MP 73,900, dist −107, edge 74,000 @ 7 pts);
   14:10 fade → LOW (MP dist −33, gate fails); 14:24 pre-break → LOW (spot 73,983.3,
   MP dist −83, gate fails); **14:25:48 break minute → HIGH** (spot 74,096, MP dist
   −196, edge 74,100 @ 4 pts); 14:29 → LOW again (MP 74,000, dist −70). The chip only
   prints HIGH on the two minutes spot is already through/past the wall.
3. **The squeeze-fuel chip (`nifty-squeeze-fuel`, the wall-erosion tell) could never
   have shown pre-break.** It requires `pin.level === HIGH` AND wall sentiment
   SC/LU. Pin was LOW at 14:24, and the 74,000 wall was being written/defended into
   the break (CE OI 8.59M→8.17M, still the board maximum), not covered — so even the
   HIGH minutes would not have met the sentiment half.
4. **The setup radar could never reach TRIGGER/ARMED.** WALL gate needs a call wall
   ≤ 100 pts above with OI ≥ 10M (`WALL_MIN_OI`); the 74,000 wall peaked at 9.44M
   (13:14) and sat at ~8.2–8.6M pre-break → gate fails. GAMMA gate needs regime
   `short`; the tape printed positive/rising net GEX almost all afternoon (14:25
   +87.88, 14:26 +115.65) → gate fails. COIL/TREND/RVOL/LEVEL did the work of a
   rally read, not a pin read.
5. **Pre-move score at 14:00–14:25 ≈ 3/11 = WATCH, never ARMED (5).** From the
   chain10s totals: 15-min dCE at 14:25 ≈ +1.05M (≥ 500k → +2 "calls bought") but the
   2-min dCE into the break was only +61k (14:23:14→14:25:48); call premium residual
   ≈ −32% (145.35 vs delta-implied +82 → no "calls bid" point); put-writing streak
   fails (dPE −2.36M/15 min is unwinding, not "puts sold"); GEX flip-positive vs
   5-min-ago (+87.88 vs −9.29 → +1). No RVOL input available offline. So the radar
   said WATCH at best — correctly, since the trigger was a wall-break, not a
   positioning build.
6. **Bursts: plenty of noise, no pin signal before 14:25.** `/bursts?date=2026-10-29`
   returned 112 events; everything before 14:25 is type-less per-side OI bursts
   (mostly `critical` by score, no `squeeze` type — the backend never tagged a wall
   break), plus `coil` watches at 14:16 and 14:23 (`wall: 74000`) and `premium`
   watches at 14:24. The 14:25:48 pair (call −256k, put −130k, no flow labels) is the
   break minute itself. `dropConflictingSides` additionally drops same-minute
   opposite-leg pairs (e.g. 14:03 call-writers + put-buyers) as "a pin, not two
   trades" — the one place the codebase names the pin, and it acts by *suppressing*
   both plans. Frontend `useNiftyOiAlerts` only toasts minutes arriving after mount,
   banners only `critical` + actionable (suppressed/stale plans never banner), with a
   10-min same-setup cooldown.
7. **Blasts (the fastest lane) had nothing before the move and SENSEX never sees the
   blast banner anyway.** `/blasts` (live lookback) returned only 4 events, all
   15:26–15:29 expiry-squares; `fetchOptionsBlasts` takes no date (live-only, no
   replay). And `NiftyReportPanel.tsx:2395,3252` gates the blast banner on
   `symbol === "NIFTY"` — the SENSEX view renders bursts/pin/radar/heatmap but never
   the ⚡ blast banner.
8. **Morning blindness is structural.** Recorder, tape, chain10s and snapshots all
   start 13:14:47; ~560 of the +905 pts were banked before any UI input existed.
   Nothing in the UI marks "no data before 13:14" as a coverage gap.

## 1. Data available before 14:25 (what the UI could render)

| Ingredient | Value pre-14:25 (tape/chain10s) | UI surface |
|---|---|---|
| 0-DTE expiry 2026-10-29 | `expiry: 2026-10-29` in every snap; no DTE counter anywhere (grep `DTE` = zero hits outside tests) | expiry select (`nifty-expiry-select`, "Nearest expiry" default); date shown, DTE never computed |
| 74,000 call wall | 9.44M @13:14 → 8.59M @14:03 → 8.17M @14:25, always the board max | chain CW tag, `nifty-stat-call-wall` + `+X pts` distance, heatmap, wallsNear board |
| Max pain 73,800→73,900 | MP 73,800 until 13:57 → 73,900 13:58→14:28 → 74,000 @14:29 | `nifty-stat-max-pain` + sparkline (`maxPainSeries`) |
| GEX flip 74,000–74,800 zone | flip oscillated 74,200–74,800 pre-break; `None` + GEX −17.33 at 14:04 touch, −23.91 at 14:10, +44.17 at 14:24 | `nifty-stat-flip` (`spot − flip` hint), GEX strip/profile |
| Put OI build 1.41M→~4.7M | 74,000 PE 1.41M @13:14 → 3.74M @14:03 → 4.66M @14:25; PCR-OI 1.39–1.46 | `nifty-stat-pcr-oi` + spark, positioning block (ce_doi/pe_doi, verdict) |
| ATM 74,000, IV | CE 106.95–111.5 / PE 114.75–130.9 at 14:00–14:24 | ATM row, reference block, straddle/IV skew panels |
| Reference 73,800 area | prior-session / pivot levels | reference block, pivots (R2 74,046.88 post-close), structure shifts |
| Positioning | put-write-under-rally signature | `NiftyDeltaPositioning`, participant-flow, flow strip/chart |

Coverage caveat: **no morning data** — tape/chain10s/snapshots start 13:14:47, so the
09:15→13:14 grind (+~560 pts) is invisible to every component above.

## 2. Alerts before 14:25 (what fired, what did not)

SENSEX `/bursts?date=2026-10-29` (112 events). Pre-14:25 selection (time · side ·
Δ · score · severity · type · wall · fuel/flow):

- 13:18–13:58: dense `critical` per-side bursts (scores 7–1400×, e.g. 13:36 call
  −2.49M/1245× covering, 13:58 call −2.83M/1413× covering + put +1.33M/666× writers).
  No `type`, mostly no flow labels on the earliest rows — high scores, opposite
  directions, same minutes. `dropConflictingSides` drops such pairs from plans.
- 14:00 call +280k / put +1.36M (both `critical`, no flow) · 14:03 call +121k
  writers + put +386k buyers (`critical` pair, opposite legs → dropped as a pair) ·
  14:06 call −1.82M liquidation + put −232k covering · 14:09 call +1.11M + put +387k
  (no flow) · 14:11 call −40k + put −447k (both covering) · 14:14 call +536k + put
  −560k (no flow) · **14:16 `coil` watch (wall 74000)** · 14:17 call +410k + put
  −127k · 14:19 call +356k buyers + put −1.03M liquidation · 14:22 call −294k
  covering + put +274k writers · **14:23 `coil` watch (wall 74000)** · **14:24
  `premium` watch (call +14.95%)** · **14:25:48 `critical` pair call −256k + put
  −130k (no flow labels)** — the break minute itself.
- Zero bursts with `type: "squeeze"` before (or at) 14:25. The backend never tagged
  the 74,000 wall break as a squeeze; the squeeze path (`deriveOiSignal` momentum
  leg, "short-covering squeeze through a wall") never engaged.
- `useNiftyOiAlerts` semantics: first pass marks all history seen (no replay of the
  morning on load); only post-mount minutes toast; sticky banners only for
  `critical` + actionable; suppressed (`plan_suppressed`, spent-fuel w/o structure
  break, counter-trend) and stale-priced plans are heads-up-only; 10-min
  side:flow:strike cooldown; max 2 banners / 4 toasts / 60-trail.
- `fetchOptionsBlasts` (SENSEX): live-only (no date param), 4 events, all ≥15:26 —
  no pre-move blast exists in the record, and the panel only renders the blast
  banner for NIFTY anyway.

Net: a desk watching the UI before 14:25 saw a busy critical-heavy trail with two
`coil @ 74000` watches (14:16, 14:23) and a `premium` watch (14:24) — heads-ups, not
a pin/break alert — while the score-based lanes (pre-move WATCH, radar ≤ ARMED-2,
pin LOW) all stayed below their firing thresholds.

## 3. Explicit 0-DTE pin: does it exist?

**No.** There is no named 0-DTE/expiry-pin card, alert, banner, chip, or test:

- `pinRisk`/`pinHint` (`niftyPin.ts`, unit-tested in `niftyPin.test.ts`) is a generic
  wall-vs-max-pain read: levels HIGH/MEDIUM/LOW, hint `MP −196 · 74,100 (4)`. It
  does not know DTE, expiry, ATM, GEX, pin distance to expiry strike, wall erosion,
  max-pain drift, or the 14:25 break; it renders as one `DecisionCell`
  (`nifty-stat-pin`) beside the walls.
- No `DTE`/`0-DTE`/`days_to_expiry` display or threshold exists in `src/` (grep:
  zero non-test hits). The expiry select shows the date string only.
- The `squeezeFuel` chip (`nifty-squeeze-fuel`, "FUEL ↑") is the closest thing to a
  wall-erosion tell, but it is gated on pin HIGH + SC/LU sentiment and never fired
  (§2 findings).
- The wall-erosion visual lives inside `NiftySqueezeRadar` (`wallHistory` prop,
  green down-arrow per the radar test) — nearest-wall OI snapshots appended per
  poll, no expiry awareness.
- Tests present: `niftyPin.test.ts`, `NiftySqueezeRadar.test.tsx`,
  `niftySetup.test.ts`, `niftyOiBursts.test.ts`, `niftyPreMove.test.ts`,
  `niftyFlowRead` coverage — all generic. **No test renders/asserts a 0-DTE pin
  card, alert, banner text, threshold, or the 14:25 SENSEX sequence.**

## 4. Gaps (why the pin was un-alertable)

1. `PIN_PAIN_PTS = 100` + MP trailing spot makes HIGH coincident with the break.
2. `WALL_MIN_OI = 10M` (NIFTY-calibrated) excludes the 9.44M SENSEX wall; no
   per-underlying scaling except the radar gauge (`spot/22800`).
3. No DTE input anywhere: 0-DTE gravity (MP chase 73,800→73,900→74,000, pin
   74,100–74,200 with 74,200 CE 0.25 / PE 49.10) has no representation.
4. No wall-erosion rate: −81% wall destruction (9.44M→1.78M) is visible only as a
   radar arrow, with no threshold or alert.
5. No max-pain-drift lane (two-step chase to 74,000 unremarked).
6. Blast banner NIFTY-only; SENSEX blasts live-only (no replay/date).
7. Morning gap unmarked in the UI (recorder starts 13:14).

## 5. Recommendation: 0-DTE pin card + alert (implementable from the payload)

**New `DecisionCell` + alert, SENSEX-today values in brackets.** All inputs exist in
the normalized report (`expiry`, `max_pain`, `walls`/`wallsNear`, `gex`, `positioning`,
`reference`, `strikes`, `structure`, spot): no backend change required for v1.

Card — "0-DTE PIN" (render when `expiry === session date`, i.e. DTE 0):
DTE 0 badge · max pain [74,000] + drift arrow [73,800→73,900→74,000, `maxPainSeries`]
· ATM [74,100] + CE/PE [94.40/133.05 @14:25] · call wall [74,000, 8.17M, −96 pts] /
put wall [73,800, 6.72M] · GEX flip [74,200] + net GEX [+87.88] · pin distance
[spot − wall, spot − MP: +96/+196 @14:25:48] · wall erosion [−13.5% since 13:14,
spark from `wallHistory`] · break marker [14:25:48 +108.1/44 s first close beyond
74,000] · window note [expects 74,100–74,200 into 15:00–15:30; auction +58.6/10 s
caveat].

Alert threshold/trigger (all AND, evaluated per minute while DTE 0 and within
±150 pts of a ≥ 5M-OI call wall):
(a) spot crosses beyond the wall with a 1-min close (the 14:25:48 bar);
(b) wall OI eroding (current < 95% of its session max — 74,000 was at 86.5% by the
break, 8.17/9.44M);
(c) put wall at/below MP intact or growing (74,000 PE 1.41M→4.66M — floor holds);
(d) max pain drifting toward spot (step-up within the last 60 min).
Fire once per wall per session (reuse `OI_ALERT_COOLDOWN_MS`), severity `alert`
(`critical` if (a)+(b) coincide inside one 2-min window, as at 14:25–14:26 with the
+26.6 extension). Banner text mirrors `criticalBannerText` grammar:
`0-DTE PIN BREAK · SENSEX above 74,000 · wall −13% · MP 74,000 · floor 73,800 puts
+3.2M · pin 74,100–74,200`. Counter-trend/suppressed rules from `deriveOiSignal`
stay as-is; a swept-and-reverted close (cf. 14:04 touch fading to 73,932 by 14:10)
must downgrade to a `watch` "sweep, not hold".

Tests to add (co-located, vitest):
- `niftyDtePin.test.ts`: DTE computation from `expiry` vs session date (0 today,
  null when expiry missing); pin-distance math; trigger (a)–(d) against the
  14:24→14:25:48 tape rows (must fire) vs 14:03→14:04 rows (must NOT fire — first
  touch with MP 107 behind and wall defended); sweep-downgrade on 14:10 rows.
- Panel test: card renders `data-testid="nifty-stat-dte-pin"` with the SENSEX
  2026-10-29 fixture values above; absent (dash) when `expiry !== date`.
- E2E (mocked `setupValueScan`-style): SENSEX replay to 14:25:48 shows banner text
  verbatim; cooldown suppresses the 14:26 duplicate.
- Guards unchanged: `ui-guard.test.ts`, `inputs.w-h.test.tsx`.

## Appendix — receipts

- Tape chain recompute (±300 pts, half-heaviest rule): 14:04 HIGH (edge 74,000 @7,
  MP −107) · 14:10 LOW (MP −33) · 14:24 LOW (MP −83) · 14:25:48 HIGH (edge 74,100
  @4, MP −196) · 14:29 LOW (MP −70).
- Chain10s 15-min dCE into 14:25:48 ≈ +1.05M but 2-min only +61k; premium residual
  ≈ −32% → no "calls bid"; dPE −2.36M/15 min (unwind, not write) → pre-move ≈ 3/11
  WATCH.
- `/bursts` count 112; coil watches 14:16 + 14:23 @74000; premium watch 14:24;
  14:25:48 critical pair (−256k/−130k, no flow); no `squeeze` type pre-break.
- Live post-close: expiry 2026-10-29, MP 74,100 (chased past the tape's 74,000),
  wallsNear C 74,200 (5.76M) / P 74,100 (5.13M), PCR-OI 1.43.

Report path: `reports/0DTE_pin_UI_audit_2026-10-29.md`
