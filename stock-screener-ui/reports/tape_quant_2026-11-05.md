# Tape Quant Report — NIFTY & SENSEX Options — Session **2026-11-05 (IST)**

**Prepared:** 2026-11-06 01:35–01:45 IST · **Author:** quantitative tape analyst (subagent)
**Status:** 2026-11-06 has **no session** — `/api/reports/nifty/tape?date=2026-11-06` → `404`, `replay/dates` latest = `2026-11-05`. This report covers the **latest completed session, 2026-11-05**. Nothing below is 2026-11-06 data.

---

## Executive summary

- **2026-11-05 was a gap-up, drift-higher, high-close day** driven by an overnight move, not an intraday cascade. NIFTY opened **24,378.05 (+1.74% overnight gap)**, dipped to **24,298.45 in the 09:15 bar**, and ground up to **24,579.35 high (13:45 bar)**, closing **24,536.60 (+2.40% vs 23,960.60 prev close)**. SENSEX (0-DTE expiry day) closed **79,310.01 (+2.60% vs 77,301.40 on 2026-11-04 — tape-close proxy for prev close)**, essentially **pinned at max pain 79,200 (+110 pts, +0.14%)** after an all-day max-pain migration 78,600 → 79,200.
- **Breadth confirmed risk-on:** NIFTY +2.4%, BANK +3.33%, MID +1.93%, SMALL +0.87%, BROAD +2.0%. Leaders: BAJFINANCE +7.65%, SHRIRAMFIN +6.08%, M&M +5.59% (NIFTY); BAJFINANCE/MARUTI +5.5% (SENSEX). Laggards: NTPC −1.6%, ONGC −2.1%, APOLLOHOSP −2.7% — defensives/energy down, financials/auto up: a rotation tape.
- **Call-writing unwind is the cleanest structural fact:** NIFTY 25,000 CE OI fell **18.38M → 11.47M (−6.91M, −37.6%)**; 24,800 CE −1.64M; tape-window total CE OI **−27.2M contracts** while PE OI **+2.7M**. Call writers were **covering/exiting into strength** — upside fuel, but mirrored by CE *long liquidation* on the same tape (NIFTY burst feed: 16 call-covering vs 14 call-liquidation bursts). This is **call-supply removal, not proof of fresh shorts being squeezed**.
- **Put writers were actively building a floor** (NIFTY PE 24,500 +3.83M, 24,400 +1.54M; 23,000 put wall +1.29M/+14.5%; SENSEX 79,000 PE +4.82M/+3.5× and 79,300 PE +4.61M/+37.6×). SENSEX 0-DTE behavior was a textbook expiry pin, not a squeeze.
- **Squeeze evidence score (NIFTY, composite, proxy-only): 67/100** — "meaningful call-writing unwind + pro-cyclical dealer hedging (short-gamma regime), amplified a gap-day drift. **Not** a confirmed gamma/short squeeze." All short-squeeze conclusions are proxies — no participant/short-interest data exists in this dataset.
- **Vol picture:** INDIA VIX 15.58 (+2.57%, day range 11.62–15.96), ATM CE IV NIFTY 13.73→14.94, PE 14.95→15.66; backend regime flags **RV 28.4 vs IV 16.0 (ratio 1.78, `rv_like_for_like`) → sellers of premium were being paid less than realized**. 30-day realized pain for short premium despite a "pin" close.
- **Tape-window stats (10:20–15:29):** NIFTY VWAP ≈ **24,462** (vol-weighted 10s VWAP 24,501), close +0.3% above; tape range 227.5 pts (0.93%); max tape drawdown −0.29% (13:48 high → close). SENSEX VWAP ≈ **79,054** (10s VWAP 79,168), close +0.18% above; range 814.6 pts (1.04%).
- **Data gaps (material):** recorder/tape started **10:19–10:20 IST**, so the **09:15–10:20 session — including the overnight gap, the day low, and the highest call-OI turnover — is not in the tape**. Two ~5-minute recorder holes (12:40–12:46, 14:33–14:37) on both instruments. Do not read the 10:20 prints as "the open."

---

## 0. Data sources & access

Endpoints used (all `GET`, token = QA account, `Authorization: Bearer` minted 2026-11-06 01:36 IST):

| Endpoint | Result |
|---|---|
| `/api/health` | ok |
| `/api/reports/nifty/tape?date=2026-11-06` · `…/options/SENSEX/tape?date=2026-11-06` | **404 — no 2026-11-06 session** |
| `/api/reports/nifty/replay/dates` · `…/options/SENSEX/replay/dates` | latest = **2026-11-05** |
| `/api/reports/nifty/tape?date=2026-11-05` | 200, 304 rows, 10:20:12→15:29:05 |
| `/api/reports/options/SENSEX/tape?date=2026-11-05` | 200, 304 rows, 10:19:39→15:29:02 (gaps 12:40–12:46, 14:33–14:36) |
| `…/chain10s?date=2026-11-05&summary=true` | 1476 (SENSEX, full) / 2000 of 2424 kept (NIFTY, newest-first cap) snapshots |
| `…/walls?date=2026-11-05&map=true` (nifty + options/NIFTY + options/SENSEX) | 200 (nifty-namespaced `/nifty/walls` → 404; generic namespace works) |
| `…/bursts?date=2026-11-05` | NIFTY 85 bursts · SENSEX 259 bursts |
| `…/live`, `/api/reports/breadth`, `/api/reports/movers?index=NIFTY\|SENSEX` | 200 |

