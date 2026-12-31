# Causal W/M Execution Simulation — Cross-Market (NQ=F, MES=F, MGC=F, CL=F, ^NSEI control)

**Generated:** 30 Dec 2026, 4:17 AM IST / 29 Dec 2026, 5:47 PM ET (data as of 29 Dec 2026, 3:59 PM ET for NQ/MES/MGC, 2:29 PM ET for CL, 3:24 PM IST for ^NSEI).
**Window:** last 8 sessions — 17, 18, 21, 22, 23, 24, 28, 29 Dec 2026 (ET for US futures, IST for ^NSEI); 1-minute data covers only 21–29 Dec 2026 ET (6 RTH sessions) and 18–29 Dec 2026 IST (7 sessions). 25–26 Dec 2026 were exchange holidays; 24 Dec 2026 was an early close (CL data ends 1:00 PM ET).
**Scripts/artifacts:** `/workspaces/test-rag/.agent-artifacts/w-m-research/sim_cross_market.py` → `sim_cross_market.json` (903 trades; 720 canonical-eligible).

## Headline verdict (honest)

Using **strict parity with `simulate_nifty_sensex.py:entry_r_2to1` and its signal-eligibility filter**, the 4 US futures produce **548 trades, 34.9% win rate, +160.468 raw contract points, +$1,112.20 net USD** after the repo cost model — but **-$1,001.61** if a realistic **$4.00/contract round-turn** CME/NYMEX commission+fees is applied instead of the repo's Indian-equity cost schedule. Only NQ=F (+$1,408.27) and MES=F (+$352.18) are positive; MGC=F is flat (+$6.75) and CL=F loses (-$655.00). The ^NSEI control yields **+185.409 index points / +₹7,213.38** on the explicitly labelled ITM-option proxy.

The single robust structural finding is **entry extension at the next-bar-open fill**: flagship APEX/EDGE signals are already 1.3–2.4 ATR beyond the neckline by the time the next bar opens, so their research-grade 1R-before-stop edge does not convert to execution P&L. A pre-specified causal guard skipping entries more than 1 ATR past the neckline improves **all 5 instruments** (6/8 days better on the US pool; 7/8 days better on ^NSEI) and turns the US pool to **+$4,550.94** net / **+$2,702.06** under the $4/round-turn sensitivity. A 60-minute cooldown is clearly harmful and rejected. Everything below is an 8-session, single-path, small-sample diagnostic — **not** an edge claim or an out-of-sample validation.

## 1. Exact execution rules and assumptions

| Rule | Implementation (identical to canonical `entry_r_2to1`) |
|---|---|
| Signal source | `chart_patterns.detectors.structure.enumerate_structural_patterns` (strictly causal; grades PLATINUM/GOLD/STANDARD, flags `edge_confluence`, `apex_confluence`). Future-corruption probe passed on all 5 instruments: modifying every bar after a cut bar leaves the prefix of signal records byte-identical. |
| Tier mapping | `APEX` if `apex_confluence`, else `EDGE` if `edge_confluence`, else `grade` (`PLATINUM`/`GOLD`/`STANDARD`). |
| Canonical eligibility | `grade in {APEX,EDGE,PLATINUM,GOLD,STANDARD}` **and** (`edge_confluence` or `grade in {GOLD,STANDARD}`) — exact `simulate_nifty_sensex.py` filter. This excludes non-EDGE `PLATINUM`; both **canonical-eligible** and **all-5-tier** tables are shown because PLATINUM is a requested tier. |
| Entry | Next bar open after the breakout close (`bo + 1`), same session only; stale-entry guard skips if the fill is already beyond target or through stop. |
| Target / stop | `target = entry + dir × depth`, `stop = entry - dir × 0.5 × depth`; no breakeven move, no trailing. |
| Bars & ambiguity | Conservative **stop-first**: if a bar's high/low touches both stop and target, exit at stop. |
| Session EOD | Square-off at the close of the last tradable bar before cutoff: **4:00 PM ET** for NQ/MES/MGC, **2:30 PM ET** for CL (NYMEX RTH settlement), **3:25 PM IST** for ^NSEI. Futures signals/execution are restricted to RTH (**9:30 AM ET** open); CME Globex 23-hour trade is excluded. For the 1h TF, bar timestamps are left-labelled bar opens, so a 3:00 PM ET 1h bar exits at its 4:00 PM ET close; CL's 1h 2:00 PM ET bar closes 30 minutes after the 2:30 PM ET settlement — a disclosed ±30m resolution artifact. |
| Costs | `backtest.costs.calculate_trading_costs` with the canonical no-`side` call shape. For ^NSEI, the canonical 1-step ITM option proxy (delta 0.70, lot 65, 50-point strike step) is used. For USD futures, the Indian intraday equity schedule is applied mechanically to USD notional price levels and converted at an **assumed ₹84/USD** — this is NOT a CME/NYMEX fee model (see caveats). Primary "net USD" subtracts this ~$0.14/trade proxy; a **$4.00/contract round-turn** sensitivity column is shown alongside. |
| Position sizing | **1 contract** per signal; no compounding, no capital/margin constraints, no single-position cap (286 of 548 canonical-eligible US trades; 404 of 681 all-tier US trades overlap another open trade on the same instrument/TF; max 6 concurrent). |

