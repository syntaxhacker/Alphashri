# NIFTY tape — quant review, 2026-11-18

Expiry **2026-11-23** · contract `NSE_FO|61471` · generated 2026-11-18T16:25:22+05:30

## Simple read

- Cash opened 25,323.15 against a 25,387.40 prior close (-0.25%), made its high at 25,390.80 in the 09:17 minute, sold to 25,141.80 at 13:08, and finished 25,220.90 at 15:14 (-0.66% on the day).
- That is a 249.00-point range (0.98%) with the close in the bottom 68% of it; the worst peak-to-trough drawdown was -0.93% into 13:40, and the tape then recovered only 75.80 of the 236.00 points it lost.
- Futures held a +11.28-point premium on average (range -34.45 to +38.80) while open interest rose +1.66% and price gave up 130.00 points — the short-buildup combination, which was 35% of 5-minute buckets.
- Options built call OI all morning (peak +70% over the 09:16 print at 13:52) and trimmed it into the close, ending +51.4% on calls and +19.5% on puts, with PCR 0.85 (session range 0.76-1.08).
- Day-change OI says the other half: at 15:14 calls were still 1.04M lots net added against yesterday's close while the last 30 minutes were a net trim — the level and the flow disagree by construction, and both are true.
- Put buying was front-loaded: the largest non-overlapping 5-minute ITM put build was 09:19-09:24 (19,570 lots), part of an opening burst rather than a late-session hedge.
- Max pain sat at 25,100 into the close against spot 25,221, and the call wall 25,500 stayed 284 points overhead — no wall test, so the tape was flow-driven, not pin-driven.
- Biggest single moves were 71.65 / 104.10 / 152.35 points over 5/15/30 minutes. The 5-minute one is in the top 1% of prior windows, but today's *maximum* sits only at the 63rd percentile of the prior 19 session maxima — one sharp leg, not an unusual total excursion.

## Quant read

- **Move size, two ways.** Today's maximum absolute 5/15/30-minute moves were 71.65 / 104.10 / 152.35 points. Against pooled windows that is the 99th / 99th / 99th percentile, but against each prior session's own maximum it is only the 63rd / 42nd / 63rd (prior session maxima: median 109.90 points at 15m, max 193.00). Pooled-window percentiles are inflated by overlap; the session-maxima line is the one with effective n = 19.
- **Gap and day return.** Today's -0.25% gap is at the 24th percentile of 17 complete prior sessions (mean +0.24%, sd 0.59%), and the -0.66% day sits at the 12th percentile of the prior -0.84% to +1.80% 5-95 band — a weak day, inside the band. Truncated sessions (2026-11-13, 2026-11-17) are excluded from this comparison because their last bar is mid-afternoon.
- **Morning selloff conditional.** 3 of 17 sessions were down at least 0.4% by 11:00; their 11:00→15:14 mean was +0.455% against +0.138% unconditional (difference +0.318%, observed values +0.372%, +0.544%, +0.450%, between-session permutation p=0.328). n=3 is too small for a confidence interval, so none is quoted. Today was -0.35% at 11:00, so it is not in the state at all.
- **ITM put bursts.** Across 18 sessions, 106 non-overlapping 5-minute buckets cleared the 0.45% threshold (16 effective sessions). Their forward 15-minute return averaged +0.029% against +0.009% unconditional (delta +0.021%, CI -0.005 to +0.063%, within-session permutation p=0.210, sign test p=0.206). There is no measurable follow-through: put buying marks where the move has been, not where it is going.
- **Basis extremes (today only).** A bottom-decile basis (<= -6.39) was followed by a mean -24.08-point 30-minute move (n=36 overlapping minutes, 7 independent 15-minute blocks, CI -44.14 to -3.33); the top decile (>= +26.22) by +3.11 points, CI straddling zero. A negative basis is what a futures-led selloff looks like, so this is momentum confirmation, not a forecast — and there is no futures history on disk to test it against.
- **Close unwind.** Between 14:28-15:29 call OI fell -5.60% and put OI -4.98% — the 55th / 70th percentile against 20 prior complete sessions (their median was -10.07% / -9.79%). Today's unwind was milder than typical, so the close was not an unusual liquidation.

