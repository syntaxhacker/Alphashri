# Quant review — NIFTY 0-DTE 2026-10-27

Scope: statistical validity of the four research sections, the effective sample behind each claim, and the flows worth building the HTML around. Expiry under test: 2026-10-27. Every figure below is computed by `scripts/market/nifty_research_quant_review.py --session 2026-10-27`; the JSON beside this file carries the full vectors. Price series: **tape_spot_1m**.

## 1. Data quality and effective sample

| Item | Value |
|---|---|
| Tape rows / window | 308 · 10:04:15–15:29:36 |
| 10s chain rows / window | 4400 · 10:04:12–15:29:59 |
| Snapshots | 308 · 10:04:15–15:29:36 |
| Futures candles | 0 · **no archive** |
| First sample after the 09:15 open | 49 minutes |
| Last sample before the 15:30 close | 0 minutes (close printed: yes) |
| Recorder failures | 18 (09:46:14–10:03:14, chain-failed×18) |
| Tape gaps >90s | 1 (max 1,160.1s) |
| 10s chain gaps >20s | 4 (max 1,129.0s) |
| Snapshot staleness (t − fetched_at) | median 0.057s, max 5.5s |
| Tape spot vs snapshot spot (same poll) | median 0.00 pts, max 0.00 — alignment check, not independent agreement |
| Null volume cells (tape chain) | 7,696 of 44,352 |
| Per-strike cumulative-volume drops (tape) | 0 |
| 10s chain cumulative-volume drops | 30,706 of 132,004 (23.3%) |
| Strike coverage | tape 144 strikes (20050–27200); 10s chain 34 strikes, ±850 pts |

**This session starts late.** The first recorded sample is 10:04:12, which is 49 minutes after the 09:15 open; the 18 recorder failures at 09:46:14–10:03:14 explain it (HTTPException: 401: Upstox token expired or invalid). No figure on this page covers the opening auction, the first-hour range, or the pre-10:00 OI book.

**One hole inside the window.** The tape has 1 gap above 90 seconds: 12:18:15 → 12:37:35 (1,160s ≈ 19.3 minutes). The 10s chain has 4 gaps above 20s and the same blackout. Every minute-level series is missing that block; forward returns that span it are dropped, not interpolated.

**Poll jitter is the first thing to fix.** The tape is nominally 1/minute, but the polling second drifts. Flooring raw timestamps to minutes collapses distinct prints onto one offset; every series here snaps to the minute key first. The chain feed samples at ~13.5 rows/minute, so it is a 3-5s feed, not a 10s one.

**What breaks second.** The 10-second chain's volume column is not a clean cumulative counter: 23.3% of consecutive per-strike reads go down. It is usable only after a running-max monotone repair, and never at 10-second resolution. The 1-minute tape chain is clean (0 per-strike drops) and covers the full strike board, so minute-level flow is built from the tape, not from the chain file.

**Moneyness drift is the trap in every flow figure.** A cumulative volume summed over “strikes above spot” changes membership whenever spot crosses a strike, so the difference of two such sums is not a flow. Each strike's cumulative volume is differenced first, then attributed to moneyness — which is what the numbers below do.

**The missing futures archive changes what can be tested.** Without a 1-minute futures file there is no second instrument to align against: the cross-instrument lead–lag section is reported as *not measurable* rather than estimated from a proxy. Price is the tape spot and the OI column used by the state classifier is combined CE+PE option OI — a different object from futures OI, and labelled as such wherever it appears.

| Series | n | n_eff (Bartlett) | ρ₁ | ρ₅ |
|---|---|---|---|---|
| tape_spot_1m_return | 307 | 278.9 | -0.075 | -0.086 |
| itm_pe_minute_volume | 307 | 79.9 | 0.387 | 0.102 |
| pe_oi_change | 307 | 125.8 | 0.203 | 0.059 |

Forward-return overlap: a 15-minute horizon leaves ~19.5 independent windows, 30m ~9.3, 60m ~4.1. With 5 recorded 0-DTE sessions the cross-day cluster count is 5, so a between-session confidence interval is wide by construction. **One session cannot establish an edge**: triggers are selected after seeing the day, the horizon overlap divides the sample by h, and the main 15m state collapses into 10 episodes. There is no out-of-sample period.

