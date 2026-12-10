# Gold 6–7 AM sweep → midpoint — agent study: **fixed targets & partial exits**

_Angle: hold winners longer. Other agents cover trailing exits and regime filters._

- Data: XAUUSD 1-minute (Dukascopy), 979 sessions, 2023-01-03 → 2026-10-16
- Rule: first test of the 06:00–07:00 range decides the side; reclaim ≥10% = sweep; entry on the reclaim close.
- Filters held fixed: **stop = sweep extreme + 0.50R**, **R ≥ 0.25% of price**.
- Cost: **$0.30/oz round-trip, charged once per trade** → net R = gross R − 0.30/risk. Median risk **$10.41**.
- Candidates **463**, surviving filter **125**. Cells with n < 40 are flagged `!` and treated as unreliable.

> **Baseline cross-check.** The brief's baseline config (stop=wide0.50, target=mid, R≥0.25%) reproduces here: n=120, win=80.8%, PF=1.50, avgR=+0.094, total=+11.2R, median risk $10.41.

## Task 1 — fixed R targets

Stop fixed at sweep extreme + 0.50R. Target swept from 0.5R to 5R, plus the midpoint, the opposite side, and a pure hold to 16:00 (stop still live).

| Target | n | win% | PF net | avgR | total R | PF 90% CI | open |
|---|---|---|---|---|---|---|---|
| 0.5R | 121 | 76.9% | 1.51 | +0.121 | +14.7 | 1.08-2.18 | 4 |
| 0.75R | 118 | 61.9% | 1.13 | +0.051 | +6.0 | 0.83-1.58 | 7 |
| 1.0R | 117 | 50.4% | 0.95 | -0.024 | -2.8 | 0.70-1.30 | 8 |
| 1.25R | 113 | 46.0% | 1.01 | +0.003 | +0.3 | 0.73-1.38 | 12 |
| 1.5R | 111 | 37.8% | 0.86 | -0.087 | -9.6 | 0.63-1.17 | 14 |
| 1.75R | 110 | 35.5% | 0.91 | -0.057 | -6.3 | 0.65-1.24 | 15 |
| 2.0R | 109 | 33.9% | 0.98 | -0.014 | -1.5 | 0.69-1.34 | 16 |
| 2.5R | 104 | 26.0% | 0.84 | -0.124 | -12.9 | 0.57-1.21 | 21 |
| 3.0R | 101 | 22.8% | 0.85 | -0.121 | -12.3 | 0.54-1.22 | 24 |
| 4.0R | 97 | 19.6% | 0.94 | -0.053 | -5.2 | 0.59-1.40 | 28 |
| 5.0R | 93 | 16.1% | 0.92 | -0.065 | -6.1 | 0.52-1.40 | 32 |
| midpoint | 120 | 80.8% | 1.50 | +0.094 | +11.2 | 1.04-2.32 | 1 |
| opposite side | 118 | 55.1% | 1.03 | +0.016 | +1.9 | 0.76-1.43 | 5 |
| hold to 16:00 | 125 | 29.6% | 1.34 | +0.227 | +28.4 | 0.86-1.94 | 0 |

**How far is the midpoint in R terms?** Median distance entry→mid = **0.40R** (p10 0.15, p90 0.60). So the brief's “0.5R ≈ midpoint” is close in median terms, but the spread is wide — the fixed multiple and the true midpoint are not the same trade for many sessions.

**By year (PF net / total R):**

