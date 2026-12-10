# Gold 6–7 AM range sweep — trailing / dynamic exits (agent lane)

XAUUSD 1-minute (Dukascopy), **979 sessions**, 2023-01-02 → 2026-10-16. Entry set = **125 trades** (the validated baseline: first test decides the side, sweep = break + close back inside by ≥10% of range, entry = reclaim close, stop = sweep extreme + 0.50R, R ≥ 0.25% of price, one trade/day).

Every exit below is simulated on the **same trades**, 1-minute bar-by-bar, stop tested before the bar's extreme may move the trail (no look-ahead; stop wins ties). All figures are **net of a $0.30/oz round-trip spread**. P&L in R. Median risk is $10.41.

Entry times (ET): first 07:00, median 08:15, last 14:14. Entries per year: 2023:10, 2024:25, 2025:37, 2026:53.

## Headline verdict

- **Fixed midpoint baseline:** n=121, win 80.2%, PF net 1.46, total +10.6R (exact validated config: n=120, PF 1.50, +11.2R).
- **Highest PF among all dynamic exits:** breakeven at +0.5R (no trail) — PF 1.70, total +22.8R, PF 90% CI 0.87–2.87. But it turns the 80% win rate into **11%** (most trades are booked as full −1R losses), and its paired Δ vs the baseline is +13.2R (90% CI [-13.0, +42.5]) — not distinguishable from zero.
- **Highest total R:** breakeven at +1R (no trail) — +28.1R (PF 1.45); paired Δ vs baseline **+20.7R**, 90% CI [-14.9, +59.3] — **not significant**.
- **Answer to the core question: no.** No trailing / dynamic exit beats simply taking the midpoint with statistical confidence. The only methods that are significantly different from the baseline are the EMA9 / EMA20 close-through exits, and they are significantly **worse**.

## 0. Baseline

| Method | n | Win% | PF net | avgR | Total R | PF 90% CI | P(PF>1) | Med min | %MOC |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| baseline: midpoint target (excl. open) | 120 | 80.8 | 1.50 | +0.094 | +11.2 | 1.04–2.32 | 97% | — | 0% |
| baseline: midpoint target (MOC if open) | 121 | 80.2 | 1.46 | +0.088 | +10.6 | 1.01–2.23 | 96% | 12 | 1% |

The exact baseline (`mid_exact`, open trades excluded, matching the validated config) reproduces **n=120, PF 1.50, total +11.2R**. The MOC variant is the same strategy with end-of-day flat-close added, and is the reference every trailing method is measured against (identical trade set, no dropped trades).

## 1. ATR trail  (stop = highest favourable price − k·ATR, ratcheted)

| Method | n | Win% | PF net | avgR | Total R | PF 90% CI | P(PF>1) | Med min | %MOC |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| ATR(1m) trail k=0.5 | 125 | 38.4 | 1.39 | +0.018 | +2.3 | 0.89–2.07 | 89% | 2 | 0% |
| ATR(1m) trail k=1 | 125 | 36.8 | 1.48 | +0.038 | +4.8 | 0.88–2.30 | 89% | 3 | 0% |
| ATR(1m) trail k=1.5 | 125 | 32.0 | 1.19 | +0.023 | +2.9 | 0.73–1.82 | 72% | 4 | 0% |
| ATR(1m) trail k=2 | 125 | 36.0 | 1.06 | +0.009 | +1.2 | 0.68–1.58 | 59% | 7 | 0% |
| ATR(1m) trail k=2.5 | 125 | 38.4 | 1.01 | +0.002 | +0.3 | 0.66–1.49 | 51% | 11 | 0% |
| ATR(1m) trail k=3 | 125 | 36.8 | 0.97 | -0.007 | -0.8 | 0.63–1.43 | 44% | 14 | 0% |
| ATR(5m) trail k=0.5 | 125 | 39.2 | 1.64 | +0.048 | +5.9 | 1.00–2.54 | 95% | 2 | 0% |
| ATR(5m) trail k=1 | 125 | 37.6 | 1.08 | +0.012 | +1.5 | 0.69–1.61 | 61% | 7 | 0% |
| ATR(5m) trail k=1.5 | 125 | 39.2 | 1.09 | +0.018 | +2.2 | 0.71–1.59 | 63% | 13 | 0% |
| ATR(5m) trail k=2 | 125 | 39.2 | 1.06 | +0.014 | +1.8 | 0.70–1.54 | 59% | 21 | 0% |
| ATR(5m) trail k=2.5 | 125 | 38.4 | 1.42 | +0.127 | +15.9 | 0.92–2.11 | 91% | 41 | 1% |
| ATR(5m) trail k=3 | 125 | 36.8 | 1.15 | +0.052 | +6.5 | 0.73–1.72 | 68% | 53 | 1% |

