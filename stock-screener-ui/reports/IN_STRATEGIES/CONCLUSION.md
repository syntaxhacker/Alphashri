# NIFTY 50 — honest research conclusion (waves W0–W14)

**Bottom line: no durable *directional* edge was found — on NIFTY intraday (W0–W9), on NIFTY
swing/HTF timing (W10), or in cross-sectional equity selection (W11). The one genuine edge is the
*variance risk premium* (W12): insurance is systematically overpriced — real, regime-stable and
cost-survivable, but with a ruinous tail that this data cannot safely hedge. W13 (seasonality) and
W14 (intraday survivors re-ranking) add no new durable directional edge; W14 shows the only
positive-expectancy intraday structure is a short-bias hold-to-close that harvests NIFTY's negative
open→close drift — real historically but decayed and too thin at retail cost.**

Revision note: W9–W12 extend the campaign beyond intraday (W9 diagnosis, W10 HTF→LTF, W11
cross-sectional, W12 variance risk premium). See the sections at the end.

**Original intraday conclusion: no durable intraday edge was found on NIFTY 50.**

Across 8 waves, ~1,600+ configurations, and 36 logged concepts, **zero** results passed the full
honest gate. Two candidates cleared the *economic* gate; both failed the *multiple-testing* gate.

---

## The synthesis

> **NIFTY intraday has predictable VOLATILITY but not predictable DIRECTION — not at ~9 index-point
> round-trip cost.**

Every reproducible, statistically-verified regularity the campaign found is volatility/geometry,
never direction:

| finding | evidence | tradeable? |
|---|---|---|
| High India-VIX-open days → **3.09×** the range of low-VIX days, fewer VWAP crosses/100pt | H8: d=1.13, p=1e-4, same sign all regimes | ✗ VIX adds nothing as a strategy filter (W6-04) |
| New highs on **falling** volume pull back to VWAP within 30 bars | H9: 64.4% vs 47.7% on rising volume (real-volume window only) | ✗ highs grind on and stop you out first (PF 0.37) |
| **Sweeps drift *with* the move**, not against it | W6-03: +24→+70 pts forward, all three regimes | ✗ drift is smaller than cost; falsifies the ICT premise |
| Morning-only gross edge in momentum | W1-05 | ✗ erased by cost |

Meanwhile **every directional rule** — ORB, VWAP, ICT/SMC, breakout, momentum, gap, swing
structure — failed in **all three regimes**, and most had **no gross edge at all** (so cost was not
the only problem).

---

## The gate (stated up front, applied uniformly)

A result only counts if **all** of these hold:

1. Market entries only (no limit-entry fills) — the NQ-run lesson.
2. Stop checked before target within a bar; gap-through stops fill at the bar **OPEN**.
3. No profit exit on the same bar as entry.
4. Real Indian F&O costs via `backtest/costs.py` (NIFTY lot 65, ~8.9 index pts round-trip).
5. Net **> 0 in IS (2025-01→2026-10) AND OOS (2022-01→2024-06)**.
6. Positive in **tradeable points at fixed risk** (the variable-denominator trap).
7. Placebo (matched frequency) ≈ 0.
8. Cost-positive with headroom.
9. Better than the **best-of-search null** for the number of configs tried.

Rule 9 was added mid-campaign and is what killed the survivors.

---

## Data (final)

| split | coverage | source |
|---|---|---|
| IS | 2025-01 → 2026-10 | Upstox V3 |
| OOS | 2022-01 → 2024-06 | Upstox V3 |
| **OOS2 (third regime)** | **2017-07 → 2021-12** | local `nifty_options` cache — validated vs Upstox (mean \|Δ\| 0.05–0.10 pt) |
| HOLDOUT | 2024-07 → 2024-12 (run once, W5-01) | Upstox V3 |
| India VIX | 5m 2017→2026 + daily 2008→2026 | local cache / yfinance |
| Real NIFTY volume | 2025-07 → 2026-09 only | local cache |

The pre-2022 intraday "gap" was **not** actually a gap — the local cache had it all along, and it
became the campaign's genuine third regime.

---

## The four audit layers that removed false positives

1. **Variable-denominator metric trap.** With per-trade risk, `mean(net/risk) ≠ mean(net)/mean(risk)`.
   A strategy can show avgR > 0 while net points are **negative** (W1-03: IS avgR +0.031, net −237 pts;
   also caught in W6-03 and W7-03). Fixed: measure everything in **raw points at fixed risk**.
2. **Multiple-testing search-size trap.** Expected best-of-search under the null was +0.47…+0.78R for
   these sample sizes; the observed edges sat *below* that. Random filters cleared the same bar at
   p≈0.145 (W2-06) and p≈0.009 (W5-02). Bonferroni joint adjustments = **1.0** in both cases.
