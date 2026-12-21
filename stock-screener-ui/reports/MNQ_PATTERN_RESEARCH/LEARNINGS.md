# MNQ chart-pattern research wave — unified LEARNINGS

**Compiled:** 2026-12-19 (UTC) · **Instrument:** MNQ=F (Micro E-mini Nasdaq-100 futures)
**Sources:** the ten completed lane artifact folders under
`/workspaces/test-rag/.agent-artifacts/mnq-pattern-research/`, the eight
`FOLLOWUP_*.md` correction reports (baseline-qa, candlestick-intraday,
continuation-intraday, mnq-15m-30m, mnq-5m-broad, mnq-60m-daily,
reversal-core-intraday, reversal-patterns-intraday) read as final verdicts, plus
`reports/MNQ_W_PATTERN/LEARNINGS.md` and the W report methodology.
**No repository source, test, git state, changelog or reports index was touched by this
synthesis.** Every number below was read from (and spot-checked against) the lane
artifacts named in §11; where a lane's follow-up corrected its parent report, the
follow-up wins.

---

## 0. Executive verdict

**No chart pattern shows a robust standalone or tradable edge on MNQ in this wave.**
Everything that looked like an edge is small, regime-specific, multiplicity-fragile,
or an artifact of degenerate entries / late detection. The honest ranked outcome:

1. **Nothing survives the full gate stack** (independent episodes + direction-matched
   baseline + costs + multiplicity + de-overlap + OOS/regime splits).
2. The strongest *statistical* survivors are small and downgraded on follow-up:
   **5m bullish_harami** (one of three broad-lane BH q<0.10 survivors and the only
   one its follow-up keeps: clean subset +0.063pp, CI [+0.023,+0.106]; the
   candlestick lane's separate n=620 sample is a weak watch-list: +0.045pp at h20,
   p=.0165, CI includes 0, sign test null, Bonferroni 1.0) and
   **daily bullish ABCD** (n=19, +20d de-overlapped +3.05%, CI +0.18..+5.77, but
   +10d CI includes 0, p=.185, BH q=1.0).
3. The best *replicated* nominal lead is **15m evening_star bearish** (+0.176pp at
   h10, n=64, p=.015, Bonferroni 1.0; the 15m-30m lane sees +0.215% on 15m with a
   day-block CI [+0.051,+0.381], p=.009, and +0.180% on 30m but p=.305; its single
   matched cross-TF pair disagrees and BH q=.315) — promising, unproven, low-priority
   watch-list. The p values are independent estimates on different samples/methods:
   .0125 is the candlestick lane's 2,000-draw permutation in `summary.csv`, .0150 is
   that lane's follow-up re-estimate, and .009 is the 15m-30m lane's day-block
   bootstrap (n=47). None is multiplicity-corrected.
4. The most consistent *negative* reads are **bullish_engulfing** and **hammer** on
   15m/30m, bearish reversals underperforming the short baseline at 15m/30m, and
   **rising_wedge** behaving opposite to its bearish label. Fading them is **not**
   validated either.
5. **W / Inverse W have no reliable edge** (795 confirmed events / 517 clusters,
   +20-bar edge +0.001%, CI −0.093..+0.092, p=.51). The only surviving hint,
   premarket W (p≈.002 uncorrected), is 1 of ~106 tests and ~0.2 after Bonferroni.
6. Many detectors are **unassessable on MNQ**: 8 of 49 never fired and 7 fired
   <5 times in the QA walk-forward; harmonics, flags/pennants and V patterns are
   effectively inert.

**Do not claim any pattern is profitable.** The rest of this document is the evidence
behind that verdict.

---

## 1. Data and coverage

### 1.1 Cached intraday bars (read-only, all lanes)

`/workspaces/Alphashri/stock-screener-ui/reports/MNQ_W_PATTERN/data/MNQ_{5m,15m,30m,60m}_UTC.csv`

| TF | bars | first (UTC) | last (UTC) | detector TF id |
|---|---:|---|---|---|
| 5m | 13,469 | 2026-10-09 04:05 | 2026-12-18 20:30 | `5m` |
| 15m | 4,514 | 2026-10-09 04:00 | 2026-12-18 20:30 | `15m` |
| 30m | 2,259 | 2026-10-09 04:00 | 2026-12-18 20:30 | `30m` |
| 60m | 1,132 | 2026-10-09 04:00 | 2026-12-18 20:00 | **`1h`** |

~70 calendar days / ~61 sessions of near-24h CME futures bars. The 60m file must be
mapped to the registry's `1h` (see §8). Daily closes are identical across the four
files (max diff 0.0 pts); 60m daily volume differs by at most 4.2% from bucket
boundaries. The cache is internally coherent.

### 1.2 Extended data fetched outside the cache

| series | source | bars | span | used by |
|---|---|---:|---|---|
| 60m extended | yfinance `MNQ=F` 60m, 730d | 13,790 | 2024-07-29 → 2026-12-18 (2.4y) | W/IW validation |
| daily (2y) | yfinance `MNQ=F` 1d | 504 | 2024-12-18 → 2026-12-18 | W/IW validation |
| daily (5y) | yfinance `MNQ=F` 1d | 1,258 | 2021-12-20 → 2026-12-18 | 60m/daily pattern lane |
| daily context | yfinance `MNQ=F` 1d | — | cached window context | baseline/QA |

The cached 60m window is excluded from the 2.4y 60m series so no bar is counted
twice. yfinance daily does **not** reconcile with the cached intraday daily closes
(median absolute close difference 145 pts, max 615) because the continuous-contract
adjustment/roll conventions differ; the cache is authoritative for intraday work and
the two sources are never mixed.

### 1.3 Data quality

- No duplicate timestamps, NaNs, OHLC violations or non-positive prices in the cache.
- Gaps are weekends/holidays plus a few missed bars (5m: 93 gaps > 5m; max is the
  weekend closure). Volume is 0 on 41 5m / 40 60m bars (thin overnight prints), prices valid.
- **One genuine outlier bar:** 2026-11-23 13:55Z 5m, +810 pts (8.2× ATR14) on 62,989
  volume (~4× normal); the level persisted and yfinance daily shows +6.7% that day.
  It is a real rally bar, not a bad tick, but it dominates tail statistics; winsorize
  or report with/without it.
- **One repaired bad print** in the reversal-patterns lane: 2026-10-30 19:00Z
  (`open == high == 29,562` vs prior close 28,234.50). Repaired to the prior close by a
  documented rule matching exactly one bar per TF.

---

## 2. Regime and baselines

**The cached period is not a neutral sample.** MNQ fell ~3,055 pts (−9.8%) from
31,122 to 28,067 on 5m, and the path is **V-shaped**:

| 5m segment | total ret pts | drift/bar | mean 5-bar | 5-bar win |
|---|---:|---:|---:|---:|
| first third | −2,405.75 | −0.536 | −2.680 | 0.472 |
| middle third | −2,461.50 | −0.548 | −2.696 | 0.489 |
| last third | +1,815.00 | +0.404 | +2.043 | 0.507 |
| full | −3,055.25 | −0.227 | −1.136 | 0.489 |

