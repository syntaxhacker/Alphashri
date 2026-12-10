# Quant lab — NIFTY 0-DTE 2026-10-27

Hypothesis-generation output for expiry 2026-10-27. The cross-day pool is 5 recorded 0-DTE sessions, this one included; no out-of-sample period, no execution model, no costs. Nothing here is a backtest.

## 1. Return distribution and flow conditioning

tape_spot_1m 1m returns: n=307, sd 7.9 pts (3.48 bp), skew -0.57, excess kurtosis 5.0, range -47.0 to 29.9 pts, p05/p95 -12.6/11.8. Moment estimates are not stationary through the session: the largest 15-minute moves drive most of the kurtosis.

| decile of ITM PE volume | n | mean pts | 95% CI | share up |
|---|---|---|---|---|
| 1 | 31 | 2.87 | [1.3, 4.6] | 64.5% |
| 2 | 31 | -1.10 | [-2.3, 0.3] | 41.9% |
| 3 | 31 | -0.45 | [-1.7, 0.9] | 35.5% |
| 4 | 30 | -0.62 | [-2.2, 1.2] | 36.7% |
| 5 | 31 | -0.47 | [-2.1, 1.1] | 35.5% |
| 6 | 31 | 2.11 | [0.1, 3.9] | 58.1% |
| 7 | 30 | 2.63 | [0.4, 5.2] | 66.7% |
| 8 | 31 | 0.22 | [-2.5, 2.8] | 48.4% |
| 9 | 31 | -2.75 | [-4.8, -0.6] | 35.5% |
| 10 | 29 | -5.05 | [-8.3, -1.5] | 20.7% |

Top-vs-bottom decile for each conditioning variable (next-minute return, index points):

| conditioning variable | d1 mean | d10 mean | d10 CI | d10 n |
|---|---|---|---|---|
| itm_pe_volume | 2.87 | -5.05 | [-8.3, -1.5] | 29 |
| pe_oi_change | 0.83 | -3.84 | [-5.8, -2.2] | 30 |

5 of 10 decile CIs exclude zero (d1, d6, d7, d9, d10); with ten buckets, 0.5 is what chance predicts. The top decile averages -5.05 pts over the next minute and only 10.0% of its minutes sit inside the session's worst 20-minute window (10:04–10:24, -103.0 pts), so the negative bin is not that window re-labelled. It is a same-minute co-movement with the move it would need to predict — the mechanical confound. Note the sign flip against the 15-minute trigger table in `quant_review`: the same flow is negative at 1 minute and positive at 15, which is what both a burst-then-reversal and noise look like.

## 2. Information flow

Effective sample: price 1m returns n=307 (n_eff 278.9); ITM PE minute volume n_eff 79.9 — the flow series carries fewer independent observations than its row count suggests, because volume arrives in bursts.

Cross-instrument price–price lead–lag is **not measurable**: this session has no futures archive. Only the same-clock flow-vs-price families below are reported.

Flow–price: the strongest family is itm_pe_oi_vs_price at lag -1 (r=0.344, Bonferroni-critical |r|=0.194). It clears the threshold but sits at a negative lag, i.e. the flow is measured after the price. A single session with 21 lags per family cannot turn this into a rule.

## 3. Surface factors

PCA on 305 first-difference OTM smiles (±0.80% moneyness, per-strike vendor `iv` on the OTM side). Explained variance: 45.1%, 34.1%, 11.4%.

| factor | explained | flat | linear | quadratic | basis R² | shape |
|---|---|---|---|---|---|---|
| pc1 | 45.1% | -0.07 | -0.30 | 0.11 | 0.80 | linear |
| pc2 | 34.1% | 0.20 | -0.13 | -0.01 | 0.98 | flat |
| pc3 | 11.4% | 0.01 | -0.02 | -0.46 | 0.49 | quadratic |

The factor scores and residuals are in `quant_lab.json` (`surface.score_series`, `surface.residual_heatmap`); the heatmap is the honest companion to the loadings because it shows where the two-factor fit fails. These are statistical factors, not a predictive model, and the explained-variance split is unstable at this sample size on one expiry.

## 4. Regime and change points

CUSUM on tape_spot_1m 1m returns peaks at 14:15 (stat 0.87, block-permutation p=0.238); on absolute returns p=0.608. The return-series break does not clear the permutation null. The absolute-return test has little power with a 15-minute block null at this n, so “no volatility break detected” is not “no volatility break”.

15-minute states, non-overlapping bars (ce_oi_plus_pe_oi (option OI)): 20 bars, 19 transitions, 12 state flips.

| from \ to | price_down_oi_up | price_down_oi_down | price_up_oi_up | price_up_oi_down | row n |
|---|---|---|---|---|---|
| price_down_oi_up | 25% (1) | 25% (1) | 25% (1) | 25% (1) | 4 |
| price_down_oi_down | 0% (0) | 40% (2) | 40% (2) | 20% (1) | 5 |
| price_up_oi_up | 50% (2) | 25% (1) | 0% (0) | 25% (1) | 4 |
| price_up_oi_down | 0% (0) | 17% (1) | 17% (1) | 67% (4) | 6 |