3. **Stop-simulation convention trap.** The incumbent engine simulated one fixed median stop for all
   trades while reporting R against per-trade ATR — flattering IS by ~3× (W4-02, W4-01).
4. **Look-ahead partition trap.** W7-02's "gap reversal" (range-hold closes in gap direction 13% vs
   77%, z=−13) was a partition of the outcome path — the label is computed from rest-of-day closes
   (W8-01). The causal version loses in all 9 cells.

---

## The two candidates, and why they failed

| candidate | economics (IS / OOS net pts) | independent engine | holdout (2024 H2) | multiple-testing |
|---|---|---|---|---|
| drive15_long_hold (W1-07) | +252.8 / +598.1 | IS magnitude not reproduced (fixed-stop artifact); OOS survives | n=11, +49.3, t=0.10 | likely false positive (W2-06: p=0.145) |
| momo-combo (W1-06) | +279.9 / +598.2 | **reproduced EXACTLY** | n=4, +102.4, t=0.9 | likely false positive (W5-02: p=0.0093, Bonferroni 1.0) |

---

## Structural findings worth keeping

- **Cost dominates.** ~8.9 pts round-trip is 20–30% of a 30–40pt stop. Tight-stop families died on
  cost alone; but most directional families had no gross edge either.
- **Sweeps continue, they don't reverse.** The core ICT premise is measurably wrong on NIFTY.
- **NQ edges do not port.** Breakout-at-close (the NQ winner), long-bias, and trailing exits all
  failed. Trailing stops gap-fill 12–48% of the time and lose.
- **The morning-continuation family does not generalise.** 0/48 hold-to-close morning variants are
  both-regime positive (W2-03); W1-07's filters are load-bearing (specific or overfit).
- **VIX ≠ ATR.** Correlation with ATR percentile only 0.06–0.18; VIX is a different proxy, not a
  better one.
- **The deep dive's most intuitive hypothesis (H10) reversed** under a 10k-permutation test: a large
  first-hour range share predicts a close *inside* the range (the first hour sets the extremes).

---

## What would change the answer

- A longer independent block (≥1 year) for a rare-setup candidate — the holdout needs ~a full year to
  reach n≥10 on these setups.
- A lower-cost execution venue (index futures with tighter spreads, or maker-style entries).
- A fundamentally different signal class.

**What will not:** adding more intraday variants of the failed families. This campaign documented the
false-positive machinery four separate times; more variants only feed it.

---

## Extension: W9–W12 (beyond intraday)

### W9 — why the intraday campaign was negative
Not a bug. (1) The repo cost model is *correct for the cash-equity paper bot* but overstates a NIFTY
**futures** round trip by 1.71× (8.48 vs 4.96 pts) — real, but non-decisive. (2) 5m stop-before-target
resolution is **not** the cause — a 1-minute intrabar walk changes net <2%. (3) The cause is **~zero
gross edge** plus win rates sitting just below the payoff-implied break-even `p* = SL/(TP+SL)`.
→ `W9_DIAG_WHY_NEGATIVE.md`

### W10 — HTF bias → LTF entry ("capture larger moves")
0/54 configs pass all three regimes. Decomposition shows it is **long beta, not alpha**: an unfiltered
always-long beats the filtered pullback; the short side **loses** (−40,116 pts); a 19-year
single-position daily long earns +14,222 vs **buy-and-hold +18,652**. The tight-stop variant's win
rate collapses to 5–8% and it loses to buy-and-hold in 2/3 windows. → `W10_HTF_LTF.md`

### W11 — cross-sectional equity momentum
115 NSE names, 2014–2026. On the broad panel, 12-1 momentum long-only excess over the equal-weight
universe is **+7.0%/yr (t=2.44)**, beats a 200-draw placebo by 2×, and passes all three windows. But it
**collapses on any tradeable liquid universe** (top-30 −0.4%, top-50 +2.7%, top-100 +5.5%) — a
**liquidity + survivorship artifact**, and a bull-month beta at that. REJECT. → `W11_CROSS_SECTIONAL.md`

### W12 — variance risk premium (the one real edge)
INDIAVIX vs realised NIFTY vol, 2017–2026. The premium is **+2.0 to +2.7 vol-points in every regime**
(monthly t = 2.4–4.8), 9/10 years, ~15× cost margin. But naive monthly short-variance has Sharpe
**0.32** and a max drawdown equal to its **entire** cumulative P&L — one month (2020-03, −111.9 vp)
costs 104 months of premium. A causal "sell only when VIX < its 1-year median" filter lifts Sharpe to
2.39 (stable 2.12/4.47/1.36), but its whole benefit is dodging the crash. The edge is real; **safe
harvesting needs historical option chains we don't have**. → `W12_VRP.md`