Consequences that every lane had to handle:

- Unconditional 5-bar win rate is only 47.5–49% on every timeframe (30m is the low end at 47.47%).
- The **long baseline is negative** at every TF and horizon; the short baseline is its
  mirror. At 20 bars: 5m −4.56 pts (−0.0141%), 15m −14.02 (−0.0431%), 30m −29.98
  (−0.0929%), 60m −63.11 (−0.1970%).
- A bearish pattern gets a drift tailwind and a bullish pattern fights it. **Every
  pattern must be compared with the direction-matched baseline, not with zero**, and
  ideally with a regime-/session-matched baseline.
- The daily 5y sample is the opposite regime (strong Nasdaq uptrend): 20-day long
  baseline +1.05%, win 61%. Bearish daily patterns must overcome that.

One-bar return autocorrelation is ≈0 on every TF (|ACF| ≤ 0.033), so there is no
trivial 1-bar momentum/mean-reversion component to explain a pattern edge.

---

## 3. Cost model (MNQ)

**Contract facts:** MNQ = **$2.00 per index point**, tick **0.25 pt = $0.50**, 4 ticks
per point. (A brief that said "$2/contract = 4 ticks = 2 points" is wrong for MNQ;
4 ticks = 1 point = $2.)

**Assumptions, not broker-verified:** round-turn commission incl. exchange/NFA fees
$0.50–$2.50 ($1.50 base); spread/slippage 1 tick per side in liquid hours (2 ticks
round trip), 1 tick total with limit entries, 3 ticks in poor liquidity.

| scenario | commission | slippage ticks | total $ | total pts | ticks |
|---|---:|---:|---:|---:|---:|
| low | $0.50 | 1 | $1.00 | 0.50 | 2 |
| **base** | **$1.50** | **2** | **$2.50** | **1.25** | **5** |
| high | $2.50 | 3 | $4.00 | 2.00 | 8 |

Sensitivity checks in the 5m follow-up used 1.0 / 1.75 / 2.5 pts ($2–$5); the W/IW lane
used ≈1.1 pts. So the practical **range is 0.5–2.5 pts per round turn**, base 1.25.

- Cost is **3.55% of 5m median ATR**, 1.98% of 15m, 1.33% of 30m, 0.89% of 60m.
- Break-even win rate at base cost: **5m 35-pt 1R risk needs 51.8%**, **10-pt risk
  needs 56.2%**, 20-pt 53.1%, 63-pt 51.0%, 141-pt 50.4%. At 2R those fall to
  34.5% / 37.5% / 35.4% / 34.0% / 33.6%.
- Net R:R after cost: a nominal 1:1 at 10-pt risk is 0.78:1; at 35-pt risk 0.93:1.
  Tight-stop 5m systems need much higher win rates than the gross R:R suggests.

**Cost is not usually the binding constraint** for the larger effects (30m IHS ~80 pts
gross vs 1.5 pts cost), but it is first-order for 5m/channel-scale edges (~1–15 pts),
and it always matters for a break-even gross signal.

---

## 4. Methodology rules used across lanes

1. **Causal scans only.** Detectors see a trailing window ending at the scan bar
   (180/220/250 bars depending on lane); no future data is passed. A hit is timestamped
   at the scan/detection bar, never at a pattern end that is only known later.
2. **Next-bar-open entries.** Entry is the open after the detection/confirmation bar;
   no perfect fills at the breakout level. Where confirmation is used, the entry anchor
   is the first confirmed emission.
3. **Dedupe / cooldowns.** Same pattern+direction events within a cooldown are collapsed
   (5–12 bars per lane; 10 is common; the W/IW lane clusters by structure and across TFs).
   Cooldown sensitivity (10/20/30/40/60) is reported where it matters.
4. **Freshness caps.** The 15m/30m lane keeps only hits surfaced within 6 bars of the
   pattern end in its primary set (81%/84% of deduped hits); the uncapped set is a
   sensitivity check. The 5m broad lane keeps `bars_ago < 10`.
5. **Direction-matched baselines are mandatory.** Long baseline for bullish, short for
   bearish; neutral patterns are not directional trades. Session-, regime- or
   ATR-matched baselines are better still.
6. **Episode clustering.** Events overlap heavily. Independent units are episodes
   (gap > 50 bars in continuation; cross-TF single-linkage clusters in W/IW; de-overlap
   or cooldown variants elsewhere). Effective n is much smaller than event n.
7. **Degenerate entries are diagnosed, not silently traded.** If the next open is
   already beyond the target or stop, the event is excluded from hit-rate denominators
   and reported separately. Roughly a third to two thirds of events are degenerate in
   several lanes.
8. **Multiplicity is explicit.** Lanes report raw p, Bonferroni (per family or ×144/×102)
   and/or Benjamini–Hochberg q. A nominal p<.05 is a lead, not a finding.
9. **Costs are charged separately from gross means.** A gross edge below 1.25 pts is not
   tradable regardless of win rate.
10. **Status is metadata, not an outcome.** `confirmed`/`forming`/`failed` are detector
   states; `failed` is 25.7% of QA episodes and must not be traded as if confirmed.

---

## 5. Per-lane results

Lane numbering below is the wave's own; the artifact folder is the authority.

### Lane 1 — candlestick-intraday (12 candle detectors, 5/15/30/60m)

- 21,374 bars → 6,585 raw → **5,385 deduped events** (5m 3,329 · 15m 1,182 · 30m 579 · 60m 295); 138 pattern×TF×horizon cells.
- Rolling 180-bar window, step 1, cooldown 5, next-open entry, 2,000-draw one-sided permutation, Bonferroni ×144.
- **Nothing survives multiple testing.** Smallest Bonferroni p = 0.79 (15m black_crows h5, n=5). 11 cells nominal p<.05 (6.9 expected), 20 p<.10 (13.8 expected).
- Best descriptive cells: **5m bullish_harami** h20 n=620, mean +0.030% vs −0.015% baseline, edge +0.045%, p=.0165; **15m evening_star** h10 n=64, +0.199% vs +0.023%, edge +0.176%, p=.0125; 5m hammer h20 edge +0.098%, p=.0515.
- Descriptively anti-predictive: 5m shooting_star h20 n=80, mean −0.110% vs short baseline +0.015%; 60m bullish_engulfing n=54, −0.577% vs −0.206%.
- **Follow-up:** harami = *weak watch-list* on this lane's n=620 sample (h20 CI [−0.0065,+0.0674] includes 0, sign p=.247, Bonferroni 1.0, no MFE uplift, confirmation effect not causal; the 5m broad lane's n=467 clean subset is a separate test, Appendix B.3). evening_star = *promising, unproven* (h10 CI [+0.064,+0.336], sign p=.008, MW p=.006, cooldown40 +0.21pp n=42, both halves positive; but h20 p=.133 and it is concentrated in europe/us sessions; Bonferroni 1.0). Its p is method-dependent: .0125 in `summary.csv` (2,000-draw permutation), .0150 in the follow-up re-estimate, .009 in the 15m-30m lane's day-block bootstrap (n=47, mean +0.215%).

