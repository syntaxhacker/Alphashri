# NETWEB — Timeframe Edge Report

• Best holding period: **overnight** (PF 2.06, win 62%, median +0.24%/trade, n=655) — statistically real (95% CI lower bound above 1)
• Weakest: **5m** (PF 0.35) — avoid scalping this name
• The stock's move concentrates in the **overnight** session (+183% of the total log-move over 588 sessions).
• Edge survives both regimes
• For context, NIFTY itself made +36% overnight vs -18% intraday over the same span — compare NETWEB's split against that before calling the edge stock-specific.

## Monte-Carlo results
| horizon   |    n |   mean_pct |   median_pct |   win_pct |       pf |   pf_ci_lo |   pf_ci_hi |    t_stat |   ann_sharpe |   ann_edge_pct |
|:----------|-----:|-----------:|-------------:|----------:|---------:|-----------:|-----------:|----------:|-------------:|---------------:|
| 5m        | 2000 |  -0.126177 |    -0.12     |   24.85   | 0.349631 |   0.299586 |   0.40658  | -14.8814  |   -45.7467   |     -2384.75   |
| 15m       | 2000 |  -0.123167 |    -0.128313 |   31.15   | 0.534385 |   0.460041 |   0.62087  |  -8.78064 |   -15.5841   |      -775.95   |
| 1h        | 2000 |  -0.130329 |    -0.148991 |   36.25   | 0.699134 |   0.608512 |   0.810083 |  -5.00231 |    -4.43911  |      -205.268  |
| 4h        | 1176 |  -0.180154 |    -0.274228 |   40.5612 | 0.788671 |   0.666126 |   0.933728 |  -2.7654  |    -1.60016  |       -70.9355 |
| overnight |  655 |   0.331687 |     0.239622 |   61.8321 | 2.06273  |   1.54108  |   2.77356  |   5.24468 |     3.25311  |        83.5852 |
| 1d        |  656 |  -0.270779 |    -0.620626 |   42.2256 | 0.79932  |   0.641404 |   0.98046  |  -2.14181 |    -1.32748  |       -68.2362 |
| 3d        |  654 |   0.325957 |    -0.229589 |   48.318  | 1.15088  |   0.924098 |   1.40435  |   1.32776 |     0.475852 |        27.3804 |
| 5d        |  652 |   0.913007 |     0.363264 |   51.6871 | 1.35633  |   1.08334  |   1.62189  |   2.86947 |     0.797798 |        46.0155 |

## Session share of total move
overnight +183%, open -22%, midday -14%, close -47%

## Regime split
|           |   pf_up_regime |   pf_down_regime |
|:----------|---------------:|-----------------:|
| 5m        |       0.350328 |         0.343263 |
| 15m       |       0.534016 |         0.49461  |
| 1h        |       0.713113 |         0.639168 |
| 4h        |       0.845508 |         0.675815 |
| overnight |       1.8166   |         2.36706  |
| 1d        |       0.872052 |         0.68052  |
| 3d        |       1.19246  |         1.08754  |
| 5d        |       1.37377  |         1.32853  |

## Caveats
- See HTML report.

Generated 2026-08-24 · lookback 2024-01-01 → 2026-08-21 · costs 12bps round-trip · seed 42. Session contributions: overnight +183%, open -22%, midday -14%, close -47%. Bucket-chain sanity: chained +322.2% vs actual +322.2% (diff 0.00%) over 90% of sessions with minute data — large diff = data problem.