## 2. Statistical tests

### 2.1 Lead–lag

**Cross-instrument lead–lag is not measurable for 2026-10-27.** There is no 1-minute futures archive (`reports/nifty_2026-10-27/data/futures_1m.json` is absent), and substituting index futures from another date would mix sessions. What *is* clock-alignable is reported below: flow against price inside the same 1-minute tape, and spot against the ATM straddle inside the same chain feed.

Multiple testing: 63 flow correlations across three families and 21 lags. At α=0.05 that expects 3.2 false positives; the Bonferroni-critical |r| for n≈287 is 0.194. Lag convention: positive = flow leads price.

| family | best lag | r | 95% CI | n | p | clears Bonferroni | direction |
|---|---|---|---|---|---|---|
| itm_pe_volume_vs_price | -1 | -0.228 | [-0.331, -0.118] | 306 | 0.0000 | yes | price_leads |
| itm_pe_oi_vs_price | -1 | 0.344 | [0.241, 0.439] | 306 | 0.0000 | yes | price_leads |
| call_wall_oi_vs_price | -4 | -0.227 | [-0.331, -0.117] | 303 | 0.0001 | yes | price_leads |

3 of 3 families clear the Bonferroni threshold. **None** of them sits at a positive lag: every survivor is measured after the move, which is a reporting lag, not a forecast. The remaining families do not clear it at any lag from −5 to +15.