### Lane 2 — reversal-core-intraday (H&S, inverse H&S, double/triple bottom/top + double-top probe)

- **6,952 events** over 24 pattern×TF cells; 10-bar cooldown; 220-bar window; next-open.
- 5m has n=253–1,120 per cell and |edge| ≤ 0.05% — the most informative "no": any true 5m gross edge is likely <0.1% per 20-bar trade.
- **30m inverse H&S** is the only cell positive in all three subsets: edge +0.38% / +0.33% / +0.32% (all/confirmed/cd30), n=75/50/31, win20 61.3% all / 60.0% confirmed / 61.3% cd30 (the 56% figure is the all-events 5-bar win), bootstrap CI **[−0.06,+0.63]**.
- Bearish reversals **underperform the short baseline** at 15m/30m: triple top −0.13/−0.22%, double-top probe −0.04/−0.16%, 30m H&S −0.472% (n=32).
- 60m is anecdote (n=8–79, CIs several× the means).
- Geometry: 49–60% degenerate at entry; among valid levels target-hit 8–40% vs stop-hit 26–80%.
- **Follow-up (30m IHS):** mean +0.27…+0.36% across cooldown 5–30, entry conventions and both day halves; by session it is not stable — US cash is weak (+0.030%, win 41%, n=17), while IST cash (+0.491%, n=22) and other (+0.282%) are positive. Clean subset +0.363% (n=51); but two-sided bootstrap **p=.102**, Bonferroni threshold .0021, **BH/FDR rejects nothing**; declared **unproven**.

### Lane 3 — reversal-patterns-intraday (wedges, diamonds, V, 1-2-3, rounding bottom)

- 27,438 raw firings → **314 events** after dedupe: falling_wedge 106, rising_wedge 105, diamond_bottom 11, diamond_top 11, 1-2-3 12, rounding_bottom 69, v_bottom/v_top 0.
- Pooled 10-bar means (bootstrap 95% CI all include 0): falling_wedge −0.033 (edge −0.007), rising_wedge +0.012 (−0.009), diamond_bottom −0.107 (−0.084), diamond_top +0.107 (+0.084), 1-2-3 +0.097 (+0.096), rounding_bottom −0.053 (−0.028).
- **v_bottom / v_top can never fire on this data**: `_v_reversal_impl` (`reversal.py:1552-1719`, checks at 1589/1615) requires an ≥8% leg within ≤20 bars, while the largest observed 20-bar high-low leg is 5.4% (5m), 6.1% (15m), 7.4% (30m), 8.0% (60m). Zero detections is by construction, not chance. The follow-up's research-only relaxations to 3–4% legs / 40 bars produced 111 events but only **44 unique tf-anchor structures**: pooled edge +0.32pp (n=32, t=1.71) at 3%/40 and +0.41pp (n=16, t=1.51) at 4%/40, all CIs include 0, mixed by TF (5m contradicts), and the 40-bar variants select higher-volatility moments (MFE 1.5–1.8 vs baseline 0.9–1.0). A lead for OOS testing, not a reason to change the production threshold.
- **diamond_bottom and diamond_top share identical geometry gates** (`reversal.py` ~462-582 vs 1414-1535) and differ only in breakout-side handling; anchors coincide 11/11 (3/3 5m, 7/7 15m, 1/1 30m), so these are 11 structures, not 22 events. Up/down returns are exact mirrors, unsigned |10-bar| is 0.242% vs ~0.44% baseline (the geometry selects quieter-than-usual ranges), and MFE/MAE is indistinguishable from baseline. Treat as one structure, split by the realised breakout side, and never emit both on the same bar.
- 171/314 events (54%) were already through the stop (169) or target (2) at the next open; among valid brackets, 4 target-first vs 106 stop-first (~96%).
- Rounding_bottom is always forming and always spans the full 129-bar window (quadratic fit on any concave-up stretch).

### Lane 4 — continuation-intraday (channels, flags, triangles, rectangle, consolidation)

- **1,968 events** (5m 1,064 · 15m 449 · 30m 296 · 60m 159); channels 770 ascending / 785 descending, ~110 episodes each.
- **Channels carry no directional edge**: +10 signed mean ±0.01%, cluster t 0.1–0.2, win 50–51%, MFE ≈ |MAE|. Treat as context, not signals.
- **Rectangle** resolves bearish only in this sample: 49 directional events (23 episodes), 63.3% win, pooled +0.12% at +10. The **30m cell** is n=12, +0.44%, 7 episodes, CI [+0.20,+0.66], but **permutation p=.111, BH q=.710**; 15m +0.08%, 60m −0.17% (sign not stable).
- **Ascending triangle** pooled +0.22% (n=31, 10 episodes, cluster t≈1.0); the 30m mean is 85% one episode (Dec 17–18), perm p=.145.
- **Descending triangle** pooled −0.50% (n=39, 19 episodes): the *bearish* signal is followed by rallies. 30m n=17, mean −0.81%, 7 episodes, permutation **p=.002**, but cluster-t p=.182 → **BH q=.965**; 60m agrees in sign. Robust-looking anomaly, inverted vs the nominal direction, **not corrected-significant**.
- Flags/pennants: 8 events total; symmetric_triangle and broadening_formation: 0.
- Nothing survives FDR (smallest p .044 → q .710).

### Lane 5 — cup-gaps-harmonics-intraday

- **762 events**: curve_bearish 238, cup_handle 109, inverse_cup_handle 41, breakaway_gap 339, abcd 25, bat 8, butterfly 2; island_reversal, exhaustion_gap, gartley, crab = 0.
- **curve_bearish** has the only positive lean: win20 57%, mean r20 +0.11% vs direction-matched baseline ~+0.06 (excess +0.06); 5m +0.11 (n=133), 15m +0.15 (n=56), 30m +0.09 (n=31), 60m +0.01 with excess −0.20 (n=18); confirmed +0.205% (n=59) vs forming +0.070% (n=167). **But** with its own bracket 55.4% of valid events hit stop first vs 5.4% target (mean R −0.75) and the detector is edge-anchored (§8).
- cup_handle: mean −0.02, excess +0.02; target 1.7% vs stop 64.4% of valid. inverse cup: +0.02, excess −0.04.
- **breakaway_gap is inflated and stale**: 339 events = only **29 distinct formations**; re-emissions mean −0.02 vs −0.12 for distinct gaps; median detection lag 59 bars (p90 103); 68.1% of target/stop pairs already invalid.
- **abcd intraday n=25 is the most consistently negative**: win20 16%, mean −0.72%, excess −0.69, MFE 0.67 vs MAE −1.65; every valid-level event hit its stop.
- bat n=8 (+0.14 pooled, flips to −0.34 on distinct formations) and butterfly n=2 are anecdotes.
- No significance tests claimed; counts are overlapping.

### Lane 6 — mnq-5m-broad (all 49 detectors, 5m, every 10th bar)