## 2. R trail and breakeven

| Method | n | Win% | PF net | avgR | Total R | PF 90% CI | P(PF>1) | Med min | %MOC |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| R-trail arm +0.5R, give-back 0.25R | 125 | 74.4 | 1.52 | +0.123 | +15.4 | 1.07–2.23 | 98% | 23 | 3% |
| R-trail arm +0.5R, give-back 0.5R | 125 | 68.8 | 1.43 | +0.103 | +12.9 | 0.98–2.15 | 94% | 32 | 3% |
| R-trail arm +0.5R, give-back 0.75R | 125 | 51.2 | 1.29 | +0.080 | +10.0 | 0.88–1.88 | 86% | 50 | 3% |
| R-trail arm +0.5R, give-back 1R | 125 | 41.6 | 1.13 | +0.042 | +5.3 | 0.76–1.63 | 69% | 61 | 4% |
| R-trail arm +1R, give-back 0.25R | 125 | 49.6 | 0.98 | -0.012 | -1.5 | 0.72–1.32 | 45% | 56 | 6% |
| R-trail arm +1R, give-back 0.5R | 125 | 49.6 | 1.01 | +0.006 | +0.8 | 0.73–1.39 | 53% | 60 | 6% |
| R-trail arm +1R, give-back 0.75R | 125 | 49.6 | 1.06 | +0.031 | +3.9 | 0.75–1.48 | 61% | 66 | 6% |
| R-trail arm +1R, give-back 1R | 125 | 48.8 | 0.96 | -0.019 | -2.4 | 0.66–1.35 | 43% | 67 | 6% |
| R-trail arm +1.5R, give-back 0.25R | 125 | 38.4 | 0.93 | -0.039 | -4.8 | 0.66–1.28 | 36% | 67 | 11% |
| R-trail arm +1.5R, give-back 0.5R | 125 | 38.4 | 0.96 | -0.025 | -3.2 | 0.68–1.32 | 41% | 69 | 11% |
| R-trail arm +1.5R, give-back 0.75R | 125 | 38.4 | 0.94 | -0.034 | -4.3 | 0.66–1.31 | 38% | 70 | 11% |
| R-trail arm +1.5R, give-back 1R | 125 | 38.4 | 0.87 | -0.076 | -9.5 | 0.60–1.21 | 25% | 74 | 11% |
| breakeven at +0.5R (no trail) | 125 | 11.2 | 1.70 | +0.182 | +22.8 | 0.87–2.87 | 90% | 60 | 14% |
| breakeven at +1R (no trail) | 125 | 20.0 | 1.45 | +0.225 | +28.1 | 0.87–2.21 | 89% | 103 | 24% |

## 3. Swing / chandelier trail  (lowest low of last N bars)

| Method | n | Win% | PF net | avgR | Total R | PF 90% CI | P(PF>1) | Med min | %MOC |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| swing-low trail N=5 | 125 | 36.8 | 0.98 | -0.003 | -0.4 | 0.62–1.47 | 45% | 8 | 0% |
| swing-low trail N=10 | 125 | 33.6 | 1.06 | +0.011 | +1.3 | 0.66–1.59 | 56% | 13 | 0% |
| swing-low trail N=20 | 125 | 32.8 | 1.16 | +0.035 | +4.4 | 0.75–1.70 | 71% | 21 | 0% |
| swing-low trail N=30 | 125 | 32.0 | 1.22 | +0.053 | +6.6 | 0.73–1.87 | 74% | 27 | 0% |

## 4. EMA trail

| Method | n | Win% | PF net | avgR | Total R | PF 90% CI | P(PF>1) | Med min | %MOC |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| EMA9 close-through exit | 125 | 32.0 | 0.87 | -0.014 | -1.7 | 0.48–1.41 | 30% | 2 | 0% |
| EMA20 close-through exit | 125 | 31.2 | 0.67 | -0.033 | -4.1 | 0.42–1.00 | 5% | 1 | 0% |