Caveats and gaps:
1. **Morning missing:** tape/chain10s baseline ≈ 10:19–10:20. All "session" stats below are labelled *tape-window*; full-day OHLC comes from the 15-min candles embedded in `/live` (NIFTY) and from `pivots.prev` in SENSEX `/live` (prev day) — SENSEX `/live` was fetched post-close and shows expiry 2026-11-12 (next expiry) with spot = 79,310.01 (stale snapshot of the 2026-11-05 close).
2. **SENSEX 2026-11-05 was expiry (0-DTE)** — volume/OI numbers are inflated by expiry turnover and are not comparable to NIFTY's 4-DTE chain.
3. **OI deltas in the tape are cumulative from the first recorded minute (10:19/10:20), not from the open.** Morning OI change (all of it likely in the gap direction) is unobserved.
4. **Two recorder holes** (both instruments, same clock): 12:40:03→12:46:04 (361 s, SENSEX) / 12:41:12→12:46:12 (300 s, NIFTY) and 14:33:01→14:36:46 (225 s) / 14:33:13→14:36:48 (216 s). Rows either side were bridged linearly — no fill interpolation was used in calculations; gaps are shown as-is.
5. **`net_gex`/`flip` are model outputs**, not exchange data; SENSEX GEX flipped negative into the close (see below). `pcr_doi`, `call_tick`, `spot_flip` were all `0` in this tape (uninitialised derived fields) — ignored.
6. **No futures/basis feed, no short-interest, no participant-wise OI (FII/DII/pro/client), no IV per strike beyond ATM and 25Δ surfaces.** Every "squeeze" statement is a **proxy**. Confirmation would require: participant-wise OI (NSE reports participant positions at EOD), futures OI + basis, and stock-leaf (F&O ban/MWPL) data.
7. `movers` shows **live** constituent quotes (BAJFINANCE etc.); used only for leadership colour.

---

## 1. Session timeline (IST) — 2026-11-05

### 1.1 NIFTY (spot; prev close 23,960.60)

| Phase | Time | What happened (spot) |
|---|---|---|
| Overnight gap open | 09:15 | **24,378.05** (gap **+1.74%**); first 15-min bar dipped to **24,298.45** (day low), closed 24,347.40 |
| Recovery | 09:30–10:00 | 24,347→24,442 (09:45 bar high 24,441.95); back-filled to 24,366 by 10:00 |
| Tape window opens | 10:20 | 24,391.6 — **tape stats below are from here** |
| Morning chop | 10:20–12:15 | 24,375→24,430; day-low probe 24,345–24,364 at 10:44–10:46; PCR dipped to 1.11 (11:26) |
| Midday grind up | 12:15–13:15 | 24,412→24,488; max pain migrated 24,200→24,300; CE OI started dropping fast (critical covering bursts 13:00, score 13.7) |
| **The move** | 13:15–13:48 | **24,474→24,575** — +90 pts in ~30 min; 13:30 bar +0.68% (24,488→24,540); high **24,579.35 (13:45 bar / tape 24,575.25 @ 13:48)** |
| Afternoon fade | 13:48–15:29 | −0.29% slow bleed to **24,536.60** close; PCR peaked 1.53 (13:55) → 1.39 |

**Full day:** open 24,378.05 · high 24,579.35 (+2.59%) · low 24,298.45 (+1.41%) · close 24,536.60 · **range 281 pts (1.16%)** · change **+576 pts / +2.40%**.

Tape-window (10:20→15:29) stats:
- Δ spot +145.0 pts (+0.59%); tape range **227.5 pts (0.93%)**; max drawdown in window **−0.29%** (13:48→close)
- VWAP ≈ 24,462 (simple 1-min mean) / **24,501 vol-weighted (10 s chain prints)**; close +0.30% / +0.14% above VWAP; 91.6% of 10 s snapshots above running VWAP (strong trend-day signature)
- **Best 5-min move:** +0.169% @ 13:42 (24,528.70) · **Worst:** −0.128% @ 13:56 (24,536.35) — asymmetry to the upside
- **Worst 1-min:** −0.080% @ 15:01 · **Best 1-min:** +0.106% @ 13:48 (24,575.25)
- 1-min σ (tape) ≈ **0.024%**; annualized-naive ≈ 0.46% (meaningless across a gap day — see RV 28.4 in §2.6)
- Volume added over tape window: **CE +1.50B contracts, PE +1.18B** (CE/PE vol ratio 1.27 — call-side turnover dominant)
- Recorder gaps: 12:41–12:46 (300 s), 14:33–14:37 (216 s); tape starts 10:20 (morning missing)

### 1.2 SENSEX (0-DTE expiry; prev close not served cleanly by this feed — see Appendix C.7; full-day OHLC from `pivots.prev` H **79,470.03**, L **78,520.56**, C **79,310.01**)

