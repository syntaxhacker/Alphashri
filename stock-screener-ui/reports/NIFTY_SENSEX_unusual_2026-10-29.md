# NIFTY + SENSEX unusual-things scan — 2026-10-29 (market closed 15:30 IST)

Read-only forensic. App left running. No code/DB touched.
Companion piece: `reports/SENSEX_move_2026-10-29.md` (another agent; SENSEX 0-DTE
mechanics, 74,000-break tape table, verdict). This report does **not** repeat it —
it verifies the headline figures independently, adds the full NIFTY day the other
report lacked, the cross-market read, and the data-quality catalogue.

Sources: `experiments/data/nifty_tape/2026-10-29.jsonl` (**356** 1-min rows,
09:16:00→15:29:41), `nifty_chain10s/2026-10-29.jsonl` (3165 × 10-s, 09:15:45→15:29:58),
`nifty_snapshots/2026-10-29.jsonl` (354), `options_tape/SENSEX/2026-10-29.jsonl`
(125 rows, 13:14:47→15:29:08), `options_chain10s/SENSEX/2026-10-29.jsonl` (590),
`options_tape/SENSEX/2026-10-29.gaps.jsonl` (19 timeout rows), live APIs
(`/api/reports/nifty/live`, `/api/reports/options/SENSEX/live?candles=1`) fetched
~16:23–16:27 IST, yfinance `^NSEI`/`^BSESN`/`^INDIAVIX` 1-m + heavyweight dailies,
press (ET/Moneycontrol/BS/ZeeBiz/Rediff live blogs, 2026-10-29). Project venv used.

## TL;DR — what is genuinely unusual vs artefact

**Genuine market anomalies (tradeable signal, not plumbing):**
1. **SENSEX +1.24% on a 0-DTE expiry with a textbook melt-up close** — call-wall
   9.44M→1.78M destroyed, put OI 1.41M→~6.5M written under the rally, max pain
   chased 73,800→74,000, pinned 74,100–74,200. Verified row-by-row (see §2).
   Amplifier of the last leg, not author of the day (see companion report).
2. **NIFTY outperformed its own option positioning all day.** Max pain drifted
   22,700→22,750→22,800→22,850→22,900 in four steps chasing spot; PCR-OI built
   1.04→1.42 (put-heavy the whole rally); close 22,936.75 settled **above R2
   (22,938.55)** and above the 20-DEMA resistance band (~22,800–22,825) every
   desk flagged pre-open. Clean breakout, not an option-led squeeze.
3. **Vol crush with a split personality.** India VIX −7.8% to 15.12 (day range
   15.09–16.57); NIFTY ATM IV ~13.0 vs RV ~9.0 (rv_iv_ratio 0.70) — complacent but
   orderly. SENSEX 0-DTE ATM IV printed **89.1/76.9 with 60 s to expiry** — pure
   pin-risk pricing, economically meaningless, must not be read as fear.
4. **HDFC Bank −0.29% while the index printed +1.24%.** The top SENSEX weight fell
   on a day breadth was 2,502 advances vs 1,638 declines and Realty +2.7% / FMCG
   +2.3% led. Rotational, participation-wide rally — the opposite of a
   heavyweight-driven mark-up.
5. **The 14:25:04→14:25:48 SENSEX impulse (+108.1 in ~44 s)** stands: 73,987.9 →
   74,096.0 on chain10s, extension to 74,122.6 at 14:26:28, bought dip to 74,070.3
   at 14:29:07. Single-shot wall-break, no cascade — consistent with 0-DTE
   short-covering kicker on top of a cash-driven grind.

**Data artefacts (look scary, mean nothing):**
6. **Both tapes froze into the close.** SENSEX tape spot flat 74,092.48 from
   15:15; NIFTY tape flat **22,940.75 from 15:16:41 to 15:28:41**, then a final
   row 22,936.75. OI/IV kept updating; LTPs did not. Upstream quote stall into
   the closing auction — do not read those stretches as "market flat".
7. **yfinance has two phantom SENSEX bars:** 15:27 high **74,607.2** (~+460 above
   true) and 15:29 high 74,539.6; plus a phantom 15:20–15:24 dip (lows 73,721–
   73,877 vs chain10s truth ~74,070–74,140). Exchange chain10s (day high
   **74,164.66** at 15:08:56, close 74,151.04) is truth.
