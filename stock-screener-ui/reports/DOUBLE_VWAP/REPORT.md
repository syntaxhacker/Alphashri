# Double-VWAP study — NY VWAP + overnight VWAP on NQ

**Verdict: profitable in 2026, not profitable out of sample.** On the 2026
sample the numbers are real-looking — OR30 fade +0.360R (t 3.02), chart leg A
+0.253R, A+B pooled +0.429R (t 2.71), 5/6 folds positive, bootstrap CI
+0.14…+0.55. On **152 unseen 2023 sessions** the same frozen rules give OR30
**+0.061R (t 0.56)**, the overnight-range fade **−0.228R (t −1.97)** and the
chart's A+B **−0.182R (t −1.94)**. A 1→60-minute sweep of fades and breakouts
finds no width that is positive in both years by more than noise.

So the answer to "which strategy is profitable" is: **none, robustly.** What the
2026 data shows is a mean-reversion regime that rewards fading the opening-range
break; that regime did not persist into 2023. The second VWAP leg is a tail bet
in both samples. No regime or structure filter survives correction, and the
+0.36R cell is the best of a 10k grid, not a property of the setup.

His own feed explains the rest: the cards are a **23-account copy-trade fleet**
running ~1.5 signals/day at +0.1–0.2R per signal, exited at NY VWAP. The edge is
real but small; the account count is the multiplier. Reproducing his P&L means
reproducing his fleet, not finding a better setup.

Data: `experiments/data/duka_cache/usatechidxusd_1m.parquet` (Dukascopy NQ proxy,
1-minute, mid quotes). 143 usable sessions, **2025-07-03 … 2026-09-14**, of which
138 are contiguous **2026-03-02 → 2026-09-14**; the rest is 5 stray days in July
2025. Median quoted spread **1.13 pt**; cost charged **1.1 pt / round trip**
(0–4 pt sweep in the tables). The feed returns empty for every date after
2026-09-14, so the chart's own session (2026-11-19) could **not** be replayed.

---

## 1. What was mechanised

Both VWAPs are causal and frozen where the chart freezes them:

| line | anchor | use |
|---|---|---|
| **NY VWAP** | cumulative from 09:30 ET, typical price × volume | trigger for leg B; premium/discount check for leg A |
| **overnight VWAP** | cumulative 00:00 → 09:30 ET, **frozen at the open** | target for leg B, only while untouched |