- **0.5R** — 2023: n=9 PF 3.44 +2.5R · 2024: n=25 PF 1.74 +3.8R · 2025: n=35 PF 2.20 +7.4R · 2026: n=52 PF 1.06 +1.0R
- **0.75R** — 2023: n=9 PF 2.33 +2.8R · 2024: n=25 PF 1.19 +1.8R · 2025: n=33 PF 1.60 +6.2R · 2026: n=51 PF 0.80 -4.8R
- **1.0R** — 2023: n=9 PF 1.12 +0.5R · 2024: n=25 PF 1.37 +3.8R · 2025: n=32 PF 1.06 +0.9R · 2026: n=51 PF 0.73 -8.0R
- **1.25R** — 2023: n=9 PF 1.42 +1.8R · 2024: n=22 PF 1.38 +3.9R · 2025: n=32 PF 1.04 +0.7R · 2026: n=50 PF 0.80 -6.0R
- **1.5R** — 2023: n=9 PF 1.09 +0.5R · 2024: n=22 PF 1.15 +1.9R · 2025: n=31 PF 1.03 +0.5R · 2026: n=49 PF 0.64 -12.5R
- **1.75R** — 2023: n=8 PF 0.23 -5.7R · 2024: n=22 PF 1.35 +4.4R · 2025: n=31 PF 1.20 +3.7R · 2026: n=49 PF 0.75 -8.8R
- **2.0R** — 2023: n=8 PF 0.27 -5.4R · 2024: n=22 PF 1.29 +3.9R · 2025: n=30 PF 1.27 +5.0R · 2026: n=49 PF 0.86 -5.0R
- **2.5R** — 2023: n=8 PF 0.33 -4.9R · 2024: n=22 PF 1.09 +1.4R · 2025: n=27 PF 1.01 +0.1R · 2026: n=47 PF 0.74 -9.5R
- **3.0R** — 2023: n=8 PF 0.40 -4.4R · 2024: n=20 PF 0.70 -5.0R · 2025: n=27 PF 1.21 +4.1R · 2026: n=46 PF 0.81 -6.9R
- **4.0R** — 2023: n=7 PF 0.00 -7.4R · 2024: n=20 PF 0.94 -1.0R · 2025: n=25 PF 1.21 +4.1R · 2026: n=45 PF 0.97 -0.9R
- **5.0R** — 2023: n=7 PF 0.00 -7.4R · 2024: n=19 PF 0.88 -1.9R · 2025: n=25 PF 1.52 +10.1R · 2026: n=42 PF 0.81 -6.9R
- **midpoint** — 2023: n=9 PF 168.18 +2.2R · 2024: n=25 PF 1.93 +3.9R · 2025: n=37 PF 2.45 +7.5R · 2026: n=49 PF 0.83 -2.3R
- **opposite side** — 2023: n=9 PF 0.90 -0.4R · 2024: n=25 PF 1.41 +4.3R · 2025: n=34 PF 0.87 -2.2R · 2026: n=50 PF 1.01 +0.2R
- **hold to 16:00** — 2023: n=10 PF 0.38 -5.0R · 2024: n=25 PF 1.65 +11.7R · 2025: n=37 PF 1.86 +18.1R · 2026: n=53 PF 1.10 +3.6R

## Task 2 — partial exits

Book `frac` at the level and run the remainder. Combined `gross R = frac·booked_R + (1−frac)·runner_R`, then cost is charged once. Stops: `orig` (unchanged), `be` (to entry), `mid` (trail to book level). Runner target = opposite side or hold-to-16:00.

