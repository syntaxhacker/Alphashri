# Post-close attribution — the 30 Dec 2026 final-23-minute bounce (NIFTY / SENSEX)

**Prepared:** 30 Dec 2026, 03:42 PM IST · **Window:** 30 Dec 2026, 03:07 PM IST → 03:30 PM IST (final 23 minutes of the continuous session plus the 03:30 PM IST close print) · **Advisory research only — no orders, no DB writes.**

## Headline answer

NIFTY rose **+120.75 pts (+0.48%)** from its 03:00 PM IST bar low of **25027.25** to the **25148.00** close, and SENSEX rose **+405.29 pts (+0.50%)** from its **81465.57** low on the 03:07 PM IST bar to the **81870.86** close. The evidence supports a **broad, short-covering / mean-reversion bounce inside a lower-high downtrend**, not a confirmed higher-timeframe (HTF) reversal and not a single-name or single-catalyst squeeze:

1. **Breadth, not a two-name squeeze:** 41 of 50 NIFTY 50 constituents rose in the window; cached index weights × stock moves attribute **+123.17 pts** of the **+119.05 pts** 03:07→03:29 PM IST index advance (residual −4.12 pts from weight vintage/rounding). RELIANCE was the largest single contributor (+35.92 pts, ~30% of the move), with the five biggest NIFTY banks adding +37.97 pts.
2. **Options tape = short covering + PE writing, with call IV crush:** mapped call OI *fell* while call LTP *rose* and call IV *crushed* on both indices — the signature of call-short unwinding, not aggressive fresh long-call buying. OTM put OI also fell while at-the-money put OI *rose* (PE writing into the bounce).
3. **Structure = mean reversion from oversold into a fresh BULL FVG:** price had been below bearish FVG resistance during the sell-off, then formed BULL FVG support at 03:28 PM IST and closed inside it.
4. **No catalyst is asserted:** no news, policy, flows or GIFT Nifty cue is claimed. GIFT Nifty data is **unavailable/unverified** in this environment and is explicitly excluded from the attribution.

## 1. Exact tape in the final 23 minutes

From real Upstox V3 1-minute index candles (`/v3/historical-candle/intraday/.../minutes/1`, GET-only); rows marked "causal snapshot" use the 03-minute research checkpoints in `nifty-sensex-live-research.md` at that minute:

| IST bar (30 Dec 2026) | NIFTY O / H / L / C | SENSEX O / H / L / C |
|---|---:|---:|
| 03:00 PM IST | 25074.25 / 25074.50 / **25027.25** / 25039.25 | 81612.31 / 81612.31 / 81467.34 / 81529.09 |
| 03:05 PM IST | 25039.35 / 25047.65 / 25028.10 / 25039.65 | 81520.59 / 81549.64 / 81504.28 / 81530.08 |
| 03:07 PM IST | 25035.05 / 25036.35 / 25028.10 / 25030.30 | 81489.84 / 81501.61 / **81465.57** / 81475.26 |
| 03:08 PM IST | 25028.35 / 25046.90 / 25028.35 / 25046.45 | 81476.83 / 81554.09 / 81476.83 / 81507.89 |
| 03:14 PM IST | 25051.80 / — / — / 25051.80 (causal snapshot) | 81561.79 / — / — / 81561.79 (causal snapshot) |
| 03:20 PM IST | 25099.75 / — / — / 25099.75 (causal snapshot) | 81738.70 / — / — / 81738.70 (causal snapshot) |
| 03:25 PM IST | 25117.55 / 25151.55 / 25117.20 / 25149.35 | 81804.75 / 81887.21 / 81798.34 / 81870.86 |
| 03:29 PM IST | 25142.15 / 25151.55 / 25136.60 / 25149.35 | 81853.99 / 81887.21 / 81850.81 / 81870.86 |
| 03:30 PM IST (close print) | **25148.00** / 25148.00 / 25148.00 / **25148.00** | **81870.86** / 81870.86 / 81870.86 / **81870.86** |

Low-to-close: NIFTY 25027.25 → 25148.00 = **+120.75 pts (+0.48%)**; SENSEX 81465.57 → 81870.86 = **+405.29 pts (+0.50%)**. The advance was persistent across the 03:08–03:29 PM IST window, not a last-print auction artifact: NIFTY 03:07 close 25030.30 → 03:29 close 25149.35 = **+119.05 pts (+0.476%)**, and SENSEX 03:07 close 81475.26 → 03:29 close 81870.86 = **+395.60 pts (+0.485%)**.

## 2. Constituent attribution (weight × % change)