Session features (all known at the signal bar's close):

- **range**: `on` = 00:00–09:30 high/low, or the opening range `or15` / `or30` / `or60`.
- **first break**: first RTH close beyond the range by 0.25 pt → direction `d`.
- **A — fade**: at the next bar's open, take `-d`. Stop beyond the signal bar's
  extreme by 5–50 pt. Target: range mid, opposite side, `kR`, or the overnight VWAP.
- **B — continuation**: after that break, the first close back through NY VWAP in
  the fade direction → market at the next open, stop beyond the **range extreme**
  ("respect the high"), target the **overnight VWAP only if untouched** since 09:30.
- Entry cutoff 13:00 ET, force exit 15:55 ET, one A and one B per day, legs
  simulated independently (per-trade R, no capital model).

Honest-fill rules (borrowed from `reports/MNQ_ICT_SETUPS/agent_code/agent_AY_market_shapes.py`):

- H0 market entry at the **open of the bar after the signal** — no resting limits;
- H1 no profit exit may fill on the entry-fill bar (the stop may);
- H2 a bar that opens beyond the stop fills at the **open**;
- H3 stop checked before target inside every bar;
- H4 costs subtracted in points from gross; `R = (gross − cost) / risk`.

## 2. The chart's own sequence

`A` = fade the overnight-range break, stop = signal-bar high + 30, target 1.75R.
`B` = NY-VWAP cross, stop = range high + 30, target = untouched overnight VWAP.

| leg | n | avgR | win% | PF | t | R/mo | IS (Mar–Jun) | OOS (Jul–Sep) |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| A (fade) | 128 | **+0.253** | 46.9 | 1.46 | 2.08 | +4.8 | +0.397 | **+0.020** |
| B (VWAP cross) | 49 | **+0.889** | 51.0 | 2.73 | 1.88 | +6.4 | +0.198 (t 0.76) | +2.190 (t 1.78) |
| **A+B pooled** | 177 | **+0.429** | 48.0 | 1.80 | 2.71 | +11.2 | — | — |

Quarterly avgR: A `+0.34 / +0.89 / +0.32 / −0.15`, B `+0.62 / +0.49 / +0.04 / +2.34`.
The pooled curve below is the honest picture: B is flat for 32 trades, then jumps
in two steps; A rolls over in Q3.

![equity](equity.png)

Outlier dependence (share of total R from the three best trades): A 16%,
**B 78%**, A+B 45%. Drop the single best A+B trade: +0.429 → +0.326R.

## 3. The best cell in the grid — and why it is not a green light

10,248 configs, 9,114 with n ≥ 30. Best by pooled t:

```
OR30 break fade · stop = signal-bar extreme + 30 pt · target 1.75R · entry ≤ 13:00 ET
n=133   avgR=+0.360   win=51.1%   PF=1.71   t=3.02   R/mo=+7.0
IS +0.374 (n=82) / OOS +0.337 (n=51) at the 2026-06-23 cut
ex-best +0.349      ex-3-best +0.328 (top-3 = 11%)
0pt +0.392 · 1.1pt +0.360 · 2pt +0.334 · 3pt +0.304 · 4pt +0.275
```

It has the right shape — 65 stops at −1R, 67 targets at 1.0–1.74R, 2 time exits,
no fat tail — and both sides work (longs +0.43, shorts +0.30). But:

- **The stop buffer is a spike, not a plateau.** 10 → +0.161, 20 → +0.190,
  **30 → +0.360**, 40 → +0.199, 50 → +0.132. The range choice spikes too:
  on +0.253, or15 +0.051, **or30 +0.360**, or60 +0.182. Targets are smooth
  (+0.165 … +0.360 for 1.0R–3.0R), sessions flat. A single lucky cell surrounded
  by weaker neighbours is the classic overfit signature.
- **Walk-forward is mixed.** Selecting by train t (n ≥ 25) and scoring the next
  fold: +0.090 / +0.315 / **−0.375** / +0.706 → mean +0.184, 3/4 positive.
  Selecting by train mean (the naive rule) gives **0/5 positive, −0.808**.
- **~10k correlated tests.** The expected maximum |t| under the null is ≈3.9 for
  10k independent tests (less once they are correlated); t = 3.02 is not
  significant after the search. Treat it as a candidate.
- **The random-range placebo is the one encouraging result.** Fading a *random*
  30-minute window with identical geometry gives −0.070R (sd 0.125, p(placebo ≥
  real) = 0.00, 5–95% −0.27…+0.16). The 09:30–10:00 window is doing real work;
  it is not "fade any breakout".
- **The second VWAP leg adds nothing to the fade.** With the finalist geometry
  (signal-bar stop) B alone is −0.08R. With the chart's own range stop and VWAP
  target it is +0.14R on the overnight range (n=58, t 0.44) and −0.27R on OR30.
  Only the overnight-range + range-stop + **untouched**-VWAP version is strong
  (+0.89R, n=49) — the fat-tailed sample above. As an add-on to A it dilutes the
  fade (A+B at 1.75R: +0.17R vs A alone +0.25R).

## 4. Four follow-up lanes

### 4.1 Regime context — VIX, realised vol, ES (8 pre-registered splits)

Daily-only context (intraday history does not exist for the window): `^VIX`,
`ES=F`, `NQ=F` via yfinance, all levels known before 09:30. Six buckets beat the
baseline descriptively, but a median split guarantees one side wins:

| split | selected bucket | n | avgR | t | IS / OOS |
|---|---|--:|--:|--:|---|
| ES prior move **opposite** NQ gap | opposite | 69 | +0.535 | 3.27 | +0.338 / +0.841 |
| VIX 60d percentile | top | 63 | +0.452 | 2.59 | +0.548 / +0.284 |
| VIX level | low | 64 | +0.443 | 2.59 | +0.392 / +0.476 |
| NQ RV10 | low | 64 | +0.428 | 2.48 | +0.314 / +0.803 |
| VIX 1d change | up | 54 | +0.446 | 2.37 | +0.635 / +0.148 |
| NQ gap \|·\| | large | 65 | +0.465 | 2.74 | +0.454 / +0.480 |
| prior range / ATR | narrow | 64 | +0.340 | 1.97 | +0.175 / +0.527 |
| ES–NQ corr20 | low | 64 | +0.360 | 2.09 | +0.190 / +0.483 |

Best split (ES opposite) permutation **p = 0.060**, against a 0.006
family-wise bar for 8 tests. **No regime filter adopted.**

### 4.2 Intraday structure (8 pre-registered splits)

| split | selected bucket | n | avgR | t | note |
|---|---|--:|--:|--:|---|
| OR30 width / ATR | **narrow** | 67 | +0.461 | 2.76 | wide +0.257 |
| break distance / ATR | large | 66 | +0.507 | 3.00 | small +0.214 |
| break time | early ≤30 min | 21 | +0.538 | 1.77 | n too small |
| break volume | heavy | 66 | +0.385 | 2.26 | light +0.335 |
| ON VWAP behind trade | behind | 114 | +0.366 | 2.83 | in front n=19 |
| premium fade vs NY VWAP | fade | 133 | +0.360 | 3.02 | **degenerate: all trades qualify** |
| PDH/PDL within 0.25·ATR | not near | 129 | +0.382 | 3.16 | near n=2 |
| weekday | Wed–Fri | 78 | +0.425 | 2.73 | Thursday +0.659, Tuesday +0.012 |

Best split (narrow OR30) permutation **p = 0.173** → **nothing adopted.**

### 4.3 Adversarial robustness

| check | result |
|---|---|
| moving-block bootstrap (5 sessions, 2000 draws) | avgR 90% CI **+0.136 … +0.546**, P(avgR ≤ 0) = 0.4% |
| drop top-k | k=1 +0.349 · k=3 +0.328 · k=5 +0.306 · **k=10 +0.249** |
| drop best month (2026-03) | +0.240 |
| six contiguous folds | **5/6 positive** (F2 −0.03; F3–F5 t < 1) |
| entry timing | next-open +0.360 · signal-close +0.380 · **one bar late +0.132** |
| cost | 2.5 pt +0.319 · 4.0 pt +0.275 · observed per-trade spread +0.359 |
| date halves | +0.362 (t 2.17) / +0.357 (t 2.08) |
| neighbourhood | 27 cells median +0.132; **or30-only slice median +0.254**; buf is the spike (10/20/40/50 → +0.16/+0.19/+0.20/+0.13) |

The trade-level statistics survive every resampling, cost and timing check. The
**cell** does not: it is +0.11R above its own range slice and the 30-pt stop is
an isolated peak. Read the family at ~+0.25R, not the cell at +0.36R.

### 4.4 Trade pages (visual review)

[trades/index.html](trades/index.html) — 138 sessions, 182 trades (A 133, B 49).
Candles 09:30–16:00 ET, NY VWAP line, ON VWAP line, ON high/low rails, OR30
window shading, entry/stop/target/exit markers with R labels and a per-session
trade table. Two rendering bugs were found by reading the screenshot rather than
trusting the agent's report: candles were emitted `[o,h,l,c]` while ECharts
expects `[o,c,l,h]` (every bar rendered green), and the y-axis ignored ON
high/low so the rails were clipped. Both fixed; re-checked at 1600.

## 5. What this means for the chart read

1. **"First break of range → fade" is the only part with any evidence — and it
   does not replicate.** +0.25R/trade on the overnight range and +0.36R on the
   30-minute opening range in 2026, but **−0.23R** and **+0.06R** respectively on
   152 unseen 2023 sessions. The 2026 edge is a regime, not a rule.
2. **"Second entry under NY VWAP" is not an add-on to the fade.** As a standalone
   trade it has a positive expectancy that is almost entirely tail; as an add-on
   it dilutes the fade. The "double" framing is narrative, not edge.
3. **"Untouched overnight VWAP is a magnet" survives as a target, not as an
   entry.** Untouched B: +0.89R (n=49); allowing an already-touched level:
   +0.42R (n=95). The target is worth keeping; the entry is not proven.
4. Nothing here justifies live risk yet. The only clean test left is forward
   data the grid has never seen — and this feed currently returns nothing after
   2026-09-14.

## 6. Next steps (in order of value)

1. **Get a true holdout** — re-enable the Dukascopy tick fetch (or import
   MNQ/NQ 1-minute from another vendor) for 2026-09-15 → today and run
   `report.py` with the frozen finalist. No retuning.
2. **Cross-instrument check** — the repo's own evidence (`STRATEGY_VERSIONS.md`,
   agent AM) shows NQ-only edges often vanish on ES/XAU. Port the frozen rules
   before believing them.
