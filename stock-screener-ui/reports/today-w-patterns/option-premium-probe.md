# Live ITM option-premium probe — 30 Dec 2026 (NIFTY / SENSEX)

**Availability verdict: AVAILABLE (GET-only, no orders)** — real LTP, bid/ask, delta, IV, OI and volume for all 22 mapped ITM CE/PE strikes (25 mapped pairs after the 15:10/15:11 signals) were retrieved from Upstox `GET /v2/option/chain` with the existing GET-only Analytics Token. Sample window: **30 Dec 2026, 02:47:26 PM IST → 30 Dec 2026, 03:35:28 PM IST** (17 samples at ~3 min; 15 during regular session ≤ 3:30 PM IST, 2 post-close samples with closing-auction LTP drift). `signals.json` snapshot: 30 Dec 2026, 03:35 PM IST.

## Endpoints and HTTP evidence

| Symbol | GET endpoint | HTTP status / reason | API status | 200 OK |
|---|---|---|---|---|
| NIFTY | /v2/option/contract | HTTP 200 OK | success | yes |
| SENSEX | /v2/option/contract | HTTP 200 OK | success | yes |
| NIFTY | /v2/option/chain | HTTP 200 OK | success | yes |
| NIFTY | /v3/market-quote/ohlc | HTTP 200 OK | success | yes |
| SENSEX | /v2/option/chain | HTTP 200 OK | success | yes |
| SENSEX | /v3/market-quote/ohlc | HTTP 200 OK | success | yes |

Notes: expiry dates came from the live `GET /v2/option/contract` listing (2027-01-05 for NIFTY, 2026-12-31 for SENSEX) — no synthetic expiry. `GET /v2/option/chain` for the expired 30 Dec 2026 series returned `HTTP 200 OK`, `status=success`, `data=[]` (empty), so the nearest listed expiries were used. Today's intraday option-premium history is **not** retrievable: `GET /v2/intraday-candle/.../minutes/1` returned `HTTP 404 Not Found` (`UDAPI100060`) and `GET /v3/historical-candle/.../minutes/1` for today returned `HTTP 200 OK` with `candles: []`. Therefore breakout-time premiums cannot be reconstructed; all real-vs-proxy P&L below is over the **common live probe window** only.

## Sample table (regular-session ticks)

| IST date-time | Index | Spot | Expiry | CE strike | CE LTP / delta / IV | PE strike | PE LTP / delta / IV |
|---|---|---|---|---|---|---|---|
| 30 Dec 2026, 02:47:26 PM IST | NIFTY | 25,102.60 | 05 Jan 2027 | 25100 CE | ₹177.00 (Δ0.5442, IV 12.18) | 25150 PE | ₹162.80 (Δ-0.5064, IV 12.15) |
| 30 Dec 2026, 02:47:26 PM IST | SENSEX | 81,714.52 | 31 Dec 2026 | 81600 CE | ₹326.90 (Δ0.6085, IV 13.68) | 81800 PE | ₹294.55 (Δ-0.5207, IV 15.9) |
| 30 Dec 2026, 03:08:27 PM IST | NIFTY | 25,034.15 | 05 Jan 2027 | 25100 CE | ₹154.10 (Δ0.4745, IV 12.95) | 25150 PE | ₹180.55 (Δ-0.5869, IV 10.98) |
| 30 Dec 2026, 03:08:27 PM IST | SENSEX | 81,538.37 | 31 Dec 2026 | 81600 CE | ₹242.10 (Δ0.5015, IV 14.08) | 81800 PE | ₹364.05 (Δ-0.6228, IV 14.66) |
| 30 Dec 2026, 03:29:28 PM IST | NIFTY | 25,143.00 | 05 Jan 2027 | 25100 CE | ₹182.65 (Δ0.584, IV 11.09) | 25150 PE | ₹141.25 (Δ-0.4727, IV 11.89) |
| 30 Dec 2026, 03:29:28 PM IST | SENSEX | 81,864.48 | 31 Dec 2026 | 81600 CE | ₹380.75 (Δ0.6555, IV 14.17) | 81800 PE | ₹214.70 (Δ-0.4711, IV 13.65) |

