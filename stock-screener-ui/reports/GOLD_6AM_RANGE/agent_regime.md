# GOLD 6–7 AM range — Excursion Analysis & Regime Filters

**Agent scope:** holding winners longer — how far winners actually run, and which regimes make holding/trading worthwhile. Fixed targets/partials and trailing exits are covered by other agents.

**Data:** XAUUSD 1-minute (Dukascopy), 120 baseline trades, net of a $0.30/oz round-trip spread. Baseline = 06:00–07:00 ET range, first test decides the side, reclaim ≥10% R, entry on the reclaim close, stop = sweep extreme + 0.50 R, target = midpoint, R ≥ 0.25% of price, one trade/day.

**Baseline:** n=120, win=80.8%, PF(net) 1.50, avgR +0.094, total +11.22R. Train n=34 PF 2.45 / Test n=86 PF 1.28.

Buckets with **n<40** are flagged `(!)` and are not reliable.

## Bottom line

1. **Holding past the midpoint does not pay.** The most sensible non-lookahead runner — exit at **mid + 25% of the remaining distance to the far side** — scores PF **1.24 / +8.0R** versus the midpoint's **1.50 / +11.2R**, and it is worse in *both* halves (train 1.46 vs 2.45, test 1.16 vs 1.28). Every extended target tested (f = 0.25 → 1.00) is worse than simply taking the midpoint. Reason: 62.5% of trades touch the stop at some point during the day, so the extra distance is bought with a lower hit-rate and a fatter left tail.
2. **There is a genuine fat tail, but no fixed target harvests it.** MFE median is **0.98R**, yet P90 is **5.22R**, max 11.65R, and 15 of 120 trades run beyond 5R. A perfect (lookahead) exit would be worth **+226R**. The only cap that beats the midpoint is a P90 cap (5.2R → PF 1.31 / +24.6R), and that gain is *entirely* in 2025-26 (train PF 1.00) — it is an in-sample percentile riding a few tail trades and fails the train half. The tail is real; capturing it needs a *dynamic* exit, not a fixed one (other agents cover trailing).
3. **Almost nothing survives validation.** Cleared both *yearly* halves: SHORT only, small prior-day range, gap <0.20% up, trend-proxy >0.60, trend-proxy <0.30, 6-7 range top third, not Monday, trend>0.60 & small range, trend<0.30 & small range, SHORT & small range. Cleared both *balanced chronological* halves: SHORT only, small prior-day range, WITH prior trend, gap <0.20% up, trend-proxy >0.60, not Monday, trend>0.60 & small range, SHORT & small range. The overlap is small and every survivor has n<40 overall or a half with n<20. The one with the best story — **prior-day was a trend day (body/range > 0.60)** — clears both splits (PF 2.72 all; 2.89 / 2.55 halves) but on n=39. Treat every bucket below as a hypothesis to test forward, not an edge.

## Part 1 — Excursion analysis (MFE / MAE in R)

Path runs from entry to 16:00 or the stop, whichever first. The stop bar's favourable side is not credited (stop-first ordering, same assumption as `repair.sim`), so MFE is a conservative lower bound on the true peak.

| metric | value |
|---|---|
| MFE mean / median | 1.92R / 0.98R |
| MFE P25 / P75 / P90 / P95 | 0.49 / 2.33 / 5.22 / 7.23 |
| MFE max | 11.65R |
| MAE mean / median | -0.72R / -0.85R |
| MAE — trades that reached mid (n=98) | -0.82R median |
| MAE — trades that never reached mid (n=22) | -0.88R median |
| trades dipping below −0.50R at some point | 75.8% |
| reached midpoint | 81.7% |
| stopped out | 62.5% |
| beyond-mid excursion (all trades): median / mean / P75 / P90 | 0.66R / 1.57R / 1.94R / 4.76R |
| of trades reaching mid: median run past mid | 0.97R (1.84× the mid→far-side distance) |

### Runners that reached the midpoint

Of the 98 trades that reached the midpoint, the median runner goes **0.97R past the mid** (P75 2.43R, P90 5.11R). In price terms the median reaches **184%** of the mid→far-side distance; 80% clear half of it and 64% reach the far side.