## 5. Time-based exit

| Method | n | Win% | PF net | avgR | Total R | PF 90% CI | P(PF>1) | Med min | %MOC |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| time exit 30min after first profit | 125 | 56.0 | 1.15 | +0.043 | +5.4 | 0.78–1.68 | 73% | 31 | 0% |
| time exit 60min after first profit | 125 | 50.4 | 1.14 | +0.055 | +6.9 | 0.78–1.63 | 72% | 61 | 0% |
| time exit 120min after first profit | 125 | 35.2 | 0.99 | -0.004 | -0.5 | 0.68–1.40 | 48% | 121 | 1% |
| time exit 240min after first profit | 125 | 31.2 | 1.16 | +0.104 | +13.1 | 0.76–1.67 | 73% | 133 | 2% |

## 6. Paired test vs the midpoint baseline

Same trades, difference in total R, 90% bootstrap CI.

| Method | n paired | avg ΔR | total ΔR | Δ 90% CI | verdict |
|---|---:|---:|---:|---:|---|
| breakeven at +1R (no trail) | 121 | +0.171 | +20.7 | [-14.9, +59.3] | no difference |
| breakeven at +0.5R (no trail) | 121 | +0.109 | +13.2 | [-13.0, +42.5] | no difference |
| time exit 240min after first profit | 121 | +0.048 | +5.8 | [-26.7, +40.1] | no difference |
| ATR(5m) trail k=2.5 | 121 | +0.048 | +5.8 | [-12.1, +25.0] | no difference |
| R-trail arm +0.5R, give-back 0.25R | 121 | +0.040 | +4.8 | [-3.9, +13.4] | no difference |
| R-trail arm +0.5R, give-back 0.5R | 121 | +0.023 | +2.8 | [-7.1, +13.0] | no difference |
| R-trail arm +0.5R, give-back 0.75R | 121 | +0.005 | +0.6 | [-11.0, +12.8] | no difference |
| time exit 60min after first profit | 121 | -0.016 | -1.9 | [-18.9, +15.6] | no difference |
| swing-low trail N=30 | 121 | -0.019 | -2.3 | [-18.5, +15.3] | no difference |
| ATR(5m) trail k=3 | 121 | -0.027 | -3.2 | [-21.9, +17.0] | no difference |
| R-trail arm +0.5R, give-back 1R | 121 | -0.027 | -3.3 | [-17.5, +11.5] | no difference |
| R-trail arm +1R, give-back 0.75R | 121 | -0.029 | -3.5 | [-22.6, +15.8] | no difference |
| time exit 30min after first profit | 121 | -0.037 | -4.5 | [-16.7, +7.8] | no difference |
| swing-low trail N=20 | 121 | -0.038 | -4.6 | [-18.3, +9.7] | no difference |
| ATR(5m) trail k=0.5 | 121 | -0.039 | -4.7 | [-15.2, +6.1] | no difference |
| ATR(1m) trail k=1 | 121 | -0.045 | -5.5 | [-15.9, +5.4] | no difference |
| R-trail arm +1R, give-back 0.5R | 121 | -0.055 | -6.7 | [-23.5, +10.3] | no difference |
| ATR(1m) trail k=1.5 | 121 | -0.062 | -7.5 | [-18.0, +3.4] | no difference |
| swing-low trail N=10 | 121 | -0.066 | -8.0 | [-20.2, +4.8] | no difference |
| time exit 120min after first profit | 121 | -0.066 | -8.0 | [-30.7, +15.4] | no difference |
| ATR(5m) trail k=1.5 | 121 | -0.068 | -8.2 | [-19.4, +3.4] | no difference |
| ATR(1m) trail k=0.5 | 121 | -0.069 | -8.4 | [-18.1, +1.8] | no difference |
| ATR(5m) trail k=2 | 121 | -0.072 | -8.7 | [-20.8, +3.6] | no difference |
| ATR(5m) trail k=1 | 121 | -0.073 | -8.8 | [-19.1, +1.9] | no difference |
| R-trail arm +1R, give-back 0.25R | 121 | -0.074 | -8.9 | [-24.9, +6.8] | no difference |
| swing-low trail N=5 | 121 | -0.078 | -9.4 | [-19.7, +1.3] | no difference |
| ATR(1m) trail k=2 | 121 | -0.079 | -9.6 | [-19.6, +0.7] | no difference |
| R-trail arm +1R, give-back 1R | 121 | -0.082 | -9.9 | [-28.8, +9.3] | no difference |
| ATR(1m) trail k=2.5 | 121 | -0.084 | -10.1 | [-20.5, +0.5] | no difference |
| R-trail arm +1.5R, give-back 0.5R | 121 | -0.088 | -10.6 | [-32.3, +11.2] | no difference |
| ATR(1m) trail k=3 | 121 | -0.090 | -10.9 | [-22.0, +0.7] | no difference |
| EMA9 close-through exit | 121 | -0.091 | -11.0 | [-21.3, -0.3] | loses |
| R-trail arm +1.5R, give-back 0.75R | 121 | -0.097 | -11.7 | [-34.0, +11.2] | no difference |
| R-trail arm +1.5R, give-back 0.25R | 121 | -0.101 | -12.2 | [-33.1, +8.9] | no difference |
| EMA20 close-through exit | 121 | -0.111 | -13.4 | [-23.0, -3.3] | loses |
| R-trail arm +1.5R, give-back 1R | 121 | -0.140 | -16.9 | [-38.4, +5.0] | no difference |