8. **Tape gaps are timeouts, not market halts:** SENSEX 14:44:03→14:54:20
   (~10 min, gaps journal: `timeout`), NIFTY 14:43:58→14:54:41 (~11 min) plus nine
   smaller ~110 s gaps (incl. 13:17:47→13:19:41 and 13:34:03→13:35:54 — the
   "13:18/13:34" skips). Chain10s 10-s cadence is continuous through all of them,
   so the path is recoverable.
9. **SENSEX morning is unrecorded** (tape starts 13:14:47; ~560 of the 905 points
   were already banked). The 28-Oct low 72,603.57 quoted in the prompt is
   **yesterday's** low, not today's (today's yf low 73,188.2; chain10s candles
   block: O 73,268.47 / H 74,166.16 / L 73,181.9 / C 74,151.04).
10. **Stale/missing auxiliaries:** `news_articles` newest row is 2026-10-15 (no
    same-day news in DB — press used instead); RELIANCE option-report logs
    `daily candles unavailable … pivots/baseline degraded`; SENSEX live pivots
    are present now (classic, R2 74,046.88 — close settled *above* R2), so the
    "pivots null" issue is at most partially open.

## 1. NIFTY full-day option flow (the missing half of the story)

Expiry **2026-11-03 (5-DTE)** — structurally different from SENSEX 0-DTE: no
expiry-gravity day, walls sit hundreds of points away.

| t | spot | PCR-OI/vol | max pain | net GEX | flip | ATM (strike/CE/PE/IVc/IVp) |
|---|---|---|---|---|---|---|
| 09:16 | 22,692.85 | 1.04/1.11 | 22,700 | +12.8 | 23,300 | 22700 153.95/204.40 15.05/17.90 |
| 10:00 | 22,759.55 | 1.06/0.84 | 22,700 | +27.8 | 23,200 | 22750 162.55/152.00 13.82/15.08 |
| 11:00 | 22,830.9 | 1.37/0.82 | 22,800 | −24.2 | None | 22850 153.05/154.05 14.24/14.03 |
| 12:00 | 22,852.05 | 1.35/0.84 | 22,800 | −7.8 | None | 22850 156.75/144.75 13.69/14.18 |
| 13:00 | 22,833.85 | 1.30/0.88 | 22,800 | −2.1 | None | 22850 140.05/148.75 13.11/13.72 |
| 14:00 | 22,895.85 | 1.38/0.88 | 22,800 | −3.5 | None | 22900 149.95/132.80 13.15/13.08 |
| 14:25 | 22,936.25 | 1.37/0.89 | 22,850 | +2.9 | 23,800 | 22950 142.30/140.50 13.37/12.97 |
| 14:29 | 22,926.05 | 1.43/0.88 | 22,850 | −11.3 | None | 22950 142.75/135.90 13.17/12.71 |
| 14:54 | 22,951.05 | 1.43/0.89 | 22,850 | −8.2 | None | 22950 155.20/129.40 13.37/13.10 |
| 15:08 | 22,953.3 | 1.43/0.89 | **22,900** | −10.3 | None | 22950 153.70/121.95 13.15/12.47 |
| 15:29 | 22,936.75 | **1.42**/0.92 | **22,900** | −12.3 | None | 22950 148.85/129.20 13.39/12.53 |

Verification of the prompt's NIFTY figures: **PCR 1.42 ✓** (tape close; live
16:27 prints 1.45), **max pain 22,900 ✓** (drift path 22,700→22,750 @10:10 →
22,800 @10:30 → 22,850 @14:11 → 22,900 @15:02), **GEX negative into the close ✓**
(−8 to −14 all afternoon, flip None — dealers short-gamma below spot, yet no
downside cascade; the market simply ground higher), **ATM IV avg (13.39+12.53)/2 =
12.96 ✓**, **RV 9.04 ≈ 9.06 ✓** (live `regime.rv`; `iv` 13.0, ratio 0.70),
**strength 43 neutral ✓** (RSI 39.45, EMA9 22,940.17 / EMA20 22,941.6 / EMA50
22,938.43 — spot pinned inside a 3-pt EMA cluster; `pos_in_range` 0.917).

Unusual details worth keeping:
- **09:17–09:19 wall flip-flop.** Live `structure` log: 09:17 "22,700 resistance
  became support" then 09:19 "22,700 support became resistance (put wall 7.0M →
  call wall 8.7M)", 09:22 "spot lost 22,700 put-wall support (22,682.8)" — the
  day low 22,682.85 printed in the same minute. Morning flush resolved upward.
