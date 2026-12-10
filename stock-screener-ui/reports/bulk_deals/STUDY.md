# Bulk-Deal Event Study

**Generated:** 2026-09-30T23:58:09.884139+05:30  
**Window:** 2025-12-04 → 2026-09-30  
**Reproducible script:** `india_board/scripts/bulk_deal_study.py`  
**Not investment advice.** Hypothesis to be measured, not a claim.

## Hypothesis

> When a mutual fund / institution buys size via an NSE bulk deal, the stock's volume spikes and it often continues higher — can we trade it?

**Kill criteria (pre-registered):** the hypothesis fails if, after costs, the follower variant (buy the volume-spike close) does not beat the baseline distribution of NIFTY + liquid names, or if the event sample stays below 20 observations.

## Data sources and status

| Source | HTTP status | Rows | Note |
|---|---|---|---|
| NSE | 503 | 0 | HTTP 503 |
| BSE | 403 | 0 | HTTP 403 |
| fyers | unavailable | 0 | Fyers history returned no rows off-hours (expired token / 401) |
| candles | used | 6 | provider(s): upstox |

> No official bulk-deal archive was reachable from this network (expected NSE 503 WAF / BSE 403). The event set below is therefore **recovered from candle volume z-scores**, not from an authoritative deal feed. This is a mechanics check, not an event study.

## Named examples (mechanics validation)

| Symbol | Resolved | Source | Days | Top volume-z day (date / z / day%) | Annotated day matched top-3? |
|---|---|---|---|---|---|
| GMMPFAUDLR | True | upstox | 203 | 2026-08-06 / z=128.53 / 14.32% | yes |
| SEDEMAC | True | upstox | 137 | 2026-08-10 / z=8.90 / 3.48% | yes |
| AXISCADES | True | upstox | 203 | 2026-08-14 / z=10.10 / -2.92% | n/a |
| CENTUM | True | upstox | 203 | 2026-09-07 / z=14.92 / 16.18% | n/a |
| BSE | True | upstox | 203 | 2026-09-29 / z=15.77 / 3.31% | n/a |
| CLEANMAX | True | upstox | 143 | 2026-09-28 / z=38.60 / -1.46% | n/a |

### GMMPFAUDLR — GMM Pfaudler — Persistence Capital Fund bulk deal

Resolved symbol `NSE:GMMPFAUDLR-EQ`; data source **upstox**; candles 2025-12-04 → 2026-09-29 (203 rows).

| Top day | vol_z | day % | +1d | +5d | +10d | +20d | MAE20 | MFE20 |
|---|---|---|---|---|---|---|---|---|
| 2026-08-06 | 128.53 | 14.32 | 0.76 | 3.37 | 3.91 | 9.56 | -3.62 | 13.18 |
| 2026-07-15 | 5.16 | 0.08 | 2.33 | 1.45 | 1.92 | 26.48 | -0.75 | 30.44 |
| 2026-09-07 | 5.00 | 7.65 | 4.01 | 9.09 | 18.34 | - | - | - |

Annotated day **2026-09-07**: vol_z=5.00, day=7.65%, in top-3 volume-z = True (rank 3/3).

### SEDEMAC — Sedemac — Invesco SBI Fund bulk deal

Resolved symbol `NSE:SEDEMAC-EQ`; data source **upstox**; candles 2026-03-11 → 2026-09-29 (137 rows).

| Top day | vol_z | day % | +1d | +5d | +10d | +20d | MAE20 | MFE20 |
|---|---|---|---|---|---|---|---|---|
| 2026-08-10 | 8.90 | 3.48 | 6.46 | 11.41 | 8.35 | -1.10 | -3.90 | 15.84 |
| 2026-08-03 | 6.67 | 2.52 | 1.59 | 5.68 | 17.74 | 12.26 | -0.44 | 22.41 |
| 2026-09-24 | 5.65 | 9.17 | 3.96 | - | - | - | - | - |

Annotated day **2026-09-24**: vol_z=5.65, day=9.17%, in top-3 volume-z = True (rank 3/3).

### AXISCADES — Axiscades (user list)

Resolved symbol `NSE:AXISCADES-EQ`; data source **upstox**; candles 2025-12-04 → 2026-09-29 (203 rows).

| Top day | vol_z | day % | +1d | +5d | +10d | +20d | MAE20 | MFE20 |
|---|---|---|---|---|---|---|---|---|
| 2026-08-14 | 10.10 | -2.92 | 4.62 | 7.59 | 7.40 | 23.37 | -0.32 | 30.59 |
| 2026-09-29 | 6.52 | 10.00 | - | - | - | - | - | - |
| 2026-06-30 | 4.93 | 0.25 | -2.07 | -9.65 | -3.83 | -12.46 | -13.68 | 1.80 |

### CENTUM — Centum Electronics (user list)

Resolved symbol `NSE:CENTUM-EQ`; data source **upstox**; candles 2025-12-04 → 2026-09-29 (203 rows).

| Top day | vol_z | day % | +1d | +5d | +10d | +20d | MAE20 | MFE20 |
|---|---|---|---|---|---|---|---|---|
| 2026-09-07 | 14.92 | 16.18 | -2.04 | -8.37 | 11.01 | - | - | - |
| 2026-08-14 | 12.34 | -6.66 | -4.97 | -2.81 | -2.70 | 18.47 | -8.01 | 25.76 |
| 2026-08-17 | 4.45 | -4.97 | 2.01 | -0.09 | 2.47 | 19.27 | -3.20 | 32.34 |

### BSE — BSE Ltd (user list)

Resolved symbol `NSE:BSE-EQ`; data source **upstox**; candles 2025-12-04 → 2026-09-29 (203 rows).