**Data feed:** cached yfinance bars (`V2_*_1m_7d.pkl`, `V2_*_5m_1mo.pkl`, `V2_*_15m_60d.pkl`, `LARGE_*_30m_60d.pkl`, `V2_*_1h_1y.pkl`, `LARGE_IDX_NSEI_*`), UTC timestamps converted to ET/IST. 30m frames for MES/MGC/CL are resampled with `generate.py:resample_frame` from their 15m_60d frames. No Upstox futures feed, no quote/bid-ask, no volume-at-price.

**Contract multipliers (CME/NYMEX standard contract specifications, assumed — not derived from cached files):**

| Instrument | Contract unit / multiplier | ÷ |
|---|---|---|
| `NQ=F` | CME E-mini Nasdaq-100: **$20 per index point** | $20/pt |
| `MES=F` | CME Micro E-mini S&P 500: **$5 per index point** | $5/pt |
| `MGC=F` | CME **Micro Gold**: 1 troy oz × USD/oz → **$1 per USD/oz point** (the $100/pt multiplier is standard `GC=F` = 100 oz, **not** MGC) | $1/pt |
| `CL=F` | NYMEX Crude Oil: 1,000 barrels × USD/barrel → **$1,000 per USD/bbl point** | $1,000/pt |
| `^NSEI` | NIFTY control: raw index points + Rs 65/pt futures-equivalent + canonical ITM CE/PE delta-0.70 proxy (Rs) | n/a |

Raw points are shown on every row so P&L remains transparent even if a different multiplier is preferred.

## 2. Per-instrument P&L — canonical-eligible (primary, exact canonical filter)

Net USD = gross USD - repo cost proxy; Fee-sens USD = net USD - ($4.00 - repo cost proxy) per trade (illustrative CME/NYMEX round-turn sensitivity, not used in the headline).

| Instrument | Trades | Wins | Win % | Raw pts | Repo cost (USD/INR) | Net P&L | Fee-sens USD |
|---|---:|---:|---:|---:|---:|---:|---:|
| NQ=F | 161 | 55 | 34.2% | +73.250 | 56.90 USD | **+1,408.27 USD** | +821.00 |
| MES=F | 147 | 56 | 38.1% | +73.125 | 13.75 USD | **+352.18 USD** | -222.37 |
| MGC=F | 162 | 53 | 32.7% | +14.748 | 7.38 USD | **+6.75 USD** | -633.25 |
| CL=F | 78 | 27 | 34.6% | -0.655 | 0.08 USD | **-655.00 USD** | -966.99 |
| **US futures pool** | **548** | **191** | **34.9%** | **+160.468 (mixed units)** | **78.11 USD** | **+1,112.20 USD** | **-1,001.61** |
| ^NSEI (ITM proxy) | 172 | 61 | 35.5% | +185.409 | 1,222.68 INR | **+7,213.38 INR** | n/a |

### All-5-tier view (includes non-EDGE PLATINUM excluded by the canonical filter)