## Evidence table

| Metric | Value | Change / rank | Source | Note |
|---|---|---|---|---|
| Cash open → last live close | 25,323.15 → 25,220.90 | -0.66% | snapshot 1-min bars | last live 15:14; CAS print 25,227.95 |
| Session range | 25,141.80 – 25,390.80 | 249.00 pts (0.98%) | snapshot 1-min bars | high 09:17, low 13:08 |
| Max drawdown | -236.00 pts | -0.93% | 1-min closes | trough 13:40, recovered 75.80 pts |
| Futures basis | +11.28 avg | -34.45 … +38.80 | futures tape | 90% inside -12.5 … +29.1 |
| Futures OI | 11,404,250 → 11,593,465 | +1.66% | futures tape | price down + OI up = short buildup |
| Call OI (window) | 129,384,710 → 195,937,885 | +51.4% | tape chain | peak 219,380,265 at 13:52 |
| Put OI (window) | 139,676,680 → 166,973,820 | +19.5% | tape chain | peak 172,240,185 at 11:43 |
| PCR (OI) | 1.08 → 0.85 | 0.76 … 1.08 | tape | close at 57th pct of session |
| Max pain | 25,000 → 25,100 | -116 vs tape spot | tape | 23 migrations |
| Call / put wall | 25,500 / 25,000 | +284 / -216 pts | tape walls | 23 wall moves |
| ATM IV | 15.67 → 13.95 | 13.88 … 15.67 | snapshot iv_surface | put skew -0.14 vol pts |
| ITM put flow | 19,570 lots peak 5m | -1,869 lots avg 5m bucket | tape chain | conservation ok=True |
| 15m max move vs history | 104.10 pts | 99th pct of windows / 42nd pct of session maxima | 19 prior sessions | overlap inflates window pct; session maxima carry effective n |

### Session shape

| Item | Value |
|---|---|
| Open | 25,323.15 |
| High | 25,390.80 |
| Low | 25,141.80 |
| Last live close | 25,220.90 |
| Post-freeze print | 25,227.95 |
| Prior close | 25,387.40 |
| Gap % | -0.25 |
| Day change (last live) % | -0.66 |
| Range (pts) | 249.00 |
| Close in range % | 31.8 |
| Max drawdown % | -0.93 |
| Recovery (pts) | 75.80 |

Extremes: the bar low is 25,141.80 at 13:08 (a wick — the lowest 1-minute **close** was 25,145.10 at 13:40), and the bar high is 25,390.80 at 09:17 against a highest close of 25,381.10 at 09:16.

Largest moves (exact close-to-close offsets, not summed bars):

| Horizon | Largest up | Largest down | Max abs | sd |
|---|---|---|---|---|
| 5m | 09:53 +53.80, 13:53 +53.30 | 09:29 -71.65, 09:27 -70.00 | 71.65 | 18.52 |
| 15m | 13:57 +88.25, 10:01 +77.40 | 09:46 -104.10, 09:39 -99.10 | 104.10 | 31.34 |
| 30m | 14:18 +88.05, 14:13 +84.80 | 09:46 -152.35, 09:45 -141.70 | 152.35 | 39.66 |

### Futures

- Basis: mean +11.28, median +12.00, sd 12.65, p05 -12.51, p95 +29.08; low -34.45 at 09:17, high +38.80 at 15:12. 84% of minutes were in premium.
- OI 11,404,250 → 11,593,465 (+1.66%), peak 11,643,840 at 14:10; price 25,370.00 → 25,240.00 (-130.00) from 09:16 (basis is unavailable at 09:15).

5-minute OI/price regimes:

| Regime | Buckets | Share | fwd 15m mean | fwd 15m median | share negative |
|---|---|---|---|---|---|
| short_buildup | 25 | 35% | +1.26 | +7.00 | 44% |
| long_buildup | 21 | 29% | +5.22 | -2.00 | 52% |
| long_unwinding | 14 | 19% | -18.57 | -23.30 | 83% |
| short_covering | 12 | 17% | -20.98 | -14.90 | 73% |

Largest single-minute OI changes:

| Minute | ΔOI | Δprice | Regime |
|---|---|---|---|
| 10:43 | -65,845 | -13.50 | long_unwinding |
| 13:46 | +41,535 | -5.40 | short_buildup |
| 13:07 | +32,890 | -13.60 | short_buildup |
| 10:17 | -22,360 | +0.40 | short_covering |
| 09:40 | +21,385 | +7.10 | long_buildup |
| 10:46 | +17,875 | +9.00 | long_buildup |
| 14:10 | +16,380 | -4.50 | short_buildup |
| 09:18 | +11,310 | -22.90 | short_buildup |

30-minute windows:

| Window | Δprice | ΔOI | Volume | Basis start→end | Regime |
|---|---|---|---|---|---|
| 09:16-09:44 | -127.20 | +80,860 | 573,560 | +3.6 → +7.5 (+3.8) | short_buildup |
| 09:45-10:14 | +50.00 | +6,695 | 292,045 | +1.5 → -10.5 (-12.0) | long_buildup |
| 10:15-10:44 | -47.90 | -73,840 | 255,580 | -11.8 → -2.9 (+9.0) | long_unwinding |
| 10:45-11:14 | +16.10 | +34,190 | 115,050 | +13.9 → +0.5 (-13.4) | long_buildup |
| 11:15-11:44 | +19.60 | +8,515 | 79,430 | +6.1 → +1.1 (-5.0) | long_buildup |
| 11:45-12:14 | +5.00 | +24,765 | 77,740 | -7.3 → +17.6 (+24.9) | long_buildup |
| 12:15-12:44 | -65.30 | +32,825 | 249,275 | +18.2 → +20.2 (+2.0) | short_buildup |
| 12:45-13:14 | -18.20 | +59,345 | 362,635 | +13.2 → +20.1 (+7.0) | short_buildup |
| 13:15-13:44 | +9.00 | +14,625 | 191,230 | +12.1 → +28.4 (+16.4) | long_buildup |
| 13:45-14:14 | +90.60 | +52,715 | 164,710 | +7.8 → +21.8 (+13.9) | long_buildup |
| 14:15-14:44 | -6.30 | -7,800 | 148,980 | +13.2 → +20.2 (+7.1) | long_unwinding |
| 14:45-15:14 | -9.50 | -35,750 | 150,865 | +11.2 → +23.6 (+12.4) | long_unwinding |

### Options

| Item | Value |
|---|---|
| Call OI | 129,384,710 → 195,937,885 (+51.4%) |
| Put OI | 139,676,680 → 166,973,820 (+19.5%) |
| Session volume | CE 25,488,985 lots / PE 26,746,560 lots |
| PCR(OI) | 1.08 → 0.85, range 0.76-1.08 |
| PCR(vol) | 0.90 → 1.05 |
| Max pain | 25,000 → 25,100 (23 migrations) |
| Walls | call 25,500 (+284) / put 25,000 (-216) |
| ATM IV | 15.67 → 13.95, range 13.88-15.67 |
| Put skew | -0.14 vol pts at close (mean +0.50) |
| ATM straddle | 379.65 → 331.35 |

Max-pain path (23 migrations, 6 of them in the first 30 minutes): 25,000 → 25,100 (09:17) → 25,150 (09:23) → 25,200 (09:27) → 25,150 (09:29) → 25,200 (09:34) → 25,150 (09:44) → 25,100 (09:48) → 25,150 (09:50) …

Wall moves (23, 6 in the first 30 minutes — the early flips are adjacent-strike noise, not decisions): 09:17 put 25,500→25,300; 09:30 put 25,300→25,000; 09:31 put 25,000→25,300; 09:35 put 25,300→25,000; 09:36 put 25,000→25,300; 09:37 put 25,300→25,000 …

**Day-change OI vs interval delta.** Different objects; never add or compare them as one series.