3. **1-second truth** — the 1-minute bars cannot resolve whether a target was hit
   before the stop inside a bar. The engine already bans same-bar profit exits,
   but 1-second data would tighten the estimate (agent BA found limit families
   lost 0.2–0.4R under 1s).
4. **Pre-register** the OR30 fade (params frozen above) and forward-test 60
   sessions at 0.25% risk. That is a different study, not a continuation.

## 7. Reproduction

```bash
# 1m bars from the cached Dukascopy ticks (~32s, 5.8 GB -> 178k rows)
.venv/bin/python scripts/research/double_vwap/build_bars.py

# 10k-config grid: IS/OOS, plateau, walk-forward, placebo
.venv/bin/python scripts/research/double_vwap/analyze.py

# the surviving family: attribution, cost, folds, random-range placebo
.venv/bin/python scripts/research/double_vwap/validate.py

# chart + summary.json
.venv/bin/python scripts/research/double_vwap/report.py

# four follow-up lanes: regime / structure / robustness / trade pages
.venv/bin/python scripts/research/double_vwap/agents/context_regime.py
.venv/bin/python scripts/research/double_vwap/agents/intraday_structure.py
.venv/bin/python scripts/research/double_vwap/agents/robustness.py
.venv/bin/python scripts/research/double_vwap/agents/plot_trades.py
```

