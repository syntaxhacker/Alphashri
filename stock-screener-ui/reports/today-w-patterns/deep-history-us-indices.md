# Deep-history validation — US indices only (W/M structural + ICT-MSS)

**Prepared:** 30 Dec 2026, 3:43 AM ET / 30 Dec 2026, 2:13 PM IST · **Scope:** US index futures and cash/ETF indices ONLY (no India, no commodities) · **Data:** yfinance OHLCV, cached as pickles under `/workspaces/test-rag/.agent-artifacts/w-m-research/deep_hist_cache/` · **Advisory research only — no orders, no DB writes.**

## Final verdict

| Question | Verdict | Exact long-history evidence |
|---|---|---|
| Current 1:1 champion `PLATINUM + 1.0×ATR(14)` on **1h** | **NONE — 2026 narrow-regime artifact** | NQ=F 1h full 730d (08 Aug 2024 → 30 Dec 2026): +$1,711.5, WR 46.8%, PF 1.01, DD -$34,863.1, top-3-excluded **-$12,451.3**, 2/3 positive years. 2026 alone +$27,168.1 (WR 53.2%, PF 1.39, top-3-excl +$13,051.0) but 2025 **-$29,784.0** (WR 39.3%, PF 0.69). MNQ=F: 2026 +$2,265.0 vs 2025 -$1,242.4; MES=F loses all 3 years. Pooled 1h panel across 7 instruments: **0/11** rules pass. |
| Current 1:1 champion on **1D** (26–99 years) | **NARROW / REJECT on NQ=F; only ^GSPC broad** | NQ=F 26y: +$14,760.2, WR 52.4%, PF 1.59, DD -$14,993.4, top-3-excl **-$10,626.3**, 9/16 positive years. ^GSPC 99y: +$23,322.7, WR 60.3%, PF 1.78, DD -$3,374.3, top-3-excl +$15,657.3, 18/31 years. SPY 33y -$2,723.4; ^NDX 41y -$5,299.5; QQQ 27y -$7,932.9; MES=F -$1,104.4; MNQ=F +$2,077.2 (top-3-excl -$460.7). |
| ICT-MSS long-hold exit on full **1D** | **NONE** | 0/35 rows survive; NQ=F -$66,838.4 (WR 14.3%, avg hold 15.3 bars, payoff 1.39, 2/16 positive years), ^GSPC -$43,673.9 (WR 19.2%, hold 17.2, payoff 2.21, 7/31 years), ^NDX +$427.2 but top-3 winners = 10,804% of net (without them -$45,724.3). Causal prefix probe PASS on 7/7 instruments. |
| Best simple causal refinement | **NARROW (1D research edge, not deployable)** | `NO_STANDARD (PLATINUM/GOLD) + causal EMA200 trend alignment + symmetric 1.0×ATR(14) 1:1`: positive on **7/7** instruments, top-3-excl positive on **4/7**, **42/67** pooled positive years (62.7%), stable for EMA spans 100/200/300 and 10 bps cash friction; NQ=F +$29,216.1 (8/11 years, top-3-excl +$4,714.6) but 2000–2018 TRAIN only +$347.5 vs 2019–2026 +$28,868.5, and the same rule fails on 1h (1/7 instruments net-positive). |

**Bottom line:** the published 2026 1h NQ/MNQ "champion" does **not** survive decades of data — its apparent edge is a 2026-regime artifact erased by 2025. On long daily history the strict PLATINUM 1:1 rule is not broadly robust either. Only a **narrow, daily-only, trend-aligned 1D research edge** survives multi-instrument and multi-decade breadth checks, and even that is concentrated in 2020–2026 on NQ=F and does not transfer to 1h. Do not treat any of these as a deployable signal without live paper validation.

## Rule specification, costs and causality

1. **Detector:** `chart_patterns.detectors.structure.enumerate_structural_patterns` (PLATINUM / EDGE / APEX; all pivot, FVG and ATR features strictly causal at the breakout bar). W = long, M = short.
2. **Champion execution:** `grade == PLATINUM`; `RISK_UNIT = 1.0 × ATR(14)` (Wilder ATR ending at the breakout close); stop = entry ∓ R, target = entry ± R (symmetric 1:1); entry at the **next bar open** (`breakout+1`); stop-first when both levels are inside one bar; **20-bar cap**, with same-ET-date EOD square-off on intraday (<4h) and no EOD cap on 1D.
3. **ICT-MSS long-hold execution:** canonical PLATINUM/EDGE/APEX entry at `breakout+1` open; exit at the **open of `idx+1`** of the first opposite-direction MSS event from `scripts/research/ict_pine/structure.py:market_structure(df, swing_length=5)` (event bar usable only from the next bar because pivots confirm with right-side bars); 1.5×ATR(14) gap-aware stop-first, 50-bar close cap.
4. **Costs — futures (explicit, exact):** NQ=F **$4**, MNQ=F **$2**, MES=F **$4** round-turn per contract (multipliers $20 / $2 / $5 per index point). Gross and net always reported.
5. **Costs — cash indices (explicit conservative assumption):** ^NDX, QQQ, SPY, ^GSPC are charged **3.0 bps of entry notional per round turn**, reported as USD per **$100,000 notional** (gross = `net_pct/100 × $100k + cost`; net = gross − $30/trade). This approximates commission + bid-ask + slippage on an ETF/futures proxy; cash indices themselves are not directly tradable. Sensitivity at 0 / 3 / 5 / 10 bps is reported below.
6. **Causality:** future corruption prefix probe (overwrite every OHLC bar after 55% of each 1D frame with huge synthetic values) leaves all detector patterns and ICT-MSS events at `<= cut` bit-identical on **7/7** instruments (`deep_hist_causal_probe.json`).

## Data windows (human-readable ET / IST date-times)