- **Put-write under the rally, same signature as SENSEX but weekly flavour:**
  total PE OI 128.4M → 183.6M (+55M) vs CE OI 123.0M → 129.1M (+6M); live
  `positioning`: ce_doi +10.3M vs **pe_doi +64.3M**, verdict **bullish**
  (split 99%). Close walls: calls 23,000 (8.1M) / 23,200 / 23,100 vs puts 22,700
  (9.7M) / 21,500 / 22,800 — the market is cushioned, not cornered.
- **Day range:** open 22,692.85 / high 22,955.6 / low 22,682.85 / close 22,936.75
  (+243.9 intraday, +237.9 / **+1.05%** vs prev close 22,698.85). NIFTY never
  shared SENSEX's 14:25 vertical episode — its 14:25→14:29 prints drift
  22,936→22,926, i.e. the impulse was a SENSEX/0-DTE-local event.

## 2. SENSEX figure verification (independent pass over the companion report)

All prompt figures check out against primary files (tape row / chain10s snap):
- **Call wall 9.44M → 1.78M:** tape `chain.'74000'` CE OI 9,438,760 @13:14 →
  2,201,920 @15:29:08; chain10s final 15:29:58 **1,783,380** ✓ (the 1.78M is the
  chain10s true-close snap, not the stale-spot tape row).
- **Put OI 1.41M → 6.5M:** 74,000 PE OI 1,413,180 @13:14 → 5,523,020 tape-close;
  chain10s final **6,531,860** ✓ (same snap-timing subtlety; 74,000 PE LTP 0.20).
- **Max pain 73,800 → 74,000/74,100:** tape MP 73,800 →73,900 @13:58 →74,000
  @14:29 to expiry; **live post-close recompute prints 74,100** (spot 74,151.04,
  scope 11,849 pts) — max pain kept chasing even after the close auction.
- **Pin 74,100–74,200:** final chain10s snap 74,100 CE 51.75 / PE 0.20; **74,200
  CE 0.25 / PE 49.10** ✓; 74,300 CE 0.15 / PE 148.95 ✓.
- **ATM IV 89.11/76.9** ✓ (tape 15:29:08, strike 74,100); **net GEX +205.61** ✓
  (tape 205.6) — arithmetically true 60 s pre-expiry, economically meaningless.
- **+108.1 in ~44 s** ✓ (chain10s 14:25:04 73,987.9 → 14:25:48 74,096.0);
  **+58.6 in 10 s** ✓ (15:29:48 → 15:29:58 → 74,151.04 close); **high 74,164.66**
  @15:08:56 ✓ (chain10s max; live candles block H 74,166.16 — 1.5-pt venue
  rounding, immaterial).

## 3. Cross-market read

- **Magnitude:** SENSEX +905.01 (+1.24%), NIFTY +237.90 (+1.05%) — SENSEX excess
  ≈ 19 bp, fully explained by 0-DTE mechanics + heavyweight mix (Adani Ports
  +17% profit / +5% stock, Kotak +4.3%, Power Grid/Jio day-2), not by a
  SENSEX-specific fundamental.
- **Structure differs by expiry:** SENSEX 0-DTE — walls within ±200 pts, MP
  gravity + pin; NIFTY 5-DTE — walls 60–1,400 pts away, MP a trailing indicator
  (+200 drift chasing spot), positioning bullish 99/1. Same directional bet
  (put-write under rally, call-volume dominance: SENSEX PCR-vol 0.87, NIFTY 0.92)
  expressed at different gamma.
- **Vol:** VIX 15.12, −7.8% (day 15.09–16.57) vs NIFTY RV 9.04 — IV/RV 0.70 is a
  normal post-rally crush, not dislocation. Press-cited "VIX −6.5%" was the
  midday print.
- **Breadth/heavyweights (yfinance dailies + press):** HDFC Bank 683.3 **−0.29%**,
  Kotak 459.0 +4.32%, INFY +2.08%, ITC +2.12%, SBI +1.58%, Bharti +1.23%, L&T
  +0.94%, RIL +0.81%, TCS +0.73%, ICICI +0.65%, Axis +0.41%. Sector: Realty +2.7%,
  FMCG +2.3%, Auto −0.24%; Midcap +0.98%, Smallcap +0.93%; NSE breadth
  2,502/1,638. Twelve NIFTY-50 names red (Trent −2%+ pre-earnings). Nothing here
  supports a single-stock explanation — and note Moneycontrol's "RIL lent the
  most support" vs HDFC's drag: index maths, not a story.