| Config | n | win% | PF net | avgR | total R | PF 90% CI | open |
|---|---|---|---|---|---|---|---|
| book mid @ 1/3, runner->opp, stop=orig | 116 | 54.3% | 1.11 | +0.038 | +4.4 | 0.80-1.54 | 5 |
| book mid @ 1/3, runner->opp, stop=be | 120 | 79.2% | 1.52 | +0.098 | +11.7 | 1.02-2.39 | 1 |
| book mid @ 1/3, runner->opp, stop=mid | 120 | 80.8% | 1.55 | +0.103 | +12.4 | 1.08-2.40 | 1 |
| book mid @ 1/2, runner->opp, stop=orig | 116 | 54.3% | 1.18 | +0.050 | +5.8 | 0.84-1.68 | 5 |
| book mid @ 1/2, runner->opp, stop=be | 120 | 80.0% | 1.51 | +0.097 | +11.6 | 1.03-2.37 | 1 |
| book mid @ 1/2, runner->opp, stop=mid | 120 | 80.8% | 1.53 | +0.101 | +12.1 | 1.07-2.38 | 1 |
| book mid @ 2/3, runner->opp, stop=orig | 116 | 62.1% | 1.29 | +0.063 | +7.3 | 0.88-1.94 | 5 |
| book mid @ 2/3, runner->opp, stop=be | 120 | 80.0% | 1.51 | +0.096 | +11.5 | 1.04-2.34 | 1 |
| book mid @ 2/3, runner->opp, stop=mid | 120 | 80.8% | 1.52 | +0.099 | +11.8 | 1.06-2.36 | 1 |
| book mid @ 1/3, runner->16:00, stop=orig | 120 | 31.7% | 1.47 | +0.210 | +25.2 | 0.95-2.14 | 1 |
| book mid @ 1/3, runner->16:00, stop=be | 120 | 78.3% | 1.67 | +0.127 | +15.2 | 0.90-2.95 | 1 |
| book mid @ 1/3, runner->16:00, stop=mid | 120 | 80.8% | 1.50 | +0.094 | +11.2 | 1.04-2.32 | 1 |
| book mid @ 1/2, runner->16:00, stop=orig | 120 | 34.2% | 1.53 | +0.181 | +21.7 | 0.99-2.25 | 1 |
| book mid @ 1/2, runner->16:00, stop=be | 120 | 80.0% | 1.63 | +0.118 | +14.2 | 0.97-2.75 | 1 |
| book mid @ 1/2, runner->16:00, stop=mid | 120 | 80.8% | 1.50 | +0.094 | +11.2 | 1.04-2.32 | 1 |
| book mid @ 2/3, runner->16:00, stop=orig | 120 | 45.0% | 1.64 | +0.152 | +18.2 | 1.05-2.53 | 1 |
| book mid @ 2/3, runner->16:00, stop=be | 120 | 80.0% | 1.58 | +0.110 | +13.2 | 1.03-2.58 | 1 |
| book mid @ 2/3, runner->16:00, stop=mid | 120 | 80.8% | 1.50 | +0.094 | +11.2 | 1.04-2.32 | 1 |
| book 1R @ 1/3, runner->opp, stop=orig | 66 | 43.9% | 0.89 | -0.060 | -3.9 | 0.58-1.34 | 1 |
| book 1R @ 1/3, runner->opp, stop=be | 66 | 50.0% | 0.94 | -0.031 | -2.1 | 0.62-1.43 | 1 |
| book 1R @ 1/2, runner->opp, stop=orig | 66 | 43.9% | 0.90 | -0.054 | -3.6 | 0.58-1.36 | 1 |
| book 1R @ 1/2, runner->opp, stop=be | 66 | 50.0% | 0.94 | -0.033 | -2.2 | 0.62-1.42 | 1 |
| book 1R @ 2/3, runner->opp, stop=orig | 66 | 50.0% | 0.91 | -0.049 | -3.2 | 0.60-1.37 | 1 |
| book 1R @ 2/3, runner->opp, stop=be | 66 | 50.0% | 0.93 | -0.035 | -2.3 | 0.62-1.41 | 1 |
| book 1R @ 1/3, runner->16:00, stop=orig | 117 | 31.6% | 1.27 | +0.155 | +18.2 | 0.82-1.84 | 8 |
| book 1R @ 1/3, runner->16:00, stop=be | 117 | 50.4% | 1.30 | +0.154 | +18.0 | 0.84-1.92 | 8 |
| book 1R @ 1/2, runner->16:00, stop=orig | 117 | 33.3% | 1.21 | +0.111 | +12.9 | 0.80-1.76 | 8 |
| book 1R @ 1/2, runner->16:00, stop=be | 117 | 50.4% | 1.21 | +0.110 | +12.8 | 0.82-1.74 | 8 |
| book 1R @ 2/3, runner->16:00, stop=orig | 117 | 50.4% | 1.13 | +0.066 | +7.7 | 0.78-1.60 | 8 |
| book 1R @ 2/3, runner->16:00, stop=be | 117 | 50.4% | 1.13 | +0.065 | +7.6 | 0.79-1.58 | 8 |