| Symbol | TF | Bars | Window start (ET / IST) | Window end (ET / IST) |
|---|---|---:|---|---|
| NQ=F | 1D | 6,636 | 18 Sep 2000, 12:00 AM ET / 18 Sep 2000, 9:30 AM IST | 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST |
| NQ=F | 1h | 13,714 | 08 Aug 2024, 12:00 AM ET / 08 Aug 2024, 9:30 AM IST | 30 Dec 2026, 3:00 AM ET / 30 Dec 2026, 1:30 PM IST |
| MNQ=F | 1D | 1,929 | 03 May 2019, 12:00 AM ET / 03 May 2019, 9:30 AM IST | 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST |
| MNQ=F | 1h | 13,740 | 08 Aug 2024, 12:00 AM ET / 08 Aug 2024, 9:30 AM IST | 30 Dec 2026, 3:00 AM ET / 30 Dec 2026, 1:30 PM IST |
| MES=F | 1D | 1,929 | 03 May 2019, 12:00 AM ET / 03 May 2019, 9:30 AM IST | 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST |
| MES=F | 1h | 13,736 | 08 Aug 2024, 12:00 AM ET / 08 Aug 2024, 9:30 AM IST | 30 Dec 2026, 3:00 AM ET / 30 Dec 2026, 1:30 PM IST |
| ^NDX | 1D | 10,391 | 01 Oct 1985, 12:00 AM ET / 01 Oct 1985, 9:30 AM IST | 29 Dec 2026, 12:00 AM ET / 29 Dec 2026, 10:30 AM IST |
| ^NDX | 1h | 5,077 | 01 Feb 2024, 9:30 AM ET / 01 Feb 2024, 8:00 PM IST | 29 Dec 2026, 3:30 PM ET / 30 Dec 2026, 2:00 AM IST |
| QQQ | 1D | 6,995 | 10 Mar 1999, 12:00 AM ET / 10 Mar 1999, 10:30 AM IST | 29 Dec 2026, 12:00 AM ET / 29 Dec 2026, 10:30 AM IST |
| QQQ | 1h | 5,077 | 01 Feb 2024, 9:30 AM ET / 01 Feb 2024, 8:00 PM IST | 29 Dec 2026, 3:30 PM ET / 30 Dec 2026, 2:00 AM IST |
| SPY | 1D | 8,537 | 29 Jan 1993, 12:00 AM ET / 29 Jan 1993, 10:30 AM IST | 29 Dec 2026, 12:00 AM ET / 29 Dec 2026, 10:30 AM IST |
| SPY | 1h | 5,077 | 01 Feb 2024, 9:30 AM ET / 01 Feb 2024, 8:00 PM IST | 29 Dec 2026, 3:30 PM ET / 30 Dec 2026, 2:00 AM IST |
| ^GSPC | 1D | 24,850 | 24 Jan 1928, 12:00 AM ET / 24 Jan 1928, 10:30 AM IST | 29 Dec 2026, 12:00 AM ET / 29 Dec 2026, 10:30 AM IST |
| ^GSPC | 1h | 5,077 | 01 Feb 2024, 9:30 AM ET / 01 Feb 2024, 8:00 PM IST | 29 Dec 2026, 3:30 PM ET / 30 Dec 2026, 2:00 AM IST |
| NQ=F | 30m | 2,207 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST | 30 Dec 2026, 3:00 AM ET / 30 Dec 2026, 1:30 PM IST |
| NQ=F | 15m | 4,410 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST | 30 Dec 2026, 3:15 AM ET / 30 Dec 2026, 1:45 PM IST |
| MNQ=F | 30m | 2,205 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST | 30 Dec 2026, 3:00 AM ET / 30 Dec 2026, 1:30 PM IST |
| MNQ=F | 15m | 4,408 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST | 30 Dec 2026, 3:15 AM ET / 30 Dec 2026, 1:45 PM IST |
| MES=F | 30m | 2,205 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST | 30 Dec 2026, 3:00 AM ET / 30 Dec 2026, 1:30 PM IST |
| MES=F | 15m | 4,408 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST | 30 Dec 2026, 3:15 AM ET / 30 Dec 2026, 1:45 PM IST |

## 1. Champion (`PLATINUM + 1.0×ATR(14)` 1:1) — full long-history per-instrument results

Monetary units: futures = **USD per contract**; cash indices = **USD per $100,000 notional** at 3 bps round-turn. Positive-year count uses calendar years with ≥1 trade.

| Symbol | TF | Trades | WR % | Gross | Cost | Net | PF | Max DD | Top-3-excl net | Positive years | Decision |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| NQ=F | 1D | 21 | 52.4 | +14,844.2 | 84.0 | +14,760.2 | 1.59 | -14,993.4 | -10,626.3 | 9/16 | REJECT |
| MNQ=F | 1D | 8 | 62.5 | +2,093.2 | 16.0 | +2,077.2 | 2.42 | -893.5 | -460.7 | 4/5 | REJECT |
| MES=F | 1D | 13 | 30.8 | -1,052.4 | 52.0 | -1,104.4 | 0.60 | -1,477.6 | -2,412.2 | 2/7 | REJECT |
| ^NDX | 1D | 29 | 44.8 | -4,429.5 | 870.0 | -5,299.5 | 0.79 | -9,913.4 | -12,594.3 | 9/20 | REJECT |
| QQQ | 1D | 19 | 42.1 | -7,362.9 | 570.0 | -7,932.9 | 0.54 | -10,409.1 | -12,108.4 | 6/14 | REJECT |
| SPY | 1D | 48 | 47.9 | -1,283.5 | 1440.0 | -2,723.4 | 0.90 | -8,311.5 | -8,839.6 | 12/26 | REJECT |
| ^GSPC | 1D | 73 | 60.3 | +25,512.7 | 2190.0 | +23,322.7 | 1.78 | -3,374.3 | +15,657.3 | 18/31 | REJECT |
| NQ=F | 1h | 237 | 46.8 | +2,659.5 | 948.0 | +1,711.5 | 1.01 | -34,863.1 | -12,451.3 | 2/3 | REJECT |
| MNQ=F | 1h | 243 | 48.6 | +1,777.2 | 486.0 | +1,291.2 | 1.07 | -2,450.6 | -123.7 | 2/3 | REJECT |
| MES=F | 1h | 262 | 44.3 | -1,751.8 | 1048.0 | -2,799.8 | 0.74 | -3,098.8 | -3,447.3 | 0/3 | REJECT |
| ^NDX | 1h | 49 | 49.0 | +2,704.2 | 1470.0 | +1,234.2 | 1.13 | -4,206.2 | -1,805.1 | 2/3 | REJECT |
| QQQ | 1h | 56 | 50.0 | +3,994.4 | 1680.0 | +2,314.4 | 1.23 | -3,587.9 | -785.4 | 2/3 | REJECT |
| SPY | 1h | 68 | 48.5 | +2,155.9 | 2040.0 | +115.9 | 1.01 | -2,781.2 | -2,023.1 | 1/3 | REJECT |
| ^GSPC | 1h | 72 | 50.0 | +2,787.5 | 2160.0 | +627.5 | 1.06 | -2,321.8 | -1,384.2 | 2/3 | REJECT |
| NQ=F | 30m | 27 | 44.4 | -4,869.0 | 108.0 | -4,977.0 | 0.80 | -9,256.4 | -11,829.1 | 0/1 | REJECT |
| MNQ=F | 30m | 29 | 44.8 | -694.3 | 58.0 | -752.3 | 0.73 | -1,293.2 | -1,436.5 | 0/1 | REJECT |
| MES=F | 30m | 41 | 36.6 | -568.4 | 164.0 | -732.4 | 0.61 | -830.4 | -1,051.4 | 0/1 | REJECT |
| NQ=F | 15m | 64 | 54.7 | +8,929.9 | 256.0 | +8,673.9 | 1.24 | -6,968.5 | +2,183.4 | 1/1 | KEEP |
| MNQ=F | 15m | 59 | 50.9 | +203.8 | 118.0 | +85.8 | 1.02 | -706.4 | -562.2 | 1/1 | REJECT |
| MES=F | 15m | 68 | 48.5 | +400.3 | 272.0 | +128.3 | 1.07 | -319.9 | -252.0 | 1/1 | REJECT |