Every sample (all 22 mapped strikes, LTP, bid, ask, delta, IV, volume, OI, spot and HTTP status) is in `option-premium-probe.jsonl`; the full structured summary is in `option-premium-probe.json`.

## Proxy (Δ0.70) vs real premium — common live window

Window **30 Dec 2026, 02:47:26 PM IST → 30 Dec 2026, 03:29:28 PM IST**: spot moved +40.40 pts (NIFTY) and +149.96 pts (SENSEX). Real net P&L uses `backtest.costs.calculate_trading_costs(entry_ltp, exit_ltp, lot)` on actual LTP; proxy net P&L uses `0.70 × Δspot × lot` minus the advisory's synthetic-premium costs. Ratio = real premium move / (0.70 × Δspot) (effective delta ÷ 0.70).

| Group | Legs | Mean abs eff. delta | Mean ratio | Median ratio | Real net ₹ | Proxy net ₹ | Discrepancy ₹ | Costs ₹ real / proxy |
|---|---|---|---|---|---|---|---|---|
| ALL mapped legs | 22 | 0.379 | 0.542 | 0.695 | -15,544 | -4,285 | -11,259 | 249 / 347 |
| NIFTY | 13 | 0.346 | 0.494 | 0.695 | -8,408 | -2,038 | -6,371 | 170 / 199 |
| SENSEX | 9 | 0.428 | 0.611 | 0.630 | -7,136 | -2,247 | -4,888 | 80 / 148 |
| CE | 10 | 0.143 | 0.204 | 0.174 | +3,960 | +19,275 | -15,315 | 73 / 152 |
| PE | 12 | 0.577 | 0.824 | 0.799 | -19,504 | -23,560 | +4,056 | 177 / 195 |

### Per-leg detail (22 mapped strikes)