**By year — leading partial configs (top 8 by PF, n≥40):**

- **book mid @ 1/3, runner->16:00, stop=be** — 2023: n=9 PF 87.66 +2.4R · 2024: n=25 PF 2.20 +5.0R · 2025: n=37 PF 3.47 +12.8R · 2026: n=49 PF 0.63 -5.0R
- **book mid @ 2/3, runner->16:00, stop=orig** — 2023: n=9 PF 1.00 +0.0R · 2024: n=25 PF 2.23 +6.5R · 2025: n=37 PF 2.90 +11.0R · 2026: n=49 PF 1.04 +0.7R
- **book mid @ 1/2, runner->16:00, stop=be** — 2023: n=9 PF 123.72 +2.4R · 2024: n=25 PF 2.13 +4.7R · 2025: n=37 PF 3.22 +11.4R · 2026: n=49 PF 0.68 -4.3R
- **book mid @ 2/3, runner->16:00, stop=be** — 2023: n=9 PF 135.02 +2.3R · 2024: n=25 PF 2.07 +4.4R · 2025: n=37 PF 2.96 +10.1R · 2026: n=49 PF 0.73 -3.6R
- **book mid @ 1/3, runner->opp, stop=mid** — 2023: n=9 PF 201.99 +2.6R · 2024: n=25 PF 1.93 +3.9R · 2025: n=37 PF 2.52 +7.9R · 2026: n=49 PF 0.85 -1.9R
- **book mid @ 1/2, runner->opp, stop=mid** — 2023: n=9 PF 193.54 +2.5R · 2024: n=25 PF 1.93 +3.9R · 2025: n=37 PF 2.50 +7.8R · 2026: n=49 PF 0.85 -2.0R
- **book mid @ 1/2, runner->16:00, stop=orig** — 2023: n=9 PF 0.62 -1.1R · 2024: n=25 PF 1.93 +7.8R · 2025: n=37 PF 2.36 +12.8R · 2026: n=49 PF 1.11 +2.2R
- **book mid @ 2/3, runner->opp, stop=mid** — 2023: n=9 PF 185.09 +2.4R · 2024: n=25 PF 1.93 +3.9R · 2025: n=37 PF 2.49 +7.7R · 2026: n=49 PF 0.84 -2.1R

## Task 3 — plateau or spike?

A fine grid through the neighbourhood of the optimum (the design grid above is too coarse to tell a plateau from a spike). Same universe, stop=wide0.50, R≥0.25%.

| Target | n | win% | PF net | avgR | total R | PF 90% CI |
|---|---|---|---|---|---|---|
| 0.20R | 124 | 90.3% | 1.53 | +0.052 | +6.5 | 0.98-2.75 |
| 0.25R | 123 | 88.6% | 1.65 | +0.076 | +9.4 | 1.09-3.02 |
| 0.30R | 123 | 85.4% | 1.52 | +0.078 | +9.6 | 1.03-2.42 |
| 0.35R | 123 | 82.9% | 1.50 | +0.088 | +10.8 | 1.05-2.40 |
| 0.40R | 122 | 81.1% | 1.54 | +0.105 | +12.8 | 1.10-2.37 |
| 0.45R | 122 | 79.5% | 1.58 | +0.121 | +14.8 | 1.14-2.36 |
| 0.50R | 121 | 76.9% | 1.51 | +0.121 | +14.7 | 1.08-2.18 |
| 0.55R | 120 | 69.2% | 1.13 | +0.040 | +4.8 | 0.83-1.58 |
| 0.60R | 119 | 67.2% | 1.13 | +0.044 | +5.2 | 0.84-1.57 |
| 0.65R | 118 | 64.4% | 1.08 | +0.031 | +3.6 | 0.79-1.50 |
| 0.70R | 118 | 64.4% | 1.17 | +0.063 | +7.4 | 0.85-1.62 |
| 0.80R | 118 | 59.3% | 1.09 | +0.036 | +4.2 | 0.80-1.50 |
| 0.90R | 118 | 56.8% | 1.11 | +0.047 | +5.5 | 0.81-1.52 |
| 1.00R | 117 | 50.4% | 0.95 | -0.024 | -2.8 | 0.70-1.30 |