### 1a. NQ=F 1D — exact year-by-year (26 years, 2000–2026)

**Total:** 21 trades, WR 52.4%, gross +14,844.2, cost 84.0, net +14,760.2, PF 1.59, DD -14,993.4, top-3-excluded -10,626.3, **9/16 positive years**.

| Year | Trades | WR % | Gross | Cost | Net | PF | DD |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2000 | 1 | 0.0 | -3,883.0 | 4.0 | -3,887.0 | 0.00 | -3,887.0 |
| 2002 | 1 | 0.0 | -1,048.4 | 4.0 | -1,052.4 | 0.00 | -1,052.4 |
| 2004 | 1 | 100.0 | +520.7 | 4.0 | +516.7 | ∞ (no losses) | +0.0 |
| 2006 | 1 | 100.0 | +585.1 | 4.0 | +581.1 | ∞ (no losses) | +0.0 |
| 2008 | 1 | 100.0 | +957.1 | 4.0 | +953.1 | ∞ (no losses) | +0.0 |
| 2011 | 1 | 100.0 | +493.3 | 4.0 | +489.3 | ∞ (no losses) | +0.0 |
| 2012 | 1 | 100.0 | +659.7 | 4.0 | +655.7 | ∞ (no losses) | +0.0 |
| 2013 | 1 | 0.0 | -775.0 | 4.0 | -779.0 | 0.00 | -779.0 |
| 2015 | 1 | 0.0 | -1,318.2 | 4.0 | -1,322.2 | 0.00 | -1,322.2 |
| 2016 | 3 | 33.3 | -849.8 | 12.0 | -861.8 | 0.56 | -1,017.3 |
| 2017 | 1 | 0.0 | -1,389.0 | 4.0 | -1,393.0 | 0.00 | -1,393.0 |
| 2021 | 1 | 0.0 | -4,551.5 | 4.0 | -4,555.5 | 0.00 | -4,555.5 |
| 2023 | 3 | 66.7 | +5,702.4 | 12.0 | +5,690.4 | 2.31 | -4,338.4 |
| 2024 | 2 | 50.0 | +1,082.3 | 8.0 | +1,074.3 | 1.19 | -5,661.8 |
| 2025 | 1 | 100.0 | +8,708.2 | 4.0 | +8,704.2 | ∞ (no losses) | +0.0 |
| 2026 | 1 | 100.0 | +9,950.3 | 4.0 | +9,946.3 | ∞ (no losses) | +0.0 |

### 1b. ^GSPC 1D — exact year-by-year (99-year history, trades from 1979)

**Total:** 73 trades, WR 60.3%, net +23,322.7, PF 1.78, DD -3,374.3, top-3-excluded +15,657.3, **18/31 positive years**.