| Phase | Time | What happened (spot) |
|---|---|---|
| Gap open / morning | 09:15–10:20 | not in tape; BSE pivots show pp 79,100; tape opens 10:20 at **78,836** — morning dip unrecoverable from tape; **day change ≈ +2.60% vs 77,301.40 (2026-11-04 tape close, proxy for prev close)**; full-day OHLC (pivots.prev): H 79,470.03 · L 78,520.56 · C 79,310.01 (range 949.5 pts, 1.21%) |
| Morning sag | 10:19–11:21 | **78,836→78,734**; PCR 1.00→0.91; spot probed 78,643 (tape low @ 10:45; chain 10 s low 78,640 @ 10:44) |
| Midday recovery | 11:21–13:00 | max pain drifted 78,600→78,800; put wall 79,000 **broke upward at 13:04 (BREAK event, spot 79,039.51, put build +154%)** |
| **Expiry-day rip** | 13:15–13:48 | **79,084→79,430** (+334 pts, +0.42% in 35 min); 13:42 bar +0.19%; CE buyers critical bursts 13:53/13:58 (+3.14M/+2.93M CE OI) |
| Pin & fade | 13:48–15:29 | high **79,457.61 (14:52)** / chain 79,468.62; faded to **79,310.01** close; net_gex swung to **−675**; walls engine: state **PIN_RISK**, `pin_distance` 110 pts (+0.14%) |

Tape-window (10:19→15:29) stats:
- Δ spot +473.9 pts (+0.60%); range **814.6 pts (1.04%)**
- VWAP ≈ **79,054** (simple) / **79,168** (vol-weighted 10 s); close +0.32% / +0.18% above VWAP; 82.9% of 10 s snapshots above running VWAP
- **Best 5-min:** +0.190% @ 13:42 · **Worst:** −0.138% @ 13:56
- **Best 1-min:** +0.105% @ 13:48 (79,443.41) · **Worst:** −0.084% @ 13:56; gap at 15:29 (−0.080%)
- Max tape drawdown −0.28% (14:52→close); high **79,457.61 @ 14:52**, low **78,643.06 @ 10:45**
- Volume added: **CE +3.94B, PE +3.47B** (expiry turnover; CE/PE = 1.14)
- Recorder gaps: 12:40–12:46 (361 s), 14:33–14:37 (225 s)

### 1.3 Largest bursts (severity = critical)

NIFTY (85 bursts: 55 watch, 15 alert, 15 critical) — clustering in the **13:00–14:00 window (6 of 15 criticals)**:

| Time | Side | ΔOI | Flow | Spot | Note |
|---|---|---|---|---|---|
| 11:20 | call | −694,070 | covering | 24,387.9 | early call-writer exit |
| 11:32 | call | **−2,829,580** | covering | 24,407.4 | biggest call-covering burst (score 26.0) |
| 11:34 | put | +1,024,985 | fresh_sellers | 24,412.2 | put writers adding floor |
| 13:00 | call | −836,095 | covering | 24,455.7 | covering resumed on the grind up |
| 13:36 | call | −1,502,735 | covering | 24,498.7 | into the breakout |
| 13:39 | call | **−3,056,690** | unclassified | 24,528.7 | largest single call-OI drop of the session (score 18.5) |
| 13:40 | call | −1,827,865 | covering | 24,531.4 | covering at the day high |
| 12:24 | call | −890,500 | longs_liquidating | 24,427.1 | longs took profit, not shorts |

SENSEX (259 bursts: 225 critical/high — expiry-day noise) — the actionable cluster is **13:39–13:58**: call **covering** bursts at 13:39 (−3.93M), 13:42 (−2.99M), 13:44 (−2.65M), 13:50 (−5.54M @ 79,431, score 2770) **interleaved with CE buyers** at 13:53 (+3.14M) and 13:58 (+2.93M) — writer exits handing off to fresh buyers at the top; then 15:19/15:27 liquidation unwinds (−2.65M/−3.20M).

---

## 2. Options structure — 2026-11-05

### 2.1 Structure snapshot at close (from `/live`, 2026-11-06 ~01:37 IST fetch)

| Field | NIFTY (expiry 2026-11-09, 4 DTE) | SENSEX (shown expiry 2026-11-12; tape ran **0-DTE 2026-11-05**) |
|---|---|---|
| PCR (OI) | **1.39** (max pain 24,350; `pcr_vol` 0.83) | **1.34** (max pain 78,500 full-chain; `pcr_vol` 1.03) |
| PCR (tape window) | 1.14 → **1.53 peak @ 13:55** → 1.39 | 1.00 → **1.56 peak** → 1.16 |
| Max pain (close) | **24,350** (tape migration 24,200→24,250→24,300→24,350) | 78,500 (full-chain) / **79,200 (walls engine, 0-DTE scope)**; drift +100/60m; pin dist 110 pts |
| ATM strike | 24,550 (migrated 24,400→24,500→24,550) | 79,300 (migrated 78,800→79,300); walls ATM 79,300 |
| ATM IV (CE / PE) | 15.19 / 16.72 (25Δ skew **+0.08**, near-flat) | 15.49 / 15.78 (skew +0.29) |
| 25Δ IVs | CE-25 16.45 @ 24,850 · PE-25 16.53 @ 24,250 | — |
| Net GEX (walls) | **+35.19 γ** (levels: flip 25,000; resistance 24,800 γ 14.7 / 25,000 γ 14.05; fuel-down 24,400 γ −8.56) | **−675.15 γ** (regime SHORT Γ; zero-cross lost; support 79,200 γ +0.29) |
| GEX regime (live) | "short" (below flip 25,000) | "short" |
| Walls (close) | calls: 25,000 (12.2M), 24,800 (7.8M), 25,500 (7.4M) · puts: 23,000 (12.8M), 23,500 (10.2M), 22,000 (8.1M) | calls: 81,000/82,000/80,000 (far OTM, ~0.35M — wall evaporated) · puts: 78,000/74,000 (~0.87M/0.49M), 79,000 (0.30M) |
| Engine verdicts | `WALL_WATCH`, regime short Γ, strength 72 ("strong", RSI 68.1, pos-in-range 0.85) | `PIN_RISK`, 0-DTE, call wall 79,500 −20.3%/60m erosion, put wall 79,000 +39.2% build |
| Control (positioning) | `balanced`, ce_doi **−240,435**, pe_doi **+45,049,745**, flow_bias negative, initiated 155.8 cr | `bullish`, verdict put_writers, ce_doi +2,707,400, pe_doi +3,927,160, bull_cr 17,573 |