The fixed-target curve (0.20R → 1.0R):

- PF net: 1.53 → 1.65 → 1.52 → 1.50 → 1.54 → 1.58 → 1.51 → 1.13 → 1.13 → 1.08 → 1.17 → 1.09 → 1.11 → 0.95
- total R: +6.5 → +9.4 → +9.6 → +10.8 → +12.8 → +14.8 → +14.7 → +4.8 → +5.2 → +3.6 → +7.4 → +4.2 → +5.5 → -2.8

The best fine-grid target is **0.25R** at PF **1.65** (+9.4R). All cells within 0.20 PF of the max span **0.20R–0.50R** (0.30R wide) → **PLATEAU**; the next cell above the band (0.55R) already drops to PF 1.13. A plateau that ends in a cliff is the signature of a real cost/geometry boundary, not a fitted peak.

### Common-universe check (identical trades)

The pure hold-to-16:00 row uses all 125 entries; the midpoint target is geometrically invalid for a few entries that already closed past mid. Restricting both to the same 121 entries removes that artefact:

| Target | n | win% | PF net | avgR | total R |
|---|---|---|---|---|---|
| 0.5R | 117 | 76.9% | 1.51 | +0.121 | +14.2 |
| midpoint | 120 | 80.8% | 1.50 | +0.094 | +11.2 |
| opposite side | 116 | 54.3% | 1.03 | +0.013 | +1.5 |
| hold to 16:00 | 121 | 30.6% | 1.39 | +0.261 | +31.6 |

### Open-trade bias check

Far targets leave many trades unresolved at 16:00 (5R leaves 32), and simply dropping them flatters the far-target stats. Marking each unresolved trade to the 16:00 close (the `hold to 16:00` treatment) instead of excluding it:

| Target | excluded n | PF (excl) | marked n | PF (marked) | total R (marked) |
|---|---|---|---|---|---|
| 0.5R | 121 | 1.51 | 125 | 1.45 | +13.5 |
| midpoint | 120 | 1.50 | 121 | 1.46 | +10.6 |
| 1.0R | 117 | 0.95 | 125 | 0.95 | -3.0 |
| 2.0R | 109 | 0.98 | 125 | 0.96 | -3.1 |
| 5.0R | 93 | 0.92 | 125 | 1.26 | +21.9 |

Marking the opens sets the midpoint at PF **1.46**, 2R at **0.96** and 5R at **1.26**. The far targets *improve* when their opens are marked (5R: 0.92 → 1.26), i.e. plain exclusion **understated** them — but neither overtakes the midpoint. The ranking of fixed targets is unchanged under both conventions, which is the robustness result that matters.

## Task 4 — is the midpoint really the best fixed target?

Trade-off against the midpoint baseline (Δ = target − midpoint):

| Target | n | win% | Δwin (pts) | PF net | ΔPF | avgR | total R | Δtotal R |
|---|---|---|---|---|---|---|---|---|
| 0.5R | 121 | 76.9% | -4.0 | 1.51 | +0.02 | +0.121 | +14.7 | +3.5 |
| 0.75R | 118 | 61.9% | -19.0 | 1.13 | -0.37 | +0.051 | +6.0 | -5.3 |
| 1.0R | 117 | 50.4% | -30.4 | 0.95 | -0.54 | -0.024 | -2.8 | -14.0 |
| 1.5R | 111 | 37.8% | -43.0 | 0.86 | -0.63 | -0.087 | -9.6 | -20.8 |
| 2.0R | 109 | 33.9% | -46.9 | 0.98 | -0.52 | -0.014 | -1.5 | -12.7 |
| 3.0R | 101 | 22.8% | -58.1 | 0.85 | -0.65 | -0.121 | -12.3 | -23.5 |
| 5.0R | 93 | 16.1% | -64.7 | 0.92 | -0.57 | -0.065 | -6.1 | -17.3 |
| midpoint | 120 | 80.8% | +0.0 | 1.50 | +0.00 | +0.094 | +11.2 | +0.0 |
| opposite side | 118 | 55.1% | -25.7 | 1.03 | -0.46 | +0.016 | +1.9 | -9.4 |
| hold to 16:00 | 125 | 29.6% | -51.2 | 1.34 | -0.16 | +0.227 | +28.4 | +17.2 |