| Year | Trades | WR % | Gross | Cost | Net | PF | DD |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1979 | 1 | 100.0 | +1,414.8 | 30.0 | +1,384.8 | ∞ (no losses) | +0.0 |
| 1981 | 2 | 100.0 | +4,060.1 | 60.0 | +4,000.1 | ∞ (no losses) | +0.0 |
| 1985 | 2 | 50.0 | -42.4 | 60.0 | -102.4 | 0.87 | -812.7 |
| 1986 | 3 | 33.3 | -837.1 | 90.0 | -927.1 | 0.53 | -1,104.2 |
| 1990 | 1 | 100.0 | +1,352.7 | 30.0 | +1,322.7 | ∞ (no losses) | +0.0 |
| 1991 | 2 | 100.0 | +1,953.7 | 60.0 | +1,893.7 | ∞ (no losses) | +0.0 |
| 1992 | 1 | 0.0 | -1,065.1 | 30.0 | -1,095.1 | 0.00 | -1,095.1 |
| 1993 | 4 | 25.0 | -1,587.5 | 120.0 | -1,707.5 | 0.33 | -1,796.6 |
| 1994 | 3 | 66.7 | +688.5 | 90.0 | +598.5 | 2.05 | -571.7 |
| 1995 | 3 | 66.7 | +676.2 | 90.0 | +586.2 | 1.76 | -775.0 |
| 1996 | 3 | 100.0 | +2,893.9 | 90.0 | +2,803.9 | ∞ (no losses) | +0.0 |
| 1997 | 2 | 50.0 | +400.2 | 60.0 | +340.2 | 1.28 | -1,221.1 |
| 1999 | 4 | 25.0 | -3,153.2 | 120.0 | -3,273.2 | 0.28 | -3,273.2 |
| 2000 | 3 | 100.0 | +5,462.5 | 90.0 | +5,372.5 | ∞ (no losses) | +0.0 |
| 2003 | 2 | 0.0 | -2,516.8 | 60.0 | -2,576.8 | 0.00 | -2,576.8 |
| 2004 | 4 | 100.0 | +3,953.1 | 120.0 | +3,833.1 | ∞ (no losses) | +0.0 |
| 2005 | 4 | 50.0 | -230.8 | 120.0 | -350.8 | 0.82 | -1,144.2 |
| 2006 | 4 | 50.0 | +15.6 | 120.0 | -104.4 | 0.94 | -1,667.9 |
| 2008 | 3 | 100.0 | +5,447.3 | 90.0 | +5,357.3 | ∞ (no losses) | +0.0 |
| 2009 | 2 | 50.0 | +1,850.3 | 60.0 | +1,790.3 | 2.13 | -1,586.7 |
| 2010 | 3 | 66.7 | +802.8 | 90.0 | +712.8 | 1.42 | -1,700.6 |
| 2012 | 1 | 100.0 | +905.6 | 30.0 | +875.6 | ∞ (no losses) | +0.0 |
| 2014 | 2 | 50.0 | +21.5 | 60.0 | -38.5 | 0.95 | -753.5 |
| 2016 | 2 | 100.0 | +1,628.5 | 60.0 | +1,568.5 | ∞ (no losses) | +0.0 |
| 2017 | 3 | 0.0 | -1,794.6 | 90.0 | -1,884.6 | 0.00 | -1,884.6 |
| 2019 | 2 | 50.0 | -174.0 | 60.0 | -234.0 | 0.81 | -1,225.7 |
| 2021 | 1 | 0.0 | -1,135.2 | 30.0 | -1,165.2 | 0.00 | -1,165.2 |
| 2022 | 1 | 100.0 | +2,022.4 | 30.0 | +1,992.4 | ∞ (no losses) | +0.0 |
| 2023 | 1 | 100.0 | +1,739.5 | 30.0 | +1,709.5 | ∞ (no losses) | +0.0 |
| 2024 | 3 | 33.3 | -440.4 | 90.0 | -530.4 | 0.72 | -955.0 |
| 2026 | 1 | 100.0 | +1,200.5 | 30.0 | +1,170.5 | ∞ (no losses) | +0.0 |

### 1c. SPY 1D — exact year-by-year (33 years, 1993–2026)

| Year | Trades | WR % | Gross | Cost | Net | PF | DD |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1993 | 2 | 100.0 | +1,605.5 | 60.0 | +1,545.5 | ∞ (no losses) | +0.0 |
| 1994 | 3 | 33.3 | -1,051.3 | 90.0 | -1,141.3 | 0.31 | -1,659.4 |
| 1995 | 3 | 0.0 | -2,383.6 | 90.0 | -2,473.6 | 0.00 | -2,473.6 |
| 1997 | 1 | 0.0 | -1,460.2 | 30.0 | -1,490.2 | 0.00 | -1,490.2 |
| 1998 | 1 | 0.0 | -1,451.0 | 30.0 | -1,481.0 | 0.00 | -1,481.0 |
| 1999 | 1 | 100.0 | +1,395.7 | 30.0 | +1,365.7 | ∞ (no losses) | +0.0 |
| 2000 | 1 | 100.0 | +2,503.2 | 30.0 | +2,473.2 | ∞ (no losses) | +0.0 |
| 2001 | 1 | 100.0 | +1,644.6 | 30.0 | +1,614.6 | ∞ (no losses) | +0.0 |
| 2003 | 1 | 0.0 | -1,155.4 | 30.0 | -1,185.4 | 0.00 | -1,185.4 |
| 2004 | 4 | 50.0 | +274.1 | 120.0 | +154.1 | 1.07 | -1,170.1 |
| 2005 | 1 | 100.0 | +863.2 | 30.0 | +833.2 | ∞ (no losses) | +0.0 |
| 2006 | 4 | 50.0 | -479.3 | 120.0 | -599.3 | 0.73 | -2,260.4 |
| 2007 | 1 | 100.0 | +1,102.2 | 30.0 | +1,072.2 | ∞ (no losses) | +0.0 |
| 2008 | 3 | 33.3 | -2,134.5 | 90.0 | -2,224.5 | 0.41 | -3,760.4 |
| 2009 | 1 | 0.0 | -1,730.8 | 30.0 | -1,760.8 | 0.00 | -1,760.8 |
| 2010 | 1 | 100.0 | +1,220.4 | 30.0 | +1,190.4 | ∞ (no losses) | +0.0 |
| 2012 | 2 | 100.0 | +1,973.6 | 60.0 | +1,913.6 | ∞ (no losses) | +0.0 |
| 2013 | 1 | 0.0 | -957.9 | 30.0 | -987.9 | 0.00 | -987.9 |
| 2014 | 3 | 0.0 | -3,041.2 | 90.0 | -3,131.2 | 0.00 | -3,131.2 |
| 2015 | 1 | 0.0 | -923.0 | 30.0 | -953.0 | 0.00 | -953.0 |
| 2016 | 4 | 75.0 | +1,762.2 | 120.0 | +1,642.2 | 3.04 | -805.1 |
| 2017 | 2 | 50.0 | +33.5 | 60.0 | -26.5 | 0.96 | -601.0 |
| 2019 | 1 | 0.0 | -1,221.2 | 30.0 | -1,251.2 | 0.00 | -1,251.2 |
| 2021 | 1 | 0.0 | -1,156.8 | 30.0 | -1,186.8 | 0.00 | -1,186.8 |
| 2022 | 1 | 100.0 | +2,058.3 | 30.0 | +2,028.3 | ∞ (no losses) | +0.0 |
| 2024 | 3 | 66.7 | +1,426.1 | 90.0 | +1,336.1 | 2.43 | -931.9 |