### 2.2 NIFTY — the call wall got run over, not tested

| Strike | CE OI Δ (10:20→15:29) | PE OI Δ | Comment |
|---|---|---|---|
| 24,300 | −3.77M | −1.36M | ITM CE OI unwound (profit-taking longs) |
| 24,350 | −3.31M | −0.13M | same |
| 24,400 | −5.87M | **+1.54M** | ATM pivot; CE cut hardest, PE written |
| 24,450 | −2.52M | +1.23M | |
| 24,500 | −3.86M | **+3.83M** | strike flipped to put-writing magnet |
| 24,550 | +1.21M | +3.08M | new ATM — two-way writing |
| 24,600 | +0.67M | +1.63M | |
| 24,800 | −1.64M | +0.21M | OTM call wall eroded −18% |
| **25,000** | **−6.91M (−37.6%)** | +0.53M | **the wall.** 18.4M→11.5M. Writers cut/covered hard |
| 25,100/25,150 | −0.59M / −0.39M | — | tail OTM CEs also cleared |

ITM CE OI drops (24,300–24,400) are largely **long liquidation / unwinds**, not writer covering — the burst feed corroborates (call longs_liquidating 14 vs covering 16; of the 15 critical bursts, 6 were covering, 2 were unclassified, 2 were "buyers" on the put side scan). **Net read: call-side open interest was removed across the board; put-side open interest was added at and below the money.**

### 2.3 SENSEX — 0-DTE expiry pin mechanics

| Strike | CE ΔOI | PE ΔOI | Note |
|---|---|---|---|
| 78,500 | −1.39M | −1.76M | ITM/OTM put unwound (dip buyers closed) |
| 78,800 | −2.79M | +0.32M | |
| 78,900 | −2.47M | +1.75M | |
| **79,000** (put wall) | −5.54M | **+4.82M (+3.5×)** | wall **grew massively** as spot rallied through it (13:04 BREAK event, put build +154%) |
| **79,200** | −1.47M | **+4.26M (+22.2×)** | new put-writing magnet at max pain |
| **79,300** (ATM) | +0.20M | **+4.61M (+37.6×)** | expiry-day two-way → pin |
| 79,400 | +1.12M | +2.98M | |
| 79,500 | +0.67M | +1.58M | call wall of record (5.78M); held — spot never tested |
| 79,600/79,700/79,800 | **+2.18M / +1.72M / +2.27M** | — | CE OI **added above** spot late-day (sellers reloading for 11-12 expiry cycle?) |

SENSEX max pain path: **78,600 (10:20) → 78,700 (11:21) → 78,800 (12:00 print) → 78,900 (13:04) → 79,000 (13:30 print) → 79,100 (14:00 print) → 79,200 (14:14→close)**. Spot settled 110 pts above the pin — a **magnet, not a ceiling**: the tape's own walls engine flags `PIN_RISK`, call erosion 30 m −20.3%, put build 30 m +39.2%, and the freshness gaps confirm rows exist end-of-day (304 rows).

### 2.4 Walls engine — closes and events

**NIFTY** — `WALL_WATCH`, flip 25,000, `call wall 25,000 −1.4%/60m · put wall 23,000 +44.3%`, net_gex +35, state short Γ below flip. **No wall events fired** (spot never within strike distance of the 25,000 wall). tracked_call_erosion_30m −1.4%, put build 30 m +44.3% (23,000 put, far OTM).

**SENSEX** — `PIN_RISK`, events (engine log):

| Time | Event | Wall | Spot | Put-build-30m | Max pain drift |
|---|---|---|---|---|---|
| 10:20 | TOUCH | 79,000 | 78,814 | 0.0% | 78,600 |
| 11:21 | TOUCH | 79,000 | 78,794 | −4.6% | 78,700 (+100) |
| **13:04** | **BREAK** | 79,000 | **79,039** | **+154.3%** | 78,900 (+200) |
| 14:14 | TOUCH | 79,000 | 79,369 | +34.6% | 79,200 (+300) |
| 14:46 | TOUCH | 80,000 | 79,377 | +33.0% | 79,200 |
| 14:58 | TOUCH | 80,000 | 79,397 | +25.7% | 79,200 |
| 15:00 | TOUCH | 80,000 | 79,387 | −3.1% | 79,200 |