Method: GET-only Upstox V3 1-minute intraday candles for all 50 NIFTY 50 constituents, compared at the **03:07 PM IST close → 03:29 PM IST close** (last full continuous minute before the closing-auction print), multiplied by the cached NIFTY 50 weights shipped in `api/reports_api/movers.py` (`NIFTY50_WEIGHTS`, labelled `Tickertape 2026-10-15`). Contribution points = `index_ref (25030.30) × (weight/100) × (stock % change/100)`. Results are identical using the 03:30 PM IST close.

- **Index move:** +119.05 pts; **sum of 50 constituents:** **+123.17 pts**; **residual:** −4.12 pts (~3.5%, consistent with the Oct-2026 weight vintage and index construction/limits).
- **Breadth:** **41 up / 9 down / 0 flat** across the 50 constituents (99.99% weight coverage). This was a broad index bid, not a two-stock squeeze.

| Constituent | NIFTY 50 weight | 03:07 → 03:29 PM IST price | Change | Contribution (pts) |
|---|---:|---|---:|---:|
| RELIANCE | 7.60% | 1202.20 → 1224.90 | +1.89% | **+35.92** |
| HDFCBANK | 10.73% | 831.10 → 835.90 | +0.58% | +15.51 |
| ICICIBANK | 9.23% | 1629.00 → 1637.40 | +0.52% | +11.91 |
| SHRIRAMFIN | 1.66% | 821.80 → 833.05 | +1.37% | +5.69 |
| HINDALCO | 1.20% | 873.90 → 886.60 | +1.45% | +4.37 |
| AXISBANK | 3.72% | 1388.50 → 1395.00 | +0.47% | +4.36 |
| SBIN | 3.64% | 1073.00 → 1077.00 | +0.35% | +3.23 |
| TATASTEEL | 1.36% | 152.49 → 153.90 | +0.92% | +3.15 |
| NTPC | 1.35% | 310.15 → 312.95 | +0.90% | +3.05 |
| KOTAKBANK | 3.06% | 517.00 → 519.00 | +0.39% | +2.96 |
| BAJFINANCE (largest drag) | 2.43% | 1084.70 → 1081.50 | −0.30% | −1.79 |

The top 5 contributors (RELIANCE, HDFCBANK, ICICIBANK, SHRIRAMFIN, HINDALCO) account for **+73.40 pts = 56.4%** of gross positive attribution (+130.23 pts); RELIANCE alone is ~30% of the net index move. The five large NIFTY banks (HDFCBANK, ICICIBANK, AXISBANK, SBIN, KOTAKBANK; 30.38% weight) contributed **+37.97 pts**. Selected additional Bank Nifty heavyweights (same 03:07→03:29 PM IST window, **unweighted**): BANDHANBNK +1.15% (146.62 → 148.30), INDUSINDBK +0.52% (987.85 → 993.00), CANBK +0.69% (119.82 → 120.65), UNIONBANK +0.39%, BANKBARODA +0.38%, PNB +0.31%, FEDERALBNK +0.28%, IDFCFIRSTB −0.06%.

**Honest coverage limit:** verified **BANKNIFTY and SENSEX constituent weights are not shipped** in this repo (see `api/reports_api/movers.py`: SENSEX is names-only, no verified weights), so exact BANKNIFTY/SENSEX weight × % change point attribution is **not claimed**. The NIFTY 50 numbers above are the only weight-verified decomposition; the bank moves are reported as unweighted price evidence.

## 3. Real option-chain evidence — short covering + PE writing, call IV crush

Source: `option-premium-probe.jsonl` — real Upstox `GET /v2/option/chain` with the GET-only Analytics Token (HTTP 200, `status=success`), 17 samples from 30 Dec 2026, 02:47:26 PM IST to 03:35:28 PM IST. The regular-session comparison is **30 Dec 2026, 03:08:27 PM IST → 03:29:28 PM IST** (last sample before the 03:30 PM IST close); mapped expiries are **05 Jan 2027 (NIFTY)** and **31 Dec 2026 (SENSEX, 1 DTE)**. The 03:32 and 03:35 PM IST samples carry the frozen closing spot with drifting option prints (settlement/auction adjustments), so they are excluded from the causal regular-session comparison.