### 1d. All 7 instruments, 1D champion — year-by-year net (trades) grid

| Year | NQ=F (n) | MNQ=F (n) | MES=F (n) | ^NDX (n) | QQQ (n) | SPY (n) | ^GSPC (n) |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2026 | +9,946.3 (1) | +995.0 (1) | -165.7 (2) | — | — | — | +1,170.5 (1) |
| 2025 | +8,704.2 (1) | +870.0 (1) | +456.3 (1) | — | — | — | — |
| 2024 | +1,074.3 (2) | +104.9 (2) | -685.3 (2) | — | — | +1,336.1 (3) | -530.4 (3) |
| 2023 | +5,690.4 (3) | +564.2 (3) | -259.0 (1) | — | — | — | +1,709.5 (1) |
| 2022 | — | — | +851.5 (2) | — | — | +2,028.3 (1) | +1,992.4 (1) |
| 2021 | -4,555.5 (1) | -457.0 (1) | -829.3 (3) | +907.6 (1) | +925.1 (1) | -1,186.8 (1) | -1,165.2 (1) |
| 2019 | — | — | -472.9 (2) | — | +1,222.4 (1) | -1,251.2 (1) | -234.0 (2) |
| 2018 | — | — | — | +1,360.1 (1) | — | — | — |
| 2017 | -1,393.0 (1) | — | — | -2,791.4 (3) | -1,842.7 (2) | -26.5 (2) | -1,884.6 (3) |
| 2016 | -861.8 (3) | — | — | — | +58.7 (2) | +1,642.2 (4) | +1,568.5 (2) |
| 2015 | -1,322.2 (1) | — | — | — | -2,333.3 (1) | -953.0 (1) | — |
| 2014 | — | — | — | — | -910.4 (1) | -3,131.2 (3) | -38.5 (2) |
| 2013 | -779.0 (1) | — | — | -1,233.4 (3) | -77.4 (4) | -987.9 (1) | — |
| 2012 | +655.7 (1) | — | — | -1,203.6 (1) | +1,184.1 (1) | +1,913.6 (2) | +875.6 (1) |
| 2011 | +489.3 (1) | — | — | -1,323.6 (1) | -1,346.8 (1) | — | — |
| 2010 | — | — | — | +1,407.4 (1) | — | +1,190.4 (1) | +712.8 (3) |
| 2009 | — | — | — | -3,541.0 (1) | -3,590.2 (1) | -1,760.8 (1) | +1,790.3 (2) |
| 2008 | +953.1 (1) | — | — | +2,291.3 (1) | — | -2,224.5 (3) | +5,357.3 (3) |
| 2007 | — | — | — | -1,532.9 (1) | -1,551.0 (1) | +1,072.2 (1) | — |
| 2006 | +581.1 (1) | — | — | — | — | -599.3 (4) | -104.4 (4) |
| 2005 | — | — | — | +1,143.5 (1) | +1,175.8 (1) | +833.2 (1) | -350.8 (4) |
| 2004 | +516.7 (1) | — | — | +3,451.8 (2) | +1,769.0 (1) | +154.1 (4) | +3,833.1 (4) |
| 2003 | — | — | — | +2,610.4 (3) | -2,616.0 (1) | -1,185.4 (1) | -2,576.8 (2) |
| 2002 | -1,052.4 (1) | — | — | — | — | — | — |
| 2001 | — | — | — | — | — | +1,614.6 (1) | — |
| 2000 | -3,887.0 (1) | — | — | — | — | +2,473.2 (1) | +5,372.5 (3) |
| 1999 | — | — | — | — | — | +1,365.7 (1) | -3,273.2 (4) |
| 1998 | — | — | — | — | — | -1,481.0 (1) | — |
| 1997 | — | — | — | -2,882.9 (1) | — | -1,490.2 (1) | +340.2 (2) |
| 1996 | — | — | — | — | — | — | +2,803.9 (3) |
| 1995 | — | — | — | -1,519.6 (1) | — | -2,473.6 (3) | +586.2 (3) |
| 1994 | — | — | — | -1,324.5 (1) | — | -1,141.3 (3) | +598.5 (3) |
| 1993 | — | — | — | -1,623.4 (1) | — | +1,545.5 (2) | -1,707.5 (4) |
| 1992 | — | — | — | — | — | — | -1,095.1 (1) |
| 1991 | — | — | — | -1,841.4 (1) | — | — | +1,893.7 (2) |
| 1990 | — | — | — | — | — | — | +1,322.7 (1) |
| 1989 | — | — | — | +14.8 (2) | — | — | — |
| 1987 | — | — | — | +2,331.4 (2) | — | — | — |
| 1986 | — | — | — | — | — | — | -927.1 (3) |
| 1985 | — | — | — | — | — | — | -102.4 (2) |
| 1981 | — | — | — | — | — | — | +4,000.1 (2) |
| 1979 | — | — | — | — | — | — | +1,384.8 (1) |

### 1e. 1h champion — exact calendar-year decomposition (2026 artifact proof)