| Instrument | Trades | Wins | Win % | Raw pts | Net P&L | Fee-sens USD |
|---|---:|---:|---:|---:|---:|---:|
| NQ=F | 200 | 75 | 37.5% | +288.500 | +5,699.50 USD | +4,970.00 |
| MES=F | 175 | 67 | 38.3% | +129.375 | +630.87 USD | -53.11 |
| MGC=F | 201 | 69 | 34.3% | +49.498 | +39.58 USD | -754.50 |
| CL=F | 105 | 39 | 37.1% | -0.615 | -615.00 USD | -1,034.98 |
| **US futures pool** | **681** | **250** | **36.7%** | **+466.758 (mixed units)** | **+5,754.95 USD** | **+3,127.41** |
| ^NSEI (ITM proxy) | 222 | 78 | 35.1% | +162.383 | +5,796.51 INR | n/a |

**Why the two views differ so much on NQ:** non-EDGE PLATINUM alone contributes 39 trades / +$4,291.23 on NQ=F (51.3% win rate). The canonical filter drops those signals; including them is what makes the all-tier NQ number look strong. Reporting only the all-tier view would overstate canonical-strategy performance.

## 3. Per-instrument × timeframe (canonical-eligible)

| Sym | TF | Trades | Wins | Win % | Raw pts | Net P&L | Fee-sens USD |
|---|---|---:|---:|---:|---:|---:|---:|
| NQ=F | 1m | 114 | 40 | 35.1% | +53.000 | +1,019.82 USD | +604.00 |
| NQ=F | 5m | 36 | 11 | 30.6% | -25.750 | -527.66 USD | -659.00 |
| NQ=F | 15m | 9 | 3 | 33.3% | -68.375 | -1,370.69 USD | -1,403.50 |
| NQ=F | 30m | 2 | 1 | 50.0% | +114.375 | +2,286.80 USD | +2,279.50 |
| NQ=F | 1h | 0 | — | — | — | — | — |
| MES=F | 1m | 109 | 41 | 37.6% | +61.000 | +295.03 USD | -130.99 |
| MES=F | 5m | 24 | 10 | 41.7% | +43.375 | +214.70 USD | +120.87 |
| MES=F | 15m | 12 | 5 | 41.7% | -3.125 | -16.74 USD | -63.62 |
| MES=F | 30m | 1 | 0 | 0.0% | -10.875 | -54.47 USD | -58.38 |
| MES=F | 1h | 1 | 0 | 0.0% | -17.250 | -86.34 USD | -90.25 |
| MGC=F | 1m | 115 | 34 | 29.6% | -4.601 | -10.27 USD | -464.60 |
| MGC=F | 5m | 39 | 14 | 35.9% | +10.799 | +8.87 USD | -145.20 |
| MGC=F | 15m | 4 | 3 | 75.0% | +4.000 | +3.80 USD | -12.00 |
| MGC=F | 30m | 3 | 2 | 66.7% | +14.200 | +14.05 USD | +2.20 |
| MGC=F | 1h | 1 | 0 | 0.0% | -9.650 | -9.70 USD | -13.65 |
| CL=F | 1m | 57 | 23 | 40.4% | +0.815 | +815.00 USD | +587.01 |
| CL=F | 5m | 14 | 3 | 21.4% | -0.720 | -720.00 USD | -776.00 |
| CL=F | 15m | 5 | 1 | 20.0% | -0.360 | -360.00 USD | -380.00 |
| CL=F | 30m | 2 | 0 | 0.0% | -0.390 | -390.00 USD | -398.00 |
| CL=F | 1h | 0 | — | — | — | — | — |
| ^NSEI | 1m | 128 | 43 | 33.6% | -4.935 | -1,132.99 INR | n/a |
| ^NSEI | 5m | 25 | 7 | 28.0% | -80.925 | -3,852.45 INR | n/a |
| ^NSEI | 15m | 12 | 7 | 58.3% | +168.747 | +7,587.09 INR | n/a |
| ^NSEI | 30m | 5 | 3 | 60.0% | +115.923 | +5,236.78 INR | n/a |
| ^NSEI | 1h | 2 | 1 | 50.0% | -13.401 | -625.05 INR | n/a |