The modal bar state is `price_up_oi_down` (7 of 20 bars). Rows with a small count (see `row n`) are noise. The matrix describes one session and must not be quoted as a transition probability.

## 5. Concentration and microstructure proxies

Median HHI across strikes: calls 0.104 (≈9.6 effective strikes), puts 0.105 (≈9.5). Normalised entropy 0.54 — volume is spread across many strikes, which is what makes a single-strike flow story fragile.

OI persistence, median ΔOI/Δvolume per strike per 15 minutes: -0.059 (p10 -0.568, p90 0.112, n=23872). A negative median is net OI retirement: on a 0-DTE session the afternoon is squaring, so volume accumulates into positions that are closed rather than built. The n is strike-windows, not independent observations.

Quoted relative spreads: ATM±50 0.25%, ±150 0.28%, wings 1.23% (snapshot quotes, indicative, premiums ≥ ₹2 only).

Volume bursts above 3 MAD after the first 15 minutes: 38, first at 10:21, 10:22, 12:37, 12:43, 12:44, 13:02. The open is excluded because opening volume is always a burst.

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
| Does flow lead price? | Cross-correlation vs lag with bootstrap band, with the trigger mask's own ACF | makes the autocorrelation and the multiple-testing threshold visible | single scatter with a fitted line |
| How did the IV surface evolve? | Contour/heatmap of moneyness × time, plus factor loadings | topology is legible in 2D; loadings show what the factor is | 3D surface unless the topology itself is the point |
| What is the probability of a close near the pin? | Fan chart of the distance distribution with count labels | communicates the width of a small-sample estimate honestly | a single “pin probability” dial |
| Where did volume concentrate? | Strike × time heatmap of attributed Δvolume | shows migration and bursts in one frame | streamgraph of raw cumulative sums |
| Did the regime change? | CUSUM path with permutation p + state timeline strip | separates drift from a break and labels the windows | regime bands drawn by eye |
| How fast did premium bleed? | ATM straddle with its intrinsic component overlaid | separates delta from theta instead of calling all decay “IV crush” | dual-axis straddle vs spot |

## 7. Evidence table

| claim | statistic | n | 95% CI | class | falsifier |
|---|---|---|---|---|---|
| Futures lead spot by ~1 minute | no futures archive for this session; cross-instrument lag not estimated | n/a | n/a | not measurable | a 1-minute futures file for the same session |
| Top-decile ITM PE volume predicts the next 15m | within-session excess 9.3 pts (shift p=0.238), episodes 18; cross-day excess 7.5 pts in 3/5 sessions | 25 minutes (1 session); 199 (pooled) | [0.68, 12.17] | hypothesis | a multi-session excess CI excluding zero with many more clusters |
| The 15m price/OI state carries forward information | excess -3.4 pts, shift p=0.779, hit 38.6% vs baseline 46.8% | 57 minutes, 10 episodes | [-15.42, 2.01] | hypothesis | a state excess that survives pooling across sessions |
| Call-wall OI build precedes the next 15m | excess 25.2 pts, shift p=0.179 | 23 minutes, 6 episodes | [7.58, 37.19] | hypothesis | excess outside the bootstrap band in a second session |
| Max pain pins the close | this session 0.25 pts at the close; genuine closes 2/4 within 25 pts (all last prints 3/5); deferred history 20.1% within 25 | 4 closes, 5 0-DTE last prints, 328 deferred | Wilson 2/4 = [0.150, 0.850] | descriptive (n=1 outcome) + weak prior | more 0-DTE sessions; a close materially outside 25 pts |
| Spot stays inside the walls most of the time | 88.0% of minutes | 308 | n/a | descriptive | score against walls fixed at the open instead of the same snapshot |
| 0-DTE volume builds open interest | median ΔOI/Δvol -0.059 (p10 -0.568, p90 0.112) | 23872 | percentile band above | descriptive (net retirement) | a session with persistence >0.3 sustained through the afternoon |
| The chain's cumulative volume is a clean counter | 23.3% of consecutive per-strike reads decrease (30,706 of 132,004) | 132,004 | n/a | falsified | already falsified — needs a running-max repair before differencing |
| The tape covers the full session | first sample 10:04:12, last 15:29:59, 49 min missing at the open, 1 gap(s) >90s | 308 rows | n/a | falsified | already falsified — reported as a coverage limit, not repaired |
| One level factor explains most of the IV surface | PC1 45.1%, PC2 34.1%, PC1 shape linear | 305 | n/a | not supported — PC2 is nearly as large | multiple expiries where a parallel shift dominates |
| The ATM straddle loses most of its value intraday | close-to-open decay 81.2% (145.45 → 27.40) | 308 1-minute marks | n/a | descriptive (theta identity, not a signal) | a 0-DTE session where the ATM straddle does not decay into the close |

