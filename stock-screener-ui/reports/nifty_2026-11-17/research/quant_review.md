# Quant review — NIFTY 0-DTE 2026-11-17

Scope: statistical validity of the four research sections, the effective sample behind each claim, and the flows worth building the HTML around. Every figure below is computed by `scripts/market/nifty_research_quant_review.py`; the JSON beside this file carries the full vectors. Reproduce with `python3 scripts/market/nifty_research_quant_review.py` (stdlib + numpy, seed 20261117).

## 1. Data quality and effective sample

| Item | Value |
|---|---|
| Tape rows / window | 290 · 09:15:31–14:07:49 |
| 10s chain rows / window | 4456 · 09:15:31–14:09:03 |
| Snapshots | 284 · 09:15:31–14:07:49 |
| Futures candles | 385 · 09:15:00–15:39:00 |
| Chain ends before the 15:30 cash close | 80 minutes |
| Recorder failures | 4 (10:51:26, 11:57:18, 12:43:31, 13:20:09) |
| Tape gaps >90s | 3 (max 107.8s) |
| 10s chain gaps >20s | 10 (max 135.0s) |
| Snapshot staleness (t − fetched_at) | median 0.055s, max 15.1s |
| Tape spot vs snapshot spot (same poll) | median 0.00 pts, max 0.00 — alignment check, not independent agreement |
| Null volume cells (tape chain) | 8,171 of 41,180 |
| Per-strike cumulative-volume drops (tape) | 0 |
| 10s chain cumulative-volume drops | 32,801 of 133,683 (24.5%) |
| Strike coverage | tape 142 strikes (20850–27900); 10s chain 35 strikes, ±865 pts |

**Poll jitter is the first thing to fix.** The tape is nominally 1/minute, but the polling second drifts (21s, 24s, 49s...). Flooring raw timestamps to minutes collapses distinct prints onto one offset; every series here snaps to the minute key first. The futures contract also trades past the cash close (last print 15:39), so the 15:29 candle — not the file's last row — is used as the close proxy.

**What breaks second.** The 10-second chain's volume column is not a clean cumulative counter: 24.5% of consecutive per-strike reads go down, and 60% of those drops are recovered on the next poll. It is usable only after a running-max monotone repair, and never at 10-second resolution. The 1-minute tape chain is clean (0 per-strike drops) and covers the full 142-strike board, so minute-level flow should be built from the tape, not from the 10s file.

**Moneyness drift is the trap in every flow figure.** A cumulative volume summed over “strikes above spot” changes membership whenever spot crosses a strike, so the difference of two such sums is not a flow. On this session the raw sum jumps +448M then −435M on consecutive minutes at 13:01/13:02 and swings from −974M to +796M across the session, while the per-strike attributed flow stays in single-digit-to-20M/min. Any 5-minute “bucket” must be built by differencing each strike first, then attributing to moneyness — which is what the numbers below do.

**Expiry-day effects are structural, not noise.** On a 0-DTE session the OI surface is continuously rewritten: strikes migrate from OTM to ITM as spot moves, writers square before the 15:30 settlement, and max pain is recomputed from an OI book that is itself reacting to price. That is why the same OI change can be read as “build” in the morning and “squaring” in the afternoon, and why a moneyness-defined aggregate is unstable. Any cross-day comparison must also hold the expiry convention fixed — the deferred-expiry history is a different object from a 0-DTE book.

| Series | n | n_eff (Bartlett) | ρ₁ | ρ₅ |
|---|---|---|---|---|
| futures_1m_return | 384 | 387.3 | -0.039 | -0.05 |
| spot_1m_return | 289 | 237.3 | 0.071 | 0.038 |
| itm_pe_minute_volume | 289 | 34.5 | 0.669 | 0.463 |
| pe_oi_change | 289 | 48.7 | 0.549 | 0.297 |

Forward-return overlap on the tape window: a 15-minute horizon leaves ~24.7 independent windows, 30m ~11.8, 60m ~5.4. With 5 recorded 0-DTE sessions the cross-day cluster count is 5, so a between-session confidence interval is wide by construction. **One session cannot establish an edge**: the triggers are selected after seeing the day, the horizon overlap divides the sample by h, and cluster analysis of the triggers themselves leaves 13–15 independent episodes for the two main flows. There is no out-of-sample period. Everything here is hypothesis generation.

## 2. Statistical tests

### 2.1 Lead–lag is mostly a clock artefact