US-futures 1m: **+2,119.58 USD** (n=395) vs 5m and higher: **-1,007.38 USD** (n=153). Higher-TF `depth` is much larger in points, so the 2:1 target/stop sits farther away and RTH EOD truncates the trade. 1h RTH frames contain only ~6 bars/session, so the detector produces almost no patterns (0–2 trades per instrument) — 1h is effectively unmeasurable under an RTH-only futures session.

## 4. Per-instrument × tier and W vs M (canonical-eligible)

| Sym | Tier | Trades | Wins | Win % | Raw pts | Net P&L |
|---|---|---:|---:|---:|---:|---:|
| NQ=F | APEX | 11 | 4 | 36.4% | +34.125 | +678.62 USD |
| NQ=F | EDGE | 4 | 2 | 50.0% | +4.250 | +83.59 USD |
| NQ=F | GOLD | 34 | 11 | 32.4% | -158.375 | -3,179.50 USD |
| NQ=F | STANDARD | 112 | 38 | 33.9% | +193.250 | +3,825.56 USD |
| MES=F | APEX | 9 | 2 | 22.2% | -9.250 | -47.08 USD |
| MES=F | EDGE | 9 | 0 | 0.0% | -25.750 | -129.57 USD |
| MES=F | GOLD | 45 | 19 | 42.2% | +4.500 | +18.40 USD |
| MES=F | STANDARD | 84 | 35 | 41.7% | +103.625 | +510.43 USD |
| MGC=F | APEX | 13 | 5 | 38.5% | +6.400 | +5.77 USD |
| MGC=F | EDGE | 10 | 3 | 30.0% | -1.300 | -1.79 USD |
| MGC=F | GOLD | 57 | 14 | 24.6% | -34.250 | -37.08 USD |
| MGC=F | STANDARD | 82 | 31 | 37.8% | +43.899 | +39.85 USD |
| CL=F | APEX | 5 | 2 | 40.0% | -0.055 | -55.00 USD |
| CL=F | EDGE | 5 | 1 | 20.0% | -0.090 | -90.00 USD |
| CL=F | GOLD | 28 | 14 | 50.0% | +0.235 | +234.99 USD |
| CL=F | STANDARD | 40 | 10 | 25.0% | -0.745 | -744.99 USD |
| ^NSEI | APEX | 6 | 3 | 50.0% | -0.476 | -61.39 INR |
| ^NSEI | EDGE | 8 | 2 | 25.0% | -64.400 | -2,988.34 INR |
| ^NSEI | GOLD | 52 | 19 | 36.5% | +211.219 | +9,234.68 INR |
| ^NSEI | STANDARD | 106 | 37 | 34.9% | +39.066 | +1,028.43 INR |

**All-5-tier PLATINUM rows** (full table in `sim_cross_market.json`): NQ=F 39 / 51.3% / +215.250 pts / +$4,291.23; MES=F 28 / 39.3% / +56.250 pts / +$278.69; MGC=F 39 / 41.0% / +34.750 pts / +$32.83; CL=F 27 / 44.4% / +0.040 pts / +$40.00; ^NSEI 50 / 34.0% / -23.026 pts / -₹1,416.87.

| Sym | W trades | W net | M trades | M net |
|---|---:|---:|---:|---:|
| NQ=F | 79 | +9,419.66 USD | 82 | -8,011.39 USD |
| MES=F | 80 | +288.31 USD | 67 | +63.87 USD |
| MGC=F | 80 | -28.89 USD | 82 | +35.64 USD |
| CL=F | 45 | -264.99 USD | 33 | -390.01 USD |
| **US pool** | **284** | **+9,414.09 USD** | **264** | **-8,301.89 USD** |
| ^NSEI | 71 | +14,388.33 INR | 101 | -7,174.95 INR |

## 5. Daily consistency (canonical-eligible, session dates in ET / IST)