| Mapped leg | Expiry | LTP t0 → t1 | Upstox Δ (t0) | Effective Δ | Ratio vs 0.70 | LTP / proxy cost-basis | Real net ₹ | Proxy net ₹ |
|---|---|---|---|---|---|---|---|---|
| NIFTY 25050 CE | 05 Jan 2027 | ₹205.05 → ₹212.30 | +0.594 | +0.179 | 0.256 | 1.60× | +457 | +1,828 |
| NIFTY 25100 CE | 05 Jan 2027 | ₹177.00 → ₹182.65 | +0.544 | +0.140 | 0.200 | 2.27× | +355 | +1,832 |
| NIFTY 25150 CE | 05 Jan 2027 | ₹151.30 → ₹156.10 | +0.494 | +0.119 | 0.170 | 1.23× | +301 | +1,829 |
| NIFTY 25200 CE | 05 Jan 2027 | ₹128.00 → ₹131.80 | +0.443 | +0.094 | 0.134 | 0.74× | +238 | +1,825 |
| NIFTY 25250 CE | 05 Jan 2027 | ₹107.65 → ₹111.35 | +0.393 | +0.092 | 0.131 | 0.48× | +233 | +1,822 |
| NIFTY 25450 CE | 05 Jan 2027 | ₹50.00 → ₹52.30 | +0.222 | +0.057 | 0.081 | 0.12× | +146 | +1,808 |
| NIFTY 25100 PE | 05 Jan 2027 | ₹137.95 → ₹118.30 | -0.456 | -0.486 | 0.695 | 1.77× | -1,286 | -1,842 |
| NIFTY 25150 PE | 05 Jan 2027 | ₹162.80 → ₹141.25 | -0.506 | -0.533 | 0.762 | 1.33× | -1,411 | -1,845 |
| NIFTY 25200 PE | 05 Jan 2027 | ₹189.10 → ₹166.50 | -0.557 | -0.559 | 0.799 | 1.09× | -1,481 | -1,849 |
| NIFTY 25250 PE | 05 Jan 2027 | ₹219.25 → ₹195.20 | -0.606 | -0.595 | 0.850 | 0.98× | -1,577 | -1,852 |
| NIFTY 25300 PE | 05 Jan 2027 | ₹251.05 → ₹228.00 | -0.655 | -0.571 | 0.815 | 0.92× | -1,515 | -1,856 |
| NIFTY 25450 PE | 05 Jan 2027 | ₹357.60 → ₹336.50 | -0.779 | -0.522 | 0.746 | 0.85× | -1,395 | -1,866 |
| NIFTY 25500 PE | 05 Jan 2027 | ₹400.00 → ₹377.75 | -0.815 | -0.551 | 0.787 | 0.85× | -1,473 | -1,870 |
| SENSEX 81600 CE | 31 Dec 2026 | ₹326.90 → ₹380.75 | +0.609 | +0.359 | 0.513 | 0.91× | +1,069 | +2,090 |
| SENSEX 81900 CE | 31 Dec 2026 | ₹185.35 → ₹218.85 | +0.413 | +0.223 | 0.319 | 0.43× | +666 | +2,089 |
| SENSEX 82200 CE | 31 Dec 2026 | ₹98.15 → ₹116.45 | +0.252 | +0.122 | 0.174 | 0.13× | +364 | +2,083 |
| SENSEX 82800 CE | 31 Dec 2026 | ₹27.40 → ₹34.00 | +0.082 | +0.044 | 0.063 | 0.02× | +131 | +2,070 |
| SENSEX 81600 PE | 31 Dec 2026 | ₹196.90 → ₹130.75 | -0.405 | -0.441 | 0.630 | 0.55× | -1,326 | -2,106 |
| SENSEX 81800 PE | 31 Dec 2026 | ₹294.55 → ₹214.70 | -0.521 | -0.532 | 0.761 | 0.89× | -1,602 | -2,105 |
| SENSEX 82200 PE | 31 Dec 2026 | ₹566.30 → ₹465.15 | -0.722 | -0.675 | 0.964 | 0.78× | -2,034 | -2,114 |
| SENSEX 82800 PE | 31 Dec 2026 | ₹1,083.50 → ₹979.60 | -0.889 | -0.693 | 0.990 | 0.81× | -2,100 | -2,126 |
| SENSEX 82900 PE | 31 Dec 2026 | ₹1,188.00 → ₹1,074.00 | -0.893 | -0.760 | 1.086 | 0.83× | -2,304 | -2,128 |

### Late-session W signals (15:10 / 15:11 IST) — sampled check

| Signal | Breakout (IST) | Nearest LTP sample | LTP entry → exit | Premium % | Real net ₹ (with costs) | Proxy net ₹ (Δ0.70) | Real / proxy |
|---|---|---|---|---|---|---|---|
| 15:10 NIFTY W GOLD CE 25050 | 30 Dec 2026, 03:10 PM IST | 30 Dec 2026, 03:11:27 PM IST | ₹187.15 → ₹212.30 | +13.4% | +1,621 | +4,310 | 0.38× |
| 15:11 SENSEX W STANDARD CE 81600 | 30 Dec 2026, 03:11 PM IST | 30 Dec 2026, 03:11:27 PM IST | ₹255.35 → ₹380.75 | +49.1% | +2,501 | +4,341 | 0.58× |

These sampled 3-minute LTPs corroborate the exact-tick late-session figures of **+14.3% / ₹+1,728** (15:10 NIFTY W GOLD CE 25050) and **+50.7% / ₹+2,581** (15:11 SENSEX W STANDARD CE 81600) to within ~5% sampling resolution; both real premium P&Ls are materially smaller than the Δ0.70 index-point proxy on the same spot move. Note: `signals.json` re-maps the ITM strike continuously with spot, so its stored strike for these two breakouts later drifted to CE 25000 / CE 81500; the strikes above are the mapped ITM legs captured by this probe and named in the advisory check.

### Full-day signals (live-window P&L only)

Reported P&L from `signals.json` is breakout→signal-evaluate using the Δ0.70 proxy and cannot be matched exactly without breakout-time option premiums. The last two P&L columns therefore compare proxy vs real over the **same live probe window** for each signal's mapped strike.