The naive alignment correlates futures 1m returns with tape spot sampled at `:31` while the futures candle closes at `:59`. At lag −1 (futures at t against spot at t+1) the naive correlation is 0.422 — a one-minute futures lead. Re-sampling spot from the 10-second chain at the candle close (284 minutes) cuts that to 0.152 (95% CI in the table below), while lag 0 rises from 0.519 to 0.758. Roughly **63.9% of the measured one-minute lead disappears when the spot sample moves to the futures close** — the signature of a 28-second clock offset, not of price discovery. Quoting “futures lead spot by a minute” from the naive series is an overclaim.

| lag | naive r | sync r | sync 95% CI |
|---|---|---|---|
| -5 | -0.005 | -0.030 | — |
| -4 | 0.102 | 0.047 | — |
| -3 | -0.037 | 0.047 | — |
| -2 | 0.092 | -0.025 | [-0.146, 0.112] |
| -1 | 0.422 | 0.152 | [-0.005, 0.265] |
| +0 | 0.519 | 0.758 | [0.669, 0.832] |
| +1 | 0.047 | 0.124 | [0.001, 0.200] |
| +2 | -0.061 | -0.048 | [-0.146, 0.078] |
| +3 | 0.001 | 0.031 | — |
| +4 | 0.061 | 0.021 | — |
| +5 | -0.035 | -0.002 | — |

Multiple testing: 85 correlations across four families and 21 lags. At α=0.05 that expects 4.2 false positives; the Bonferroni-critical |r| for n≈269 is 0.205.

| family | best lag | r | n | p (normal approx) |
|---|---|---|---|---|
| itm_pe_volume_vs_futures | -1 | -0.209 | 288 | 0.0003 |
| itm_pe_oi_vs_futures | -3 | 0.439 | 286 | 0.0000 |
| call_wall_oi_vs_futures | -1 | -0.218 | 288 | 0.0002 |

Two families clear the Bonferroni threshold and both sit at **negative** lags: ITM PE volume at lag −1 (r=-0.209) and ITM PE OI at lag -3 (r=0.439). In this convention a negative lag means the flow is read *after* the price: put volume and OI keep arriving one to three minutes after the move, consistent with trade reporting and the `:31` OI snapshot. That is a response, not a forecast. Call-wall OI is the one family that also clears at lag 0, but at r=-0.218 it is the same-minute co-movement of OI and price, not a lead. No family has a positive-lag correlation above the threshold.

### 2.2 Conditional forward returns (single session)

ITM PE means put strikes strictly above spot (≥ ₹1 intrinsic); each strike's cumulative volume is differenced first, then attributed by the prior minute's moneyness.

Triggers: ITM PE minute volume ≥ p90 (11,046,542), 15-minute futures long/short buildup, and a 15-minute call-wall build ≥ p90 (3,913,650). Futures points; the baseline is the same horizon over every minute. `shift p` circularly shifts the trigger mask and asks how often the null excess is as large — it preserves the trigger's own run structure.

| trigger | h | n | episodes | mean | 95% CI | hit | excess vs base | shift p | in 13:00–13:20 |
|---|---|---|---|---|---|---|---|---|---|
| itm_pe_volume_top_decile | 15m | 29 | 15 | 3.8 | [-13.4, 18.5] | 62.1% | -2.1 | 0.825 | 55% |
| itm_pe_volume_top_decile | 30m | 28 | 15 | 14.1 | [-23.3, 44.3] | 71.4% | 2.5 | 0.952 | 55% |
| itm_pe_volume_top_decile | 60m | 14 | 15 | 24.0 | [-16.8, 60.0] | 64.3% | 9.1 | 0.906 | 55% |
| futures_long_buildup_15m | 15m | 95 | 13 | 8.0 | [-1.7, 18.8] | 63.2% | 2.1 | 0.679 | 0% |
| futures_long_buildup_15m | 30m | 78 | 13 | 20.3 | [4.6, 34.8] | 78.2% | 8.7 | 0.351 | 0% |
| futures_long_buildup_15m | 60m | 70 | 13 | 16.7 | [-30.1, 51.9] | 81.4% | 1.8 | 0.958 | 0% |
| futures_short_buildup_15m | 15m | 42 | 9 | -2.4 | [-29.6, 21.4] | 57.1% | -8.3 | 0.390 | 21% |
| futures_short_buildup_15m | 30m | 43 | 9 | 2.9 | [-26.1, 29.5] | 58.1% | -8.7 | 0.533 | 21% |
| futures_short_buildup_15m | 60m | 38 | 9 | 6.0 | [-45.9, 49.7] | 65.8% | -8.9 | 0.827 | 21% |
| call_wall_build_top_decile | 15m | 18 | 2 | -53.9 | [-82.4, -25.1] | 5.6% | -59.9 | 0.025 | 6% |
| call_wall_build_top_decile | 30m | 18 | 2 | -73.5 | [-85.2, -57.7] | 5.6% | -85.2 | 0.043 | 6% |
| call_wall_build_top_decile | 60m | 17 | 2 | -24.6 | [-39.1, -7.7] | 5.9% | -39.5 | 0.456 | 6% |
| **baseline** | 15m | 273 | — | 5.9 | [-6.9, 15.7] | 63.4% | 0.0 | — | — |
| **baseline** | 30m | 258 | — | 11.6 | [-14.8, 33.1] | 70.2% | 0.0 | — | — |
| **baseline** | 60m | 228 | — | 14.9 | [-33.9, 54.4] | 70.6% | 0.0 | — | — |