| MFE bucket (R) | trades |
|---|---|
| 0–0.5 | 30 |
| 0.5–1.0 | 31 |
| 1.0–1.5 | 17 |
| 1.5–2.0 | 5 |
| 2.0–3.0 | 14 |
| 3.0–5.0 | 8 |
| >5.0 | 15 |

### Theoretical ceilings

The lookahead bound (exit at each trade's own peak) is +226R. The percentile caps below are **in-sample** targets (the percentile is computed on the full sample, so mildly lookahead); the split-by-half table shows whether they generalise.

| exit rule | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| baseline (target = mid) | 120 | 80.8% | 1.50 | +0.094 | +11.22 |
| **perfect exit at own MFE (lookahead)** | 120 | 97.5% | 3662.90 | +1.886 | +226.27 |
| target = MFE P50 (0.98R) | 120 | 52.5% | 1.03 | +0.014 | +1.64 |
| target = MFE P75 (2.33R) | 120 | 32.5% | 0.92 | -0.052 | -6.23 |
| target = MFE P90 (5.22R) | 120 | 30.8% | 1.31 | +0.205 | +24.61 |

### Realistic non-lookahead runner: target = mid + f × (far side − mid)

| f | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| 0.00 | 120 | 80.8% | 1.50 | +0.094 | +11.22 |
| 0.25 ← | 120 | 71.7% | 1.24 | +0.066 | +7.96 |
| 0.50 | 120 | 66.7% | 1.24 | +0.080 | +9.59 |
| 0.75 | 120 | 59.2% | 1.08 | +0.034 | +4.03 |
| 1.00 | 120 | 54.2% | 1.03 | +0.014 | +1.74 |

### Ceiling / runner configs, split by half

| config | train n | PF | totR | test n | PF | totR |
|---|---|---|---|---|---|---|
| baseline (target=mid) | 34 | 2.45 | +6.1 | 86 | 1.28 | +5.2 |
| runner f=0.25 | 34 | 1.46 | +3.9 | 86 | 1.16 | +4.1 |
| runner f=0.50 | 34 | 1.91 | +7.7 | 86 | 1.06 | +1.9 |
| runner f=1.00 (far side) | 34 | 1.27 | +3.9 | 86 | 0.95 | -2.2 |
| target = MFE P75 | 34 | 0.88 | -2.8 | 86 | 0.94 | -3.5 |
| target = MFE P90 | 34 | 1.00 | -0.0 | 86 | 1.45 | +24.7 |

## Part 2 — Regime filters

All figures net R, same 120-trade baseline. `(!)` = n<40.

**Day of week**

| bucket | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| Mon | 22 **(!)** | 72.7% | 1.00 | -0.001 | -0.03 |
| Tue | 21 **(!)** | 71.4% | 1.14 | +0.033 | +0.70 |
| Wed | 29 **(!)** | 89.7% | 2.94 | +0.210 | +6.08 |
| Thu | 22 **(!)** | 86.4% | 1.92 | +0.129 | +2.83 |
| Fri | 26 **(!)** | 80.8% | 1.32 | +0.063 | +1.64 |

**Entry hour (ET)**

| bucket | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| 07–08 | 49 | 79.6% | 1.63 | +0.132 | +6.47 |
| 08–09 | 37 **(!)** | 83.8% | 1.58 | +0.097 | +3.57 |
| 09–11 | 28 **(!)** | 75.0% | 0.95 | -0.012 | -0.33 |
| 11–13 | 5 **(!)** | 100.0% | inf | +0.291 | +1.46 |
| 13–16 | 1 **(!)** | 100.0% | inf | +0.051 | +0.05 |

**Range size (R as % of price)**

| bucket | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| 0.25–0.35 | 71 | 83.1% | 1.75 | +0.120 | +8.51 |
| 0.35–0.50 | 32 **(!)** | 78.1% | 1.26 | +0.059 | +1.90 |
| 0.50–0.75 | 13 **(!)** | 76.9% | 1.15 | +0.035 | +0.46 |
| >0.75 | 4 **(!)** | 75.0% | 1.35 | +0.087 | +0.35 |

**Side**

| bucket | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| LONG (swept the low) | 67 | 76.1% | 1.17 | +0.039 | +2.60 |
| SHORT (swept the high) | 53 | 86.8% | 2.20 | +0.163 | +8.62 |

**Prior-day range vs its 20-day median**

| bucket | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| big prior-day range | 65 | 76.9% | 1.14 | +0.031 | +2.00 |
| small prior-day range | 55 | 85.5% | 2.12 | +0.168 | +9.22 |

**Gap (06:00 open vs prior 16:59 close)**

| bucket | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| < −0.20% | 52 | 75.0% | 1.05 | +0.013 | +0.70 |
| −0.20..0% | 13 **(!)** | 100.0% | inf | +0.386 | +5.01 |
| 0..0.20% | 10 **(!)** | 90.0% | 2.78 | +0.182 | +1.82 |
| > +0.20% | 45 | 80.0% | 1.45 | +0.082 | +3.68 |

**Sweep vs prior-day direction**

| bucket | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| WITH prior-day trend | 58 | 84.5% | 1.90 | +0.144 | +8.32 |
| AGAINST prior-day trend | 62 | 77.4% | 1.22 | +0.047 | +2.90 |

**Trend proxy (prior-day body / prior-day range)**

| bucket | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| <0.30 (indecision) | 33 **(!)** | 87.9% | 2.67 | +0.206 | +6.79 |
| 0.30–0.60 | 48 | 70.8% | 0.81 | -0.057 | -2.73 |
| >0.60 (trend day) | 39 **(!)** | 87.2% | 2.72 | +0.184 | +7.16 |

**6–7 range position inside prior day's range**

| bucket | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| bottom third | 21 **(!)** | 85.7% | 2.87 | +0.182 | +3.83 |
| middle third | 25 **(!)** | 80.0% | 1.22 | +0.045 | +1.12 |
| top third | 16 **(!)** | 81.2% | 1.47 | +0.091 | +1.46 |

**Reading these.** The R≥0.25%-of-price filter is already the baseline floor, and raising it further does *not* help (≥0.35% → PF 1.24, ≥0.50% → 1.20 vs 1.50) — so the wide-range edge is a floor, not a gradient. The two economically-sensible buckets are **prior-day range** (small → PF 2.12, big → 1.14) and **prior-day trend** (trend day >0.60 or indecision <0.30 → PF ~2.7; the mushy 0.30–0.60 middle → 0.81). Day-of-week, entry hour and gap buckets are all n<40 and should be ignored until more data accumulates.

## Part 3 — Validation (train 2023-24 / test 2025-26)

Baseline: train PF 2.45 (n=34), test PF 1.28 (n=86). The yearly split is very uneven (the R≥0.25% filter fires far more often in 2025-26). A filter is **USEFUL** only if its net PF beats the baseline in *both* halves; `USEFUL? small n` means it cleared both halves but one half has n<20. A second, balanced chronological split is shown as a robustness check.

| filter | n | PF all | train n | PF tr | totR tr | test n | PF te | totR te | verdict |
|---|---|---|---|---|---|---|---|---|---|
| range 0.50-0.75% | 13 | 1.15 | 0 | nan | +0.0 | 13 | 1.15 | +0.5 | fails |
| range >=0.35% | 49 | 1.24 | 11 | 1.19 | +0.6 | 38 | 1.26 | +2.1 | fails |
| range >=0.50% | 17 | 1.20 | 0 | nan | +0.0 | 17 | 1.20 | +0.8 | fails |
| LONG only | 67 | 1.17 | 21 | 1.83 | +2.6 | 46 | 1.00 | -0.0 | fails |
| SHORT only | 53 | 2.20 | 13 | 4.34 | +3.4 | 40 | 1.84 | +5.2 | **USEFUL? small n** |
| entry 07-09 | 86 | 1.61 | 22 | 2.42 | +4.4 | 64 | 1.42 | +5.6 | fails |
| entry 09-16 | 34 | 1.19 | 12 | 2.54 | +1.7 | 22 | 0.91 | -0.5 | fails |
| big prior-day range | 65 | 1.14 | 21 | 1.97 | +3.0 | 44 | 0.91 | -1.0 | fails |
| small prior-day range | 55 | 2.12 | 13 | 3.88 | +3.0 | 42 | 1.86 | +6.2 | **USEFUL? small n** |
| WITH prior trend | 58 | 1.90 | 15 | 2.40 | +2.9 | 43 | 1.75 | +5.4 | fails |
| AGAINST prior trend | 62 | 1.22 | 19 | 2.51 | +3.1 | 43 | 0.98 | -0.2 | fails |
| gap <0.20% up | 23 | 7.68 | 11 | inf | +3.8 | 12 | 3.97 | +3.0 | **USEFUL? small n** |
| trend-proxy >0.60 | 39 | 2.72 | 13 | 3.96 | +3.1 | 26 | 2.31 | +4.1 | **USEFUL? small n** |
| trend-proxy <0.30 | 33 | 2.67 | 11 | inf | +4.0 | 22 | 1.68 | +2.8 | **USEFUL? small n** |
| 6-7 range top third | 54 | 1.51 | 11 | 3.57 | +2.7 | 43 | 1.28 | +2.6 | **USEFUL? small n** |
| 6-7 range bottom third | 41 | 1.66 | 14 | 1.20 | +0.6 | 27 | 2.02 | +4.2 | fails |
| not Monday | 98 | 1.68 | 32 | 3.09 | +6.5 | 66 | 1.35 | +4.7 | **USEFUL** |
| trend>0.60 & small range | 8 | inf | 2 | inf | +0.7 | 6 | inf | +2.2 | **USEFUL? small n** |
| trend<0.30 & small range | 25 | 2.74 | 8 | inf | +2.7 | 17 | 1.86 | +2.6 | **USEFUL? small n** |
| SHORT & small range | 27 | 2.72 | 6 | inf | +1.9 | 21 | 2.09 | +3.4 | **USEFUL? small n** |

**Robustness — balanced chronological halves.** A = 2023-02-07..2025-10-16 (n=60, PF 2.64), B = 2025-10-17..2026-10-06 (n=60, PF 0.95).

| filter | PF half A | PF half B | verdict |
|---|---|---|---|
| range 0.50-0.75% | inf | 0.86 | fails |
| range >=0.35% | 1.82 | 0.90 | fails |
| range >=0.50% | 1.25 | 1.18 | fails |
| LONG only | 2.00 | 0.74 | fails |
| SHORT only | 4.25 | 1.37 | **holds** |
| entry 07-09 | 2.38 | 1.14 | fails |
| entry 09-16 | 4.14 | 0.58 | fails |
| big prior-day range | 1.85 | 0.74 | fails |
| small prior-day range | 4.61 | 1.27 | **holds** |
| WITH prior trend | 2.77 | 1.45 | **holds** |
| AGAINST prior trend | 2.55 | 0.62 | fails |
| gap <0.20% up | inf | 3.08 | **holds** |
| trend-proxy >0.60 | 2.89 | 2.55 | **holds** |
| trend-proxy <0.30 | inf | 0.73 | fails |
| 6-7 range top third | 2.81 | 0.95 | fails |
| 6-7 range bottom third | 2.16 | 1.29 | fails |
| not Monday | 3.19 | 0.99 | **holds** |
| trend>0.60 & small range | inf | inf | **holds** |
| trend<0.30 & small range | inf | 0.83 | fails |
| SHORT & small range | 5.44 | 1.33 | **holds** |

### Excursion (MFE) by the regimes worth checking

| regime | n | MFE median | MFE P75 | MFE P90 | mid-reach |
|---|---|---|---|---|---|
| range ≥0.50% | 17 | 0.54R | 0.96R | 4.86R | 76% |
| range <0.50% | 103 | 1.17R | 2.41R | 5.19R | 83% |
| LONG | 67 | 0.98R | 2.05R | 4.59R | 78% |
| SHORT | 53 | 1.08R | 2.47R | 5.38R | 87% |
| WITH prior trend | 58 | 1.26R | 2.37R | 4.37R | 84% |
| AGAINST prior trend | 62 | 0.92R | 2.16R | 5.49R | 79% |