| Session | US trades | US raw pts | US net USD | US fee-sens USD | ^NSEI trades | ^NSEI pts | ^NSEI proxy INR |
|---|---:|---:|---:|---:|---:|---:|---:|
| 17 Dec 2026 | 21 | -179.695 | -3,734.94 | -3,815.77 | 3 | -5.625 | -277.32 |
| 18 Dec 2026 | 21 | +320.385 | +5,550.77 | +5,469.63 | 32 | +177.747 | +7,846.33 |
| 21 Dec 2026 | 90 | -3.160 | +236.24 | -110.78 | 26 | -49.900 | -2,447.88 |
| 22 Dec 2026 | 97 | +139.494 | +1,627.99 | +1,255.14 | 19 | -16.650 | -898.30 |
| 23 Dec 2026 | 91 | +19.644 | -30.71 | -383.09 | 28 | -100.306 | -4,754.47 |
| 24 Dec 2026 | 48 | -62.365 | -922.99 | -1,108.12 | 29 | +64.442 | +2,719.63 |
| 28 Dec 2026 | 100 | -20.215 | -309.45 | -695.62 | 18 | -31.275 | -1,538.53 |
| 29 Dec 2026 | 80 | -53.620 | -1,304.71 | -1,613.00 | 17 | +146.977 | +6,563.92 |

**Only 3 of 8 sessions are positive on the US pool** (2 of 8 after realistic commissions); 3 of 8 on ^NSEI. Dec 18, 2026 alone supplies +$5,550.77 of the +$1,112.20 total; removing it makes the US pool -$4,438.57. This is a fat-tailed, day-dependent result, not steady daily income.

## 6. Where losses concentrate (diagnosis, not parameter fitting)

### 6.1 Entry extension beyond the neckline — the clearest structural driver

Extension = `(next-bar-open fill - neckline) × direction / ATR(14) at the entry bar`, strictly causal. US futures pooled (canonical-eligible):

| Entry extension | Trades | Wins | Win % | Raw pts | Net USD | Fee-sens USD |
|---|---:|---:|---:|---:|---:|---:|
| <0.25 ATR | 231 | 82 | 35.5% | +273.845 | +3,843.17 | +2,952.55 |
| 0.25–0.50 ATR | 149 | 59 | 39.6% | +137.919 | +3,768.14 | +3,194.17 |
| 0.50–1.00 ATR | 100 | 32 | 32.0% | -71.775 | -3,060.37 | -3,444.66 |
| 1.00–1.50 ATR | 30 | 8 | 26.7% | -106.025 | -1,752.57 | -1,869.73 |
| ≥1.50 ATR | 38 | 10 | 26.3% | -73.496 | -1,686.17 | -1,833.94 |

**Monotonic decay past 0.5 ATR**: 168 extended entries lose **-$6,499.11** (fee-sens -$7,148.33) while 380 tighter entries gain +$7,611.31. ^NSEI shows the same cliff: <0.25 ATR +₹14,110.01 (42.7% WR); 1.00–1.50 ATR 0/10 wins, -₹6,396.78; ≥1.50 ATR -₹3,388.14.

**Root cause is tier mechanics**, not bad luck: mean entry extension by tier (canonical-eligible) — APEX **1.33–2.44 ATR**, EDGE **0.81–1.10 ATR**, GOLD **0.46–1.03 ATR**, STANDARD **0.24–0.29 ATR** across the 5 instruments. APEX/EDGE require strong breakout close margin and ≥1.5× second-leg impulse; by the next-bar open, the fill has chased most of the 1R target, inverting the 2:1 payoff that the research grading assumed. EDGE pooled: 28 trades, **21.4% win rate, -$137.77** (fee-sens -$247.05); on ^NSEI 8 trades, 25.0% WR, **-₹2,988.34**. This matches the canonical NIFTY/SENSEX lane's "APEX/EDGE extension" finding.

### 6.2 Time of day (entry time in ET)

| Entry window (ET) | Trades | Wins | Win % | Raw pts | Net USD | Fee-sens USD |
|---|---:|---:|---:|---:|---:|---:|
| 9:30–10:00 AM | 43 | 14 | 32.6% | -38.365 | -1,764.13 | -1,931.42 |
| 10:00–11:30 AM | 143 | 47 | 32.9% | -148.350 | -3,165.55 | -3,718.10 |
| 11:30 AM–1:00 PM | 140 | 58 | 41.4% | +311.540 | +4,488.23 | +3,949.39 |
| 1:00–2:00 PM | 79 | 28 | 35.4% | +148.724 | +2,995.93 | +2,690.37 |
| 2:00–4:00 PM | 143 | 44 | 30.8% | -113.080 | -1,442.28 | -1,991.85 |