The day drifted up and then fell; every long trigger inherits that path. The honest comparison is `excess vs baseline`. The only raw p below 0.05 is call-wall build (-53.9 pts at 15m, shift p=0.025), and it has two problems: the 18 trigger minutes collapse into 2 episodes, and 12 trigger×horizon tests put the Bonferroni threshold at 0.0042. The `episodes` column is the honest n for every row: a 15-minute trigger that fires on 18 consecutive minutes is one observation, not 18. The 60-minute bucket also loses the last hour of triggers because the chain stops at 14:09.

### 2.3 Pin probability

Within-session distance from spot to max pain: median 29.3 pts (n=290). Max pain printed 5 distinct levels, changed 10 times, and sat at 25,400 for only 45.9% of the session.

| band | minutes | share | Wilson 95% |
|---|---|---|---|
| ≤ 15 pts | 74 | 25.5% | [20.8%, 30.8%] |
| ≤ 25 pts | 120 | 41.4% | [35.9%, 47.1%] |
| ≤ 50 pts | 247 | 85.2% | [80.6%, 88.8%] |
| ≤ 100 pts | 288 | 99.3% | [97.5%, 99.8%] |

Across the 5 recorded 0-DTE sessions: 3/5 closes within 25 pts, 4/5 within 50, 4/5 within 100; median 21.9 pts. **Counts, not probabilities** — the Wilson interval on 3/5 is [23.1%, 88.2%]. One session (2026-11-17) has no close print at all.

For reference, the 328-session deferred-expiry history has median |close − max pain| 78.6 pts and only 20.1% of sessions within 25 pts; max pain moved intraday on 57.6% of them. None of those 328 sessions is an expiry day (0 with expiry == session), so this is a weak-magnet reference, not a 0-DTE prior.

**The close is not in the chain.** It stops at 14:07. The 15:29 futures print is 25,395.0 with a last observed basis of 31.0, implying spot ≈ 25,364.0 — 86 pts from the last max pain (and 94 pts if the day-median basis is used instead). The expiry pin is therefore unverified, and the only close proxy available points away from the level, not toward it.

### 2.4 Event study (descriptive, n=1 each)

| time | event | spot | pre 15m | post 15m | post pct | futures post | OI post |
|---|---|---|---|---|---|---|---|
| 11:10 | ITM PE expansion (stated start) | 25,427.7 | 22.3 | 20.2 | 47% | 21.9 | 10,010 |
| 11:55 | morning-flow peak (start) | 25,456.5 | 14.0 | 31.7 | 70% | 8.9 | 139,035 |
| 12:00 | long-buildup end / max-pain step to 25,450 | 25,496.8 | 39.6 | -1.9 | 6% | -3.1 | 65,585 |
| 12:15 | post-buildup high | 25,495.0 | -1.9 | -7.5 | 19% | -13.4 | -88,140 |
| 13:05 | stated session-max ITM PE bucket | 25,421.3 | -36.5 | -35.9 | 79% | -29.9 | -33,475 |

For scale, the 90th percentile absolute 15-minute spot move is 43.2 pts (sd 28.9). No event is a natural experiment: each is n=1 and the window boundaries were chosen after looking at the day.

### 2.5 Cross-day counts (five 0-DTE sessions)