| Symbol | Year | Trades | WR % | Net | PF | DD | Top-3-excl |
|---|---:|---:|---:|---:|---:|---:|---:|
| NQ=F | 2024 | 46 | 54.4 | +4,327.4 | 1.19 | -3,400.5 | -928.8 |
| NQ=F | 2025 | 112 | 39.3 | -29,784.0 | 0.69 | -31,560.9 | -41,443.0 |
| NQ=F | 2026 | 79 | 53.2 | +27,168.1 | 1.39 | -12,586.6 | +13,051.0 |
| MNQ=F | 2024 | 51 | 52.9 | +268.7 | 1.10 | -507.9 | -323.3 |
| MNQ=F | 2025 | 112 | 43.8 | -1,242.4 | 0.86 | -2,313.2 | -2,592.1 |
| MNQ=F | 2026 | 80 | 52.5 | +2,265.0 | 1.32 | -1,349.8 | +856.3 |
| MES=F | 2024 | 56 | 41.1 | -934.9 | 0.57 | -1,138.3 | -1,216.8 |
| MES=F | 2025 | 101 | 40.6 | -1,225.4 | 0.70 | -1,861.9 | -1,872.9 |
| MES=F | 2026 | 105 | 49.5 | -639.5 | 0.86 | -1,191.9 | -1,106.8 |
| ^NDX | 2024 | 17 | 35.3 | -2,284.5 | 0.50 | -3,827.5 | -3,772.2 |
| ^NDX | 2025 | 18 | 55.6 | +1,993.3 | 1.84 | -1,001.7 | -539.0 |
| ^NDX | 2026 | 14 | 57.1 | +1,525.4 | 1.63 | -1,417.5 | -637.0 |
| QQQ | 2024 | 25 | 44.0 | -1,555.6 | 0.72 | -3,174.2 | -3,351.0 |
| QQQ | 2025 | 20 | 55.0 | +2,368.9 | 1.91 | -1,017.4 | -227.3 |
| QQQ | 2026 | 11 | 54.5 | +1,501.1 | 1.74 | -2,003.7 | -739.5 |
| SPY | 2024 | 16 | 43.8 | -1,496.0 | 0.56 | -1,996.1 | -2,611.4 |
| SPY | 2025 | 26 | 46.1 | -47.1 | 0.99 | -2,346.1 | -1,764.9 |
| SPY | 2026 | 26 | 53.9 | +1,659.0 | 1.54 | -1,200.1 | -249.6 |
| ^GSPC | 2024 | 16 | 37.5 | -1,685.3 | 0.44 | -1,915.8 | -2,549.9 |
| ^GSPC | 2025 | 23 | 52.2 | +772.0 | 1.29 | -1,895.1 | -933.3 |
| ^GSPC | 2026 | 33 | 54.5 | +1,540.8 | 1.36 | -1,219.5 | -219.7 |

**Interpretation:** on NQ=F 1h, the published 2026 champion result (+$27,168.2 in the shorter 1y window; +$27,168.1 in the 2026 slice of the 730d panel) is exactly offset by 2025 (-$29,784.0, WR 39.3%, PF 0.69). Across the full 730d 1h history NQ=F net is +$1,711.5 with DD -$34,863.1 and top-3-excluded -$12,451.3. MNQ=F shows the same pattern (2026 +$2,265.0, 2025 -$1,242.4, full +$1,291.2); MES=F loses in all three years. Expanding walk-forward on 1h (W10, 7-rule grid, prior-years-only selection) gives NQ=F OOS **-$22,204.7** (1/2 positive years), MNQ=F +$2,272.9 (top-3-excl -$262.6), MES=F -$1,186.2. This is a **narrow recent-regime artifact**, not a durable edge.

## 2. ICT-MSS long-hold exit on full 1D history (causal next-bar event usage)

| Symbol | Trades | WR % | Avg hold (bars) | Avg win | Avg loss | Payoff | Gross | Cost | Net | PF | DD | Top-3-excl | Positive years |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NQ=F | 21 | 14.3 | 15.3 | +6,716.0 | -4,832.6 | 1.39 | -66,754.4 | 84.0 | -66,838.4 | 0.23 | -66,838.4 | -86,986.4 | 2/16 |
| MNQ=F | 8 | 12.5 | 13.8 | +1,253.0 | -964.3 | 1.30 | -5,481.3 | 16.0 | -5,497.3 | 0.19 | -5,504.2 | -5,504.2 | 0/5 |
| MES=F | 13 | 23.1 | 13.4 | +1,255.2 | -428.2 | 2.93 | -464.4 | 52.0 | -516.4 | 0.88 | -3,181.9 | -4,281.9 | 3/7 |
| ^NDX | 29 | 24.1 | 15.1 | +7,315.8 | -2,308.3 | 3.17 | +1,297.2 | 870.0 | +427.2 | 1.01 | -30,283.0 | -45,724.3 | 5/20 |
| QQQ | 19 | 15.8 | 13.6 | +8,095.2 | -2,200.4 | 3.68 | -10,350.2 | 570.0 | -10,920.2 | 0.69 | -20,794.8 | -35,205.9 | 3/14 |
| SPY | 48 | 16.7 | 14.7 | +3,530.2 | -1,572.3 | 2.25 | -33,212.1 | 1440.0 | -34,652.1 | 0.45 | -34,652.1 | -54,341.2 | 4/26 |
| ^GSPC | 73 | 19.2 | 17.2 | +3,438.1 | -1,556.0 | 2.21 | -41,483.9 | 2190.0 | -43,673.9 | 0.52 | -43,695.8 | -69,606.8 | 7/31 |

**Top-3-winner dependence (primary `CANONICAL` rule):**

- NQ=F: top 3 = +$20,148.0 vs total net -$66,838.4 (negative even with them). 16/21 trades stopped out; 3 MSS exits; 2 time exits. Largest win: W entered 13 Jun 2023, 12:00 AM ET / 13 Jun 2023, 9:30 AM IST, exited on MSS 03 Aug 2023, 12:00 AM ET, +$12,631.0 (35 bars).
- ^NDX: **+$427.2 net**, but top 3 winners = +$46,151.4 (**10,804.2% of net**); deleting them gives **-$45,724.3** (PF 0.00). Largest: W entered 06 Jan 1987, exited 17 Mar 1987 on time cap, +$26,085.1.
- SPY: -$34,652.1 net; top 3 = +$19,689.2; without them -$54,341.3. Largest: M entered 21 Jul 1999, exited 29 Sep 1999 on time cap, +$8,139.3.
- ^GSPC: -$43,673.9 net; top 3 = +$25,932.9; without them -$69,606.8; 7/31 positive years.

Across all 5 primary + 30 sensitivity rows in W1 (`stop_atr` 1.0/1.5/2.0, `max_hold` 40/50, tiers CANONICAL/PLATINUM × 7 instruments), **0/35** pass causal + top-3 + year-breadth checks. Only 1/7 primary rows has positive net (^NDX +$427.2), and none survives top-3 exclusion. Year breadth is 0–10 positive years out of 5–31; avg hold 13.4–17.2 bars; low WR (12.5–24.1%) with payoff 1.30–3.68 reproduces the "few big winners" shape without a positive net.