The **10:00–11:30 AM ET** loss is **not cross-market robust**: 5 of 8 sessions negative, but **NQ=F alone accounts for -$2,995.93 of -$3,165.55** (MES -$84.47, MGC +$14.85, CL -$100.00), and 18 Dec 2026 was +$3,747.35 for that window. Treat it as an NQ/RTH-morning regime artifact of these 8 sessions, not a universal time-of-day filter. Losses in the first 30 minutes (9:30–10:00 AM ET) are spread across NQ (-$1,483.19) and CL (-$440.00), n=43 — too small for a rule.

### 6.3 Instrument / TF, direction, volatility, stop-first, EOD

- **TF concentration:** 1m +$2,119.58 vs 5m/15m/30m/1h -$1,007.38 on US futures. Worst single cells (canonical-eligible): NQ=F 15m -$1,370.69 (9 trades), CL=F 5m -$720.00 (14 trades), CL=F 30m -$390.00 (2 trades), CL=F 15m -$360.00 (5 trades). NQ=F 30m +$2,286.80 came from **2 trades** — a concentration warning, not evidence for 30m.
- **Direction:** M patterns lose -$8,301.89 on US futures and -₹7,174.95 on ^NSEI; W gains +$9,414.09 / +₹14,388.33. NQ M alone is -$8,011.39 (25.6% WR vs W 43.0%). This skew is **not universal** (MES M +$63.87, MGC M +$35.64), and with 8 sessions it cannot be separated from directional drift — do not hard-code a long-only bias.
- **High-volatility days** (ATR at breakout > 1.1× trailing 20-bar mean ATR): 42 US trades, 26.2% WR, **-$753.72** (fee-sens -$917.56) vs low/normal vol 506 trades, 35.6% WR, +$1,865.92 (fee-sens -$84.05). Negative in **6 of 8 sessions** and all 4 instruments, but 85% of the loss is CL=F (-$640.00); sample is too small for a volatility gate.
- **Stop-first on ambiguous bars:** 6 US trades where the same bar touched both target and stop were conservatively resolved to stop: **0 wins, -$494.56** (fee-sens -$517.65), including an NQ 15m APEX W on 24 Dec 2026, 9:45 AM ET (-$427.86). Plus 1 ^NSEI 1m APEX W on 22 Dec 2026, 9:17 AM IST (-₹343.10). Small n, but it is a real, measurable cost of the conservative rule.
- **EOD exits:** only 10 US trades (6 wins, +$19.92 net / -$19.70 fee-sens) and 4 ^NSEI trades (+₹5,168.03). EOD square-off is **not** the loss source; the 2:1 stop-loss is. For ^NSEI, 111 stops = -₹59,599.20 vs 57 targets = +₹61,644.55.
- **Payoff concentration:** US top-5 winning trades = 22.6% of gross wins; worst-5 losses = 14.8% of gross losses. No single print explains the whole result, but day-level concentration (Dec 18) does.

## 7. Two pre-specified causal execution guards (per-day consistency)

Applied post-hoc to the canonical-eligible signal stream; both are strictly causal (use only data up to the entry bar). No other guards or thresholds were searched.

### Guard 1 — skip entry if `entry - neckline > 1.0 ATR` (measured at entry bar)

| Instrument | Baseline n / P&L | Guarded n / P&L | Δ P&L | Days better / worse / same |
|---|---:|---:|---:|---:|
| NQ=F | 161 / +1,408.27 USD | 149 / +4,087.50 USD | +2,679.23 | 4 / 1 / 3 |
| MES=F | 147 / +352.18 USD | 129 / +499.46 USD | +147.28 | 4 / 2 / 2 |
| MGC=F | 162 / +6.75 USD | 138 / +23.98 USD | +17.23 | 4 / 2 / 2 |
| CL=F | 78 / -655.00 USD | 64 / -60.00 USD | +595.00 | 6 / 2 / 0 |
| **US pool** | **548 / +1,112.20 USD** | **480 / +4,550.94 USD** | **+3,438.74** | **6 / 2 / 0** |
| ^NSEI | 172 / +7,213.38 INR | 154 / +16,998.30 INR | +9,784.92 | 7 / 0 / 1 |