| trigger | h | trigger minutes | sessions | mean | excess | excess cluster 95% | positive sessions |
|---|---|---|---|---|---|---|---|
| itm_pe_volume_top_decile | 15m | 199 | 5 | 10.1 | 7.5 | [0.6, 12.6] | 3/5 |
| itm_pe_volume_top_decile | 30m | 182 | 5 | 20.1 | 13.7 | [6.4, 20.3] | 4/5 |
| itm_pe_volume_top_decile | 60m | 141 | 5 | 45.2 | 36.1 | [8.7, 53.3] | 4/5 |
| put_oi_long_buildup_15m | 15m | 280 | 4 | 6.3 | 3.7 | [-1.7, 11.2] | 3/4 |
| put_oi_long_buildup_15m | 30m | 271 | 4 | 9.4 | 2.9 | [-10.0, 20.5] | 2/4 |
| put_oi_long_buildup_15m | 60m | 258 | 4 | 12.1 | 3.0 | [-12.7, 26.1] | 3/4 |
| **baseline** | 15m | 1151 | 5 | 2.6 | 0.0 | [-3.3, 7.6] | — |
| **baseline** | 30m | 1086 | 5 | 6.5 | 0.0 | [-3.8, 13.8] | — |
| **baseline** | 60m | 963 | 5 | 9.1 | 0.0 | [-12.3, 27.6] | — |

The five sessions are pooled spot points, not futures, and three start late (10:04, 10:33, 12:04) or are short. The cluster bootstrap resamples whole sessions and computes the excess inside the same resample, so the session drift cancels; the intervals are still the widest honest thing five clusters can produce. The `positive sessions` column is the check that matters: an excess carried by one day is not a flow effect. Read the sign and the width, not the point estimate.

## 3. Section rubric

### 01 · pin_gamma — pin / gamma

**Evidenced**

- Max pain printed 5 levels and changed 10 times; modal level 25,400 held 45.9% of the session.
- Spot sat inside the near call/put wall band 95.9% of minutes — but the walls are re-derived each minute from the same OI surface, so this is near-tautological.
- Net GEX went from −252 at 12:00 to +262 by 14:07; the sign flip coincides with spot falling back through the put strikes that had been carrying the negative gamma.
- Distance-to-pin distribution within the session: median 29.3 pts; 85.2% of minutes within 50 pts and 41.4% within 25. The section's 85.2% within 50 matches this minute-level count; the 25-pt number is the one that separates a magnet from a tautology.

**Descriptive only**

- “Dealers are long/short gamma” is inferred from an OI-weighted Black-Scholes gamma formula with an assumed dealer sign convention — the data contains OI, not dealer positions.
- The pin “magnet” story is a same-minute identity between max pain and spot, not a forecast.
- Wall OI migration (25,500 CE 26.2M → 44.0M) is measured, but whether it is writing or buying needs price + OI together, and even then is an inference.

**Overclaims to avoid**

- “Pin held at 25,450” — true only from 12:00 to 14:07; max pain was 25,200 at the open and moved 10 times.
- Any expiry-close pin probability with a tight interval: the chain stops 80 minutes before the close and the local 0-DTE sample is five sessions, one of them truncated.
- “96% of the time price stays inside the walls” as a hit rate — the band is defined by the same snapshot it is scored against.
- Reading a GEX sign flip as a regime call — on 0-DTE the flip is largely mechanical as spot crosses strikes.

### 02 · participant_flow — participant flow

**Evidenced**

- Put OI built at fixed strikes (25,500 PE 6.97M → 21.0M between 11:00 and 12:15) while spot rose into them; that is an observable, strike-anchored build.
- OI persistence median ΔOI/Δvolume ≈ -0.018: most 0-DTE volume does not become open interest.
- Volume concentration (HHI) and burst times are measurable from tape cumulative volume.

**Descriptive only**

- “Bullish/bearish positioning” verdicts use price + OI change; buyer vs writer is inferred, not identified.
- The flow_bias / positioning.state fields are a vendor heuristic; they are not calibrated to forward returns anywhere in the repo.
- The section's own strike-level transition matrix persists only 35.2% of the time — a strike keeps its flow class barely one bucket in three, so the class is a description of the last 5 minutes, not a state.
- CE/PE OI changes include roll and expiry squaring, which is indistinguishable from conviction.

**Overclaims to avoid**