- **Macro stack (press consensus, not causal proof):** Fed hold 3.75–4% (Warsh:
  inflation "remains elevated"; Dec hike odds ~85%); 2nd straight FII buy day
  (+₹872 cr Wed; +₹4,240 cr Mon per ET — Tuesday's figure); DII +₹643 cr; LTCG-cut
  hopes (Jefferies); Q2 beats (Adani Ports, HUL +3%, Asian Paints +7% + dividend,
  Adani Ent +5%); crude $114–115 (Saudi refinery attack overhang), US 10-y >5%,
  rupee 95.23. Overhangs that failed (GIFT −64 pre-open, Alphabet miss) explain
  acceleration better than any 14:25 headline — none found, consistent with a
  technical wall-break trigger.
- **Technicals (press analysts):** NIFTY broke the flagged 22,780–22,825
  resistance (20-DEMA) and closed above R2; next reference 23,100–23,300;
  support 22,500–22,700. SENSEX closed above live R2 (74,046.88).

## 4. Data-quality catalogue (for the next reader of these tapes)

| # | Artefact | Evidence | Handling |
|---|---|---|---|
| 1 | SENSEX spot frozen 15:15→15:29:08 @74,092.48 | 15 consecutive tape rows flat; chain10s moves | Use chain10s for 15:1x–15:2x path |
| 2 | NIFTY spot frozen 15:16:41→15:28:41 @22,940.75 | 13 consecutive tape rows flat; final row 22,936.75; yf 15:28–15:30 confirms 22,940.75→22,936.75 auction | Same — tape LTPs stale, OI/IV live |
| 3 | yf phantom highs 74,607.2 (15:27), 74,539.6 (15:29) | Only 2/376 bars >74,300; chain10s contradicts | Never quote yf highs unfiltered |
| 4 | yf phantom dip 15:20–15:24 (lows to 73,721) | ~300 pts under chain10s floor 74,070 | Same |
| 5 | SENSEX gap 14:44:03→14:54:20 (617 s) | gaps.jsonl `timeout` run 14:42–15:09 | Path via chain10s; Δ read gap-to-gap |
| 6 | NIFTY gap 14:43:58→14:54:41 (643 s) + nine ~110 s gaps (09:16, 12:36, 13:17, 13:34, 13:54, 14:15, 14:25→14:29 211 s, 14:34, 14:39) | 356 rows vs ~373 session minutes | Same; 13:18/13:34 "502s" = the two ~110 s midday gaps (fetch timeouts, recovered — chain10s 10-s cadence continuous, no 502 trace in reachable logs) |
| 7 | SENSEX morning missing (tape from 13:14:47) | 590 chain10s rows, same start | Morning = yf + press only |
| 8 | NIFTY 09:16 open vs 09:15 chain10s | chain10s starts 09:15:45 | Negligible |
| 9 | `news_articles` stale (latest 2026-10-15) | 20,384 rows, none for 10-29 | Press used; flag DB ingest lag |
| 10 | RELIANCE daily-candle/pivot degradation | log `daily candles unavailable … pivots/baseline degraded` | Index pivots fine (NIFTY classic; SENSEX classic post-close) — single-name only |
| 11 | 52W historical-candle quota incident | No matching lines in reachable `logs/alphashri.log` window | Unverifiable from here; needs owner log |
| 12 | Tape-vs-chain10s close-timing mismatch (1.78M vs 2.20M wall; 6.5M vs 5.5M puts; live MP 74,100 vs tape 74,000) | Stale-spot tape row vs 15:29:58 chain snap | Always cite the snap timestamp with the figure |

## 5. Verdicts

- **Was anything *manipulative* or broken? No.** No cascade, no put-wall breach
  (PCR-OI put-heavy all day both indices), no single-stock ramp, no feed
  corruption beyond documented auction-freeze/yf phantoms. The weirdest-looking
  numbers (IV 89, GEX +205, yf 74,607) are all artefacts with receipts.
- **What actually happened:** oversold bounce + Fed hold + FII day-2 + Q2 beats
  drove a broad cash rally (NIFTY's clean full-day tape proves the ex-0-DTE
  shape); SENSEX 0-DTE added a 14:25 wall-break kicker (+108/44 s), put-write
  floor, MP chase and an auction-aided pin close (+58.6/10 s).
- **What to watch next session:** whether NIFTY holds above 22,900/R2 (failed
  22,700-hold on 28-Oct per LKP), whether SENSEX opens back below the expired
  pin (74,100–74,200 gravity disappears with the contract), FII flow continuity
  ($3.74 bn October outflow vs 2 buy days), crude/rupee, and Trent earnings
  follow-through.
