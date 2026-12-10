# W12 — Variance Risk Premium: the one real edge (and why it's still hard)

**Question.** W9 and W10 both concluded NIFTY has *predictable volatility but not predictable
direction*. Predictable volatility is only monetisable through **volatility itself** — selling
insurance. The classic claim is that implied vol (what option sellers charge) sits systematically
*above* the vol that actually realises: the **variance risk premium (VRP)**. Is it real here, is it
stable, and is it tradeable?

**Data.** `INDIAVIX` (the model-free 30-day implied vol of near-term NIFTY options — exactly the
right instrument) and NIFTY 50, 5-minute bars **2017-07 → 2026-09** (≈170k bars each).

---

## 1. The premium is real and strong

VRP = `VIX/100 − realised_vol` over the *next* H days (annualised). Everything below is in
**vol points** (vp); 1 vp = 1% of annualised vol.

| horizon | mean VRP | median | t (overlapping) | frac > 0 |
|---|---|---|---|---|
| 1 month (21d) | **+2.54 vp** | +3.27 | +17.4 | 80% |
| 2 month (42d) | +2.21 vp | +3.10 | +13.5 | 79% |
| 3 month (63d) | +1.98 vp | +2.85 | +11.4 | 76% |

Overlapping daily observations inflate the t-stat, so the honest gate uses **non-overlapping
monthly** observations:

| regime | mean VRP (monthly) | t | frac > 0 |
|---|---|---|---|
| 2017–2021 | **+2.66 vp** | +2.85 | 83% |
| 2022–2024 | **+2.58 vp** | +4.80 | 86% |
| 2025–2026 | **+1.99 vp** | +2.42 | 75% |

**Positive in all three regimes, 9 of 10 calendar years.** This is the first signal in the entire
campaign that is real, regime-stable, *and* comfortably cost-survivable — unlike every directional
result in W0–W11, which was ~zero gross.

**Cost.** A 21-day ATM straddle has vega ≈ 39 points per vol-point. A ~1% bid-ask on each leg costs
≈ **0.17 vp** round trip — against a +2.54 vp premium, a ~15× margin.

**Model honesty check.** We only have 2026 expiries (no contract reaches expiry in the data). On
2026-09-25, real ATM straddle IVs were OCT 10.9% / NOV 10.9% / DEC 11.4% vs VIX 12.13 — the same
~11–12 vol region, so the modelled premium `0.4·S·σ·√T` is the right scale, and the ATM CE/PE were
near parity with a ~1%/leg spread matching the cost assumption.

## 2. …but harvesting it naively is not tradeable

Simulate the obvious trade: every month, **sell 21-day variance** at VIX, realise the next 21 days,
vega-normalised P&L (with the convexity term):

| metric | value |
|---|---|
| gross | +15.0 vp/yr, Sharpe 0.37 |
| net (0.17 vp cost) | **+12.9 vp/yr, Sharpe 0.32**, 78% positive months |
| worst month | **2020-03: −111.9 vp** |
| skew / kurtosis | −8.6 / 84 |
| max drawdown | **−117.8 vp**, vs cumulative +117.5 vp |
| regime Sharpe | 0.11 (2017–21, crashed) / 1.73 / 1.08 |

One month costs **104 months of average premium**, and the max drawdown is the *entire* cumulative
P&L. This is the textbook short-vol profile: a real positive expectation with a ruinous tail.
Cost sensitivity kills it above ~2 vp/month.

## 3. Conditioning helps — but only by dodging the crash

A causal rule — **sell only when VIX is below its trailing 1-year median** — transforms the stats:

| rule | n | mean | ann | Sharpe | worst | frac>0 |
|---|---|---|---|---|---|---|
| sell every month | 109 | +1.08 | +12.9 | 0.32 | −111.9 | 78% |
| VIX < trailing-1y median | 44 | +1.94 | **+23.3** | **2.39** | −7.5 | 84% |
| VIX percentile < 0.33 | 34 | +2.12 | +25.4 | 2.82 | −5.1 | 85% |

and it is stable across regimes (Sharpe **2.12 / 4.47 / 1.36**). The improvement is not a single
lucky window.

**But** look at what the filter actually does: the excluded 65 months sum **+32 vp** and contain the
−111.9 month; the included 44 months sum **+85 vp**. Removing 2020-03 alone lifts the all-month
annualised P&L from +12.9 to +25.5 vp. So essentially **the entire benefit is avoiding one crash**.
The rule "don't sell vol when vol is already elevated" is sensible and causal, but the sample
contains a single true vol explosion, so we cannot claim its tail behaviour is proven — and VIX can
and does spike *from* low levels (e.g. Feb-2018 "volmageddon").

## Verdict

**The variance risk premium is the one genuine, regime-stable edge found in this campaign — and it
is still not cleanly tradeable from this data.**

- **Real:** +2.0 to +2.7 vp in every regime, t = 2.4–4.8 monthly, 9/10 years, 15× cost margin.
- **Real but dangerous:** naive short-vol has Sharpe 0.32 and a drawdown equal to its entire P&L.
- **Not provable here:** a tail-safe version needs either historical option chains (to price
  spreads/hedges) or a longer history containing more than one vol explosion. We have neither.

The honest conclusion matches the campaign's recurring theme, but with a twist: direction is
unpredictable (W0–W11), **but insurance is genuinely overpriced** (W12). The edge exists; it lives
in the *tail-management*, which needs option-market data we don't have enough of.

### Files
- `/tmp/opencode_in/w12_vrp.py` — VRP measurement (horizons, years, regimes, cost)
- `/tmp/opencode_in/w12_vrp2.py` — short-variance P&L, tail, regime, cost sweep
- `/tmp/opencode_in/w12_vrp3.py` — causal regime filters, sizing, stability
- `/tmp/opencode_in/w12_check.py` — model-vs-real-print scale validation