- “Institutions bought 135M of ITM puts at 13:05” — the 135M is a moving-window artefact and the counterparty is unknown.
- “Long buildup at 12:00 means continuation” — 39.2% of the session's 15-minute windows carry the same label and the forward return matches the baseline.
- Any claim about a specific participant type (FII/DII/prop) from chain data.

### 03 · vol_decay — IV / premium decay

**Evidenced**

- ATM IV and straddle value series exist at 1-minute resolution with full near-spot coverage.
- IV smile PCA: leading factors explain 46.2%/36.2% and the first loading is a rotation, not a parallel shift.
- Theta-dominated premium decay on a 0-DTE is arithmetic and can be shown exactly: the section's 25,500 PE attribution closes to a 0.5-pt residual on a −110.5-pt move.

**Descriptive only**

- IV crush/changes are surface statistics; the causal driver (spot, supply of options, event) cannot be separated with one session.
- Skew changes are quoted in vol points; translating them into a directional view is an assumption about the pricing kernel.
- Vendor IVs are model output and are noisy in the wings and deep ITM.

**Overclaims to avoid**

- “IV fell because dealers unwound” — no positioning data supports the attribution.
- “Cheap/expensive vol” without a realised-vol comparison over a matching window; the session's RV/IV ratio is a single draw.
- Fitting a term structure from one expiry — the snapshot carries one expiry only.

### 04 · futures_cross — futures / basis / cross-market

**Evidenced**

- Basis (futures − spot) median 38.8 pts, range 4.8–70.5; the basis series is computed from synchronised minute marks.
- Futures return / spot return contemporaneous correlation is 0.759 once the clocks are aligned (0.519 on the naive clock).
- SENSEX and NIFTY move together; the divergence series is measurable at 1-minute resolution.

**Descriptive only**

- “Futures lead spot by a minute” — 63.9% of that lead is the 28-second sampling offset; the residual is sub-minute.
- Basis widening as a “risk gauge” is a narrative; with one session it is a time series, not a signal.
- Cross-market divergence of a few basis points is inside the noise of two different cash indices.

**Overclaims to avoid**

- Any lead–lag trading rule from 290 observations without a synchronised clock.
- “Basis predicted the afternoon selloff” — the basis peak at 11:55 precedes a 57-pt rally to noon, not the 13:05 drop.
- Treating the 2026-11-23 futures contract's basis as pure sentiment — it contains six days of carry.

## 4. Best data flows for positioning

| # | flow | SNR | latency | sample | never alone because |
|---|---|---|---|---|---|
| 1 | 1-minute tape chain: per-strike Δvolume + ΔOI (moneyness-attributed) | 4/5 | 60s | 5 sessions | cumulative-sum recomputation over a moving strike set |
| 2 | Call/put wall OI at fixed strikes (25,500 CE, 25,500 PE) | 4/5 | 60s | 5 sessions | wall identity changes as OI migrates; strike labels drift |
| 3 | Net GEX sign + zero-cross from the snapshot surface | 3/5 | 60s | 1 session | dealer-sign assumption; 0-DTE mechanical flips |
| 4 | Futures price + OI at 1 minute | 4/5 | 1s–60s | 1 session (OI), 5 (price) | roll/expiry effects; OI is end-of-minute and lags the tape |
| 5 | Basis (futures − spot), clock-aligned | 3/5 | 60s | 1 session | contains carry; sensitive to the spot sample clock |
| 6 | Max pain / distance-to-pin | 2/5 | 60s | 5 sessions | recomputed from the same OI it is meant to predict |
| 7 | IV smile level/skew/curvature (PCA) | 2/5 | 60s | 1 session | vendor model IV, wing noise, one expiry only |

- **1-minute tape chain: per-strike Δvolume + ΔOI (moneyness-attributed)** — confirms: a build is anchored at fixed strikes and survives the moneyness attribution. Denies: a headline flow number that only exists as a difference of moving sums.
- **Call/put wall OI at fixed strikes (25,500 CE, 25,500 PE)** — confirms: a wall is being defended (OI up while price approaches and stalls). Denies: “wall rejected price” if OI is falling into the touch.
- **Net GEX sign + zero-cross from the snapshot surface** — confirms: a regime change that coincides with a vol/range change. Denies: a stable-gamma claim when the zero-cross sits within 20 pts of spot.
- **Futures price + OI at 1 minute** — confirms: a directional move is being financed by new positions. Denies: a “long buildup” whose OI change is inside the ordinary 15-minute range.
- **Basis (futures − spot), clock-aligned** — confirms: positioning stress when basis moves beyond its own daily range. Denies: a sentiment read when the move is inside the carry band.
- **Max pain / distance-to-pin** — confirms: a magnet only when the level is stable for hours and spot is inside 25 pts. Denies: pin forecasts on a day when max pain is still migrating.
- **IV smile level/skew/curvature (PCA)** — confirms: a genuine repricing when level and skew move together. Denies: a vol story that rests on a single wing strike.