US pool under the $4.00/round-turn sensitivity: **-$1,001.61 → +$2,702.06**. All 5 instruments improve; the effect is concentrated in 5m+ TFs (-$1,007.38 → +$2,589.48) while 1m slightly worsens (+$2,119.58 → +$1,961.46). Per-day US deltas (17→29 Dec 2026): +470.35, +118.45, -125.79, +526.71, +2,107.13, +398.31, +44.24, -100.66. **Robust directionally across instruments, but only 6 of 8 days** — note that the pre-specified 1.0 ATR cutoff is too loose to remove the -$3,060.37 in the 0.50–1.00 ATR bucket; no tighter cutoff was fitted, to avoid overfitting.

### Guard 2 — 60-minute cooldown between entries on the same instrument/TF/session

| Instrument | Baseline P&L | Guarded P&L | Δ P&L | Days better / worse / same |
|---|---:|---:|---:|---:|
| NQ=F | +1,408.27 USD | -4,533.28 USD | -5,941.55 | 2 / 6 / 0 |
| MES=F | +352.18 USD | -29.05 USD | -381.23 | 3 / 5 / 0 |
| MGC=F | +6.75 USD | +12.53 USD | +5.78 | 4 / 4 / 0 |
| CL=F | -655.00 USD | -1,475.00 USD | -820.00 | 3 / 5 / 0 |
| **US pool** | **+1,112.20 USD** | **-6,024.80 USD** | **-7,137.00** | **2 / 6 / 0** |
| ^NSEI | +7,213.38 INR | +5,859.88 INR | -1,353.50 | 3 / 4 / 1 |

**Rejected.** Thinning overlapping signals discards the majority of winners in a 2:1 payoff system; the loss is consistent across 6 of 8 days.

## 8. Caveats

1. **Small sample, narrow regime:** 8 sessions (6 for 1m futures, 7 for 1m ^NSEI), 548 canonical-eligible US trades, 3 of 8 positive US days. No out-of-sample split, no walk-forward, no live fill or slippage. Futures prices are continuous front-month yfinance series, not a rolled contract with real execution.
2. **No real option premiums:** ^NSEI P&L is the canonical **proxy** (`index points × 0.70 delta × lot 65 - repo costs`), not an executed NIFTY CE/PE fill. No option chain, IV, theta or bid-ask is modelled.
3. **Futures multipliers assumed:** NQ $20/pt, MES $5/pt, MGC **$1/pt** (Micro Gold, 1 oz — not GC's $100/pt), CL $1,000/pt, from standard CME/NYMEX contract specs. Raw points are printed on every table row to remove ambiguity.
4. **Costs are a mechanical proxy:** `backtest.costs.calculate_trading_costs` is an Indian intraday equity schedule (STT, stamp duty, GST, ₹20 brokerage cap) denominated in INR. Applied to USD futures notional and divided by an assumed ₹84/USD, it yields ~$0.14/trade — far below actual CME/NYMEX clearing + broker fees (~$2–5 round turn/contract). The **Fee-sens USD** column uses an illustrative $4.00/contract round turn so readers can see the fee sensitivity; neither column includes slippage, bid-ask, or market impact.
5. **Stop-first conservatism** assumes a stop fill on any ambiguous bar even when the target was also touched, and assumes exact stop/target limit fills without gaps; real stops can slip through RTH opens or CL settlement.
6. **RTH-only futures session:** excludes Globex overnight movement; signal detection and ATR use RTH bars only. This makes the futures test comparable to NSE cash hours but is not a 23-hour futures strategy test.
7. **Overlapping signals:** canonical rules take every signal; 286 of 548 canonical-eligible US trades (404 of 681 all-tier US trades) overlap another open position on the same instrument/TF (max 6 concurrent). Per-trade P&L cannot be read as a single-contract account equity curve.
8. **No parameter optimisation:** only the two pre-specified guards above were tested. The extension-bucket and time-of-day tables are descriptive diagnostics from this window, not tuned entry rules.

**Reproduce:** from `stock-screener-ui/`, run `PYTHONPATH=. .venv/bin/python /workspaces/test-rag/.agent-artifacts/w-m-research/sim_cross_market.py`. Full trade-level log (903 rows), daily/guard consistency and causality probes: `/workspaces/test-rag/.agent-artifacts/w-m-research/sim_cross_market.json`.
