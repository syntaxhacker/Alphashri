# What to check when buying NIFTY options

*Derived entirely from real recorded premiums and settlements, NSE F&O bhavcopy
2020-04-13 to 2025-04-30 (1246 sessions,
283 expiries). No Black-Scholes premiums. Nothing in this file is typed
in by hand; every figure comes from `out/*.csv`.*

## The one number that decides it

The volatility risk premium: real ATM implied vol **17.0%** versus realised vol
**12.7%** &mdash; a gap of **+4.29 vol points**. The same thing in money:
a straddle costs **205 points** and the index delivers
**194 points**. The buyer is, on average, paying a move that does not
arrive.

**P(realised move > premium paid) = 41.5%.**

## Checklist

| # | Condition to check | Why, from this data |
|---|---|---|
| 1 | Implied move vs trailing realised vol (is the premium cheap?) | Buying the straddle only when rvol>IV: **-5.6** pts vs **-13.4** when rich. It halves the loss; it does not create a profit. |
| 2 | Absolute IV level / IV rank | Cheapest IV bucket is the least-bad; the search finds no bucket that flips buying positive. |
| 3 | DTE | Time value must be worth the room for the move; see `out/structures.csv` per DTE. |
| 4 | Is the trade actually a direction bet or a vol bet? | ATM calls averaged **+5.4** pts through a period the index rose &mdash; direction isn't enough. |
| 5 | Never buy the far wing for "cheapness" | The long 1-sigma strangle wins only **21%** of cycles. |
| 6 | Cost per leg | Round trip here is under 1% of premium &mdash; real, but far smaller than the premium edge you are paying away. Costs cannot be blamed. |
| 7 | Right regime | Every buyer structure is negative in at least 2 of 3 regimes; only 2020-21 (post-crash, high vol) helped long premium. |
| 8 | Would a stop or a target save it? | No. Managing a long straddle with a 50% stop made it <b>worse</b> (from -12.6 to -39.7 pts/cycle); the stop is hit on noise before the move. |

## The base rates to beat


- **buy_call_atm**: +5.4 pts/cycle, win 39%, worst -335 pts (n=786)
- **buy_strangle_1s**: -11.5 pts/cycle, win 21%, worst -195 pts (n=786)
- **buy_straddle**: -12.6 pts/cycle, win 40%, worst -634 pts (n=786)
- **buy_put_atm**: -18.0 pts/cycle, win 29%, worst -423 pts (n=786)

## The inversion

The sell side of the identical trade is positive in **every** regime:
**sell_straddle@3 +14.7 ; sell_strangle_1s@3 +14.4 ; sell_strangle_2s@3 +10.9 ; sell_strangle_1s@1 +10.3 ; sell_straddle@1 +9.8 ; sell_strangle_2s@5 +9.0**.

So the correct question is not "which option should I buy" but "why is the premium rich
enough that I want to buy it anyway" &mdash; and this sample gives no answer that survives.

## Limits (read before using this)

- The sample starts 2020-04-13, **after the March-2020 crash**. For anything
  short-vol the worst event of the decade is out of sample.
- End-of-day data only: **this says nothing about intraday directional buying.**
- Held to settlement: no stops, rolls or hedges.
- Points per contract, one lot, no margin/sizing model.

## Reproduce

```bash
cd stock-screener-ui
.venv/bin/python reports/OPTIONS_REAL_5Y/load_bhavcopy.py
.venv/bin/python reports/OPTIONS_REAL_5Y/settle_check.py
.venv/bin/python reports/OPTIONS_REAL_5Y/precompute_iv.py
.venv/bin/python reports/OPTIONS_REAL_5Y/run_real.py
.venv/bin/python reports/OPTIONS_REAL_5Y/robust.py
.venv/bin/python reports/OPTIONS_REAL_5Y/buyer_cond.py
.venv/bin/python reports/OPTIONS_REAL_5Y/figures.py
.venv/bin/python reports/OPTIONS_REAL_5Y/build_report.py
```