| Signal | Breakout (IST) | Option | Status | Reported proxy ₹ (full day) | Proxy ₹ (live window) | Real ₹ (live window) | Discrepancy ₹ |
|---|---|---|---|---|---|---|---|
| SENSEX M GOLD | 30 Dec 2026, 02:39 PM IST | 81800 PE | CLOSED | +789 | -2,105 | -1,602 | +503 |
| NIFTY W PLATINUM | 30 Dec 2026, 12:56 PM IST | 25150 CE | CLOSED | -338 | +1,829 | +301 | -1,527 |
| NIFTY M APEX | 30 Dec 2026, 01:06 PM IST | 25150 PE | CLOSED | -386 | -1,845 | -1,411 | +434 |
| SENSEX M STANDARD | 30 Dec 2026, 01:43 PM IST | 81600 PE | CLOSED | -322 | -2,106 | -1,326 | +779 |
| NIFTY W PLATINUM | 30 Dec 2026, 01:50 PM IST | 25050 CE | CLOSED | -428 | +1,828 | +457 | -1,371 |
| SENSEX W PLATINUM | 30 Dec 2026, 01:50 PM IST | 81600 CE | CLOSED | -6 | +2,090 | +1,069 | -1,021 |
| NIFTY M GOLD | 30 Dec 2026, 01:54 PM IST | 25100 PE | CLOSED | -425 | -1,842 | -1,286 | +556 |
| SENSEX W APEX | 30 Dec 2026, 01:58 PM IST | 81600 CE | CLOSED | +250 | +2,090 | +1,069 | -1,021 |
| NIFTY W PLATINUM | 30 Dec 2026, 02:21 PM IST | 25100 CE | CLOSED | -6 | +1,832 | +355 | -1,477 |
| NIFTY W PLATINUM | 30 Dec 2026, 11:48 AM IST | 25250 CE | CLOSED | -402 | +1,822 | +233 | -1,589 |
| NIFTY M PLATINUM | 30 Dec 2026, 10:12 AM IST | 25450 PE | CLOSED | +904 | -1,866 | -1,395 | +471 |
| NIFTY M PLATINUM | 30 Dec 2026, 09:52 AM IST | 25500 PE | CLOSED | -684 | -1,870 | -1,473 | +397 |

Full 38-signal live-window comparison is in `option-premium-probe.json` → `analysis.signal_rows` (aggregate real net -31,258 ₹ vs proxy net -15,884 ₹, discrepancy -15,375 ₹).

## Recommendation

**Yes — live premiums can and should replace the Δ0.70 index-point proxy for advisory P&L.** GET-only chain access is reliable (HTTP 200 OK on every contract/chain/OHLC poll, no orders), and the measured proxy error is large: over the regular-session window, across the 22 mapped legs, real net P&L with actual `calculate_trading_costs` on LTP is **₹-15,544** vs **₹-4,285** for the proxy — a **₹-11,259** discrepancy (proxy overstates by ~3.6× in this up-move). Real premium capture vs 0.70×Δspot averaged **0.20× for CE** and **0.82× for PE** (median 0.69× overall). Upstox delta spans 0.08–0.96 by strike, and IV crush (NIFTY CE 12.17→11.05 IV; SENSEX PE 20.84→14.43 IV) plus 1-DTE SENSEX theta move premiums well beyond a fixed delta. Implementation notes: (1) record the chain LTP (guarded against stale/bid-ask drift) at signal entry and exit and apply `calculate_trading_costs` to that actual premium; (2) never reconstruct breakout-time premium after the fact — `GET /v2/intraday-candle/.../minutes/1` is 404 and today's `/v3/historical-candle/.../minutes/1` is empty; (3) freeze the chain at 3:30 PM IST — post-close samples at 3:32 and 3:35 PM IST showed LTP drift (NIFTY 25050 CE ₹212.30→₹195.25, SENSEX 81600 CE ₹380.75→₹309.90) with spot frozen at 25,148.00 / 81,870.86, so closing-auction prints are not valid P&L marks.