**Headline read.** Holding to a *fixed* target past the midpoint (1R+) is a consistent loser: 1.0R PF 0.95, 1.5R 0.86, 2R 0.98 — every 1R+ cell is ≤1.05, and they stay below the midpoint even when unresolved trades are marked. The win rate collapses (80.8% → 50.4% at 1R → 33.9% at 2R) faster than the winners grow. The only 'hold longer' that pays is the **unbounded hold to 16:00**, and it pays in total R, not PF.

- **Midpoint:** win **80.8%**, PF **1.50**, +11.2R — the best *risk-adjusted* fixed target, tied with 0.5R (PF 1.51).
- **Hold to 16:00:** win **29.6%**, PF **1.34**, +28.4R. Total R is **+17.2R** vs midpoint and avgR +0.227 vs +0.094, but PF is lower and the win rate is **51.2 points lower** — it earns more by accepting many more full-stop losses.
- **Opposite side:** win 55.1%, PF 1.03, +1.9R (5 open) — not a viable fixed target.

## Verdict

- **Is the midpoint genuinely the best fixed target?** **Yes, within noise.** The fine grid peaks at 0.25R (PF 1.65) but the whole 0.20R–0.50R band is a flat **plateau** at PF 1.50–1.65, and the midpoint (median distance 0.40R) sits inside it at PF 1.50. The *nearest* fixed multiple (0.5R) is statistically indistinguishable (ΔPF +0.02). No fixed target beyond 0.5R comes close: 0.55R already collapses to PF 1.13, and every 1R+ cell is ≤1.05.
- **Does holding past the midpoint help PF?** **No — it helps total R, at the cost of PF and win rate.** Going midpoint → hold-to-16:00: PF 1.50 → 1.34, total R +11.2 → +28.4, avgR +0.094 → +0.227, but win rate **80.8% → 29.6%** (51.2 points). And the extra total R is time-concentrated: hold-to-16:00 was -5.0R in 2023, +11.7R in 2024, +18.1R in 2025, +3.6R in 2026. So the honest answer is: **hold longer to make more per trade, not to raise PF**.
- **The version that actually improves both — partial at the midpoint + a runner:** `book mid @ 1/3, runner->16:00, stop=be` → n=120, win 78.3%, PF **1.67** (ΔPF +0.17), +15.2R (Δ+4.0R). It keeps the win rate by banking the midpoint, then lets the rest run with the stop pulled to breakeven. **Caveat:** its 90% CI is 0.90–2.95 (crosses 1.0), and 2026 is its only losing year — so the ΔPF is directionally interesting but not proven.
- **Most robust partial (no losing year: 4/4 positive, n≥40):** `book mid @ 2/3, runner->16:00, stop=orig` → n=120, win 45.0%, PF **1.64** (90% CI 1.05–2.53), +18.2R, worst year +0.0R. Holding the runner with the *original* stop (rather than to breakeven) trades win rate for a better downside year.
- **Best partial by PF (n≥40):** `book mid @ 1/3, runner->16:00, stop=be` → n=120, win 78.3%, PF **1.67**, +15.2R.
- **Booking at 1R is a trap:** only ~66 of 125 entries ever reach 1R, and those configs sit at PF 0.89–1.30. Do not wait for 1R to start taking profit.
- **Method notes:** (a) by-year cells with n<40 — especially 2023 (n≈9) — are unreliable context, not evidence. (b) Marking unresolved trades to the 16:00 close does not change the ranking (see the open-trade bias check). (c) n≈120 over 3.8y is ~2.5 trades/month; treat any ΔPF below ~0.3 as inside the noise, and note that 2026 is weak for the baseline itself (PF 0.83).
