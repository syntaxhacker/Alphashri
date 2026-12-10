# Quant lab — NIFTY 0-DTE 2026-11-17

Hypothesis-generation output. One session plus five partial 0-DTE sessions; no out-of-sample period, no execution model, no costs. Nothing here is a backtest.

## 1. Return distribution and flow conditioning

Futures 1m returns: n=384, sd 7.7 pts (3.03 bp), skew 0.15, excess kurtosis 1.9, range -28.0 to 35.0 pts. The tails are the 11:54→11:55 impulse and the 13:05→13:07 selloff, so moments are not stationary through the session.

| decile of ITM PE volume | n | mean bp | 95% CI | share up |
|---|---|---|---|---|
| 1 | 29 | 0.87 | [-0.7, 2.3] | 58.6% |
| 2 | 29 | 1.18 | [-1.4, 3.8] | 58.6% |
| 3 | 29 | 0.51 | [-2.5, 4.1] | 55.2% |
| 4 | 29 | 0.57 | [-1.9, 3.2] | 48.3% |
| 5 | 29 | -0.99 | [-3.4, 1.3] | 44.8% |
| 6 | 29 | 1.49 | [-0.4, 3.7] | 55.2% |
| 7 | 29 | 1.83 | [-1.1, 4.8] | 58.6% |
| 8 | 29 | 0.12 | [-2.0, 2.3] | 48.3% |
| 9 | 29 | 2.31 | [0.7, 4.0] | 58.6% |
| 10 | 28 | -2.61 | [-6.9, 1.3] | 35.7% |

Top-vs-bottom decile for each conditioning variable (1-minute futures return, bp):

| conditioning variable | d1 mean | d10 mean | d10 CI | d10 n |
|---|---|---|---|---|
| itm_pe_volume | 0.87 | -2.61 | [-6.9, 1.3] | 28 |
| pe_oi_change | -1.37 | -1.28 | [-3.8, 0.9] | 28 |
| basis_change | -8.31 | 7.57 | [4.5, 10.3] | 28 |

`basis_change` is a sanity check, not a signal: the futures return enters its definition, so the strong bottom/top split is arithmetic. It is kept in the table to show what a tautological conditioning variable looks like next to the real ones.

Decile 9 is the only bucket whose CI excludes zero on the upside (2.31 bp) and decile 10 the only large negative one (-2.61 bp). With ten buckets one CI excluding zero is exactly what chance predicts (0.5 expected); and 57.1% of the top decile's minutes fall inside 13:00–13:20, so the negative bin is the selloff, not a precursor to it. That is the classic within-session confound: flow is measured simultaneously with the move it is supposed to predict.

## 2. Information flow

Effective sample: futures 1m returns n=384 (n_eff 387.3); ITM PE minute volume n_eff 34.5 — the flow series carries ~8x fewer independent observations than its row count suggests.

Price–price: the clock-aligned contemporaneous correlation is 0.758 at lag +0; the one-minute lead (lag −1) is 0.152 after alignment versus 0.422 on the naive clock. Flow–price: every correlation above the Bonferroni threshold (|r|>0.205) sits at a negative lag, i.e. the flow is measured after the price.

Basis: median 38.8 pts (range 4.8–70.5), contemporaneous correlation with spot returns 0.759 on the clock-aligned series (0.519 naive) — the basis is not a leading indicator in this sample, and six days of carry explain most of its level.

## 3. Surface factors

PCA on 284 first-difference OTM smiles (±0.8% moneyness). Explained variance: 46.2%, 36.2%, 10.5%.

| factor | explained | flat | linear | quadratic | basis R² | shape |
|---|---|---|---|---|---|---|
| pc1 | 46.2% | 0.00 | -0.28 | 0.04 | 0.61 | linear |
| pc2 | 36.2% | 0.21 | -0.00 | -0.11 | 0.35 | flat |
| pc3 | 10.5% | -0.05 | -0.01 | -0.29 | 0.20 | quadratic |

The factor scores and residuals are in `quant_lab.json` (`surface.score_series`, `surface.residual_heatmap`); the heatmap is the honest companion to the loadings because it shows where the two-factor fit fails.

No single factor dominates, and the leading loading is linear in moneyness — on a 0-DTE session the smile rotates (skew) as much as it shifts (level). Calling the first component “the level factor” would be a modelling assumption, not a finding. These are statistical factors, not a predictive model; the explained-variance split is also unstable at 284 samples of a single expiry.

## 4. Regime and change points

CUSUM on futures 1m returns peaks at 11:59 (stat 1.18, block-permutation p=0.025); on absolute returns p=0.360. The return-series result is marginal (one of two tests) and locates the end of the morning up-drift near noon; it does not locate the 13:05 selloff. The absolute-return test has little power with a 15-minute block null at this n, so “no volatility break detected” is not “no volatility break”.

15-minute buildup states, non-overlapping bars: 25 bars, 24 transitions, 16 state flips.