## 7. By-year total net R

| Method | 2023 | 2024 | 2025 | 2026 |
|---|---:|---:|---:|---:|
| baseline: midpoint target (excl. open) | +2.2 (n=9) | +3.9 (n=25) | +7.5 (n=37) | -2.3 (n=49) |
| baseline: midpoint target (MOC if open) | +1.6 (n=10) | +3.9 (n=25) | +7.5 (n=37) | -2.3 (n=49) |
| ATR(1m) trail k=0.5 | +1.4 (n=10) | +0.3 (n=25) | +0.4 (n=37) | +0.2 (n=53) |
| ATR(1m) trail k=1 | +2.4 (n=10) | +2.2 (n=25) | -0.3 (n=37) | +0.5 (n=53) |
| ATR(1m) trail k=1.5 | +1.7 (n=10) | +1.5 (n=25) | -0.4 (n=37) | +0.1 (n=53) |
| ATR(1m) trail k=2 | +1.8 (n=10) | +1.1 (n=25) | +1.2 (n=37) | -2.8 (n=53) |
| ATR(1m) trail k=2.5 | +1.3 (n=10) | -0.5 (n=25) | +3.6 (n=37) | -4.1 (n=53) |
| ATR(1m) trail k=3 | +1.1 (n=10) | -1.3 (n=25) | +2.4 (n=37) | -3.1 (n=53) |
| ATR(5m) trail k=0.5 | +2.4 (n=10) | +1.8 (n=25) | +0.2 (n=37) | +1.6 (n=53) |
| ATR(5m) trail k=1 | +1.9 (n=10) | +1.3 (n=25) | -0.4 (n=37) | -1.4 (n=53) |
| ATR(5m) trail k=1.5 | +2.0 (n=10) | -1.2 (n=25) | +3.0 (n=37) | -1.6 (n=53) |
| ATR(5m) trail k=2 | +3.2 (n=10) | -2.6 (n=25) | +2.2 (n=37) | -1.0 (n=53) |
| ATR(5m) trail k=2.5 | +1.7 (n=10) | +6.1 (n=25) | +10.3 (n=37) | -2.2 (n=53) |
| ATR(5m) trail k=3 | +0.8 (n=10) | +4.9 (n=25) | +7.5 (n=37) | -6.8 (n=53) |
| R-trail arm +0.5R, give-back 0.25R | +2.9 (n=10) | +4.7 (n=25) | +7.3 (n=37) | +0.4 (n=53) |
| R-trail arm +0.5R, give-back 0.5R | +2.8 (n=10) | +4.2 (n=25) | +6.0 (n=37) | -0.1 (n=53) |
| R-trail arm +0.5R, give-back 0.75R | +2.9 (n=10) | +3.7 (n=25) | +5.5 (n=37) | -2.1 (n=53) |
| R-trail arm +0.5R, give-back 1R | +1.0 (n=10) | +7.4 (n=25) | +3.8 (n=37) | -6.9 (n=53) |
| R-trail arm +1R, give-back 0.25R | +0.3 (n=10) | +4.2 (n=25) | +0.2 (n=37) | -6.2 (n=53) |
| R-trail arm +1R, give-back 0.5R | +0.5 (n=10) | +5.4 (n=25) | +2.7 (n=37) | -7.9 (n=53) |
| R-trail arm +1R, give-back 0.75R | -0.2 (n=10) | +10.7 (n=25) | -0.2 (n=37) | -6.4 (n=53) |
| R-trail arm +1R, give-back 1R | -1.4 (n=10) | +10.4 (n=25) | -1.4 (n=37) | -10.0 (n=53) |
| R-trail arm +1.5R, give-back 0.25R | -0.8 (n=10) | +3.4 (n=25) | +2.8 (n=37) | -10.3 (n=53) |
| R-trail arm +1.5R, give-back 0.5R | -0.9 (n=10) | +4.3 (n=25) | +1.6 (n=37) | -8.1 (n=53) |
| R-trail arm +1.5R, give-back 0.75R | -1.8 (n=10) | +5.7 (n=25) | +0.8 (n=37) | -9.0 (n=53) |
| R-trail arm +1.5R, give-back 1R | -2.8 (n=10) | +6.0 (n=25) | -0.0 (n=37) | -12.7 (n=53) |
| breakeven at +0.5R (no trail) | +0.9 (n=10) | +4.6 (n=25) | +23.0 (n=37) | -5.6 (n=53) |
| breakeven at +1R (no trail) | -2.1 (n=10) | +16.1 (n=25) | +20.4 (n=37) | -6.3 (n=53) |
| swing-low trail N=5 | +1.5 (n=10) | +0.8 (n=25) | +0.4 (n=37) | -3.1 (n=53) |
| swing-low trail N=10 | +0.6 (n=10) | +2.8 (n=25) | +0.6 (n=37) | -2.7 (n=53) |
| swing-low trail N=20 | +0.9 (n=10) | +5.2 (n=25) | -1.4 (n=37) | -0.2 (n=53) |
| swing-low trail N=30 | -0.3 (n=10) | +4.7 (n=25) | +4.2 (n=37) | -2.1 (n=53) |
| EMA9 close-through exit | +1.2 (n=10) | +1.3 (n=25) | -2.6 (n=37) | -1.5 (n=53) |
| EMA20 close-through exit | +0.1 (n=10) | +0.0 (n=25) | -2.2 (n=37) | -2.0 (n=53) |
| time exit 30min after first profit | +2.4 (n=10) | +4.1 (n=25) | +1.2 (n=37) | -2.3 (n=53) |
| time exit 60min after first profit | -0.2 (n=10) | +7.3 (n=25) | +1.5 (n=37) | -1.7 (n=53) |
| time exit 120min after first profit | -3.3 (n=10) | +9.3 (n=25) | -1.1 (n=37) | -5.4 (n=53) |
| time exit 240min after first profit | -5.6 (n=10) | +9.1 (n=25) | +10.8 (n=37) | -1.2 (n=53) |

