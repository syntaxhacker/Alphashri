# W10 — HTF analysis + LTF entry: does it capture larger moves *and* pay?

**User premise:** stop fighting intraday cost; analyse on a higher timeframe and enter on a
lower one to capture bigger moves. Cost as a share of R stops being the executioner.

**Verdict: the mechanics work, but there is no alpha in it — the P&L is long beta.**
Every variant that looked positive in-sample reduces, on a single-position basis, to
"be long NIFTY", and it **underperforms simply holding**.

Engine `/tmp/opencode_in/htf_engine.py`: HTF state taken from the *previous* daily bar
(no look-ahead), LTF entry at the signal-bar close, walk from the next bar, stop-before-target,
gap-through stops at bar OPEN, multi-day holds (no forced EOD flat), cost = NIFTY-futures
≈ 5 pts. R sized off daily ATR (~200–400 pts) so cost is **1–3% of R** instead of 20–33%.

## 1. Big-stop version (SL = 1–2 × daily ATR) — 54 configs

`htf_study.py`. 0/54 positive in all three regimes, but a very specific pattern:

| | IS (2025-01→2026-09) | OOS (2022-01→2024-06) | OOS2 (2017-07→2021-12) |
|---|---|---|---|
| SMA20 long, SL1.0·ATRd, TP3R | −23,715 (R −0.45) | +22,106 (R +0.34) | +21,966 (R +0.21) |

Strongly positive in 2017–2024, strongly negative in the recent window. Year-by-year
(`why_is.py`) shows why: profit arrives in up-trend years (2018 +6.6k, 2020 +10.8k,
2021 +9.3k, 2023 +17.4k) and the losses are **gap-through stops in crash years** —
2025-04-04 gapped from 23,019 to 21,758, exit −1,266 pts.

## 2. Is it timing or beta? (`htf_bench.py`, full 1m→5m history)

| arm | n | net | win% | R |
|---|---|---|---|---|
| A pullback-long | 1352 | **+20,828** | 34.8 | +0.126 |
| B fixed-time-long (10:00) | 1381 | +15,640 | 34.0 | +0.096 |
| C pullback-short | 859 | −40,116 | 25.8 | −0.181 |
| D fixed-time-short | 883 | −35,757 | 27.0 | −0.152 |
| **E always-long (no filter)** | 2264 | **+42,284** | 33.6 | +0.108 |

The pullback trigger beats a fixed-time entry by ~4 pts/trade — almost nothing — and the
**unfiltered "always long" arm beats all of them.** The short side *loses*. Yearly P&L tracks
NIFTY's yearly return. ⇒ the signal is expressing long equity beta.

## 3. 19-year daily arm, 2007–2026 (`daily_arm.py`, `seq_sim.py`)

Single position, SMA200 bias, SL2·ATRd/TP3R:
- **LONG: +14,222 pts, win 46.7%, R +0.182** — vs **buy & hold +18,652** ⇒ *loses to holding*
- SHORT: −6,353 pts, R −0.091 ⇒ no short edge
- Short side pays **only in genuine crash years** (2008 +39,635, 2026 +9,511 in the multi-position sum)

5m pullback long, single position 2017–2026: **+6,304** vs **buy & hold +13,230** ⇒ also loses to holding.

## 4. Tight-stop version — the literal "HTF move, LTF entry" idea (`htf_tightstop.py`)

SL = 1–3 × **ATR5m** (~15–40 pts, small risk), no target, hold the move to 20 days.
This *removes the IS problem* and 10/24 configs look positive in all three regimes:

| config | IS net (R) | OOS net (R) | OOS2 net (R) |
|---|---|---|---|
| SMA200 long, SL1.0·ATR5m, 20d | +1,104 (+0.14) | +5,989 (+0.54) | +9,562 (+0.69) |
| SMA200 both, SL2.0·ATR5m, 20d | +2,337 (+0.11) | +5,609 (+0.19) | +8,227 (+0.25) |

**But validation kills it** (`validate_htf.py`, single position, vs buy & hold):

| | real net | win% | buy & hold | beats B&H? |
|---|---|---|---|---|
| IS | +2,075 | **7.6%** | −535 | yes |
| OOS | +4,793 | **7.2%** | +6,537 | **no** |
| OOS2 | +4,286 | **5.1%** | +7,454 | **no** |

And fixed-time **placebos** land in the same range (e.g. OOS2 each of 10:00/11:30/13:00
gave +3,536/+2,060/+3,078 vs the signal's +4,286). So the LTF timing buys very little, the
win rate collapses to **5–8%** (a handful of long winners carry everything), and it still
loses to buy-and-hold in two of three windows.

## Verdict

- **Larger R does remove the cost wall** (cost → 1–3% of R). That part of the premise is right.
- **With the cost wall gone, what is left is long beta, not timing alpha.** The pullback
  entry ≈ a fixed-time entry; the unfiltered long arm beats the filtered one; the short side
  loses except in crash years; single-position P&L loses to buy-and-hold in 2 of 3 windows.
- The tight-stop trend version is **fragile** (win 5–8%) and **still beta** — it does not beat
  simply holding NIFTY.
- **No alpha found at the NIFTY index level on either timeframe.** This is consistent with W9:
  the market offers predictable vol, not predictable direction; its direction is just drift.

## What is actually left to try

1. **Cross-sectional stock selection** (rank the universe, long winners / short losers,
  dollar-neutral) — the one place with durable published evidence, and *different from index
  timing*. Needs stock-level daily data (available in the repo's candle store).
2. **Accept the beta** and systematise it with risk management (drawdown control, vol targeting)
  — honest, but it is exposure, not edge.
3. **Options / vol risk premium** — a different cost-and-payoff structure entirely.