Inside the chain feed (306 minutes where the ATM straddle is ≥ ₹5, median ₹92.84): the signed spot change and the straddle change correlate -0.101 (95% CI [-0.210, 0.012]) — **an ATM straddle is delta-neutral, so that is the expected null and it is a neutrality check, not a finding.** The gamma link (straddle change vs same-minute absolute move) is 0.149 [0.037, 0.257]. The IV-lead test (straddle change vs the next minute's absolute move) is 0.094 [-0.019, 0.204] against a 5% critical |r| of 0.112: **no implied-vol-leads-realised-move effect survives** on this session.

### 2.2 Conditional forward returns (single session)

ITM PE means put strikes strictly above spot (≥ ₹1 intrinsic); each strike's cumulative volume is differenced first, then attributed by the prior minute's moneyness. Futures points when the archive exists, index points otherwise.

Triggers: ITM PE minute volume ≥ p90 (14,774,487), a 15-minute joint price/OI move (tape_spot_1m price + combined option OI), and a 15-minute call-wall build ≥ p90 (1,806,090). The baseline is the same horizon over every minute. `shift p` circularly shifts the trigger mask and asks how often the null excess is as large — it preserves the trigger's own run structure.

| trigger | h | n | episodes | mean | 95% CI | hit | excess vs base | shift p | in worst 20m |
|---|---|---|---|---|---|---|---|---|---|
| itm_pe_volume_top_decile | 15m | 25 | 18 | 6.1 | [-11.4, 22.2] | 64.0% | 9.3 | 0.238 | 10% |
| itm_pe_volume_top_decile | 30m | 23 | 18 | 9.0 | [-25.5, 42.1] | 60.9% | 8.5 | 0.594 | 10% |
| itm_pe_volume_top_decile | 60m | 20 | 18 | 5.7 | [-47.5, 66.4] | 50.0% | 6.7 | 0.752 | 10% |
| price_oi_up_15m | 15m | 57 | 10 | -6.5 | [-15.4, 2.0] | 38.6% | -3.4 | 0.779 | 0% |
| price_oi_up_15m | 30m | 51 | 10 | -18.5 | [-30.2, -6.8] | 15.7% | -19.0 | 0.325 | 0% |
| price_oi_up_15m | 60m | 55 | 10 | 10.2 | [-1.3, 22.9] | 61.8% | 11.2 | 0.743 | 0% |
| price_oi_down_15m | 15m | 59 | 12 | -3.7 | [-16.3, 9.3] | 47.5% | -0.6 | 0.975 | 4% |
| price_oi_down_15m | 30m | 68 | 12 | 12.8 | [-4.5, 27.5] | 70.6% | 12.2 | 0.528 | 4% |
| price_oi_down_15m | 60m | 60 | 12 | 10.3 | [-18.8, 40.4] | 63.3% | 11.4 | 0.571 | 4% |
| call_wall_build_top_decile | 15m | 23 | 6 | 22.1 | [7.6, 37.2] | 73.9% | 25.2 | 0.179 | 0% |
| call_wall_build_top_decile | 30m | 23 | 6 | 28.9 | [-4.6, 64.6] | 60.9% | 28.4 | 0.343 | 0% |
| call_wall_build_top_decile | 60m | 16 | 6 | 15.7 | [-17.1, 49.2] | 56.2% | 16.7 | 0.580 | 0% |
| **baseline** | 15m | 278 | — | -3.1 | [-14.4, 8.1] | 46.8% | 0.0 | — | — |
| **baseline** | 30m | 260 | — | 0.5 | [-22.8, 21.8] | 49.2% | 0.0 | — | — |
| **baseline** | 60m | 230 | — | -1.0 | [-37.3, 33.2] | 51.7% | 0.0 | — | — |

The session's worst 20-minute window is 10:04–10:24 (-103.0 pts, starting at the first recorded sample — the pre-10:04 stretch is not in the data). No trigger×horizon cell has a raw shift p below 0.05, and the `episodes` column is the honest n: consecutive trigger minutes are one observation. A CI that excludes zero can still be an excess of zero — the interval covers the trigger *level*, while `shift p` tests the excess against the baseline. The `in worst 20m` column shows how much of each trigger is just the session's worst 20-minute stretch re-labelled.

### 2.3 Pin probability

Within-session distance from spot to max pain: median 14.4 pts (n=308 minutes). Max pain printed 3 distinct levels (22,700, 22,750, 22,800), changed 4 times, and sat at 22,750 for 66.2% of the session.

| band | minutes | share | Wilson 95% |
|---|---|---|---|
| ≤ 15 pts | 160 | 51.9% | [46.4%, 57.5%] |
| ≤ 25 pts | 227 | 73.7% | [68.5%, 78.3%] |
| ≤ 50 pts | 299 | 97.1% | [94.5%, 98.5%] |
| ≤ 100 pts | 308 | 100.0% | [98.8%, 100.0%] |

Across the 5 recorded 0-DTE sessions: 3/5 closes within 25 pts, 4/5 within 50, 4/5 within 100; median 21.9 pts. **Counts, not probabilities** — the Wilson interval on 3/5 is [23.1%, 88.2%]. 1 of 5 sessions (2026-11-17) stops before 15:25, so its “close” is the last recorded spot, not a settlement. **Excluding the truncated session**, 2 of 4 genuine closes sit within 25 pts (Wilson [0.150, 0.850]) and 3 within 50.

For reference, the 328-session deferred-expiry history has median |close − max pain| 78.6 pts and only 20.1% of sessions within 25 pts; max pain moved intraday on 57.6% of them. 0 of those 328 are expiry sessions, so this is a weak-magnet reference, not a 0-DTE prior.

**The close is in the data.** Last chain print 15:29 at spot 22,749.8, flagged `cas` (closing auction session); the tape_spot_1m close is 22,749.8 at 15:29, 0.25 pts from the last max pain (22,750), -0.2 pts above the put wall and 50.2 below the call wall. This is a settlement-print distance, so it is a real pin outcome — and n=1.

### 2.4 Event study (descriptive, n=1 each)

| time | kind | spot | pre 15m | post 15m | post pct | PE vol post | GEX |
|---|---|---|---|---|---|---|---|
| 10:21 | move | 22,700.7 | -85.2 | 44.9 | 82% | 89,472,305 | -74.6 |
| 12:37 | flow | 22,775.0 | n/a | 16.4 | 40% | 80,340,325 | 82.3 |
| 13:09 | flow | 22,735.3 | -49.0 | -28.6 | 62% | 138,230,885 | -171.4 |
| 13:13 | move | 22,702.2 | -81.3 | -3.5 | 12% | 106,753,595 | -160.4 |
| 14:15 | flow | 22,640.8 | -53.0 | 32.1 | 66% | 139,942,660 | -232.7 |
| 14:40 | move | 22,744.8 | 80.9 | 2.6 | 8% | 136,966,180 | 364.5 |

Events are detected, not authored: top-3 non-overlapping 15-minute moves (30-minute separation) and top-3 ITM PE minutes (20-minute separation); no hand-picked times. For scale, the 90th percentile absolute 15-minute move is 52.1 pts (sd 31.6). No event is a natural experiment: each is n=1 and every window is measured after the fact.

Max-pain relocations (first four): 12:44 22,750→22,800; 13:04 22,800→22,750; 13:29 22,750→22,700; 14:53 22,700→22,750.

### 2.5 Cross-day counts (all recorded 0-DTE sessions)

| trigger | h | trigger minutes | sessions | mean | excess | excess cluster 95% | positive sessions |
|---|---|---|---|---|---|---|---|
| itm_pe_volume_top_decile | 15m | 199 | 5 | 10.1 | 7.5 | [0.7, 12.2] | 3/5 |
| itm_pe_volume_top_decile | 30m | 182 | 5 | 20.1 | 13.7 | [6.4, 21.8] | 4/5 |
| itm_pe_volume_top_decile | 60m | 141 | 5 | 45.2 | 36.1 | [8.6, 53.3] | 4/5 |
| put_oi_up_15m | 15m | 280 | 4 | 6.3 | 3.7 | [-1.7, 9.3] | 3/4 |
| put_oi_up_15m | 30m | 271 | 4 | 9.4 | 2.9 | [-9.3, 20.5] | 2/4 |
| put_oi_up_15m | 60m | 258 | 4 | 12.1 | 3.0 | [-12.7, 27.4] | 3/4 |
| **baseline** | 15m | 1151 | 5 | 2.6 | 0.0 | [-3.3, 7.6] | — |
| **baseline** | 30m | 1086 | 5 | 6.5 | 0.0 | [-2.9, 14.4] | — |
| **baseline** | 60m | 963 | 5 | 9.1 | 0.0 | [-12.3, 27.6] | — |

The pooled sessions are spot points, not futures. 3 of 5 start late (2026-10-13 12:04, 2026-10-19 10:33, 2026-10-27 10:04) or contain a recorder hole, so their minute counts are not comparable. The cluster bootstrap resamples whole sessions and computes the excess inside the same resample, so the session drift cancels; the intervals are still the widest honest thing 5 clusters can produce. The `positive sessions` column is the check that matters: an excess carried by one day is not a flow effect.

`2026-10-19` contributes zero put-OI-up minutes, so that trigger's session count is 4 and not 5: its put OI fell across the whole recorded session (303.3M → 214.8M, net -88.5M), so a 15-minute OI *increase* never occurred. That is a real state of the book, not a missing file.

The 15-minute row with the widest support is `itm_pe_volume_top_decile`: 3/5 sessions positive, mean excess 7.5 pts, cluster CI [0.68, 12.17]. The interval excludes zero — with this few clusters that is suggestive of a pooled effect and still not a validated signal. Every row here is a hypothesis with the day effect resampled out, nothing more.

## 3. Section rubric

### 01 · pin_gamma — pin / gamma

**Evidenced**

- Max pain printed 3 levels and changed 4 times; modal level 22,750 held 66.2% of the recorded minutes.
- Spot sat inside the near call/put wall band 88.0% of minutes — but the walls are re-derived each minute from the same OI surface, so this is near-tautological.
- Distance-to-pin within the session: median 14.4 pts; 97.1% of minutes within 50 and 73.7% within 25.
- Close observation: 22,749.8 at 15:29 vs last max pain 22,750 — 0.25 pts (a settlement hit, n=1).

**Descriptive only**

- “Dealers are long/short gamma” is inferred from an OI-weighted Black-Scholes gamma formula with an assumed dealer sign convention — the data contains OI, not dealer positions.
- The pin “magnet” story is a same-minute identity between max pain and spot, not a forecast.
- Wall OI migration is measured, but whether it is writing or buying needs price plus OI together, and even then is an inference.

**Overclaims to avoid**

- Any expiry-close pin probability with a tight interval: the recorded 0-DTE sample is 5 sessions and 1 of them stops before 15:25.
- “Price stays inside the walls X% of the time” as a hit rate — the band is defined by the same snapshot it is scored against.
- Reading a GEX sign flip as a regime call — on 0-DTE the flip is largely mechanical as spot crosses strikes.

### 02 · participant_flow — participant flow

**Evidenced**

- ITM put volume concentrates: the top-10 minutes carry 15.9% of session ITM PE volume, peak 56,982,445/min at 12:37.
- OI persistence median ΔOI/Δvolume ≈ -0.059: negative, so OI is being retired faster than volume accumulates over the 15-minute windows — net closing, not building.
- Volume concentration (HHI) and burst times are measurable from tape cumulative volume; 38 minutes exceed 3 MAD after the first 15.

**Descriptive only**

- “Bullish/bearish positioning” verdicts use price + OI change; buyer vs writer is inferred, not identified.
- The flow_bias / positioning.state fields are a vendor heuristic; they are not calibrated to forward returns anywhere in the repo.
- CE/PE OI changes include roll and expiry squaring, which is indistinguishable from conviction.

**Overclaims to avoid**

- Any claim about a specific participant type (FII/DII/prop) from chain data.
- “Institutions bought N of ITM puts at time T” — a moving-window cumulative-sum artefact, with unknown counterparty.
- “Price/OI up state means continuation” — 38.6% hit rate and an excess inside the bootstrap interval is not an edge.

### 03 · vol_decay — IV / premium decay

**Evidenced**

- ATM straddle and per-strike IVs exist at 1-minute resolution (308 snapshots, 4400 chain rows).
- ATM straddle decayed 81.2% over the recorded window (145.45 → 27.40).
- IV smile PCA on 305 snapshots: PC1/PC2 explain 45.1%/34.1%; PC1 shape linear.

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

- **No futures archive for this session**, so basis, futures OI and cross-market divergence are unavailable — they are not estimated from a proxy.
- What survives: same-clock flow-vs-price correlations and the ATM-straddle gamma/lead tests inside the chain feed.
- Chain feed signed spot/straddle r=-0.101 (delta-neutral null); gamma link 0.149.

**Descriptive only**

- Cross-instrument lead–lag is unmeasurable here; any figure quoted for it would come from a different date.
- The tape spot is the index print, so intraday price discovery between cash and futures cannot be tested on this session.

**Overclaims to avoid**

- Quoting a futures lead/lag for a session with no futures file.
- Substituting another date's futures series and calling it this session's.

## 4. Best data flows for positioning

| # | flow | SNR | latency | sample | never alone because |
|---|---|---|---|---|---|
| 1 | 1-minute tape chain: per-strike Δvolume + ΔOI (moneyness-attributed) | 4/5 | 60s | 5 sessions | cumulative-sum recomputation over a moving strike set |
| 2 | Call/put wall OI at fixed strikes | 4/5 | 60s | 5 sessions | wall identity changes as OI migrates; strike labels drift |
| 3 | Net GEX sign + zero-cross from the snapshot surface | 3/5 | 60s | 1 session | dealer-sign assumption; 0-DTE mechanical flips |
| 4 | Price + OI at 1 minute | 4/5 | 1s–60s | 1 session | combined option OI, not futures OI; contains both legs |
| 5 | Max pain / distance-to-pin | 2/5 | 60s | 5 sessions | recomputed from the same OI it is meant to predict |
| 6 | ATM straddle level + slope (premium decay) | 3/5 | 60s | 1 session | delta and theta both move it; cannot separate without a surface fit |
| 7 | IV smile level/skew/curvature (PCA) | 2/5 | 60s | 1 session | vendor model IV, wing noise, one expiry only |

- **1-minute tape chain: per-strike Δvolume + ΔOI (moneyness-attributed)** — confirms: a build is anchored at fixed strikes and survives the moneyness attribution. Denies: a headline flow number that only exists as a difference of moving sums.
- **Call/put wall OI at fixed strikes** — confirms: a wall is being defended (OI up while price approaches and stalls). Denies: “wall rejected price” if OI is falling into the touch.
- **Net GEX sign + zero-cross from the snapshot surface** — confirms: a regime change that coincides with a vol/range change. Denies: a stable-gamma claim when the zero-cross sits within 20 pts of spot.
- **Price + OI at 1 minute** — confirms: a directional move is being financed by new positions. Denies: a “long buildup” whose OI change is inside the ordinary 15-minute range.
- **Max pain / distance-to-pin** — confirms: a magnet only when the level is stable for hours and spot is inside 25 pts. Denies: pin forecasts on a day when max pain is still migrating.
- **ATM straddle level + slope (premium decay)** — confirms: theta burn is the dominant intraday force on a 0-DTE. Denies: a directional read taken from straddle value alone.
- **IV smile level/skew/curvature (PCA)** — confirms: a genuine repricing when level and skew move together. Denies: a vol story that rests on a single wing strike.

## 5. Recommendations for the single HTML

- Every forward-looking chart carries an explicit n label and, where a bucket is used, the number of independent windows (n/h), not just the raw minute count.
- Draw uncertainty as a band, not a line: bootstrap CI for conditional means, Wilson interval for proportions. A proportion from a handful of sessions must be printed as “k of n”, never a bare percentage.
- Null states matter: show the unconditional baseline on every trigger chart so a reader can see whether the trigger did anything. A trigger curve without its baseline is decorative.
- No causal verbs and no unsourced participant claims. Replace “dealers defended”, “flow pushed”, “basis predicted” with “OI at strike X rose while spot stalled” — describe the joint observation.
- Coverage banner: the recording starts 10:04:12, 49 minutes after the open. Nothing before that is on the page — not the opening range, not the first-hour OI book.
- Gap marker: 12:18:15–12:37:35 is missing from the tape and the chain. Charts must break the line, not interpolate across it.
- Label the price source on every chart: this page uses the tape spot, not futures, and there is no basis series.
- Decision-useful: strike-anchored OI build, max-pain distance with its migration timeline, ATM straddle decay, the clock-aligned flow-vs-price cross-correlation with its band.
- Decorative unless paired with a baseline: GEX bars, IV surface 3D, streamgraphs of CE/PE volume, “pin score” gauges.
- Where a factor is statistical (surface PCA), show the loadings and the explained variance beside the time series so the reader can see it is not a pricing model.
- Use small multiples with the detected event markers rather than one annotated chart; several events on one axis is unreadable at 390 px.
- State the sample up front: one session, a handful of partial 0-DTE sessions, no out-of-sample.

## 6. Session read

| item | value |
|---|---|
| Open (first sample) | 22,796.75 at 10:04 |
| Close (last sample) | 22,749.75 at 15:29 — `cas` flag set |
| Change over the recorded window | -47.00 pts |
| High / low | 22,825.15 at 12:43 / 22,640.75 at 14:15 |
| Range | 184.4 pts |
| ITM PE flow | median 4,720,462/min, p90 14,774,487, peak 56,982,445 at 12:37 |
| Top-10 flow minutes | 15.9% of session ITM PE volume |
| Net GEX | 166.0 → -10,351.9 (min -10,351.9, max 403.6) |
| ATM straddle | 145.45 at 10:04 → 27.40 at 15:27 (81.2% of premium gone) |
| Close vs max pain | 0.25 pts |
| Spot inside the near wall band | 88.0% of minutes |

**The 15-minute price/OI state.** 57 minute-observations classify as price-up-with-OI-up, in 10 episodes; forward 15-minute returns after the state average -6.5 pts against a -3.1-pt baseline (excess -3.4, shift p=0.779). The state mean sits inside its own bootstrap interval and the excess is not separable from the session baseline. The OI leg is combined option OI, so the label describes joint direction, not futures positioning.

**Probabilities.** Nothing on this page supports a probability statement tighter than “2 of 4 recorded 0-DTE sessions with a genuine close settled within 25 points of max pain” (counting last prints instead of closes gives 3 of 5, which includes a session that stops at 14:07). Position sizing should treat the flow reads as a scenario generator, not a hit rate.