| Mapped side (regular-session window) | OI change | LTP change (sum of mapped legs) | Mean IV change | Read |
|---|---:|---:|---:|---|
| NIFTY CE (6 legs, 05 Jan 2027) | −2,632,760 (**−9.09%**) | **+18.76%** | 12.93 → 11.27 (**−1.66** vol pts) | Call shorts covering; IV crush, not fresh long-call demand |
| NIFTY PE (7 legs, 05 Jan 2027) | −1,005,680 (**−4.33%**) | −17.51% | 10.42 → 12.13 (**+1.71** vol pts) | OTM put shorts/longs unwinding; fresh PE writing at 25100 |
| SENSEX CE (4 legs, 31 Dec 2026) | −1,646,320 (**−22.55%**) | **+62.51%** | 15.54 → 15.23 (−0.30 vol pts) | Heavy call OI unwind into the rally; 1-DTE gamma amplification |
| SENSEX PE (5 legs, 31 Dec 2026) | −186,360 (**−6.66%**) | −25.13% | 16.45 → 14.15 (**−2.30** vol pts) | OTM PE unwind + PE writing at 81800; 1-DTE IV crush |

Near-ATM detail (03:08:27 PM IST → 03:29:28 PM IST):

| Leg | LTP: entry → late | OI: entry → late | ΔOI | IV: entry → late | Delta: entry → late |
|---|---:|---:|---:|---:|---:|
| NIFTY 25100 CE | ₹154.10 → ₹182.65 (+18.5%) | 4,524,845 → 4,061,005 | −463,840 | 12.95 → 11.09 (−1.86) | +0.4745 → +0.5840 |
| NIFTY 25150 CE | ₹131.80 → ₹156.10 (+18.4%) | 3,136,965 → 3,037,580 | −99,385 | 12.90 → 11.18 (−1.72) | +0.4268 → +0.5287 |
| NIFTY 25050 CE | ₹181.95 → ₹212.30 (+16.7%) | 1,138,605 → 865,670 | −272,935 | 13.08 → 11.05 (−2.03) | +0.5221 → +0.6382 |
| NIFTY 25100 PE | ₹155.75 → ₹118.30 (−24.0%) | 4,693,195 → 4,804,670 | **+111,475** | 11.12 → 11.88 (+0.76) | −0.5308 → −0.4211 |
| NIFTY 25150 PE | ₹180.55 → ₹141.25 (−21.8%) | 1,650,610 → 1,439,230 | −211,380 | 10.98 → 11.89 (+0.91) | −0.5869 → −0.4727 |
| SENSEX 81600 CE | ₹242.10 → ₹380.75 (+57.3%) | 1,000,600 → 495,700 | −504,900 | 14.08 → 14.17 (+0.09) | +0.5015 → +0.6555 |
| SENSEX 81900 CE | ₹130.40 → ₹218.85 (+67.8%) | 1,277,580 → 917,120 | −360,460 | 14.63 → 14.51 (−0.12) | +0.3186 → +0.4633 |
| SENSEX 81600 PE | ₹247.45 → ₹130.75 (−47.2%) | 1,241,660 → 983,940 | −257,720 | 14.47 → 13.49 (−0.98) | −0.4985 → −0.3373 |
| SENSEX 81800 PE | ₹364.05 → ₹214.70 (−41.0%) | 625,960 → 786,240 | **+160,280** | 14.66 → 13.65 (−1.01) | −0.6228 → −0.4711 |

**Causal reading, with limits.** Rising call LTP *alongside sharply falling call OI and falling call IV* is short covering (and 1-DTE gamma/dealer unwind), not net fresh directional call accumulation. Falling put LTP with rising OI at the newly-ATM strikes (NIFTY 25100 PE +111,475; SENSEX 81800 PE +160,280) is **PE writing** into the rally, while OTM PE OI falls (e.g. NIFTY 25150 PE −211,380, 25250 PE −227,110, 25500 PE −214,110; SENSEX 81600 PE −257,720) as put holders/buyers exit. Neither pattern proves institutional identity or intent — OI is position stock, not a trade-by-trade order book — but it rules out "aggressive fresh call buying drove the index up". Cumulative volume rose on both sides (NIFTY CE +33.9M, PE +21.7M; SENSEX CE +19.6M, PE +11.2M), consistent with two-way covering/writing churn into the close.

## 4. Structural / FVG read

From `nifty-sensex-live-research.md` (20 causal ~3-minute snapshots, 02:38–03:35 PM IST, no lookahead):