| Top day | vol_z | day % | +1d | +5d | +10d | +20d | MAE20 | MFE20 |
|---|---|---|---|---|---|---|---|---|
| 2026-09-29 | 15.77 | 3.31 | - | - | - | - | - | - |
| 2026-08-05 | 6.33 | -2.31 | -2.82 | -0.22 | -5.17 | -10.37 | -11.40 | 2.64 |
| 2026-08-10 | 2.99 | 4.02 | 0.25 | -7.34 | -7.88 | -4.17 | -12.92 | 0.89 |

### CLEANMAX — CleanMax (user list)

Resolved symbol `NSE:CLEANMAX-EQ`; data source **upstox**; candles 2026-03-02 → 2026-09-29 (143 rows).

| Top day | vol_z | day % | +1d | +5d | +10d | +20d | MAE20 | MFE20 |
|---|---|---|---|---|---|---|---|---|
| 2026-09-28 | 38.60 | -1.46 | 0.68 | - | - | - | - | - |
| 2026-08-31 | 6.24 | -0.32 | 0.21 | 10.71 | 5.98 | 10.87 | -4.33 | 18.77 |
| 2026-08-26 | 4.76 | -4.17 | 7.81 | 6.37 | 18.21 | 17.16 | 0.00 | 25.26 |

## Follower simulation (buy the spike-day close)

Net of `backtest/costs.py` costs. `expectancy` is withheld below n=20.

| Variant | n | mean % | median % | win rate | expectancy |
|---|---|---|---|---|---|
| exit_1 | 16 | 1.36 | 1.11 | 0.75 | insufficient sample |
| exit_5 | 14 | 1.88 | 2.32 | 0.57 | insufficient sample |
| exit_10 | 14 | 5.35 | 4.87 | 0.71 | insufficient sample |
| exit_20 | 12 | 9.05 | 11.50 | 0.67 | insufficient sample |
| stop_target | 16 | 5.90 | 12.19 | 0.69 | insufficient sample |

## Cohort study (our own captured deals)

Deals read: 0 | qualifying institutional BUYs: 0 | scored: 0. Verdict: **insufficient sample (n=0 < 20)**.

| Horizon | n | mean % | median % | win rate | expectancy |
|---|---|---|---|---|---|
| +1d | 0 | - | - | - | insufficient sample |
| +5d | 0 | - | - | - | insufficient sample |
| +10d | 0 | - | - | - | insufficient sample |
| +20d | 0 | - | - | - | insufficient sample |

## Baseline / control

Symbols resolved: 40 | random non-event days: 200. Verdict: **reported**.

| Horizon | n | mean % | median % | win rate | expectancy |
|---|---|---|---|---|---|
| +1d | 200 | -0.13 | -0.10 | 0.45 | -0.13 |
| +5d | 200 | 0.19 | -0.31 | 0.45 | 0.19 |
| +10d | 200 | 0.79 | 0.10 | 0.51 | 0.79 |
| +20d | 200 | 2.87 | 1.56 | 0.60 | 2.87 |

### Event spike-days vs baseline (descriptive, not a significance test)

- +1d: event mean 1.36% (n=16) vs baseline mean -0.13% (n=200).
- +5d: event mean 1.88% (n=14) vs baseline mean 0.19% (n=200).
- +10d: event mean 5.35% (n=14) vs baseline mean 0.79% (n=200).
- +20d: event mean 9.05% (n=12) vs baseline mean 2.87% (n=200).

Higher at every horizon above, but the event sample is below the n=20 gate and the "events" are volume-spike proxies, not confirmed bulk deals — so this is **suggestive, not established**.

## What is proven vs unproven

- **Mechanics (proven):** 6/6 named symbols resolved to a daily series (Fyers primary; Upstox fallback when the Fyers token is dead off-hours); volume z-scores, forward returns, MAE/MFE and the stop/target walk reproduce deterministically from cached candles.
- **Event definition (unproven):** without an archive or ~40 days of our own capture, the "event" is a volume-spike proxy, not a confirmed bulk deal.
- **Edge (unproven):** no expectancy is claimed anywhere until n >= 20 on a genuine event set, net of costs, versus the baseline.

## Sample-size caveats

- Every table marked *insufficient sample* has n < 20; those numbers are descriptive only and must not be read as expectancy.
- Near-dated annotated days (e.g. late Sep) cannot have a +20-session forward window yet, so their long-horizon cells are `-` by construction.
- Public archives are WAF-protected from unattended clients; a 503/403 is a data-access fact, not evidence about the strategy.
- A very high volume z-score usually means the trailing 20-session base was unusually quiet, not that absolute volume was exceptional; treat extreme z as a ranking device, not a size estimate.
- The annotated deal dates are matched to *candle* top-3 volume-z days. A match is consistent with the user's chart but is not proof the print was the bulk deal (no archive was reachable).

## What we would need for a real event study

1. **Authoritative events** — working NSE `/api/historical/bulk-deals` access (browser-warmed session or a licensed feed), or BSE bulk-deal archive access; or
2. **~40 days of our own capture** of `data/bulk_deals/*.jsonl` (~20+ qualifying institutional BUYs) so the cohort can clear the sample gate;
3. **Point-in-time discipline** — align each deal to the session it printed on, enter at the next tradable close, and keep the baseline contemporaneous.

## Re-run

```bash
cd stock-screener-ui && source .venv/bin/activate
python india_board/scripts/bulk_deal_study.py --examples --cohort --out reports/bulk_deals
# examples only, from cache (no network):
python india_board/scripts/bulk_deal_study.py --examples --offline --out reports/bulk_deals
# add the baseline control set:
python india_board/scripts/bulk_deal_study.py --all --controls --out reports/bulk_deals
```