| Time | CE OI level | CE day-change vs prev close | CE last-30m delta | PE day-change | PE last-30m delta |
|---|---|---|---|---|---|
| 09:16 | 129,384,710 | 13,542 lots | +0 lots | 10,136 lots | +0 lots |
| 10:00 | 181,373,855 | 813,375 lots | +343,326 lots | 390,358 lots | +112,087 lots |
| 11:00 | 196,905,280 | 1,052,320 lots | +149,264 lots | 463,402 lots | -8,477 lots |
| 12:00 | 199,434,560 | 1,091,232 lots | +21,672 lots | 490,108 lots | +9,315 lots |
| 13:00 | 212,831,970 | 1,297,346 lots | +149,677 lots | 413,804 lots | -76,065 lots |
| 14:00 | 211,182,205 | 1,271,965 lots | -89,720 lots | 451,248 lots | +734 lots |
| 15:14 | 195,937,885 | 1,037,437 lots | -87,112 lots | 430,092 lots | -65,916 lots |

The tape's own `ce_oi_change_day` field exists for only 50 of 385 minutes (from 14:50); the snapshot `control` block carries it all day, which is why the day-change column comes from there.

### Flow — ITM put OI, prior-moneyness attribution

Definition: strike > spot of the PRIOR row; universe intersection of the two chain windows (>=40 strikes); buckets non-overlapping 5 minutes, 09:15-aligned. Excluded: backfilled 09:15 row, minutes after 15:14 (frozen spot), gaps > 4 minutes.

Conservation: the sum of 358 interval deltas on the 157 strikes present at both session ends is 27,297,140 units against an end-to-end change of 27,297,140 (abs diff 0, ok=True). The ITM flow sum (-8,747,115) deliberately does not equal an end-to-end ITM change (-2,884,895): the ITM set grows as spot falls, so it is a flow measure, never a stock.

Episode threshold: max(300,000 units, p90 of positive 1-minute adds); today that p90 was 201,955 units, so the floor binds — the threshold is an absolute 300,000 units (4,615 lots) per minute.

Largest non-overlapping 5-minute ITM put builds (these are the events):

| Window | ΔITM PE OI | Lots | % of ITM start | CE OTM ΔOI | Spot Δ |
|---|---|---|---|---|---|
| 09:19–09:24 | +1,272,050 | +19,570 | +6.83% | +6,701,565 | +13.2 |
| 09:16–09:19 | +929,045 | +14,293 | +5.97% | +11,059,555 | -29.9 |
| 10:04–10:09 | +747,500 | +11,500 | +4.06% | -52,390 | -26.4 |
| 09:54–09:59 | +604,500 | +9,300 | +2.36% | -362,375 | +12.6 |
| 09:59–10:04 | +569,335 | +8,759 | +3.14% | +463,190 | +6.7 |
| 10:14–10:19 | +485,420 | +7,468 | +1.73% | +129,675 | -22.1 |

Rolling (overlapping) 5-minute maximum: +1,856,335 units at 09:22 — overlapping 5-minute windows repeat one burst ~5x; the non-overlapping bucket at the same time is the event.