- 13,469 bars, 1,339 scan points, 100% coverage, 328.8 s; **4,355 events from 34/49 detectors**, 3,637 distinct entry bars, max 5 events/bar.
- Baseline long 20-bar −0.0185%, median −0.0075%, win 49.1% (short mirror).
- **BH q<.10 survivors:** head_shoulders bearish n=26 Δ+0.259% [0.150,0.394]; triple_bottom bullish n=137 Δ+0.141% [0.048,0.246]; bullish_harami n=467 Δ+0.064% [0.023,0.106].
- Near-misses q≈.12: double_bottom n=143 +0.099; 1-2-3 bearish n=341 +0.062; 1-2-3 bullish n=333 +0.052; inverse H&S n=27 +0.165; rising_wedge bearish n=106 **−0.090** [−0.193,−0.001].
- **Follow-up verdicts:** bullish_harami = the only one passing its checks, still a **small** lead; H&S = promising not robust (n=26, clean n=8); inverse H&S = promising not robust; **triple/double bottom = likely noise/artifact** (edge lives in entries already beyond the stop: Δ+0.307/+0.284 vs clean −0.032/−0.031); 1-2-3 both ways = promising not robust; rising_wedge = **anti-signal**, not robust (clean Δ−0.161, sessions disagree, costs kill it).
- 1–2.5 pt costs do not kill the leads; estimation noise does.

### Lane 7 — mnq-60m-daily (60m cache + 5y daily)

- 1,132 60m bars + 1,258 daily bars; step-1 expanding-window causal scan; **871 events** (403 at 60m, 468 daily).
- **60m: nothing convincing.** Best n≥10 row is bullish_harami +0.27pp over baseline at +10 with a 45% win rate; structural detectors fire a handful of times.
- **Daily bullish ABCD** n=19: +10d +2.05% vs +0.51% baseline, +20d +4.32% vs +1.05%, win 79% at 20d.
- **Daily bullish hammer** n=18: +10d +1.10% vs +0.51%, +20d +2.62% vs +1.05%, win 76%.
- **Daily bearish patterns were followed by rising prices** in this 5y bull sample and underperformed even the short baseline: bearish_harami n=34 (−2.63% at 20d), bearish ABCD n=11 (−3.89%), evening_star n=10 (−5.56%), bearish_engulfing n=40 (−1.46%).
- **Follow-up:** ABCD de-overlapped (cool20) +20d **+3.05%, CI [+0.18,+5.77]**, positive in every split; matched-baseline +20d deltas +3.32…+3.57 with CIs excluding 0 across calendar-year, 200d-regime and ATR-quintile matching; **but +10d CI includes 0, p=.185, BH q=1.0**. Hammer is **weak/regime-dependent**: all CIs include 0, p=.574, the bear/drawdown subset (n=4) is negative. Nothing survives multiplicity.

### Lane 8 — mnq-15m-30m (49 detectors every bar, fresh-signal set)

- 220-bar causal window, step 1, freshness ≤6 bars, cooldown 8/4 bars. 1,584 / 1,036 deduped fresh hits; **1,567 / 999 directional**.
- Pooled: 15m +0.008% at h10 (baseline −0.023 long / +0.023 short); 30m −0.034% (−0.046 / +0.046). Indistinguishable from baseline.
- Notable **nominal same-direction positives**: evening_star bear +0.215% (15m, n=47) / +0.180% (30m, n=19); 1-2-3 bear +0.134 (n=96) / +0.146 (n=45); inverse_w bear +0.095 (n=32) / +0.170 (n=25); descending_channel bear +0.127 (n=25) / +0.077 (n=22).
- **Most robust negatives:** bullish_engulfing 15m −0.058% (n=228) and 30m −0.170% (n=140); hammer −0.070 (n=49) / −0.031 (n=34); 30m rising_wedge −0.378 (n=30), triple_bottom −0.292 (n=29), double_bottom −0.448 (n=18), abcd −0.199 at h10 (n=10, h20 −0.643).
- Cross-TF: 13/20 shared patterns agree in sign, correlation 0.27. Confluence (324 pairs within ±45 min) adds ~+0.02% (15m) / +0.17% (30m) pooled at h20, but per-pattern confluence **flips sign** (helps bearish_engulfing, 1-2-3, inverse_w; hurts triple_bottom, cup_handle, bullish_engulfing). No reliable cross-TF filter.
- **Follow-up (`FOLLOWUP_leaders.md`, 42 cells with n≥10):** no cell survives BH q=.10 or Bonferroni (threshold .00119). **15m evening_star** n=47, +0.215%, day-block CI [+0.051,+0.381], p=.009, stable at cooldowns 10–60 bars (+0.19…+0.22), positive in both halves (+0.174/+0.245), London +0.369 / US +0.394 (Asia −0.012), 0 degenerate, target 51.1%, mean R +0.37, median +0.85. **30m evening_star** n=19, +0.180%, CI [−0.169,+0.545], p=.305 (uncapped mean +0.036); the single matched cross-TF evening-star pair disagrees (+0.351 vs −1.296). BH q=.315 → **low-priority 15m watch-list only, not cross-TF validated.**
- **bullish_engulfing** is a genuine but weak **anti-signal** ("avoid longs" tilt), not a statistical short signal: both TFs negative (15m −0.058 n=228, 30m −0.170 n=140), ~1% degenerate, stop 63%, median R −1.0; but 15m p=.23, 30m p=.052 (CI upper +0.002), 30m is first-half concentrated (−0.274 vs −0.063) and flips at a 60-bar cooldown (+0.062, n=31). No corrected significance.
- Other leaders: o123 bear has **62% stop-side degenerate** geometry (15m p=.009, clean +0.194; 30m p=.238), rising_wedge 30m 40% degenerate (BH q=.338), 30m double_bottom 28% degenerate (CI excludes 0, p=.007, but n=18, 89% stop, BH q=.224); inverse_w and descending_channel have no CI excluding zero; hammer is weakly negative with wide CIs.

### Lane 9 — w-iw-validation (W / Inverse W across 4 TFs + 2.4y 60m + 2y daily)

Covered in §7. Artifact: `w-iw-validation/`.

### Lane 10 — baseline-qa

Covered in §2, §3 and §8. Artifact: `baseline-qa/`.

---

## 6. Evidence tiers

Tiers are about *strength of evidence*, not profitability. Even Tier A/B entries are not tradeable without an execution model.