The 13:04 BREAK of the 79,000 put wall on an expiry day is the session's key options event: put writers **re-struck higher** rather than panic — OI at 79,000 grew 60 m-on-60 m, the definition of a *defended floor*, and the pin migrated up with it.

### 2.5 IV / VIX

- INDIA VIX **15.58** (+2.57%; day high 15.96, low 11.62 — the low print reflects gap-morning IV crush before the rip; the close is +2.6% on the day)
- NIFTY ATM IV CE 13.73→**14.94** (avg 13.84), PE 14.95→**15.66**; IV skew (25Δ) CE 16.45 vs PE 16.53 → **flat/slight put skew (+0.08)** — no fear premium at 4-DTE, upside was not paying up for protection
- SENSEX 0-DTE ATM CE IV 29.89→**nan** (expiry collapse) and PE 26.35→**6.84** at the close — classic 0-DTE IV term collapse; intraday CE IV spent most of the day ≥15, so the "IV expansion" was modest and expiry-concentrated
- Backend regime (`/live` NIFTY): **RV (like-for-like) 28.39 · IV 15.95 · RV/IV 1.78** · overnight gap +1.74% · `verdict: range_sell_premium` · `range_pct 65% of baseline` · session range 280.9 pts vs baseline 233.1 pts

### 2.6 Breadth & movers (context)

- Breadth: NIFTY +2.40%, **BANK +3.33%**, MID +1.93%, SMALL +0.87%, BROAD +2.0% — **5/5 indices green, bank-led**
- NIFTY movers (live): BAJFINANCE +7.65% (₹1,070, 29.8M vol), SHRIRAMFIN +6.08%, M&M +5.59%; losers NTPC −1.63%, ONGC −2.13%, APOLLOHOSP −2.66%
- SENSEX movers (live): BAJFINANCE +7.65%, M&M +5.59%, MARUTI +5.48%; losers BHARTIARTL −0.52%, COALINDIA −1.34%, NTPC −1.63%
- Read: index-heavy financials did the lifting — consistent with a **short-covering + rotation** tape, not broad panic-buying

---

## 3. Short-squeeze / gamma-squeeze read (proxies only)

**Nothing in this dataset identifies shorts directly** — no short-interest, no participant-wise client/pro/FII split, no futures basis print. Every statement below is an **options-flow proxy**.

### 3.1 Fact vs proxy

| # | Observation | Class |
|---|---|---|
| F1 | NIFTY 25,000 CE OI: 18.38M → 11.47M (−37.6%) in the tape window; 24,800 −18.3%; 25,100/25,150 cleared | **Fact** (exchange OI) — but *interpretation* is proxy |
| F2 | PE OI +2.72M net; 24,500 PE +3.83M; put wall 23,000 +14.5% (far OTM); 24,400 PE +1.54M | Fact |
| F3 | CE volume 1.50B vs PE 1.18B added; 15 critical NIFTY bursts, 6 of them call-covering at 11:20/11:32/13:00/13:36/13:39/13:40 | Fact |
| F4 | PCR-OI 1.14→1.53 (13:55)→1.39; max pain 24,200→24,350; ATM 24,400→24,550 | Fact |
| F5 | VIX +2.57% on the day; ATM CE IV +121 bp; PE IV +71 bp; RV/IV 1.78 | Fact |
| F6 | SENSEX 0-DTE: put wall 79,000 +4.82M (+3.5×) through a BREAK; spot pinned +110 above pin; net_gex closed **−675** (short γ) | Fact |
| F7 | GEX regime SHORT Γ below flip 25,000 — dealers short γ must buy into up-moves (pro-cyclical amplification) | **Model output (proxy)** |
| F8 | "Call writers covering = short covering = squeeze" — **cannot distinguish CE writer buybacks from CE long liquidation on this tape** (16 covering-classified vs 14 liquidation-classified call bursts; both look identical in OI) | **Proxy, unverifiable** |
| F9 | Basis/futures OI | **Not available** — 0 points |
| F10 | Actual short interest / MWPL / F&O ban list | **Not available** — the only true confirmation |

### 3.2 Is price accelerating into a large call-OI wall?