## 3. Simple causal 1–3 parameter refinements (W2–W20)

All waves logged to `/workspaces/test-rag/.agent-artifacts/w-m-research/deep_hist.jsonl` (hypothesis, rule, symbol/TF, split, WR, gross/net, PF, DD, top-3-excl, positive-year count, keep/reject + reason). Waves tested: W0 champion; W1 ICT-MSS; W2 tier; W3 ATR scale; W4 asymmetric R:R; W5 day-of-week; W6 EMA200 trend regime; W7 entry-extension/depth; W8 one-trade-per-day; W9 2-parameter compounds; W10/W17 expanding calendar-year walk-forward; W11 matched-window/fees; W12 causal probe; W13 corrected 1h by-year; W14/W16/W19 cross-instrument panels; W15 era decomposition; W18 EMA-span/fee sensitivity; W20 matched 2019–2026 futures.

### 3a. Plateau on daily 1D (tier × EMA200-trend × ATR scale, pooled across 7 instruments)

`ALIGNED` = close > EMA200 on W breakout, close < EMA200 on M breakout (causal at breakout close); `SLOPE` = EMA200 slope over 20 bars agrees with trade direction. `NO_STANDARD` = PLATINUM or GOLD.

| Rule (1D, symmetric 1:1) | Positive instruments | Top-3-excl positive | Pooled positive years | Pooled sum net % | Decision |
|---|---:|---:|---:|---:|---|
| `atr_k=1.0,tier=PLATINUM` | 3/7 | 1/7 | 21/42 (50.0%) | +3.66% | REJECT |
| `atr_k=1.0,htf=ALIGNED,tier=PLATINUM` | 6/7 | 2/7 | 22/32 (68.8%) | +32.89% | REJECT |
| `atr_k=1.0,htf=SLOPE,tier=PLATINUM` | 6/7 | 2/7 | 24/31 (77.4%) | +33.24% | REJECT |
| `atr_k=1.0,tier=NO_STANDARD` | 6/7 | 3/7 | 42/80 (52.5%) | +68.30% | REJECT |
| `atr_k=1.0,htf=ALIGNED,tier=NO_STANDARD` | 7/7 | 4/7 | 42/67 (62.7%) | +66.67% | KEEP |
| `atr_k=1.25,htf=ALIGNED,tier=NO_STANDARD` | 6/7 | 4/7 | 41/67 (61.2%) | +67.96% | KEEP |
| `atr_k=1.0,htf=SLOPE,tier=NO_STANDARD` | 7/7 | 4/7 | 40/66 (60.6%) | +69.34% | KEEP |
| `atr_k=1.25,htf=SLOPE,tier=NO_STANDARD` | 6/7 | 5/7 | 41/66 (62.1%) | +70.64% | KEEP |
| `atr_k=1.0,tier=BASE` | 6/7 | 5/7 | 52/93 (55.9%) | +86.53% | KEEP |
| `atr_k=1.0,htf=ALIGNED,tier=BASE` | 6/7 | 4/7 | 47/83 (56.6%) | +76.86% | KEEP |
| `atr_k=1.0,htf=SLOPE,tier=BASE` | 7/7 | 4/7 | 50/81 (61.7%) | +92.25% | KEEP |

### 3b. Best refinement `NO_STANDARD + EMA200 ALIGNED` — per-instrument 1D

| Symbol | Trades | WR % | Gross | Cost | Net | PF | DD | Top-3-excl | Positive years | Decision |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| NQ=F | 13 | 69.2 | +29,268.1 | 52.0 | +29,216.1 | 4.49 | -5,661.8 | +4,714.6 | 8/11 | KEEP |
| MNQ=F | 6 | 83.3 | +2,894.0 | 12.0 | +2,882.0 | 6.08 | -567.9 | +432.8 | 4/5 | KEEP |
| MES=F | 12 | 50.0 | +369.8 | 48.0 | +321.8 | 1.17 | -712.7 | -986.1 | 3/7 | REJECT |
| ^NDX | 15 | 53.3 | +2,439.3 | 450.0 | +1,989.3 | 1.18 | -4,934.5 | -4,955.2 | 6/13 | REJECT |
| QQQ | 13 | 53.9 | +5,241.4 | 390.0 | +4,851.4 | 1.47 | -5,969.1 | -5,763.7 | 5/9 | REJECT |
| SPY | 43 | 60.5 | +12,837.4 | 1290.0 | +11,547.4 | 1.57 | -3,659.2 | +3,901.9 | 16/26 | KEEP |
| ^GSPC | 103 | 62.1 | +31,667.0 | 3090.0 | +28,577.0 | 1.71 | -8,693.9 | +20,499.9 | 36/59 | KEEP |

### 3c. NQ=F 1D refined rule — exact year-by-year and TRAIN/TEST

| Year | Trades | WR % | Gross | Cost | Net | PF | DD |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2004 | 1 | 100.0 | +444.9 | 4.0 | +440.9 | ∞ (no losses) | +0.0 |
| 2011 | 1 | 100.0 | +493.3 | 4.0 | +489.3 | ∞ (no losses) | +0.0 |
| 2012 | 1 | 0.0 | -787.3 | 4.0 | -791.3 | 0.00 | -791.3 |
| 2013 | 1 | 100.0 | +708.9 | 4.0 | +704.9 | ∞ (no losses) | +0.0 |
| 2014 | 1 | 0.0 | -888.7 | 4.0 | -892.7 | 0.00 | -892.7 |
| 2016 | 2 | 50.0 | +404.4 | 8.0 | +396.4 | 1.39 | -1,017.3 |
| 2020 | 1 | 100.0 | +6,672.0 | 4.0 | +6,668.0 | ∞ (no losses) | +0.0 |
| 2023 | 2 | 100.0 | +10,036.8 | 8.0 | +10,028.8 | ∞ (no losses) | +0.0 |
| 2024 | 1 | 0.0 | -5,657.8 | 4.0 | -5,661.8 | 0.00 | -5,661.8 |
| 2025 | 1 | 100.0 | +7,891.2 | 4.0 | +7,887.2 | ∞ (no losses) | +0.0 |
| 2026 | 1 | 100.0 | +9,950.3 | 4.0 | +9,946.3 | ∞ (no losses) | +0.0 |