### W13 — calendar seasonality
NIFTY daily 2007–2026. Turn-of-month is **+12.5 bps/day** (t=2.64, permutation p=0.45 %) but is dead
2015–2020 (t=0.09) and is long-beta; month-of-year is noise (p=22.6 %); day-of-week nothing.
No durable edge. → ledger `W13-01`

### W14 — which intraday strategies survive? (expectancy re-ranking at correct cost)
6 setup families × 6 exit structures (36 cfg) at the **correct futures cost (5.46 pts)**: **0/36**
positive in all three regimes. Every family sits at or just below its payoff-implied break-even
(1:1 win 51–52 % vs ≈58 % needed; R:R 2–3 arms win 28–37 % vs ≈29–30 % needed) → ~zero gross edge.
The **only** intraday structure positive in all three regimes is **short-biased, held to the close**,
harvesting NIFTY's **negative open→close drift** (−5.7 / −6.4 / −11.5 pts/day):
net **+0.8 / +4.4 / +3.4** pts/trade for the best config (09:20→15:15, 40-pt stop). But it is
**not significant in the recent regime** (trade t ≤ 1.6; sign-permutation p = 0.22 IS / 0.12 OOS /
0.0001 OOS2), and its complement — the **overnight long** (net +11.7 / +12.9 in OOS/OOS2, t 4.2 / 7.7)
— is dead in IS. Both legs were real and sizeable through ~2024 and have decayed in 2025–26; at
retail cost the drift edge is ≈ 0. → `W14_INTRADAY_SURVIVORS.md`

### W15 — what actually works on NIFTY?
19 years of daily ^NSEI. **Buy & hold = +9.22 %/yr, Sharpe 0.53, 60 % max DD.** Return decomposition:
**overnight (close→open) = +10.3 pts/day (t=9.3); intraday (open→close) = −6.4 pts/day (t=−4.2)** —
all return accrues overnight. But the overnight-only trade (gross Sharpe 2.55) nets only **+6.5 %/yr
at the real 5.46-pt cost (Sharpe 0.73) — worse than holding — and is dead in 2025–26**. So the
overnight effect is real but is a cost-arbitrage fact, not a free lunch. **Everything that works on
NIFTY is a risk premium (equity beta; and the W12 variance premium), never a prediction.**
→ addendum in `W14_INTRADAY_SURVIVORS.md`

### W16 — can NIFTY **options** be profitable?
The direct follow-up to W12 (the VRP). **Both brokers serve only *live* contracts — expired-option
history is unavailable (Upstox past-expiry chain `[]`; Fyers expired symbols all `422`)** → no true
multi-year option backtest is possible from this environment.
A calibrated parametric backtest (weekly, 2017–2026, n=479, real VIX + real NIFTY settles incl. the
2020 crash) says **premium selling is positive in every calibration**, and **defined-risk structures
dominate**: condor ±1σ/±2σ **+35 pts/cycle, Sharpe 2.7, win 83%, worst −408** (vs straddle Sharpe
0.89). The measured edge is the VRP (**IV sold 15.79 % vs realised 14.22 %, +1.57 vp**).
**But validation against ~95 real SEP-2026 snapshots shows the model over-prices the ATM straddle by
~7 %** (true ATM ≈ 0.90×VIX) and the real skew is steeper — and the optimistic case implies
**132 %/yr every year, which is not real** (the smile double-counts). **Credible anchor = flat-smile
condor: +15 pts/cycle, Sharpe ~1.1, ~+39 %/yr on realistic capital**, break-even ≈ 0.80×VIX.
→ `W16_OPTIONS.md`. **Options are the most promising thread found, but the environment cannot settle
it; the next step is forward recording + paper trading, not more fitting.**

### Revised "what would change the answer"
- **Multi-year NIFTY option chains** (expired contracts) → to *settle* the W16 short-vol program with
  real fills. Neither Upstox nor Fyers provides them; a bhavcopy/vendor source would.
- A point-in-time universe including delisted names → to settle whether W11's residual (top-100)
  momentum is real.
- **What will not:** more directional index variants (W9/W10) or more cross-sectional equity variants (W11).

---

## Reproducibility

- Ledger (source of truth): `/tmp/opencode_in/MUSE_LOG_IN.md` — 54 rows, one per concept (W0–W16).
- Engine: `/tmp/opencode_in/honest_engine.py`; independent re-implementation:
  `agent_code/agent_W402_indep_engine.py`.
- All scripts + index: `reports/IN_STRATEGIES/agent_code/` (`INDEX.md`).
- Showcase (auto-generated from the ledger): `reports/IN_STRATEGIES/SHOWCASE.html`
  (`python /tmp/opencode_in/generate_showcase.py`).
- Deep dive: `reports/IN_STRATEGIES/DEEPDIVE_DAYS.md`.
- Data splits: `/tmp/opencode_in/nifty_5m_{IS,OOS,OOS2,HOLDOUT}.pkl`, `india_vix_{5m,daily}.pkl`.