## 8. Exit-reason mix and interpretation

- **baseline: midpoint target (MOC if open)**: target 98, stop 22, MOC 1, median hold 12 min.
- **R-trail arm +0.5R, give-back 0.25R**: stop 121, MOC 4, median hold 23 min.
- **ATR(5m) trail k=2.5**: stop 124, MOC 1, median hold 41 min.
- **breakeven at +0.5R (no trail)**: stop 107, MOC 18, median hold 60 min.
- **breakeven at +1R (no trail)**: stop 95, MOC 30, median hold 103 min.

## Verdict — does holding winners longer pay?

**No. Nothing in this lane beats the midpoint once the $0.30 spread is paid, on any test that can
separate signal from noise.**

The fixed midpoint returns **PF 1.50 / +11.2R** (n=120). A handful of dynamic exits print a higher
*point estimate*:

| method | total R | PF net | note |
|---|---:|---:|---|
| breakeven at +1R (no trail) | **+28.1** | 1.45 | highest total; win rate collapses to 20% |
| breakeven at +0.5R (no trail) | +22.8 | **1.70** | highest PF; win rate 11% |
| ATR(5m) trail k=2.5 | +15.9 | 1.42 | smooth, +ve in 3 of 4 years |
| R-trail arm +0.5R, give-back 0.25R | +15.4 | 1.52 | best "real" trailing variant |
| **baseline midpoint** | **+10.6–11.2** | **1.46–1.50** | reference |

