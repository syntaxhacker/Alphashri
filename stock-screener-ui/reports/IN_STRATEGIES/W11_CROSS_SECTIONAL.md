# W11 — Cross-Sectional Equity Momentum (and why it isn't the edge either)

**Question.** The intraday NIFTY campaign (W0–W9) and the index HTF→LTF timing study (W10) both
concluded the index has *predictable volatility but not predictable direction*. The one mechanism
an index cannot express is **cross-sectional selection** — picking the stocks that will beat the
market. This is the classic equity momentum factor. Does it hold up here?

**Data.** 115 currently-listed NSE names (union of symbols already in the repo + NIFTY-50 names),
daily adjusted OHLCV from yfinance, **2014-01 → 2026-09**. Panel = 115 × 3,146 days.
(Benchmark: NIFTY 50 daily.)

> **Limitation up front.** The universe is *currently-listed names only*. There is no point-in-time
> membership list, so stocks that were delisted or collapsed are absent. This is **survivorship
> bias** and it inflates every backtest built on this panel. Part of this study is about measuring
> how much of the apparent edge is exactly that artifact.

---

## 1. Broad panel — it looks real at first

Method: monthly rebalance (last trading day). Factor = 12-1 momentum (`P[t-21]/P[t-252]-1`), fully
causal. Long the top decile, short the bottom decile. Cost = turnover × **14 bps/side** (delivery
equity: STT 0.1% + brokerage 0.03% + exch/stamp/GST).

**Long-only top-decile EXCESS over the equal-weight universe** (this is the honest metric — the
factor must beat *holding the universe*, not zero):

| factor | ann excess | Sharpe | t | win% | 14–18 | 19–22 | 23–26 |
|---|---|---|---|---|---|---|---|
| **mom_12_1** | **+7.0%** | 0.72 | **2.44** | 55% | +8.9% | +8.2% | +3.8% |
| mom_6_1 | +3.2% | 0.40 | 1.38 | 55% | +6.2% | +3.9% | −0.6% |
| mom_3_1 | +2.2% | 0.27 | 0.95 | 51% | +8.4% | +0.2% | −2.7% |
| high52w | +2.8% | 0.28 | 0.90 | 50% | +2.0% | +3.4% | +2.7% |
| ramom | +1.4% | 0.21 | 0.70 | 54% | +3.0% | +2.9% | −1.6% |
| lowvol | **−15.7%** | −0.67 | −2.34 | — | — | — | — |
| rev_1m | +0.9% | 0.13 | 0.47 | — | — | — | — |

12-1 momentum passes the multi-regime gate (positive in **all three** windows) with t = 2.44.
The dollar-neutral long–short version returns +9.7%/yr (t = 1.99).

**Placebo.** 200 random rankings, identical machinery: mean −1.76%, sd 1.70%, p95 **+0.97%**,
max **+3.35%**. The real signal (+6.95%) sits **2× above the best random draw** — not search noise.

**Cost-insensitive.** Even at 50 bps/side the excess is +5.9%/yr. Decile sensitivity: top-10% +16.3%,
top-20% +7.0%, top-30% +5.4%.

So on the broad panel this looks like the first genuine, regime-consistent, cost-robust,
placebo-beating edge in the entire campaign.

## 2. …but the diagnostics already smell

| check | result | reading |
|---|---|---|
| long-leg beta vs EW | **1.07** | essentially the market |
| CAPM alpha (ann) | +6.1% | survives a beta adjustment |
| excess in **up** months | **+87 bps** | the edge lives here |
| excess in **down** months | **+4 bps** | no downside protection |
| excess-curve max drawdown | −13.5% | real pain in bad stretches |
| distinct names over 137 rebalances | 114 (avg held 23) | not one-name concentration |
| drop the 5 most-selected names | still +5.5% | not a few winners |
| NIFTY-10m-SMA market filter | +7.6% | marginal help |

The excess is almost entirely a **bull-market capture** — momentum simply holds the recent winners
while the market rises. And the trailing years decay: **2024 +2.9%, 2025 −2.5%, 2026 −4.4%**.

## 3. The tradeable test — and the collapse

The broad panel's absolute returns are absurd for a real book (2017 +85%, 2021 +91%, 2023 +75%),
a tell-tale sign of illiquid small/mid caps riding a survivor-only sample. So restrict the universe
to what you can actually trade: at each rebalance, take the **top-N by trailing 60-day median rupee
turnover** (causal), rank momentum *within* that, and benchmark against the equal-weight return of
**that same liquid set**.

| liquid universe | avg names | ann excess vs its own EW | Sharpe | t | 14–18 | 19–22 | 23–26 |
|---|---|---|---|---|---|---|---|
| top-30 | 30 | **−0.4%** | 0.05 | 0.17 | +5.4% | −6.3% | +0.8% |
| top-50 | 50 | +2.7% | 0.29 | 0.96 | +7.6% | −1.5% | +2.6% |
| top-100 | 100 | +5.5% | 0.59 | 1.98 | +9.0% | +4.6% | +3.2% |

The excess **falls monotonically as the universe gets more liquid**. Restrict to names you could
actually trade and it is **zero**. Even the top-50 EW universe returns 14.7%/yr vs NIFTY's 9.1% — a
large "equal-weight premium" that is itself mostly survivorship + mid-cap tilt.

Year-by-year, top-50: only **2017 +23.5%, 2021 +12.9%, 2023 +34.3%** carry it, offset by
**2020 −16.8%, 2025 −3.5%, 2026 −12.0%**.

## Verdict

**REJECT.** The cross-sectional momentum "edge" on the broad panel (+7%/yr, t = 2.44) is a
**liquidity + survivorship artifact**. Once the universe is restricted to genuinely tradeable
liquid names, the excess is indistinguishable from zero (t = 0.17–0.96). It is also a
bull-market-beta exposure, not a diversifying edge, and it has decayed to negative in the most
recent years.

This is the **same pattern as every other branch of the campaign**: an apparent edge that dissolves
under a fair, tradeable test.

### What this closes and what it leaves open
- **Closed:** index direction (W9, W10), and cross-sectional *equity* selection (W11).
- **Still open (the only honest thread left):** W9/W10 repeatedly found that **volatility is
  predictable** (hi-VIX-open ranges 3.09× lo; falling-vol pullbacks to VWAP 64% vs rising 47%).
  Predictable volatility, not direction, points at the **variance risk premium / options**, not at
  directional entries. That is W12.

### Files
- `/tmp/opencode_in/fetch_xsec.py` — universe build + yfinance daily panel → `xsec_daily.pkl`
- `/tmp/opencode_in/xsec_study.py` — factor sweep, long-only & L/S, placebos
- `/tmp/opencode_in/xsec_study2.py` — long-only excess, deciles, placebo, cost sweep
- `/tmp/opencode_in/xsec_study3.py` — yearly, beta, up/down, contributors, NIFTY, market filter
- `/tmp/opencode_in/xsec_study4.py` — **tradeable liquid-universe test (the decisive one)**