| Tier | Meaning | Patterns |
|---|---|---|
| **A. Robust small edge** | Survives the lane's full correction and follow-up checks | **None after follow-up.** Three groups survived BH q<0.10 in the 5m broad lane (H&S, bullish_harami, triple bottom); bullish_harami is the only FDR survivor that passed its follow-up checks (clean subset +0.063, CI [+0.023,+0.106]) but is still small, and the candlestick lane's separate n=620 follow-up found CI includes 0, sign test null, Bonferroni 1.0. |
| **B. Watch-list / promising, unproven** | Positive, often replicated, but fails multiplicity/de-overlap/OOS | 15m evening_star bear (low-priority: 15m only, BH q=.315); daily bullish ABCD; 5m head_shoulders bear (per-event, n=26); 30m inverse H&S; 30m rectangle bear; 5m 1-2-3 both directions; 5m inverse H&S; premarket W (W/IW); 5m bullish_harami (downgraded from A) |
| **C. Unproven / noise** | Point estimate near zero or driven by overlap/status/one window | 5m double/triple bottom (artifact), 5m triple top, 5m hammer, curve_bearish, cup_handle, inverse cup, pooled 1-2-3 (reversal-patterns), rounding bottom, diamond pair (one structure), 30m ascending triangle, 60m bullish_harami, 60m_ext W/IW |
| **D. Negative / anti-signal (unproven)** | Evidence points against the nominal direction; fading is *not* validated | rising_wedge (5m broad, 30m); descending triangle 30m (inverted); bullish_engulfing 15m/30m (weak "avoid longs" tilt, not a short signal); hammer 15m/30m; 30m triple bottom / double bottom; 5m shooting_star; 60m bullish_engulfing; daily bearish harami/engulfing/evening_star/ABCD vs short baseline; bearish reversals 15m/30m (triple top, probe, H&S) |
| **E. Unassessable / dead on MNQ** | Never fired, <5 fires, or geometry cannot occur | v_bottom, v_top (8% leg impossible; max 5.4–8.0%; research 3–4%/40-bar variants weak/mixed, all CIs include 0); gartley, crab, island_reversal, exhaustion_gap, symmetric_triangle, broadening_formation (0 in QA); bull_flag, bear_flag, pennant, bat, butterfly, diamond_bottom, diamond_top (<5; diamonds are one structure); harmonics/flags generally |

---

## 7. W / Inverse W final verdict

Artifact: `w-iw-validation/` (plus `reports/MNQ_W_PATTERN/`).