| from \ to | long_buildup | short_covering | long_unwinding | short_buildup | row n |
|---|---|---|---|---|---|
| long_buildup | 36% (4) | 27% (3) | 18% (2) | 18% (2) | 11 |
| short_covering | 100% (4) | 0% (0) | 0% (0) | 0% (0) | 4 |
| long_unwinding | 17% (1) | 0% (0) | 67% (4) | 17% (1) | 6 |
| short_buildup | 33% (1) | 33% (1) | 33% (1) | 0% (0) | 3 |

Long buildup persisted a mean of 1.6 bars (max 3). Rows with a small count (see `row n`) are noise: `short_covering` is left only four times, all into long buildup, so its 100% carries no information. The matrix describes one afternoon and must not be quoted as a transition probability.

## 5. Concentration and microstructure proxies

Median HHI across strikes: calls 0.114 (≈8.8 effective strikes), puts 0.093 (≈10.8). Normalised entropy 0.53 — volume is spread over roughly nine strikes, which is what makes a single-strike flow story fragile.

OI persistence, median ΔOI/Δvolume per strike per 15 minutes: -0.018 (p10 -0.341, p90 0.195, n=23801). Near zero is the 0-DTE churn signature: most volume is intraday turnover, not position building. The n is strike-windows, not independent observations.

Quoted relative spreads: ATM±50 0.29%, ±150 0.28%, wings 1.10% (snapshot quotes, indicative, premiums ≥ ₹2 only).

Volume bursts above 3 MAD after the first 15 minutes: 25, first at 10:18, 10:19, 11:56, 11:57, 12:01, 12:38. The open is excluded because opening volume is always a burst.

Not measurable without order-book data:

- participant identity (client vs prop vs market maker)
- aggressor side of each trade
- order-book depth and queue position
- block/package trades and sweeps
- financing and inventory of the option writers

## 6. Chart-choice rubric

| question | best visual | why | avoid |
|---|---|---|---|
| Is the return distribution different after high flow? | Ridgeline of decile densities + QQ against normal | shows shape and tails, not just the mean; deciles keep n visible | bar chart of means with no CI |
| Does flow lead price? | Cross-correlation vs lag with bootstrap band, naive and clock-aligned overlaid | makes the sampling artefact visible instead of hiding it | single scatter with a fitted line |
| How did the IV surface evolve? | Contour/heatmap of moneyness × time, plus factor loadings | topology is legible in 2D; loadings show what the factor is | 3D surface unless the topology itself is the point |
| What is the probability of a close near the pin? | Fan chart of the distance distribution with count labels | communicates the width of a 5-session estimate honestly | a single “pin probability” dial |
| Where did volume concentrate? | Strike × time heatmap of attributed Δvolume | shows migration and bursts in one frame | streamgraph of raw cumulative sums |
| Did the regime change? | CUSUM path with permutation p + state timeline strip | separates drift from a break and labels the windows | regime bands drawn by eye |
| Is the basis informative? | Basis time series with its own daily range and carry band shaded | prevents reading normal carry as stress | dual-axis basis vs spot |

## 7. Evidence table

| claim | statistic | n | 95% CI | class | falsifier |
|---|---|---|---|---|---|
| Futures lead spot by ~1 minute | naive r(lag−1)=0.422; clock-aligned r=0.152 | 283 | lag−1 sync [-0.005, 0.265] | falsified as a 1-minute lead | already falsified — synchronising the clocks removes most of the lead |
| 12:00 was a statistically unusual long buildup | price pct 97%, OI pct 97%, state share 39.2% | 360 | n/a (descriptive) | descriptive | a forward return after the state outside the baseline CI |
| Top-decile ITM PE volume predicts the next 15m | within-session excess -2.1 pts (shift p=0.825); cross-day excess 7.5 pts in 3/5 sessions | 29 minutes (1 session); 199 (5 sessions) | [0.6154, 12.603] | hypothesis | a multi-session excess CI excluding zero with more than 5 clusters |
| Max pain acts as a magnet into the close | 3/5 sessions within 25 pts; history 20.1% deferred | 5 0-DTE, 328 deferred | Wilson 3/5 = [0.231, 0.882] | hypothesis | more 0-DTE sessions; a close materially outside 25 pts |
| Session-max ITM PE flow was 135M at 13:05 | raw sum 506.6M vs attributed 67.8M | 1 session | n/a | falsified | recompute per-strike deltas before summing |
| Spot stays inside the walls 96% of the time | 95.9% | 290 | n/a | descriptive | score against walls fixed at the open instead of the same snapshot |
| 0-DTE volume is churn, not position building | median ΔOI/Δvol -0.018 | 23801 | [p10, p90] in JSON | actionable | a session with persistence >0.3 sustained through the afternoon |
| The IV surface has a single dominant level factor | PC1 46.2%, PC2 36.2%, PC1 shape linear | 284 | n/a | descriptive | multiple expiries where a parallel shift dominates |