## 5. Recommendations for the single HTML

- Every forward-looking chart carries an explicit n label and, where a bucket is used, the number of independent windows (n/h), not just the raw minute count.
- Draw uncertainty as a band, not a line: bootstrap CI for conditional means, Wilson interval for proportions. With n=5 sessions a proportion must be printed as “3 of 5”, never “60%”.
- Null states matter: show the unconditional baseline on every trigger chart so a reader can see whether the trigger did anything. A trigger curve without its baseline is decorative.
- No causal verbs. Replace “dealers defended”, “flow pushed”, “basis predicted” with “OI at 25,500 rose while spot stalled” — describe the joint observation.
- Truncation banner: the chain ends at 14:09. Anything about the close or the expiry pin must sit behind a visibly disabled state or be labelled “not in the data”.
- Decision-useful: clock-aligned futures/spot correlation (shows the artefact), strike-anchored OI build, basis with its carry band, max-pain distance with its migration timeline.
- Decorative unless paired with a baseline: GEX bars, IV surface 3D, streamgraphs of CE/PE volume, “pin score” gauges.
- Where a factor is statistical (surface PCA), show the loadings and the explained variance beside the time series so the reader can see it is not a pricing model.
- Use small multiples with event markers for the 11:10/11:55/12:00/12:15/13:05 windows rather than one annotated chart; five events on one axis is unreadable at 390 px.
- State the sample up front: “one session, five partial 0-DTE sessions, no out-of-sample”.

## 6. Today's read

| time | spot | max pain | ITM PE vol/min | futures close | futures OI |
|---|---|---|---|---|---|
| 11:10 | 25,425.1 | 25,400 | 2,606,760 | 25,464.0 | 11,482,835 |
| 11:55 | 25,452.8 | 25,400 | 896,480 | 25,492.0 | 11,493,755 |
| 12:00 | 25,483.8 | 25,450 | 6,939,400 | 25,527.0 | 11,574,810 |
| 12:15 | 25,498.6 | 25,450 | 4,756,310 | 25,541.5 | 11,639,485 |
| 13:05 | 25,433.0 | 25,450 | 21,986,575 | 25,462.0 | 11,533,990 |

**“12:00 long buildup”: mechanically confirmed, predictive content nil.** Price and OI both rose (57.6 pts close-to-close, +96,915 OI), which is the definition. It was unusually *large* for this session — 97th percentile for price and 97th for OI, with about 14 windows of that size — but it is not a rare *state*: 39.2% of 15-minute windows classify the same way (141 of 360), arriving in 13 separate episodes, so the 12:00 instance is not a unique event. Forward returns after the state are inside the baseline interval at 15/30/60m (shift p 0.679 at 15m). Note the section's +50.5 uses an 11:46 open while the +96,915 OI uses the 11:45 close — a mixed window; close-to-close is +57.6.

**“ITM PE expansion from 11:10”**: the 11:10 minute is not a flow event (2,606,760 vs a session median of 4,306,088 and a p90 of 11,046,542 — an ordinary minute, if anything below median). What actually expanded was put *OI* at fixed strikes as spot rose into them — 25,500 PE 6.97M → 21.0M between 11:00 and 12:15 — which is a strike-anchored build, not a moneyness-defined flow.

**“Session max 13:05 = 135M”**: not reproducible as flow. The raw cumulative-sum difference gives 507M for the 13:00–13:05 bucket; per-strike attribution gives 67.8M and 141.4M for the following five minutes, with the actual burst at 13:05–13:15 dominated by OTM puts while spot fell through 25,420.

**“Max pain held 25,450”**: it held from 12:00 to 14:07 but was 25,200 at the open and changed 10 times. “Held” describes the last third of the session only, and the futures-implied close sits ~86 pts away from it.

**Probabilities.** Nothing on this page supports a probability statement tighter than “3 of 5 recorded 0-DTE sessions closed within 25 points of max pain”. Position sizing should treat the flow reads as a scenario generator, not a hit rate.