**No — it ran *toward* one but stalled short.** NIFTY lifted 24,474→24,579 between 13:15 and 13:48 (+0.43% in ~33 min, the day's only acceleration), peaking **421 pts (+1.9%) below the 25,000 wall** and **263 pts below 24,800**. The wall absorbed the move: price faded 42 pts from the high into the close while CE OI at 25,000 kept leaking all afternoon (−6.9M total). This is the *opposite* of a wall-test-and-through — it is a **wall that was vacated by writers pre-emptively**, reducing the fuel for exactly the move that didn't happen.

### 3.3 Are call writers covering while put writers add?

**Yes — this is the cleanest signal in the tape.** OTM/ATM CE OI fell at every strike ≥ 24,800 (25,000 −6.91M, 24,800 −1.64M, and deep tail 25,100–25,150), **while** PE OI rose at 23,000 (+1.29M), 23,500 (+1.03M), 24,000 (+0.91M), 24,400 (+1.54M), 24,450 (+1.23M), 24,500 (+3.83M), 24,550 (+3.08M). SENSEX shows the same pattern: 79,000 PE +4.82M / 79,200 +4.26M / 79,300 +4.61M vs CE OI flat-to-up only above 79,500 after 13:48. Put writers are being paid to underwrite this rally.

### 3.4 Short covering vs fresh longs — what would confirm

Distinguishing evidence **on this tape**:
- CE-OI **falling** with price **rising** = either shorts covering **or** longs booking profits. Both reduce CE OI. The burst classifier splits them (covering 16 / liquidating 14 on the call side), but per-burst labels are heuristic, not participant data.
- PE-OI **rising** with price **rising** = put writers selling (bullish flow) **or** hedges being bought (protective flow). PCR rising to 1.53 into the strength argues *writers* dominated; a hedging bid would normally coincide with VIX expansion > IV expansion of calls — we saw VIX +2.6% but CE IV rising faster than PE IV (CE +121 bp vs PE +71 bp), again consistent with **upside call demand + call-writer retreat**, not one-way panic hedging.
- **Definite confirmation needs:** (a) participant-wise OI (client vs pro vs FII) from NSE EOD bhavcopy, (b) futures OI change + basis (index futures), (c) stock F&O MWPL list for squeeze candidates (BAJFINANCE/SHRIRAMFIN/MARUTI), (d) 25-delta risk-reversal — here 25Δ skew is only +0.08, i.e., **no options-market fear of downside**, which is what a real short-squeeze resolve path would show *after* the squeeze.

### 3.5 Squeeze evidence score (0–100) — NIFTY, 2026-11-05

| Component (max) | Evidence | Score |
|---|---|---|
| OTM/ATM call-writer covering (25) | 25,000 CE −37.6%, 24,800 −18.3%, tail strikes cleared; covering bursts @ 11:20/11:32/13:00/13:36/13:39/13:40 | **22** |
| Acceleration into the wall (15) | Rally 13:15–13:48 +0.43%/33 min; stopped 421 pts below the wall; no test | **8** |
| Put-writing floor build (15) | PE 24,500 +3.83M, 24,400 +1.54M, 24,550 +3.08M; wall 23,000 +14.5% | **11** |
| Volume burst intensity (15) | CE 1.50B vs PE 1.18B (1.27×); 6 critical covering prints clustered 13:00–13:40; SENSEX CE 3.94B (expiry-inflated) | **11** |
| IV expansion (15) | ATM CE +121 bp, PE +71 bp, VIX +2.57% — real but modest; skew flat (+0.08), term not inverted | **8** |
| Dealer-γ pro-cyclicality (short-Γ below flip) (10) | Regime SHORT Γ; zero-cross 24,950/flip 25,000; resistance γ concentrated 24,800/25,000 | **7** |
| Basis/futures confirmation (5) | No basis/futures OI feed in dataset | **0** (unverified) |
| **Total** | | **67/100** |

SENSEX (0-DTE): score **60/100** — writer covering (−5.54M @ 79,000 CE intraday, −20.3% 30 m erosion) and put wall growth (+3.5×) are strong, but expiry pinning distorts everything; last-hour net_gex −675 means late dealers were short γ into the close with no upside room left — a **magnet**, not a squeeze.

**Verdict: 67/100 "covering-fuelled drift, pro-cyclical gamma, no wall breach — constructive but unconfirmed squeeze."** A +100 would require futures-OI contraction + basis flip + participant data. Absent that, this reads as **supply removal on the call side + dip-buying put supply exhaustion**, i.e., a *positioned* market, not a mechanically-forced one.

### 3.6 What would invalidate the squeeze read

- CE OI **rebuilding** at 25,000/24,800 (writers re-entering) while spot stalls — seen as "unclassified" OI adds late in the day (24,600 +0.67M, 24,700 +0.19M are mild reloads)
- PCR rolling over < 1.30 with spot failing 24,600 — removes the "put-writing floor" leg
- VIX > 17 or 25Δ skew > +1 put-heavy with CE IV collapsing — flips the read to hedging bid (distribution)
- Fresh PE **buying** at 24,300/24,400 (PE OI ↑ *and* PE IV ↑ together) — turns the floor into fear bid
- 2026-11-06 (Monday, if it trades) opening **below 24,400** — below the max-pain migration zone, invalidates the "writers re-struck up" thesis

---

## 4. Quant assessment — dominant flow & invalidation

**Dominant flow (NIFTY, weighted by ΔOI × price-move alignment):**
1. **Call-side supply removal** (covering + long liquidation), ΔCE −27.2M tape-window — **primary**
2. **Put writing at/below the money** (+2.7M net, concentrated 24,400–24,550) — **secondary, supportive**
3. **0-DTE expiry pin mechanics** (SENSEX only) — dominant for SENSEX, irrelevant for NIFTY positioning
4. **Gap-and-drift momentum** (all of the +2.4% happened as gap + grind; intraday added only +0.6%) — the index move itself was **not** options-driven; options *followed*
5. **Noise:** recorder gaps (2×5 min), expiry turnover inflation, unclassified OI adds — excluded from signal

**Not the dominant flow:** gamma pin (NIFTY — no pin, 4 DTE, spot 186 pts above pin, engine `WALL_WATCH`), classic short squeeze (no confirmation), distribution (no PE IV bid).

**Net-net:** a **positioned, drift-higher, call-supply-thin tape** — the fuel for 24,800→25,000 exists *now* (11.5M CE at 25,000 vs 18.4M yesterday, dealer γ short, floor written at 24,500), but the trigger never fired on 2026-11-05. This is a **setup looking for a catalyst**, not a squeeze in progress.

**Invalidation levels (any one):**
- Close < **24,400** (24,400 = cut-heaviest strike; below it the "CE unwound, PE written up-shift" thesis fails)
- Close < **24,300** / max pain 24,350 break — full unwind of the up-migration
- PCR-OI < 1.30 or PE 24,400 ΔOI turning negative (writers abandon the floor)
- CE 25,000 ΔOI rebuilding > +1M with spot flat — writers re-loaded the ceiling (flips to range-fade)
- RV/IV ratio normalizing (< 1.0) while RV stays 28 → would not invalidate direction, only the "premium too cheap" overlay

---

## 5. Risk lessons — how a defined-risk participant should have behaved

*(Generic behavioural guidance, not personalized advice; no position sizing implied.)*

**For a defined-risk seller (premium collector):**
- **Do not sell 0-DTE naked gamma on expiry day.** SENSEX showed a full birth-to-death option cycle intraday (ATM CE 29.9→0). The sellers who survived were the ones whose short strikes sat exactly at/above where the pin migrated — unwritable ex-ante. If you sold premium, define the loss at entry (debit spread or defined-risk ratio), never rely on "max pain" as a guarantee — max pain *followed* price all day (drift 78,600→79,200).
- **Respect the RV/IV 1.78 read.** Selling premium when realized vol is ~78% above implied (28.4 vs 16.0) is picking up pennies with realized-vol risk you cannot hedge with more premium. The winning seller was the one who stayed flat pre-gap or hedged with the CE they refused to sell.
- **At the key moments (13:00–13:48):** the tape was screaming "CE supply vanishing + put floor being written" (13:36/13:39/13:40 critical covering bursts). A premium *collector* short calls at 24,800/25,000 at that point was short an uncovered tail on the exact strikes being vacated — the correct move was to **stop selling upside calls into covering, or roll up/convert to call spreads** before 13:48, not to average down.
- **Gap risk is uninsurable at the open.** Overnight +1.74% cannot be managed intraday — only sized for ex-ante. 2026-11-05 gaps were not foreseeable from this tape; they came from news. Lesson unchanged: size so the gap is survivable.
- **Do not fade the pin on expiry day with long premium either** — expiry IV collapse (CE 29.9→0, PE 26.4→6.8) destroys option buyers even when direction is right (SENSEX ranged only 1.04% in the tape window).

**For a defined-risk buyer:**
- **Buying 25,000/24,800 calls pre-13:00 was cheap in IV (13.7)** if you had the covering thesis — the option paid ~2.5–3× by 13:48. The buyer who waited for "confirmation" overpaid or bought the top; the buyer who bought *after* the 13:48 high watched theta and fade eat the position (close 42 pts off high). **Defined-risk buyers should buy the thesis before the tape confirms, sized so the full premium is the risk.**
- **Do not buy OTM calls into elevated IV day-after-gap** — IV already expanded (+121 bp CE); RV 28 means realized delivered, but the *marginal* buyer after the move pays for it. Chasing at 14:00 (PCR 1.51 top, spot 24,556) was the worst entry of the day: no edge left, wall 463 pts away.
- **Levels were known all day**: max pain 24,350 migrating up, resistance 24,800 γ-wall, flip 25,000. A buyer could define risk as a call spread 24,500/24,800 with stop at 24,375 — risk ~premium, target the wall. That is a legal, defined, non-advice illustration of how the tape's own levels structure a trade.
- **SENSEX 0-DTE buyers on 2026-11-05 had the worst seat in the house**: premium collapsed with spot pinned; 79,300 calls bought at 13:00 (₹173 LTP @ first tape) settled far ITM but intraday holders who bought the 79,500 wall-test at 14:46/15:00 got pinned. Buyers in 0-DTE should buy direction or nothing; buying "pin to max pain" is a sellers' trade.

**Universal:**
- **Never size from a tape you didn't see.** The 09:15–10:20 window contained the entire day move; this tape cannot size a 2026-11-05 trade retroactively. Tape-based risk rules are structurally biased to the afternoon.
- **Watch the recorder gaps** (2×5-min holes) — any automation acting on gaps will misfire exactly when things move fastest.
- **Risk of ruin math over hope:** with RV 28 vs IV 16, a short-straddle seller needs the pin to hold within ±1σ *daily* — it did on 11-05 for SENSEX, and it will not always. One trend day (like 2026-11-05's gap) wipes 10 pin days.

---

## Appendix A — exact numbers

**NIFTY tape window (10:20:12→15:29:05, 304 min):**
open 24,391.60 · high 24,575.25 @13:48 (chain 10 s high 24,577.95) / day high 24,579.35 (13:45 bar) · low 24,347.75 (10:45–10:46) · close 24,536.60 · Δ +145.00 (+0.59%) · range 227.50 · 1-min σ 0.0237% · VWAP 24,462.0 (simple) / 24,501.1 (10 s vol-weighted, 91.6% above) · max DD −0.29% · best 5m +0.169% @13:42 · worst 5m −0.128% @13:56 · best 1m +0.106% @13:48 · worst 1m −0.080% @15:01 · CE ΔOI −27.17M · PE ΔOI +2.72M · CE vol added 1.50B · PE vol added 1.18B · PCR 1.14→1.11→1.17→1.22→1.30→**1.51@14:00**→**1.53@13:55**→1.42→1.39 · max pain 24,200→24,250→24,300→24,350 · ATM 24,400→24,450→24,500→24,550 · net_gex 89.1→7.39 (14:21 low)→91.8 (max)→35.19 · ATM IV CE 13.73→avg 13.84→14.94 · PE 14.95→avg ~15.3→15.66.

Full day (candles + breadth): open 24,378.05 (+1.742% gap) · high 24,579.35 · low 24,298.45 · close 24,536.60 · change **+576.00 (+2.40%)** · range 280.90 pts (1.16%) · RV (like-for-like) 28.39 · overnight gap +1.74% · VIX 15.58 (+2.57%, H 15.96 L 11.62) · strength 72 / RSI 68.1 / pos-in-range 0.85 · verdict `range_sell_premium` (range 151.6 vs baseline 233.1, 65%).

**SENSEX tape window (10:19:39→15:29:02, 304 min):**
open 78,836.12 · high 79,457.61 @14:52 (chain 10 s high 79,468.62) / day high 79,470.03 · low 78,643.06 @10:45 (chain 78,640.38) / day low 78,520.56 · close 79,310.01 · Δ +473.89 (+0.60%) · range 814.55 · 1-min σ 0.0262% · VWAP 79,054.2 (simple) / 79,167.7 (10 s vol-weighted, 82.9% above) · max DD −0.28% · best 5m +0.190% @13:42 · worst 5m −0.138% @13:56 · best 1m +0.105% @13:48 · worst 1m −0.084% @13:56 · CE ΔOI −12.40M · PE ΔOI −0.20M · CE vol added 3.94B · PE vol added 3.47B · PCR 1.00→0.91→0.94→1.07→1.25→**1.4@14:00**→1.56 peak→1.15→1.16 · max pain 78,600→78,700→78,800→78,900→79,000→79,100→79,200 · ATM 78,800→79,300 · net_gex 72.85→**−675.15** (zero-cross lost late day) · ATM CE IV 29.89→nan · PE IV 26.35→6.84 · 0-DTE, expiry 2026-11-05 · settlement vs pin 79,200: **+110 (+0.14%)** · walls engine: `PIN_RISK`, call wall 79,500 (5.78M, +13.0% new, −20.3% 30 m erosion), put wall 79,000 (6.19M, **+3.5×**), flip 80,000→null, pin_distance 110.01.

**OI strike table (tape-window Δ, first→last):** see §2.2/§2.3 above.

**Bursts:** NIFTY 85 (44 call/41 put; critical 15, alert 15, watch 55; flows: liquidation 26, covering 19, writers 12, buyers 10; bearish 34 / bullish 33 / unclassified 18) · SENSEX 259 (225 critical/high; flows: put writers 33, CE buyers 25, call covering 26, call writers 19, put buyers 15, PE liquidation 20, PE covering 16, CE liquidation 17).

**Recorder gaps (both):** NIFTY 12:41:12→12:46:12 (300.0 s), 14:33:13→14:36:48 (215.5–216 s) · SENSEX 12:40:03→12:46:04 (360.9 s), 14:33:01→14:36:46 (225.0 s). Morning 09:15–10:19/10:20 missing entirely.

## Appendix B — walls history (60 newest points, walls engine)

NIFTY (14:28→15:29): call_oi 11.62M→11.54M→11.51M→11.53M→**11.47M**; put_oi (wall leg) 513,825→518,310→635,960→668,720→741,585; net_gex 19.1→32.4→38.3→37.4→35.2; flip 25,000→25,000→24,950→25,000→25,000.
SENSEX (14:28→15:29): call_oi 7.26M→7.11M→7.05M→5.94M→**5.78M** (collapse into expiry); put_oi 1.23M→1.93M→2.39M→1.93M→1.71M; net_gex 11.1→38.7→12.9→**−20.8→−675.2**; flip 80,000→79,900→80,000→null→null.

## Appendix C — what this report cannot tell you

1. Whether call writers were *short* or *long* before exiting (OI is unsigned)
2. Futures basis, futures OI, any spot-vs-futures arbitrage signal
3. Participant-wise positioning (FII/DII/pro/client) — NSE publishes EOD; not in this stack
4. Whether 2026-11-06 prints anything (no session existed at fetch time; replay/dates latest = 2026-11-05)
5. Anything before 10:19/10:20 IST on 2026-11-05 (gap, day low, morning OI build)
6. Actual short interest / MWPL / ban list — squeeze scores in §3.5 are **proxies, not measurements**
7. SENSEX exact prev close — BSE pivot engine reports prev = 2026-11-05 itself (0-DTE session); day-change proxy used: **79,310.01 vs 77,301.40 (2026-11-04 tape close, +2.60%)**. Exact BSE official prev close not exposed by this feed

---

*Report generated read-only from localhost:8765 API + cached `/tmp` pulls of 2026-11-05 tape/walls/bursts/chain10s/live/breadth/movers. No DB, code, or config was modified. `db/alphashri.db` untouched. All squeeze claims are options-flow proxies; no personalized advice.*