Chronological 70/30 year split (W17): TRAIN 2000–2018 = **+$347.5** (n=7, WR 57.1%, PF 1.13, top-3-excl -$2,260.4, 4/6 years); TEST 2019–2026 = **+$28,868.5** (n=6, WR 83.3%, PF 6.10, top-3-excl +$4,367.1, 4/5 years). ^GSPC TRAIN/TEST = +$9,546.2 / +$19,030.8 (20/36 and 16/23 years); SPY = +$2,835.1 / +$8,712.4 (9/17 and 7/9 years). **NQ=F improvement is recent-regime concentrated (2020, 2023, 2025, 2026 = 85% of net) — narrow, not a universal daily edge.**

### 3d. Expanding calendar-year walk-forward (10 pre-registered rules, prior-years-only selection, 1D)

| Symbol | OOS trades | WR % | Net | PF | DD | Top-3-excl | Positive OOS years | Decision |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| NQ=F | 23 | 65.2 | +35,584.5 | 4.29 | -5,661.8 | +11,083.0 | 9/14 | KEEP |
| MNQ=F | 13 | 69.2 | +4,557.4 | 2.88 | -759.4 | +1,304.5 | 4/5 | KEEP |
| MES=F | 21 | 61.9 | +2,116.1 | 1.76 | -949.5 | +773.2 | 4/5 | KEEP |
| ^NDX | 69 | 46.4 | -5,862.5 | 0.90 | -17,149.5 | -14,186.3 | 12/28 | REJECT |
| QQQ | 21 | 38.1 | -11,565.8 | 0.49 | -15,658.5 | -16,845.7 | 4/12 | REJECT |
| SPY | 28 | 57.1 | +3,109.7 | 1.21 | -6,392.4 | -1,937.1 | 11/18 | REJECT |
| ^GSPC | 312 | 54.5 | +51,232.9 | 1.33 | -11,580.7 | +41,211.9 | 48/86 | NARROW |

### 3e. Sensitivity — EMA span and explicit cash friction (NO_STANDARD + ALIGNED 1D)

| EMA span | Positive instruments | Top-3-excl positive | Pooled positive years |
|---:|---:|---:|---:|
| 50 | 6/7 | 3/7 | 35/69 |
| 100 | 7/7 | 5/7 | 41/66 |
| 200 | 7/7 | 4/7 | 42/67 |
| 300 | 7/7 | 4/7 | 41/66 |

| Symbol | 3 bps net / top-3-excl | 5 bps net / top-3-excl | 10 bps net / top-3-excl |
|---|---:|---:|---:|
| ^NDX | +1,989.3 / -4,955.2 | +1,689.3 / -5,195.2 | +939.3 / -5,795.2 |
| QQQ | +4,851.4 / -5,763.7 | +4,591.4 / -5,963.7 | +3,941.4 / -6,463.7 |
| SPY | +11,547.4 / +3,901.9 | +10,687.4 / +3,101.9 | +8,537.4 / +1,101.9 |
| ^GSPC | +28,577.0 / +20,499.9 | +26,517.0 / +18,499.9 | +21,367.0 / +13,499.9 |

### 3f. 1h refinement panel (all 11 rules × 7 instruments, W19)

**0/11** 1h rules pass pooled cross-instrument breadth: the champion has 6/7 instruments net-positive but **0/7** top-3-excl positive and only 1/3 pooled positive years; the best variant (`PLATINUM + max_depth_atr=1.5`) has 6/7 net-positive, 3/7 top-3-excl positive and 2/3 pooled positive years. No 1h refinement generalizes.

## Honest caveats

- **Cash-index vs ETF transfer gap:** on the matched 1993–2026 window with the exact champion (`PLATINUM + 1×ATR14 1:1`), ^GSPC earns +$16,845.9 net at 3 bps (14/24 positive years, top-3-excl +$9,253.0), while SPY (the investable ETF proxy) loses **-$2,723.4** (12/26 years, top-3-excl -$8,839.6). ^GSPC is a price index, not directly tradable; its long-history outperformance does **not** transfer cleanly to SPY under the strict PLATINUM rule.
- **Sample sparsity on 1D:** PLATINUM daily signals are rare (8–73 trades per instrument over 7–99 years; ^GSPC had zero before 1979). Year-by-year PF is `∞ (no losses)` whenever a year has one winning trade and `0.00` for one losing trade — do not read single-year PF as meaningful.
- **Wilder ATR / bar stamps:** yfinance daily bars are stamped 00:00 ET; ^NDX/QQQ/SPY/^GSPC cash 1h bars are regular-session 9:30–15:30 ET (5,077 bars from 01 Feb 2024), futures 1h bars are nearly 24h (13,714 bars from 08 Aug 2024). This makes cross-instrument 1h comparisons session-structure dependent.
- **Multiple testing:** hundreds of rules were evaluated across W0–W20. Breadth gates (7 instruments, 20–99 calendar years, top-3 exclusion, expanding walk-forward, fee sensitivity) were applied specifically to avoid selecting a single lucky year or contract.
- **Cost model:** futures fees are explicit contract round-turns without additional slippage; cash-index 3 bps is an assumption (5/10 bps stress-tested). Both gross and net are reported in the ledger.

## Machine-readable artifacts

- `/workspaces/test-rag/.agent-artifacts/w-m-research/deep_hist.jsonl` — all 1094 wave rows (W0–W20, with year-by-year dictionaries).
- `/workspaces/test-rag/.agent-artifacts/w-m-research/deep_hist_cache/` — cached yfinance pickles for all 7 US index instruments × 1D/1h (+ futures 30m/15m).
- `/workspaces/test-rag/.agent-artifacts/w-m-research/deep_hist_{data,core,run,waves2,waves3,waves4,waves5,report}.py` — reproducible pipeline; `deep_hist_causal_probe.json` holds the prefix-invariance probe.