- **Earlier resistance (03:02–03:17 PM IST):** while the indices were making their lows, the nearest active zones were **BEAR FVG resistance**: NIFTY **25050.75–25072.90** (below price at 03:02, 03:05, 03:08 PM IST; 1.34–1.65 ATR away) then **25079.35–25082.40** (inside at 03:17 PM IST); SENSEX **81571.82–81605.57** (below at 03:02/03:05, 2.09/0.95 ATR) then **81501.61–81504.28** (below at 03:08). This is the lower-high downtrend structure the bounce emerged from.
- **Transition (03:11–03:20 PM IST):** support BEAR/BULL roles flipped repeatedly (NIFTY SUPPORT BULL 25099.75–25110.00 at 03:20; SENSEX RESISTANCE BEAR 81719.56–81752.09 at 03:20), and the 02:25 PM IST SENSEX `M WEAK` breakdown was already **MITIGATED** at 02:26 PM IST (close back above its 81691.05 neckline) — the bearish breakout had been absorbed before the rally.
- **Breakouts and absorption at the close:** NIFTY 03:10 PM IST `W GOLD` (base 25027.25, neckline 25047.65, EXTENDED) and SENSEX 03:11 PM IST `W STANDARD` (base 81465.57, neckline 81549.64, EXTENDED) both broke upward from the day's lows, followed by a ladder of WEAK W extensions through 03:25–03:26 PM IST. At **03:28 PM IST** fresh **BULL FVG support** formed at **25143.65–25148.00 (NIFTY)** and **81867.26–81870.86 (SENSEX)**; both indices closed **inside** those zones at 03:30–03:35 PM IST (0.0 ATR from the nearest edge; last 10 bars touched the zone 7 times / 6 reaction closes on NIFTY and 8 times / 6 reaction closes on SENSEX).
- **Honest structural read:** the afternoon was a two-sided FVG grind (checkpoint tally: 40 BOTH_OPEN, 171 BOTH_STOPPED, 16 FVG_EXIT_KEEPS_OPEN), not a clean directional expansion. The close sitting inside a freshly formed BULL FVG is *support absorption of the bounce*, not proof of a trend change.

## 5. Bounce inside a downtrend — why this is NOT a confirmed HTF reversal

| Check (30 Dec 2026) | NIFTY | SENSEX | Reversal? |
|---|---:|---:|---|
| Day open | 25322.30 | 82854.39 | Both **closed below** day open |
| Day high | 25496.30 | 82940.27 | Both **closed below** day high (−348.30 / −1069.41 pts) |
| Day low | 25027.25 | 81465.57 | Bounce started from the day low |
| Day close | 25148.00 | 81870.86 | −126.85 pts (−0.50%) / −311.12 pts (−0.38%) vs previous close |
| 03:07→03:30 PM IST bounce | +120.75 pts (+0.48%) | +405.29 pts (+0.50%) | Retracement of a much larger intraday decline |

A confirmed HTF reversal would require reclaiming the day open / prior swing highs with expanding call OI and follow-through on a subsequent session. Today's close did neither: the rally recovered part of a −469.05 pt NIFTY / −474.70 pt SENSEX drop from day high to day low, left both indices negative on the day and below their opens, and was accompanied by **call OI reduction + IV crush** rather than fresh call buildup. The most defensible classification is a **short-covering / mean-reversion bounce inside a lower-high downtrend**, aided by broad constituent buying and ATM PE writing.

## 6. What is deliberately NOT claimed

- **No catalyst:** no news item, RBI/policy headline, earnings print, institutional flow or auction-specific event is inferred from price action. None was verified.
- **GIFT Nifty:** unavailable and unverified in this environment; it is **not** used to explain the move.
- **No institutional attribution:** OI changes describe net position reduction/addition, not which participant (FII/DII/prop/dealer) acted.
- **No exact BANKNIFTY/SENSEX weight × % change:** verified constituent weights are not shipped for those indices.
- **No orders, no DB writes, no secrets:** every external read in this attribution was GET-only (`GET /v2/option/chain`, `GET /v3/market-quote/ohlc`, `GET /v3/historical-candle/intraday`), using the existing read-only Analytics Token without printing or storing credentials.

## Evidence files

- `reports/today-w-patterns/nifty-sensex-live-research.md` — causal 02:38–03:35 PM IST W/M + FVG snapshots and close state.
- `reports/today-w-patterns/option-premium-probe.md` — availability verdict, endpoint HTTP evidence and real-vs-proxy premium analysis.
- `/workspaces/test-rag/.agent-artifacts/w-m-research/option-premium-probe.jsonl` — 17 raw real option-chain samples (OI/IV/LTP/delta/volume, bid/ask, spot, HTTP status).
- `/workspaces/test-rag/.agent-artifacts/w-m-research/post_close_contribution.py`, `post_close_contribution_raw.json`, `post_close_contribution_report.py` — GET-only 1m constituent candles, cached NIFTY 50 weights, contribution maths.
- `reports/today-w-patterns/live_data/{NIFTY,SENSEX}.json` and `reports/today-w-patterns/signals.json` — 1m/5m index candles and 41 CLOSED classified signals (₹+4,063.1 proxy).
