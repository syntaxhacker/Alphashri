# Double-VWAP: causal daily / regime context (pre-registered, 8 hypotheses)

Baseline (frozen OR30 fade, cost 1.1pt): n=133, avgR=+0.360, t=+3.02, PF=1.71, win=51.1%, IS(≤2026-06-23)=+0.357, OOS=+0.365.

All features are causal: yfinance daily closes through D-1 only (H1–H4, H6–H8); H5/H6 use the prior session's 1m RTH and the D 09:30 open, known before every ≥10:00 entry. Splits are medians (or signs for H2/H8) — no tuning, no geometry changes.

| # | Hypothesis | Bucket | n | avgR | t | IS | OOS | PF |
|--:|---|---|--:|--:|--:|--:|--:|--:|
| H1 | vix_level | high | 64 | +0.256 | +1.48 | +0.316 | -0.031 | 1.47 |
| H1 | vix_level | low *selected* | 64 | +0.443 | +2.59 | +0.392 | +0.476 | 1.95 |
| H2 | vix_1d_change | down | 74 | +0.280 | +1.75 | +0.124 | +0.522 | 1.53 |
| H2 | vix_1d_change | up *selected* | 54 | +0.446 | +2.37 | +0.635 | +0.148 | 1.93 |
| H3 | vix_60d_pct | bottom | 65 | +0.251 | +1.48 | +0.122 | +0.433 | 1.47 |
| H3 | vix_60d_pct | top *selected* | 63 | +0.452 | +2.59 | +0.548 | +0.284 | 1.95 |
| H4 | nq_rv10 | high | 64 | +0.271 | +1.58 | +0.385 | +0.177 | 1.51 |
| H4 | nq_rv10 | low *selected* | 64 | +0.428 | +2.48 | +0.314 | +0.803 | 1.88 |
| H5 | nq_overnight_gap_abs | large *selected* | 65 | +0.465 | +2.74 | +0.454 | +0.480 | 2.01 |
| H5 | nq_overnight_gap_abs | small | 65 | +0.234 | +1.37 | +0.242 | +0.218 | 1.42 |
| H6 | prior_rth_range_atr14 | narrow *selected* | 64 | +0.340 | +1.97 | +0.175 | +0.527 | 1.66 |
| H6 | prior_rth_range_atr14 | wide | 63 | +0.338 | +1.95 | +0.439 | +0.121 | 1.67 |
| H7 | es_nq_corr20 | high | 64 | +0.340 | +1.97 | +0.420 | +0.028 | 1.66 |
| H7 | es_nq_corr20 | low *selected* | 64 | +0.360 | +2.09 | +0.190 | +0.483 | 1.72 |
| H8 | es_prior_move_vs_nq_gap | opposite *selected* | 69 | +0.535 | +3.27 | +0.338 | +0.841 | 2.23 |
| H8 | es_prior_move_vs_nq_gap | same | 58 | +0.106 | +0.59 | +0.303 | -0.194 | 1.18 |

**Improvement bar:** a bucket must have n≥25, avgR > baseline (+0.360), and be positive in BOTH halves. See *selected* rows above.

A median split partitions the same 133 trades, so one bucket beats the baseline average *by construction* — that clause alone proves nothing. The real guards are both-halves-positive and the permutation p below, read with the 8-test correction.

**Permutation (best split H8 es_prior_move_vs_nq_gap/opposite, n=69, avgR=+0.535):** p=0.0600 over 1000 shuffles of the membership labels. That misses even the nominal 0.05 bar; with 8 pre-registered tests the family-wise bar is p<0.006 (Bonferroni 0.05/8 = 0.00625); the result does **not** clear it.

**Verdict: no change.** 6 bucket(s) clear the descriptive bar but the best split's permutation p=0.0600 fails even the nominal 0.05 bar and is far above the family-wise 0.0063; not enough evidence after 8 tests

## What would be worth testing next

- These are coarse *between-day* regimes; the edge is an *intraday* fade. A context filter that cannot beat a +0.36R unfiltered baseline is not worth adding.
- The only honest next step is pre-registering a single selected bucket on truly forward data (post 2026-09-14) the grid never saw — not re-cutting these 8 splits.
- If the Dukascopy feed is extended, test an interaction (e.g. gap × prior-day range) as ONE new pre-registered hypothesis, with its own Bonferroni slot.
- H8's definition (ES prior-day close change vs NQ gap sign) is a proxy; a true ES 09:30 gap needs 1m ES bars, which yfinance does not provide for this period.