Single-minute additions with the strikes that carried them (moneyness from the prior minute's spot, so no look-ahead):

| Minute | ΔITM PE OI | Lots | % of ITM start | Stable Δ | Top strikes (Δ lots) |
|---|---|---|---|---|---|
| 09:25 | +679,055 | +10,447 | +3.35% | +321,165 | 25350 (+5,506), 25400 (+3,700), 25500 (+449) |
| 09:22 | +533,975 | +8,215 | +2.77% | +227,825 | 25350 (+4,710), 25400 (+2,580), 25500 (+275) |
| 09:19 | +506,415 | +7,791 | +3.17% | +506,415 | 25400 (+5,750), 25500 (+943), 25450 (+829) |
| 09:31 | +345,670 | +5,318 | +1.28% | +61,425 | 25300 (+4,373), 25350 (+790), 25400 (+184) |
| 09:18 | +340,925 | +5,245 | +2.18% | +340,925 | 25400 (+3,952), 25450 (+822), 25500 (+428) |
| 10:07 | +326,950 | +5,030 | +1.20% | +326,950 | 25300 (+3,946), 25400 (+566), 25350 (+419) |
| 09:35 | +302,640 | +4,656 | +1.50% | +302,640 | 25350 (+3,614), 25400 (+790), 25450 (+155) |
| 09:34 | +296,855 | +4,567 | +1.50% | +296,855 | 25350 (+2,866), 25400 (+697), 25500 (+609) |

Burst episodes (consecutive above-threshold minutes merged, so one burst is one event):

| Episode | Minutes | ΔITM PE OI | Lots | Top strikes |
|---|---|---|---|---|
| 09:17–09:19 | 2 | +847,340 | +13,036 | 25400 (+9,702), 25450 (+1,651), 25500 (+1,371) |
| 09:24–09:25 | 1 | +679,055 | +10,447 | 25350 (+5,506), 25400 (+3,700), 25500 (+449) |
| 09:21–09:22 | 1 | +533,975 | +8,215 | 25350 (+4,710), 25400 (+2,580), 25500 (+275) |
| 09:30–09:31 | 1 | +345,670 | +5,318 | 25300 (+4,373), 25350 (+790), 25400 (+184) |
| 10:06–10:07 | 1 | +326,950 | +5,030 | 25300 (+3,946), 25400 (+566), 25350 (+419) |
| 09:34–09:35 | 1 | +302,640 | +4,656 | 25350 (+3,614), 25400 (+790), 25450 (+155) |

### Cross-session context

| Horizon | Today max | Prior p50 | Prior p90 | Prior p99 | Pct of windows | Pct of session maxima | Sessions |
|---|---|---|---|---|---|---|---|
| 5m | 71.65 | 10.50 | 30.55 | 62.13 | 99th | 63rd | 19 |
| 15m | 104.10 | 19.65 | 53.87 | 105.66 | 99th | 42nd | 19 |
| 30m | 152.35 | 29.05 | 76.10 | 154.89 | 99th | 63rd | 19 |

Prior session maxima (the day-level read, effective n = sessions): 5m median 64.65 / max 148.15; 15m median 109.90 / max 193.00; 30m median 122.55 / max 268.75.

**Morning selloff** (open -> 11:00 <= -0.4%; forward 11:00 -> 15:14): state n=3 of 17 sessions, mean +0.455% vs baseline +0.138%, difference +0.318%. Observed values +0.372%, +0.544%, +0.450%; between-session permutation p=0.328. No CI is quoted because n<5.

| Date | Open→11:00 | 11:00→15:14 |
|---|---|---|
| 2026-10-19 | -0.38% | -0.824% |
| 2026-10-21 | -0.24% | -0.965% |
| 2026-10-22 | +0.17% | -0.260% |
| 2026-10-23 | -1.36% | +0.372% |
| 2026-10-26 | +0.33% | +0.524% |
| 2026-10-27 | +0.24% | -0.011% |
| 2026-10-28 | -0.41% | +0.544% |
| 2026-10-29 | +0.64% | +0.459% |
| 2026-10-30 | +0.00% | +0.201% |
| 2026-11-02 | +0.47% | -0.002% |
| 2026-11-03 | +0.34% | +0.292% |
| 2026-11-04 | +0.28% | +0.440% |
| 2026-11-05 | -0.02% | +0.692% |
| 2026-11-06 | +0.15% | +1.477% |
| 2026-11-09 | -0.74% | +0.450% |
| 2026-11-11 | +0.18% | -1.019% |
| 2026-11-16 | +0.09% | -0.033% |

**ITM put bursts** (non-overlapping 5m ITM put OI add >= p90 of the pooled cross-session distribution (0.449% of total PE OI)): 106 events across 16 effective sessions. Forward 15m mean +0.029% vs baseline +0.009%; delta +0.021%, CI -0.005 to +0.063, permutation p=0.210. 43% of events were followed by a lower 15-minute close (sign test p=0.206).

**Basis extremes** (today only, no futures history on disk): bottom decile ≤ -6.39 → mean 30m -24.08 pts (n=36, 7 blocks, CI -44.14 to -3.33); top decile ≥ +26.22 → +3.11 pts (n=21, 9 blocks, CI -19.52 to +25.13); baseline -5.95 pts.

**Last-hour OI unwind** (14:28-15:29): today CE -5.60% / PE -4.98%, percentiles 55 / 70 against 20 sessions.

## What would falsify

- **Short buildup is wrong if** the next session's futures OI falls while price is flat or up on similar volume — that would make today's OI gain a hedge roll, not new shorts.
- **The close unwind is expiry mechanics, not de-risking, if** OI rebuilds on the next session to at least today's 14:28 level in the same strikes.
- **The morning-selloff conditional is noise if** adding the next ten sessions moves its mean toward the unconditional mean. It has n=3 sessions and a between-session permutation p that is nowhere near significance; treat any repeat of it as unproven until n is at least 15.
- **ITM put bursts are not bearish markers if** the event-vs-baseline difference flips sign once the threshold is set at p75 or p95 instead of p90 — the payload stores every bucket's pct so this can be re-run without touching the data.
- **The wall read is wrong if** spot trades through 25,500 without call OI falling; that would mean the wall was supply being absorbed, not resistance.
- **The flow measurement is unusable if** the conservation check (sum of interval deltas on a fixed strike set vs the end-to-end change) fails on the next session; today it closes to within 0 units on 157 strikes.
- **The "ordinary day" reading is wrong if** a later session's maximum 5-minute move distribution shifts: today's window percentile (top 1%) and its session-maxima percentile (middle of the pack) disagree because the day had one sharp leg, and that gap is the thing to re-check.

## Data quality

| Check | Result |
|---|---|
| Tape minutes | 385 rows, 385 unique, 0 missing of 385 |
| Duplicate minutes | 0 |
| Backfilled rows | 1 (09:15), 30 strikes vs median 158 — excluded from deltas |
| File order | 1 out-of-order line(s); the 09:15 backfill was appended mid-file |
| CAS / frozen rows | 25 (15:15–15:39) — excluded from spot metrics |
| Tape gap journal | 4 entries: chain-failed ×4 |
| Futures | 385 rows, 385 minutes, null spot 1, CAS rows 25 |
| Snapshots | 380 rows; missing vs tape: 09:15, 14:06, 14:11, 14:54, 15:07 |
| 10s chain | 3262 frames over 385 minutes, 3-22/min (median 6) |
| 10s cadence | median 10.14s, max 40.44s, 10 gaps >20s, 0 >60s |
| 10s journal | 32 entries poll-failed ×19, poll-gap ×13; claims not reproduced in the frame stream: yes |
| 10s file order | 25 out-of-order lines — sort before measuring cadence |
| Tape vs bar spot | median |diff| 5.50 pts, p95 17.00 pts (n=360) |

Caveats:

- One session. Every cross-session number is a description of a small sample, not an edge; n sits next to each claim and the bootstrap resamples whole sessions, so overlapping windows cannot inflate it.
- The 09:15 tape row is reconstructed from a 30-strike 10-second frame: its OI total is roughly half the full 158-strike chain and its PCR reads 0.90 against 1.08 one minute later, so it is excluded from every delta and total.
- The index spot is frozen from 15:15 for the Closing Auction Session while F&O trades to 15:40. All spot-dependent metrics stop at 15:14; the 15:14 print is not the official 15:30 close, and on prior sessions the frozen print has differed from the next day's reference close by up to ~80 points.
- Tape spot is a point-in-time LTP inside the minute while snapshot bars are minute closes; the median gap is 5.50 points, so sub-5-point differences between the two sources are timing noise.
- Pooled 5/15/30-minute move percentiles treat overlapping windows as independent observations. They answer "how unusual is a window like this", not "how unusual is a day like this"; the per-session maxima line is the day-level read and carries effective n = sessions.
- Call/put OI totals are sums over the strikes the recorder's window kept (30 strikes in the 10-second feed, 158 in the minute tape). Levels are window-dependent; only deltas on a fixed strike intersection are comparable.
- The 10-second chain journal logs 30+ poll failures between 14:32 and 15:39, but the frame stream never gaps more than 40.44s — the journal is per-poller, not per-feed, and must not be read as missing minutes.
- Basis is futures close minus a spot print taken at a different instant, so it carries a few points of timing noise; only its slow drift is meaningful.
- No causal claim is made anywhere: OI, basis and premium flow are positioning, and positioning is as much an outcome of price as a cause.