- **Sample:** 795 confirmed events (366 W + 429 IW) across 5m/15m/30m/60m (70 days), plus 2.4y 60m and 2y daily; **517 independent clusters** (35% of events duplicate another TF's event). The lane's event-definition section quotes 796 confirmed → 518 clusters for the raw confirmed set; the evaluated set is 795/517 because one W event lacks a full +20-bar horizon. The current W chart gallery charts **128 individual charts (W 73 + Inverse W 55)** of 197 raw events; 69 raw signals are raw-only. Both patterns must pass a paired-span minimum (4 bars: 2-bar inner legs each; 1-bar legs rejected) and the compact/local geometry gate (outer leg ≤24 bars, paired span ≤20 bars, confirmation delay ≤max(12, span)+2 bars, total span ≤48 bars, max gap ≤4.0 hours with no weekend/holiday session gap), with the neckline set by the central pivot P and any wick inside the pair allowed to overshoot it only by max(0.05% of price, 0.1×ATR), and a crossing-L/fallback local shoulder rule; Inverse W also passes an outer M-symmetry gate (outer price levels within 0.35%, each outer fraction 0.02–1.00 of depth); and a post-confirmation next-bar hold gate requires the next bar's close to remain beyond the neckline within tolerance (immediate crossbacks are raw-only). Compact passers are **159**; quality scoring of the charted set is a geometry score 100×(0.35·side + 0.30·tight + 0.10·compact + 0.10·outer + 0.15·wick), where `wick_score` = 1−min(1, avg_wick/0.50) from the generic pivot-wick metrics `avg_wick` / `max_wick` / `wick_dominated` (wick-dominated when average wick fraction ≥0.40 and maximum ≥0.65), with recalibrated grades A+ ≥90 / A ≥80 / B ≥65 / C ≥50 / else D, and wick-dominated patterns forced to D with displayed score capped at 49: **A+ 6 / A 62 / B 36 / C 1 / D 23**. The fixed 1:2 bracket plan (entry = breakout close, stop = B2/T2, target = entry ± 2R, same-day scan with the stop assumed first on a same-bar tie) resolves **38 TP / 72 SL / 18 open, net +4.00R** (paper geometry, not realised P&L); the exported `hold3_pass` (all of the next three closes holding the neckline within tolerance; not a chart gate) splits the charted set 100 pass / 28 fail (35 TP / 49 SL / 16 open vs 3 TP / 23 SL / 2 open), and the largest charted span is 45 bars. The gallery spans 17 day sections (16 dates with charts; Dec 12 has 1 Inverse W, Dec 19 has none). Older PNG revisions are retained but unreferenced.
- **Headline (signed +20 bars):** mean **−0.004%**, session-matched baseline **−0.005%**, **edge +0.001%**, bootstrap CI **−0.093…+0.092**, randomization **p=0.51**. Win20 49.3%, MFE +0.76%, MAE −0.75%, median +20 −0.007% (means are tail-driven).
- **W vs IW:** no difference. W edge −0.015% (p=.58), IW +0.014% (p=.42); IW excursions and give-backs are larger (MFE 0.86 vs 0.65, target 33.3% vs 23.2%, give-back 15.2% vs 10.7%).
- **Bracket:** target 28.7%, stop 22.1%, mean R −0.003, mean R:R **0.87**; **97% of events have R:R<1** (entry after breakout, stop at the far extreme) → break-even before costs, negative after. Break-even give-back 13.1%.
- **Buckets:** 106 rows → 5 "robust", 2 negative, 88 inconclusive, 11 weak. At α≈.05–.10, 5–10 false positives are expected from 106 tests: chance-level.
- **Premarket W** is the only bucket positive in every timeframe: n=111, +0.362%, edge +0.362, CI [+0.195,+0.538], **p≈.002 uncorrected** (summary.csv 0.0015); Bonferroni ≈0.2. A hypothesis, not a finding. **Tail convention:** `p_random` in `summary.csv` is the one-sided upper-tail P(draw ≥ observed). For negative edges that number is near 1 by construction and says nothing about noise. Overnight W is a consistent negative (edge −0.211, CI [−0.355,−0.074]): table p=.9985 → equivalent lower-tail p≈.0015 (two-sided ≈.003). RTH afternoon IW is also negative (edge −0.377, CI [−0.636,−0.108]): table p=.992 → lower-tail p≈.008 (two-sided ≈.016). RTH midday IW is positive (+0.389, upper-tail p=.016). With 106 uncorrected buckets, the two negatives are multiple-testing candidates, not robust findings.
- **60m_ext** (2.4y) n=261, edge +0.153, CI [+0.018,+0.284], p=.026, but the contemporaneous cached 60m sample is opposite (W −0.458, n=14) → nonstationarity, not an edge.
- **Geometry buckets** do not identify a winning configuration; wide spans, slow confirmation (>30 bars) and daily W are the worst, all non-significant. Daily W: 0 targets in 7 events, mean −1.83% vs +1.08% baseline.

---

## 8. Detector QA findings and action items

Artifacts: `baseline-qa/detector_qa_posthoc.csv`, `FOLLOWUP_qa_triage.md`.

**Registry:** 49 registered detectors == 49 `PATTERN_CATALOG` entries, no duplicate ids, `PATTERN_MIN_BARS` covers all. Direction mix 19 bullish / 17 bearish / 13 neutral. **No crashes** (`detector_errors.log`: no detector errors).

**Coverage (400-bar window, subsampled strides; lower bounds):** 363 evaluation points, 41/49 patterns fired, **4,049 episodes / 5,488 raw hits**.

- **Never fired (8):** symmetric_triangle, broadening_formation, island_reversal, exhaustion_gap, gartley, crab, v_bottom, v_top.
- **Rare, <5 episodes (7):** bull_flag 1, bear_flag 3, pennant 1, bat 2, butterfly 1, diamond_bottom 1, diamond_top 1.
- **Single-TF only (6):** bull_flag, pennant, bat, butterfly, diamond_bottom, diamond_top.
- Harmonics effectively inert (abcd 11 episodes; bat 2 on 60m; butterfly 1; gartley/crab 0). Flags effectively dead (1/3/1).
- Raw hit counts are not independent: candle detectors return their latest match on almost every evaluation.

**Failure modes:**

1. **Dead / near-dead patterns** (above) have no MNQ evidence.
2. **Neutral direction by design:** consolidation 100% neutral (26 episodes); rectangle 32 neutral + 10 bearish; 1-2-3 emits 290 bullish + 290 bearish (catalog neutral); abcd 7 bullish + 4 bearish. Direction must come from the hit.
3. **Repaint / scan-edge anchoring:** 282 episodes (7.0%) end exactly at the evaluation bar (`bars_ago == 0`). At 100%: curve_bearish, rounding_bottom, cup_handle, inverse_cup_handle, bear_flag, bull_flag, butterfly; consolidation 62%. This is **repaint-by-anchoring**, not lookahead inside a call (no future data is passed). Backtests must timestamp at the scan bar.
4. **Status noise:** 1,715 confirmed (42.4%), 1,294 forming (32.0%), **1,040 failed (25.7%)**, 0 marginal. High failed shares: consolidation 50%, breakaway_gap 43%, hammer 39%, descending_channel 35%, three_white_soldiers 35%, dark_cloud_cover 34%, morning_star 32%, evening_star 31%, 1-2-3 31%.
5. **Target realism:** hit geometry is internally valid (target/stop correct side, rr consistent, stop ≤1.5 ATR), but measured-move targets are extreme: median 2.48 ATR, p90 10.15, max 81.4; **29.0% of episodes have target >5 ATR** (33 patterns with n≥10: median pattern 36.5% >5 ATR; cup_handle and rounding_bottom 100%). Candle targets are tight (hammer 0.97 ATR, shooting star 0.91, bearish engulfing 1.11).
6. **`fmt_date` ambiguity:** bars at 00:00 UTC or 00:00 IST get date-only labels (2 bars/day). **114 of 4,049 episodes (2.8%)** have an ambiguous start/end label (66 start, 50 end); `bars_ago` has 0 real position mismatches. A naive parser makes 18 episodes look like start>end; 56 raw hits compare lexicographically start>end.
7. **Entry latency at scan time:** `bars_ago` median 3–49 by pattern (max 158); entering at the next open against an old target/stop is often nonsensical.
8. **Window-edge clipping:** 0/4,049 episodes start at the left edge of the 400-bar window.
9. **Quality vocabulary:** fair 2,224 / strong 995 / textbook 830 (not high/medium/low); confidence 47.5–99.0 (mean 65.1, median 62.5).

**Fixed-R screen (screening only; 3,321 clusters, 2,715 with valid risk):** entry next open, risk = hit stop (0.1–2.5 ATR), +1R/+2R before −1R within 100 bars, same-bar tie = stop, net 1.25 pts. Top net-1R rows: piercing_line n=20 +0.47, inverse H&S 29 +0.45, triple bottom 67 +0.42, triple top 60 +0.42, double bottom 102 +0.38, inverse_w 91 +0.15, bearish_engulfing 306 +0.11, ascending_channel 67 −0.31, rising_wedge 27 −0.31. **Not evidence** — H&S and inverse H&S rank high because they cluster in opposite regimes, and the full-period baseline does not correct that timing.

### Action items

**P0 — invalidates backtests if ignored**

1. Timestamp edge-anchored patterns at the scan bar (or fix their end position): curve_bearish, rounding_bottom, cup_handle, inverse_cup_handle, bear_flag, bull_flag, butterfly. Root: `window_bounds()` returns `n-1`; flags/butterfly forming branch hard-codes `len(df)-1`.
2. Do not use `target` as a reachable exit (29% >5 ATR overall; 100% for cup_handle/rounding_bottom). Use first-touch, fixed-R or MFE/MAE.
3. Filter or model `status` (25.7% failed).
4. Compare against direction- and regime-matched baselines (V-shaped period).

**P1 — metadata / tooling**

5. Fix `fmt_date`'s daily heuristic (`detectors/common.py:195-217`) or always include time for intraday frames (114 episodes affected).
6. Map `60m -> 1h` at ingestion or add a `60m` alias (currently `ValueError: Unknown timeframe '60m'`).
7. Resolve direction for neutral-catalog patterns (consolidation/rectangle/1-2-3/abcd).
8. **Diamond twin:** stop emitting `diamond_bottom` and `diamond_top` on the same bar with opposite directions. Their geometry gates are identical and they differ only in breakout-side handling (11/11 duplicates). Keep two display ids if needed, but decide the side from the realised breakout (or emit one neutral `diamond` hit) and de-duplicate accordingly.

**P2 — coverage / quality**

9. Retire or explicitly mark unsupported-on-MNQ patterns (8 never, 7 rare).
10. Improve or document dead families (harmonics, flags/pennants, always-forming curve/cup).
11. **V patterns:** do not change the shipped 8%/20-bar threshold on this evidence. A dedicated OOS test at 3–4% legs / 40 bars is the right next step (111 research events = 44 unique structures; +0.32pp n=32 t=1.71 / +0.41pp n=16 t=1.51; all CIs include 0, mixed by TF).
12. Performance: inverse_w ~131 ms and w_pattern ~110 ms dominate a pass; 5m frame ~0.64 s under load.
13. Add a coverage regression check against a small MNQ fixture asserting each pattern fires or is explicitly expected not to.

---

## 9. Cross-lane synthesis

- **Replication is rare and weak.** The only cross-lane nominal replication is evening_star bearish (candlestick 15m +0.176pp h10; 15m/30m lane +0.215/+0.180% at h10), but the follow-up's single matched cross-TF evening-star pair disagrees (+0.351 vs −1.296) and the 30m cell is not significant (p=.305) — cell-level agreement, not cross-TF validation. Bullish_harami is positive at 5m in two lanes (+0.064pp broad, +0.045pp candlestick) but with different magnitudes and no joint significance. Everything else fails to replicate across lanes/TFs.
- **Direction labels do not predict outcomes.** Bullish candle labels are mostly ≤50% win rate; bearish labels are above 55% on at least one TF in several lanes. The detector direction is a catalog label, not an edge.
- **The most consistent structure is negative for the nominal direction**: rising_wedge (bearish label, positive drift), descending triangle (bearish label, rallies), bearish reversals at 15m/30m, bearish daily candles in the 5y bull sample. This is regime plus small n, not proof of a contrarian edge.
- **Target/stop geometry is a systemic problem, not a pattern problem**: measured-move targets are far, ATR stops are close, entries are late, and 32–60% of events are degenerate at the next open. Across lanes, target-first rates are low and stop-first rates high; the best-performing cells are often carried by the "neither" tail.
- **Status/confirmation is double-edged**: confirmed subsets are often stronger (harami, 1-2-3, curve), but for triple/double bottom the edge lives in forming/degenerate hits, and the confirmation-close split is contaminated by the entry bar itself.

---

## 10. Caveats

- **One instrument, one short regime** (~10 weeks of intraday; 2.4–5y for extended 60m/daily), with a V-shaped bear-then-bull path. All intraday edges are regime-relative.
- **Overlapping windows and cross-pattern co-firing** mean effective n is far below event n; bootstrap CIs and permutation p-values are optimistic (the W/IW lane's 35% cross-TF duplication is a concrete measure).
- **Continuous front contract:** roll gaps/unadjusted prices can look like patterns or dominate returns around rolls. No roll audit was possible from the cached files.
- **Costs are assumptions**, not broker fills; commission/spread vary by broker and hour.
- **Detector thresholds are in-sample** and were tuned by the project, not by this study; no OOS split exists inside the cached window.
- **Coverage is subsampled** in QA (400-bar window, coarse strides) and runtime-stepped in some lanes (5m step 5 in cup/gaps, 2 in reversal-patterns 5m/15m), so counts are lower bounds and short formations can be missed.
- **60m horizon spans overnight/weekend gaps** (20 bars ≈ 20 hours), and futures sessions are nearly 24h with no RTH filter.
- **MFE/MAE use bar highs/lows** (optimistic fills) with no intrabar ordering; same-bar target+stop is conservatively counted as stop in most lanes.
- **Multiple testing:** dozens to hundreds of cells per lane. Nominal p<.05 cells are expected by chance; only cells that survive a correction are candidates, and none do.
- **The 2026-11-23 outlier bar** inflates std, MFE/MAE and tail quantiles; consider winsorizing at ±5 ATR.
- Everything is gross of taxes, financing and position sizing; no drawdown analysis was done at the portfolio level.

---

## 11. Artifact index and reproduction

Workspace root for all source lanes:
`/workspaces/test-rag/.agent-artifacts/mnq-pattern-research/`
Venv used: `/workspaces/Alphashri/stock-screener-ui/.venv/bin/python`, run from
`/workspaces/Alphashri/stock-screener-ui` with `PYTHONPATH=.`.

| # | Lane folder | Primary artifacts | Reproduce |
|---|---|---|---|
| 1 | `candlestick-intraday/` | LEARNINGS.md, FOLLOWUP_candlestick_leads.md, events.csv, summary.csv, followup_checks.csv | `run_research.py`; `followup_validation.py` |
| 2 | `reversal-core-intraday/` | LEARNINGS.md, FOLLOWUP_inverse_hs.md, events.csv, summary.csv, baseline.csv, followup_ihs_*.csv | `scan_reversals.py`; `followup_inverse_hs.py` |
| 3 | `reversal-patterns-intraday/` | LEARNINGS.md, FOLLOWUP_dead_patterns.md, events.csv, summary.csv, pooled_by_pattern.csv, v_variants_summary.csv, diamond_structures.csv, summary_output.txt | `bench_detectors.py`; `scan.py --tf {5m,15m,30m,60m} --step …`; `summarize.py`; `extra_cuts.py`; `followup_dead_patterns.py` |
| 4 | `continuation-intraday/` | LEARNINGS.md, FOLLOWUP_continuation.md, events.csv, summary.csv, followup_*.csv | `scan_eval.py`; `make_tables.py`; `followup_validation.py` |
| 5 | `cup-gaps-harmonics-intraday/` | LEARNINGS.md, events.csv, summary.csv, scan_meta.csv, baselines.csv, tables.md | `scan_patterns.py --tf {60m,30m,15m,5m}` then `--merge`; `make_report.py` |
| 6 | `mnq-5m-broad/` | LEARNINGS.md, FOLLOWUP_fdr_hits.md, events.csv, summary.csv, meta.json, followup_*.csv | `SCAN_STEP=10 SCAN_JOBS=4 SCAN_CAP=480 PYTHONPATH=. .venv/bin/python scan.py`; `analyze.py`; `followup.py` |
| 7 | `mnq-60m-daily/` | LEARNINGS.md, FOLLOWUP_daily_leads.md, events.csv, summary.csv, run_meta.json, tables.md, followup_*.csv | `fetch_daily.py`; `scan_and_eval.py`; `make_tables.py`; `followup.py` |
| 8 | `mnq-15m-30m/` | LEARNINGS.md, FOLLOWUP_leaders.md, events.csv, summary.csv, events_all.csv, summary_all.csv, confluence.csv, meta.json, followup_*.csv | `scan_eval.py`; `followup_validation.py` |
| 9 | `w-iw-validation/` | LEARNINGS.md, events.csv, events_enriched.csv, summary.csv, baseline*.csv, data/, scripts/, scan_meta.json, analysis_output.txt | `scripts/validate_vs_detector.py`; `scripts/w_scan.py --tf …`; `scripts/analyze.py` |
| 10 | `baseline-qa/` | LEARNINGS.md, FOLLOWUP_qa_triage.md, baseline_by_tf.csv, cost_scenarios.csv, breakeven_winrate.csv, detector_qa_posthoc.csv, detector_summary.csv, followup_repaint_summary.csv, followup_target_reachability.csv, pattern_screen_summary.csv | `baseline_stats.py`; `cost_sensitivity.py`; `data_audit.py`; `detector_qa.py --mode all`; `qa_postprocess.py`; `pattern_screen.py`; `followup_repaint.py` |
| W | `/workspaces/Alphashri/stock-screener-ui/reports/MNQ_W_PATTERN/` | LEARNINGS.md, MNQ_W_PATTERN_report.html, events.csv, events.json, data/manifest.json | `.venv/bin/python reports/MNQ_W_PATTERN/generate_mnq_w_report.py` |

**This synthesis:** `/workspaces/Alphashri/stock-screener-ui/reports/MNQ_PATTERN_RESEARCH/`
(`LEARNINGS.md`, `MNQ_PATTERN_RESEARCH_report.html`, `pattern_verdicts.csv`).

**Embedded visuals (figures):** `reports/MNQ_PATTERN_RESEARCH/figures/` holds the 68 figures embedded
in the report HTML, one directory per family with its manifest: `overview/manifest.json` (8),
`analysis/manifest.json` (10), `gallery/manifest_candle_cont.json` (21 real-MNQ
candle/continuation examples), `gallery/manifest_rev_cup_harm.json` (23 real-MNQ
reversal/curve/gap/harmonic/W examples) and `schematics/manifest.json` (6 contact sheets covering
all 49 patterns). Generators: `scripts/overview/make_overview_figures.py`,
`scripts/analysis/make_analysis_figures.py`, `scripts/gallery_candle_cont/gallery.py`,
`scripts/gallery_rev_cup_harm/gallery_rev_cup_harm.py`, `scripts/schematics/make_schematics.py`;
`scripts/integration/embed_visuals.py` rebuilds the report's visual sections from the manifests and
`scripts/integration/validate_report.py` checks image/link/anchor integrity. All 68 visuals are
embedded in `MNQ_PATTERN_RESEARCH_report.html`; the gallery examples are illustrative detector
output, not evidence of edge.

Key source files to read first: each lane's `LEARNINGS.md`, then its `FOLLOWUP_*.md`
(corrections), then `summary.csv` for per-pattern rows and `events.csv` for event-level audit.

---

## 12. What we'd test next

1. **Out-of-sample replication** on more MNQ history (or NQ/other index futures) for the
   only leads worth a second look: 5m bullish_harami, 15m evening_star (15m only), 30m
   inverse H&S, daily bullish ABCD, 30m rectangle, 30m descending triangle, curve_bearish.
2. **Pre-register the premarket-W hypothesis** (and the overnight-W loser) with a fixed
   multiplicity plan before looking at new data.
3. **Do not retune the shipped V threshold yet.** Run a dedicated OOS test at 3–4% legs /
   40 bars (111 events = 44 unique structures; +0.32/+0.41pp, t 1.51–1.71, all CIs include
   0 here) before touching production. Harmonics and flags remain untested on MNQ; a
   higher-volatility instrument is the only place to assess their geometry.
4. **First-touch / fixed-R exits with R:R ≥ 1** (e.g. tighter structural stop) instead of
   measured-move targets, which are unreachable in 29%+ of episodes and cap expectancy.
5. **Regime-conditional evaluation** (bull/bear halves, drawdown state) with matched
   baselines, not just direction-matched ones.
6. **Session/time-of-day and ATR-matched baselines for every pattern**, not only W/IW.
7. **Causal confirmation re-entry** one bar after a confirming close (the harami and
   evening-star confirmation effects were contaminated by the entry bar).
8. **10y daily history** for daily ABCD/hammer to see whether the 2021–2026 bull regime
   explains the bearish-pattern underperformance.
9. **Fix the P0 detector-QA issues and re-run coverage**, then re-test the patterns whose
   reported ends move with the scan frame.
10. **Hierarchical multiplicity control** by pattern family (rather than a flat 102/138/392-cell family), so real family-level effects are not buried.

---

## Appendix A — key numbers checked directly against artifacts

| Claim | Value | Artifact |
|---|---|---|
| 5m h20 long baseline / win | −4.559 pts / 48.29% | `baseline-qa/baseline_by_tf.csv` |
| 15m/30m/60m h20 long baseline | −14.017 / −29.980 / −63.112 pts | `baseline-qa/baseline_by_tf.csv` |
| Base round-turn cost | 1.25 pts = $2.50 = 5 ticks | `baseline-qa/cost_scenarios.csv` |
| Break-even win 35-pt 1R / 10-pt 1R | 51.79% / 56.25% | `baseline-qa/breakeven_winrate.csv` |
| 5m broad harami / H&S / triple bottom | Δ+0.064 (q 0) / +0.259 (q 0) / +0.141 (q .005) | `mnq-5m-broad/summary.csv` |
| 5m candlestick harami h20 | edge +0.0451%, p .0165, Bonf 1.0 | `candlestick-intraday/summary.csv` |
| 15m evening_star h10 | edge +0.1762%, p .0125, Bonf 1.0 | `candlestick-intraday/summary.csv` |
| 15m evening_star follow-up | n 47, +0.215%, day-block CI [+0.051,+0.381], p .009; BH q .315 | `mnq-15m-30m/FOLLOWUP_leaders.md` |
| V-pattern relaxations | 3%/40: n 32, edge +0.321pp, t 1.71; 4%/40: n 16, +0.406pp, t 1.51; 111 events = 44 structures | `reversal-patterns-intraday/v_variants_summary.csv` |
| Diamond structures | 11/11 paired duplicates; unsigned abs(10-bar) 0.242% vs ~0.44% baseline | `reversal-patterns-intraday/diamond_structures.csv` |
| 30m inverse H&S | n 75, mean +0.286%, edge +0.383%, CI [−0.055,+0.631] | `reversal-core-intraday/summary.csv` |
| 30m rectangle | n 12, mean10 +0.443%, t 2.55 | `continuation-intraday/summary.csv` |
| Daily ABCD bull | n 19, +10d +2.05%, +20d +4.32% | `mnq-60m-daily/summary.csv` |
| 15m/30m bullish engulfing | −0.058% (n 228) / −0.170% (n 140) at h10 | `mnq-15m-30m/summary.csv` |
| W/IW all | n 795, clusters 517, edge +0.00092%, CI [−0.0926,+0.0917], p .5055 | `w-iw-validation/summary.csv` |
| W/IW premarket W | n 111, edge +0.3624%, CI [+0.1946,+0.5381], p .0015 | `w-iw-validation/summary.csv` |

## Appendix B — unresolved artifact discrepancies

1. **W/IW cluster count:** `w-iw-validation/LEARNINGS.md` TL;DR says 795 confirmed/518 clusters; its event-definition section says 796 confirmed → 518 clusters; `summary.csv` (`all_confirmed`) says 795 events / 517 clusters, and the counts table says 796 confirmed events. The evaluated set is 795/517 (one W event lacks a +20-bar horizon); the raw confirmed set is 796/518. The headline statistics use 795/517.
2. **Premarket W p-value:** LEARNINGS table says p=.002; `summary.csv` stores `p_random=0.0015`. Rounding/implementation difference; both are uncorrected and non-significant after multiplicity.
3. **5m broad harami replication:** the broad lane's Δ+0.064pp vs the candlestick lane's +0.045pp at h20. The candlestick follow-up attributes this to different samples/entry conventions/pooling; it is qualitative agreement, not an exact replication.
4. **Triple/double bottom:** the broad lane's FDR hits contradict the follow-up's clean-subset verdict. The follow-up (degenerate-entry diagnosis) supersedes the parent.
5. **Evening star cross-TF:** the 15m/30m cell means are both positive (+0.215% / +0.180%), which reads as cross-TF agreement, but the follow-up has exactly **one** matched cross-TF pair and it disagrees (+0.351% on 15m vs −1.296% on 30m); the 30m CI includes zero (p=.305) and the uncapped 30m mean collapses to +0.036%. The 15m cell is the only stable one. Describe it as a 15m watch-list item, not as cross-TF validated.
6. **V patterns:** the parent lane calls them unmeasurable (correct for the shipped 8%/20-bar threshold). The follow-up's relaxed 3–4%/40-bar variants are positive on paper (+0.32/+0.41pp) but all CIs include zero and the events are 44 unique structures from 111 rows. Neither "dead forever" nor "works" is established; the shipped setting is dead on MNQ, the relaxed setting is an OOS question.