You cannot tell any of the top four apart from the baseline. On the **paired** test (identical trades),
the 90% bootstrap CI of the total-R difference **includes zero for every method**. The nominal best by
total R (breakeven +1R) is +20.7R ahead, but with CI **[−14.9, +59.3]** — the data is equally consistent
with it being 15R *worse*. The only exits that clear the noise floor are **EMA9** (Δ −11.0R, CI
[−21.3, −0.3]) and **EMA20** (Δ −13.4R, CI [−23.0, −3.3]) — both **lose significantly**. The PF
bootstrap CIs are enormous (baseline itself 1.04–2.32): n≈121 over 3.8 years simply cannot resolve PF
differences of ±0.2.

The single most credible dynamic exit is the **early R-trail (arm at +0.5R, give back 0.25R)**: PF 1.52,
+15.4R, a 74% win rate (versus 80% for the baseline), median hold 23 min, **positive in all four years**,
and the narrowest paired CI of any candidate, **[−3.9, +13.4]**. It is the only variant that looks
like "hold winners a little longer" rather than "gamble", and it is still not statistically significant.

### Why trailing fails here (mechanism)

1. **This is a reversion edge, not a trend edge.** Price sweeps the 06:00–07:00 extreme, reclaims, and
   reverts toward the middle of the range. The midpoint is the *natural destination* — where the
   reversion is complete. Beyond mid the move is close to a coin flip with fat tails. Trailing assumes
   the residual is trend continuation; mostly it is not.
2. **Give-back ≈ trend capture, and they cancel.** Most trailing variants convert the 80% win rate into
   **32–49%** (breakeven variants: 11–20%; only the tightest early R-trail holds 74%): trailing surrenders
   the reliable midpoint reversion to buy a lottery ticket on a trend. In this sample those two effects
   net to roughly zero.
3. **The spread tax does not shrink with holding time.** $0.30/oz is a *fixed* per-round-trip cost.
   Holding longer changes only the distribution of *gross* R; it cannot dilute the tax unless it adds
   gross edge, and it does not.
4. **Tight trails on 1-minute gold are noise-triggered.** 1-minute ATR is tiny relative to the range, so
   `peak − k·ATR` clears the noise band and stops the trade in a median **2–14 minutes** — before the
   move back to mid has finished. That is why most ATR(1m) settings land at PF ≈ 1.0–1.5 with 32–40% wins.
   The 5-minute ATR is smoother (ATR(5m) k=0.5 is positive in all four years, k=2.5 in three), which is
   why it is the only ATR version that survives.
5. **The breakeven variants are not "trailing winners".** They hold to the 16:00 flat-close with a free
   stop; 76–86% of trades are stopped back at entry for a −$0.30 loss and a few run all day. Higher
   variance, much lower win rate, no reliable gain.

### Bottom line

Leave the exit alone — `target = midpoint` is the right, robust choice for this setup. Trailing does not
break the strategy, it just adds variance and market exposure without adding expectancy.

Two candidates deserve a second look, both as *variants*, not proven improvements:
- **R-trail arm +0.5R / give-back 0.25R** — the best-behaved trailing rule: PF 1.52, +15.4R, 74% win,
  positive every year, narrowest paired CI [−3.9, +13.4]. If you must trail, arm early and give back little.
- **5-minute ATR trail k≈2.5** — PF 1.42, +15.9R, positive in 3 of 4 years, but it sits 2–3× longer in
  the market for the same money.

Do not deploy either on this edge until it can be shown to move the paired CI off zero on a larger
sample. The fixed midpoint is not leaving money on the table in any way this data can detect.

*Caveats: per-year samples are small (2023 n≈10 → unreliable; 2026 n=53). 2026 is the weak year for the
baseline (−2.3R) and trailing does not fix it — most variants are more negative in 2026. All n here are
≥120 overall, so the headline CIs are the binding constraint, not n<40.*

---

*Method notes.* `ATR(1m)` = Wilder ATR14 on 1-minute bars; `ATR(5m)` = Wilder ATR14 on 5-minute bars of the last completed bucket. Trail is `max(initial stop, extreme − k·ATR)` (shorts mirrored) so it never loosens. `R-trail` arms only after +x R and then trails y R behind the extreme. `swing-low N` = lowest low of the last N one-minute bars (highest high for shorts). `EMA9/20` exit on the first close back through the average. `time` exits N minutes after the trade first becomes profitable (close beyond entry). All methods keep the 0.50R hard stop and flatten at the 16:00 session close.