Artifacts: `grid.json`, `analysis.json`, `validate.json`, `summary.json`,
`equity.png`, `agents/*.{json,md}`, `holdout_2023.json`, `orb_width_sweep.json`
and `trades/index.html` + `trades.json` in this folder. Code:
`scripts/research/double_vwap/`.

## 8. Out-of-sample: 152 unseen 2023 sessions

The live Dukascopy datafeed is **unreachable from this host** — TCP timeout on
`datafeed.dukascopy.com` (the package's known AWS-WAF 403, issue #264) while
`www.dukascopy.com` answers. So the holdout uses a public mirror of the same
instrument id (`USATECHIDXUSD`, 1-minute, **2023-02-07 → 2023-09-08**, 200k
rows), run with the frozen configs and **no retuning**. The mirror carries no
real volume (constant 1) → VWAP degrades to TWAP; leg A never uses VWAP, so its
test is clean, leg B is a proxy only.

| config | 2026 (n) | 2023 (n) | verdict |
|---|---|---|---|
| OR30 fade (frozen) | +0.360 (133) | **+0.061** (152), t 0.56 | collapses to noise |
| ON-range fade (chart leg A) | +0.253 (128) | **−0.228** (112), t −1.97 | negative |
| B — VWAP cross (TWAP proxy) | +0.889 (49) | −0.250 (57), t −1.66 | negative |
| A+B (chart's double) | +0.429 (177) | **−0.182** (168), t −1.94 | negative |
| OR30 buffered 20 / 40 | +0.19 / +0.20 | +0.063 / +0.085 | noise |
| OR30 target 1.5R / 2.0R | +0.291 / +0.310 | +0.033 / +0.063 | noise |

Four random 60-session draws give OR30 **+0.110 / +0.012 / +0.144 / −0.011**;
the ON-range version is negative in all four (−0.24, −0.24, −0.29, −0.52).

### Opening-range sweep, 1 → 60 minutes

Same grid on both years, 1m trigger, stop = signal-bar extreme ± 30, target
1.5R / 2.0R, entries ≤ 13:00:

- **Breakout/continuation is negative in both years** at almost every width
  (2026 −0.07 … −0.32; 2023 −0.09 … −0.19). Only 45 min is marginally positive
  (+0.02 / +0.08) — noise.
- **30-min fade is the 2026 peak** (+0.29 / +0.31) and **+0.03 / +0.06 in 2023**.
- Widths 3 and 15 are slightly positive in both years but only +0.02 … +0.15
  (t < 1). Nothing clears a meaningful bar.
- 7 of 40 cells are nominally positive in both years; the best pooled cell is
  +0.11R — consistent with 40 draws from a zero-mean distribution.

**Conclusion: no opening-range width from 1 to 60 minutes, fade or breakout, is
robustly profitable across the two regimes.** The 2026 result is a regime
sample, not a property of the setup.

## 9. His actual rules, scraped and tested

Scraped **641 posts** (2026-10-14 → 2026-11-20) and 83 images from
`x.com/austinsilverfx` through the logged-in browser (`evaluate_script`, no API
key); raw dump in `asfx_posts.json`.

His own monthly audit (2026-11-13):

> "Across **23 copy-traded accounts**, I'm at **+$24.1K realized for November
> through the first two weeks. 310 total trades. 283 wins, 27 losses. 91.3% win
> rate. 4.93 profit factor. 8 green days, 1 red day.** … I had a −$2.6K day."

Read that as a fleet: 310 trades / 23 accounts ≈ **13.5 unique signals** over 9
sessions (~1.5/day), $24.1K / 310 ≈ **$78 per account per trade**. "One and
done" is literal; the account count is the multiplier.

His stated rules: sweep the **premarket** extreme, fade the failed break, add
under NY VWAP, exit "because of the location of **NY VWAP**, the size of the
opening range, or how extended the move is". So the exit is the NY VWAP, not the
overnight-VWAP magnet.

| variant | 2026 1m | 2023 1m | Nov-2026 5m |
|---|---|---|---|
| premarket-120 fade → NY VWAP, stop +20 | +0.167 (t 1.28) | +0.107 (t 1.50) | +0.179 |
| premarket-120 fade → NY VWAP, stop +30/40 | +0.04 | +0.05 | **+0.36 / +0.36** |
| premarket-120 fade → 1.5R, stop +20 | +0.173 (t 1.57) | +0.130 (t 0.95) | +0.198 |
| premarket-120 fade → 1.5R, stop +30/40 | +0.08 | +0.07 | **+0.48 (t 1.49) / +0.42** |
| premarket-60 fade → 1.5R, stop +50 | +0.218 (t 2.06) | +0.067 | — |
| "failed break" (wait for close back inside) | worse than the immediate fade at every window | | |
| range-proportional target (0.5–1.5 × range) | ≤ +0.20 | ≤ +0.13 | — |

The NY-VWAP-target variant reproduces his **shape** exactly: **77–84% win rate on
2023** (his is 91.3%) with average win ≈ 0.2–0.3R — and **≈0 expectancy**. The
range-proportional exits add nothing; the failed-break confirmation is worse than
fading the break immediately.

Replaying his three posted days on `NQ=F` 5m/1m:

- **Nov 19**: premarket high 27,808 → fade short at 27,807.5, stretch 27,646,
  target NY VWAP 27,748.8 → **+1.49R** (he shorted 27,833.75 at 09:50; same read).
- **Nov 20**: same short at 26,364; our +20 stop (26,398.75) is hit — his stop sat
  above the 26,400 poke, so **his buffer was ~35–40 pts**, not 20.
- **Nov 18**: we fade the break-down at 27,152 and stop; he enters long at
  27,117 on the NY-VWAP reclaim, 35 pts lower. Same direction, better fill.

**What clicked:** the read is reproducible (premarket sweep → fade → NY VWAP) and
so is the win-rate profile, but the expectancy is **+0.1 to +0.2R**, and the
$8–24K cards are that edge × ~23 accounts, not a hidden 3R setup.

### The charts themselves (6 read in full)

100 media items downloaded; 33 are wide images, and the trading charts among them
are Oct 14, Oct 15, Oct 20 (ES), Nov 6, Nov 12, Nov 17, Nov 19, Nov 20. What
they show, trade by trade:

| date | his entry | his exit | our engine |
|---|---|---|---|
| **Oct 14** MNQ | short 2 @ 30,557.75 — **at NY VWAP after** the sweep of 30,655 | 2 @ 30,491.35, range low | leg B (VWAP cross), target `opp` → same trade; A enters at the break, not the retest |
| **Oct 15** MNQ | 4 discretionary trades: long 29,810 (stopped), short 29,702, long 29,755, short 29,803 | mixed, +$227 | we take 1 A + 1 B — cannot match a re-entry sequence |
| **Oct 20** ES | break down, then **long 7 @ 7,722 on the NY VWAP break** | 7 @ 7,731, **ORH** | leg B + target `opp` is the exact rule; OR30 +0.315 (2026) / −0.04 (2023) |
| **Nov 6** MNQ | short 2 @ 27,282 (range high), add 2 @ 27,177 | card $7,891 | one A; no add modelled |
| **Nov 12** MNQ | **afternoon** VWAP pullback, 2 scalps at 13:45 | +18.5 / +19.3 pts | outside our 13:00 cutoff — we skip it |
| **Nov 19/20** MNQ | short 2 @ 27,833.75 / 1 @ 26,363 | ON VWAP / early | Nov 19 +1.49R; Nov 20 needs a 35–40 pt stop |

So the **direction and levels match** on the structured days. The **trade count,
re-entries, adds and intraday timing do not** — he runs a VWAP scalp book, not a
one-shot rule.

His October Tradesyncer calendar (image 006) is the missing half of the story:
+$11.1K, +$8.6K, +$9.3K, +$4.0K, +$3.1K, +$5.4K, +$4.5K, +$6.1K, +$2.8K, +$3.5K,
+$8.2K days … and **Sep 28 = −$17.7K, 12 wins / 52 losses**. The 91.3% win rate
is a good fortnight; the loss day is 52 trades against him.

Arithmetic check on the cards: Oct 14 = 66.4 pts × 2 MNQ = **$266**, card
$7,766.80 → ~29 accounts. Oct 20 = 9 pts × 7 MES = **$315**, card $6,116 → ~19
accounts. Nov 12 = 2 scalps ≈ **$151**, card $2,382 → ~16. The multiplier is
always the account count.

### Correction — profit fills were over-credited

The engine filled a target at the next bar's **open** when that open gapped past
the target, which pays better than the resting limit. On 1-minute bars the effect
is small; on 5-minute bars it was large (Nov 16 credited +1.71R where the target
implied +0.53R; Nov 19 +2.51R vs +0.99R). **Fixed:** profit fills now cap at the
target, stops still gap at the open. Re-run results:

| window | n | sum R | net pts | 2 MNQ |
|---|--:|--:|--:|--:|
| **Nov 13–20, 1m (the valid sample)** | 6 | **+1.39** | +54.2 | **+$217** |
| Nov 2–12, 5m (coarse, not the rule's resolution) | 7 | −2.59 | −129.2 | −$517 |
| Oct 21–30, 5m | 8 | +5.96 | +227.4 | +$910 |

The frozen OR30 result is unchanged (**+0.360R**, 2023 **+0.061R**) because a
1.75R target rarely gaps beyond; the correction hits the level-target replay, not
the main study. On $25k with 2 MNQ the 1m November window made **+0.87%** with a
~$180 max drawdown; the month cannot be quoted as a whole until 1-minute data
exists for Nov 2–12.
