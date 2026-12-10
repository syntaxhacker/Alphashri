# Longs vs shorts — exploratory side/condition breakdown of the best cell

**Read-only study.** Nothing in the strategy, the ICT package, the tests, the live bot, or the
other study artifacts was changed. The study verdict is **not** revised: the cell remains
`NO EDGE` per `summary.json` / `AUDIT.md`. This document answers only the question "which
side works, and where do trades work / not work", using the **actual 80 trades** in
`trades.csv`.

Analysis scripts (outside the repo): `/tmp/opencode/vwap_side_analysis.py` and
`/tmp/opencode/vwap_side_addendum.py`. Both import the repo's own
`scripts.research.vwap_mss_fvg.strategy` and `scripts.research.ict_pine.imbalance`; they do
not reimplement VWAP, ATR, zone detection, fills or costs.

---

## 0. Index semantics — verified, and the brief was wrong on one point

The brief suggested `entry_t` / `exit_t` might be positional indices into the parquet. **They
are not.** `strategy.py:341` writes `"entry_t": int(day.t[j])`, and `day.t` is built at
`strategy.py:271` as `hm = g.index.hour*60 + g.index.minute` — i.e. **minute-of-day integers**
(570 = 09:30 ET). The same holds for `exit_t` (`strategy.py:215`). The positional indices in
the CSV are:

- `fvg_idx` — local (within the ET session) 1m bar index of the FVG creation bar, straight
  from `imbalance.fvg()` on the per-day frame (`study.py:48-63`).
- `mss_htf_idx` — index into the 15-minute HTF frame built by `resample_htf(df, 15)` with
  `origin="start_day"` (`strategy.py:290-293`).

Consequences (all checked, **0 anomalies in 80 trades**):

1. Each `entry_t` resolves to exactly one bar of that date's ET session; the UTC parquet
   index converted to `America/New_York` gives the session date in `trades.csv` for every
   trade. ET entry clock times span **09:32–15:23**, all inside the RTH entry window
   `09:30 <= t < 15:30` (`RTH_OPEN=570`, `LAST_ENTRY=930`). Exit times span 09:33–15:24, all
   `<= EOD` (15:55).
2. Reconstructed zone at `fvg_idx` is unique in every row. Forcing the fill from the CSV
   `risk` and the zone's stop (`entry = stop + side*risk`, then the `edge`/gap-open rule of
   `fvg_entry()`) reproduces the fill bar's expected price to 1e-4 in **80/80** trades.
3. `R` recomputed as `(gross - spread_pts[fill bar]) / risk` matches the CSV to 1e-6 in
   **80/80** trades. `43 target / 37 stop / 0 time`; `fill_gap = False` in **all 80**.
4. `fvg_idx < j` (local entry index) in every trade — no same-bar fill.

**MSS → FVG distance.** `fvg_idx - mss_htf_idx` is meaningless (different clocks). The
mapping used by the study is `htf_close_time(htf_index, mss_htf_idx)` = the **next** HTF
bar's timestamp, then `df.index.searchsorted(close, "left")` to the first 1m bar at/after it
(`strategy.py:83-111`), then converted to a per-day local index exactly as `study.py:37-44`
does. All 80 map back to the trade's session date. Reported below as
`mss_to_fvg_bars = fvg_idx - mss_local`; observed range **1–97** 1m bars.

**Context recomputed the study's way:** VWAP = `session_vwap()` cumulative RTH typical-price
VWAP restarted each ET date (`strategy.py:66-80`); ATR = `_atr14()` rolling-14 mean of true
range with `min_periods=3` (`strategy.py:259-263`); spread = `spread_pts` of the **fill bar**
(`strategy.py:334-337`); FVG height = `top - bottom` of the strict zone created at
`fvg_idx` (`imbalance.fvg(strict=True)`, the best cell is `strict_edge_vwap`); zone-validity
floor = `max(spread, 0.25*ATR14)` evaluated at the zone bar (`strategy.py:236-238`).
`distance_to_vwap_atr = (close[fill bar] - vwap[fill bar]) / ATR14[fill bar]`, signed;
the study's *entry filter* itself evaluated `close > vwap` at the **zone creation bar**, so
this fill-bar distance is context, not the filter input.

## 1. Recomputation check against `summary.json` (before any conclusion)

Recomputed directly from `trades.csv` (`R` column), rounded as in the study:

| segment | n | mean R recomputed | `summary.json` | win rate recomputed | `summary.json` | total R |
|---|---:|---:|---:|---:|---:|---:|
| train | 60 | **-0.081566** | -0.08157 | **51.6667%** | 51.667 | -4.8940 |
| holdout | 20 | **+0.116613** | +0.11661 | **60.0000%** | 60.0 | +2.3323 |
| full (80) | 80 | -0.032021 | (implied by the two splits) | 53.7500% | — | -2.5617 |

**Match to 4+ decimals on both segments.** The full 80-trade sample is fractionally
*negative* despite the positive holdout. All bucket numbers below come from the same CSV.

## 2. Bucket definitions (fixed before ranking)

- **Session hour** by entry minute-of-day: 09:30–10:30 / 10:30–11:30 / 11:30–13:00 /
  13:00–14:30 / 14:30–15:30.
- **VWAP distance**: Q1/Q2/Q3 of `|distance_to_vwap_atr|` over all 80 trades =
  **2.0283 / 3.7209 / 6.0431 ATR**. Primary 3-way bucket: `near` = `|d| <= 2.0283`;
  `with` = beyond Q1 on the favourable side (long: `d > +Q1`; short: `d < -Q1`);
  `against` = beyond Q1 on the wrong side. A 4-band `|d|` quartile view is also shown.
- **FVG size** by height/ATR tertiles: p33 = **0.4929**, p67 = **0.7729**. small / medium /
  large. (Median = 0.6010; observed range 0.251–1.687 ATR.)
- **cost/risk** = fill-bar `spread_pts / risk`; quartiles Q1=**0.0527**, Q2=**0.0906**,
  Q3=**0.1477** (max 0.3239).
- **MSS→FVG bars**: local-1m bars as defined above; **bars held** = `bars` in the CSV.
- `L` = long (side +1), `S` = short (side -1). n<10 is labelled *insufficient*; its CIs are
  printed but are **not** evidence for a claim.

**Statistics:** Wilson score 95% CI for win rate; seeded percentile bootstrap 95% CI for mean
R (**5,000 resamples**, `np.random.default_rng(20261129)` — exceeds the required 2,000).
Every bucket with n>=10 has both CIs.

---

## 3. Side — full, train, holdout

| bucket | n | wins | WR% | Wilson 95% | mean R | boot 95% mean R | total R | median cost/risk |
|---|---:|---:|---:|---|---:|---|---:|---:|
| **L full** | 38 | 17 | 44.7 | [30.1, 60.3] | **-0.2259** | [-0.5472, +0.0984] | -8.5856 | 0.1209 |
| **S full** | 42 | 26 | 61.9 | [46.8, 75.0] | **+0.1434** | [-0.1590, +0.4343] | +6.0238 | 0.0737 |
| L train | 30 | 12 | 40.0 | [24.6, 57.7] | -0.3315 | [-0.6780, +0.0249] | -9.9462 | 0.1291 |
| S train | 30 | 19 | 63.3 | [45.5, 78.1] | +0.1684 | [-0.1816, +0.5080] | +5.0522 | 0.0737 |
| L holdout *insufficient* | 8 | 5 | 62.5 | [30.6, 86.3] | +0.1701 | [-0.5730, +0.6900] | +1.3606 | 0.0722 |
| S holdout | 12 | 7 | 58.3 | [32.0, 80.7] | +0.0810 | [-0.4340, +0.5884] | +0.9716 | 0.0749 |

Shorts are better in the full sample (+0.3693 R per trade vs longs) and in train (+0.4999 R),
but the gap **does not persist on the holdout** (short +0.0810 vs long +0.1701, the latter on
only 8 trades). Neither side's bootstrap CI excludes zero. Longs carry roughly **1.6×** the
median cost/risk of shorts (0.1209 vs 0.0737) in the full sample.

## 4. Side × session hour

| bucket | n | wins | WR% | Wilson 95% | mean R | boot 95% mean R | total R | med cost/risk |
|---|---:|---:|---:|---|---:|---|---:|---:|
| L 09:30–10:30 | 13 | 6 | 46.2 | [23.2, 70.9] | -0.1645 | [-0.6628, +0.3286] | -2.1390 | 0.0667 |
| L 10:30–11:30 *insufficient* | 9 | 4 | 44.4 | [18.9, 73.3] | -0.2565 | [-0.9276, +0.4183] | -2.3083 | 0.1606 |
| L 11:30–13:00 | 10 | 4 | 40.0 | [16.8, 68.7] | -0.3339 | [-0.9354, +0.2770] | -3.3394 | 0.1314 |
| L 13:00–14:30 *insufficient* | 4 | 2 | 50.0 | [15.0, 85.0] | -0.1363 | [-1.1818, +0.9091] | -0.5453 | 0.0909 |
| L 14:30–15:30 *insufficient* | 2 | 1 | 50.0 | [9.5, 90.5] | -0.1268 | [-1.1449, +0.8913] | -0.2536 | 0.1268 |
| S 09:30–10:30 | 15 | 10 | 66.7 | [41.7, 84.8] | +0.2759 | [-0.2491, +0.6841] | +4.1386 | 0.0538 |
| S 10:30–11:30 *insufficient* | 8 | 4 | 50.0 | [21.5, 78.5] | -0.1037 | [-0.8709, +0.6662] | -0.8293 | 0.1069 |
| S 11:30–13:00 | 10 | 6 | 60.0 | [31.3, 83.2] | +0.0937 | [-0.5225, +0.7015] | +0.9375 | 0.0953 |
| S 13:00–14:30 *insufficient* | 6 | 5 | 83.3 | [43.6, 97.0] | +0.5076 | [-0.1490, +0.8968] | +3.0456 | 0.1126 |
| S 14:30–15:30 *insufficient* | 3 | 1 | 33.3 | [6.1, 79.2] | -0.4228 | [-1.1131, +0.9132] | -1.2685 | 0.0868 |

Most short work is in the **opening hour** (n=15, +0.2759; train +0.2814 n=9, holdout
+0.2677 n=6 — directionally consistent but both CIs cross zero). Long losses are spread
across the morning, with the midday 11:30–13:00 bucket the worst qualifying long bucket.

## 5. Side × VWAP distance

| bucket | n | wins | WR% | Wilson 95% | mean R | boot 95% mean R | total R | med cost/risk |
|---|---:|---:|---:|---|---:|---|---:|---:|
| L near (\|d\|<=Q1) *insufficient* | 7 | 2 | 28.6 | [8.2, 64.1] | -0.5528 | [-1.1604, +0.0645] | -3.8699 | 0.1206 |
| L with (\|d\|>Q1) | 30 | 15 | 50.0 | [33.2, 66.8] | -0.1182 | [-0.4712, +0.2293] | -3.5452 | 0.1149 |
| L against (\|d\|>Q1) *insufficient* | 1 | 0 | 0.0 | [0.0, 79.3] | -1.1704 | — | -1.1704 | 0.1704 |
| S near (\|d\|<=Q1) | 13 | 7 | 53.8 | [29.1, 76.8] | -0.0237 | [-0.6024, +0.4660] | -0.3082 | 0.0710 |
| S with (\|d\|>Q1) | 26 | 18 | 69.2 | [50.0, 83.5] | +0.3041 | [-0.0805, +0.6257] | +7.9062 | 0.0696 |
| S against (\|d\|>Q1) *insufficient* | 3 | 1 | 33.3 | [6.1, 79.2] | -0.5247 | [-1.1559, +0.6761] | -1.5741 | 0.1559 |

Magnitude-only view (quartiles of `|d|`):

| bucket | n | wins | WR% | Wilson 95% | mean R | boot 95% mean R | total R |
|---|---:|---:|---:|---|---:|---|---:|
| L Q1 *insufficient* | 7 | 2 | 28.6 | [8.2, 64.1] | -0.5528 | [-1.1604, +0.0645] | -3.8699 |
| L Q2 *insufficient* | 9 | 4 | 44.4 | [18.9, 73.3] | -0.2613 | [-0.9519, +0.4355] | -2.3513 |
| L Q3 | 12 | 6 | 50.0 | [25.4, 74.6] | -0.0882 | [-0.6166, +0.4325] | -1.0588 |
| L Q4 | 10 | 5 | 50.0 | [23.7, 76.3] | -0.1306 | [-0.7298, +0.4763] | -1.3056 |
| S Q1 | 13 | 7 | 53.8 | [29.1, 76.8] | -0.0237 | [-0.6024, +0.4660] | -0.3082 |
| S Q2 | 11 | 8 | 72.7 | [43.4, 90.3] | +0.3439 | [-0.2167, +0.8422] | +3.7829 |
| S Q3 *insufficient* | 8 | 6 | 75.0 | [40.9, 92.9] | +0.4427 | [-0.0869, +0.9552] | +3.5413 |
| S Q4 | 10 | 5 | 50.0 | [23.7, 76.3] | -0.0992 | [-0.7057, +0.5096] | -0.9922 |

For shorts, "price extended **below** VWAP at the fill" is the favourable region; the
very-far Q4 band reverses to negative. For longs there is no favourable distance band —
every long bucket is <= 0 mean R.

## 6. Side × FVG size (height / ATR14)

| bucket | n | wins | WR% | Wilson 95% | mean R | boot 95% mean R | total R | med cost/risk |
|---|---:|---:|---:|---|---:|---|---:|---:|
| L small | 14 | 3 | 21.4 | [7.6, 47.6] | **-0.7231** | [-1.1495, -0.2716] | -10.1228 | 0.1507 |
| L medium | 12 | 7 | 58.3 | [32.0, 80.7] | +0.0530 | [-0.4798, +0.5711] | +0.6365 | 0.1219 |
| L large | 12 | 7 | 58.3 | [32.0, 80.7] | +0.0751 | [-0.4450, +0.5882] | +0.9007 | 0.0512 |
| S small | 13 | 8 | 61.5 | [35.5, 82.3] | +0.0853 | [-0.3980, +0.5485] | +1.1092 | 0.1222 |
| S medium | 14 | 7 | 50.0 | [26.8, 73.2] | -0.0835 | [-0.6520, +0.4855] | -1.1695 | 0.0663 |
| S large | 15 | 11 | 73.3 | [48.0, 89.1] | +0.4056 | [-0.1184, +0.8168] | +6.0841 | 0.0604 |

**L small** is the single clearest failure pocket (CI entirely below zero, 10 of 14 losses).
Train n=11 mean -0.9832; holdout n=3 mean +0.2307 — the holdout is too small to confirm.

## 7. Side × cost/risk (spread of the fill bar ÷ stop distance)

| bucket | n | wins | WR% | Wilson 95% | mean R | boot 95% mean R | total R | med cost/risk |
|---|---:|---:|---:|---|---:|---|---:|---:|
| L Q1 *insufficient* | 8 | 4 | 50.0 | [21.3, 78.5] | -0.0390 | [-0.7885, +0.7114] | -0.3122 | 0.0404 |
| L Q2 *insufficient* | 8 | 6 | 75.0 | [40.9, 92.9] | +0.4317 | [-0.0760, +0.9351] | +3.4539 | 0.0660 |
| L Q3 *insufficient* | 9 | 4 | 44.4 | [18.9, 73.3] | -0.2356 | [-0.9037, +0.4336] | -2.1201 | 0.1226 |
| L Q4 | 13 | 3 | 23.1 | [8.2, 50.3] | **-0.7390** | [-1.1791, -0.2771] | -9.6072 | 0.1712 |
| S Q1 | 12 | 9 | 75.0 | [46.8, 91.1] | +0.4648 | [-0.0377, +0.9639] | +5.5774 | 0.0335 |
| S Q2 | 12 | 8 | 66.7 | [39.1, 86.2] | +0.2653 | [-0.2389, +0.7681] | +3.1837 | 0.0661 |
| S Q3 | 11 | 5 | 45.5 | [21.3, 72.0] | -0.2061 | [-0.7551, +0.3420] | -2.2667 | 0.1131 |
| S Q4 *insufficient* | 7 | 4 | 57.1 | [25.0, 84.2] | -0.0672 | [-0.6485, +0.5244] | -0.4706 | 0.1855 |

Cost/risk is the strongest single separator: the top two cost quartiles are +0.47/+0.27 R
for shorts and the bottom is -0.21 R; for longs the worst cost quartile is -0.74 R with a
CI fully below zero. Caveat: this ratio is largely determined by FVG width (the risk
denominator), so it is not independent of the FVG-size table.

## 8. Side × fill gap, day of week, month

**Fill gap:** `gap=False` for all 80 trades (38 long, 42 short). No variation → the gap-open
rule is untested by this cell; no claim possible.

| bucket | n | wins | WR% | Wilson 95% | mean R | boot 95% mean R | total R |
|---|---:|---:|---:|---|---:|---|---:|
| L Mon *insufficient* | 7 | 4 | 57.1 | [25.0, 84.2] | +0.0087 | [-0.8228, +0.6323] | +0.0611 |
| L Tue *insufficient* | 7 | 3 | 42.9 | [15.8, 75.0] | -0.2448 | [-0.8387, +0.5946] | -1.7137 |
| L Wed *insufficient* | 9 | 4 | 44.4 | [18.9, 73.3] | -0.2293 | [-0.9236, +0.4631] | -2.0638 |
| L Thu *insufficient* | 9 | 4 | 44.4 | [18.9, 73.3] | -0.2191 | [-0.9053, +0.4722] | -1.9723 |
| L Fri *insufficient* | 6 | 2 | 33.3 | [9.7, 70.0] | -0.4828 | [-1.1709, +0.2507] | -2.8968 |
| S Mon | 11 | 5 | 45.5 | [21.3, 72.0] | -0.1956 | [-0.7486, +0.3565] | -2.1521 |
| S Tue *insufficient* | 8 | 5 | 62.5 | [30.6, 86.3] | +0.1555 | [-0.6044, +0.7011] | +1.2436 |
| S Wed *insufficient* | 9 | 6 | 66.7 | [35.4, 87.9] | +0.2254 | [-0.4311, +0.7153] | +2.0283 |
| S Thu *insufficient* | 8 | 8 | 100.0 | [67.6, 100.0] | +0.9341 | [+0.8936, +0.9639] | +7.4729 |
| S Fri *insufficient* | 6 | 2 | 33.3 | [9.7, 70.0] | -0.4281 | [-1.1082, +0.2606] | -2.5689 |

`S Thu` is 8/8 wins but n<10 **and all 8 are train trades** (zero holdout) — a textbook
multiple-comparisons artefact, not a candidate edge.

| bucket | n | wins | WR% | Wilson 95% | mean R | boot 95% mean R | total R |
|---|---:|---:|---:|---|---:|---|---:|
| L 03 *insufficient* | 2 | 1 | 50.0 | [9.5, 90.5] | -0.1572 | [-1.1566, +0.8422] | -0.3144 |
| L 04 *insufficient* | 5 | 1 | 20.0 | [3.6, 62.4] | -0.7500 | [-1.2048, +0.1114] | -3.7502 |
| L 05 *insufficient* | 9 | 3 | 33.3 | [12.1, 64.6] | -0.4778 | [-0.9951, +0.2200] | -4.3004 |
| L 06 | 11 | 5 | 45.5 | [21.3, 72.0] | -0.1845 | [-0.7372, +0.3763] | -2.0299 |
| L 07 *insufficient* | 6 | 4 | 66.7 | [30.0, 90.3] | +0.2139 | [-0.4850, +0.8974] | +1.2837 |
| L 08 *insufficient* | 2 | 1 | 50.0 | [9.5, 90.5] | -0.1144 | [-1.1633, +0.9346] | -0.2288 |
| L 09 *insufficient* | 3 | 2 | 66.7 | [20.8, 93.9] | +0.2515 | [-1.0425, +0.9195] | +0.7544 |
| S 03 *insufficient* | 6 | 4 | 66.7 | [30.0, 90.3] | +0.1921 | [-0.5028, +0.8704] | +1.1527 |
| S 04 *insufficient* | 8 | 4 | 50.0 | [21.5, 78.5] | -0.1070 | [-0.8377, +0.6116] | -0.8563 |
| S 05 *insufficient* | 6 | 4 | 66.7 | [30.0, 90.3] | +0.2546 | [-0.4502, +0.9482] | +1.5276 |
| S 06 *insufficient* | 7 | 5 | 71.4 | [35.9, 91.8] | +0.3633 | [-0.2395, +0.9492] | +2.5433 |
| S 07 *insufficient* | 7 | 4 | 57.1 | [25.0, 84.2] | +0.0613 | [-0.7850, +0.6700] | +0.4292 |
| S 08 *insufficient* | 7 | 5 | 71.4 | [35.9, 91.8] | +0.3335 | [-0.2628, +0.9170] | +2.3344 |
| S 09 *insufficient* | 1 | 0 | 0.0 | [0.0, 79.3] | -1.1069 | — | -1.1069 |

No month bucket qualifies with n>=10 except `L 06`, which loses -0.1845 R. Months are
sparse (the data runs 2025-07 → 2026-09) and are a weak axis.

## 9. Exit reason and timing (outcome, not a pre-entry predictor)

| bucket | n | wins | WR% | Wilson 95% | mean R | boot 95% mean R | total R |
|---|---:|---:|---:|---|---:|---|---:|
| L target | 17 | 17 | 100.0 | [81.6, 100.0] | +0.8993 | [+0.8644, +0.9295] | +15.2887 |
| L stop | 21 | 0 | 0.0 | [0.0, 15.5] | -1.1369 | [-1.1662, -1.1075] | -23.8743 |
| S target | 26 | 26 | 100.0 | [87.1, 100.0] | +0.9089 | [+0.8783, +0.9350] | +23.6325 |
| S stop | 16 | 0 | 0.0 | [0.0, 19.4] | -1.1005 | [-1.1237, -1.0775] | -17.6087 |
| all target | 43 | 43 | 100.0 | [91.8, 100.0] | +0.9051 | [+0.8828, +0.9253] | +38.9212 |
| all stop | 37 | 0 | 0.0 | [0.0, 9.4] | -1.1212 | [-1.1422, -1.1014] | -41.4829 |

At 1:1 with cost, a target pays ~+0.905 R and a stop costs ~-1.121 R. Breakeven needs a
win rate of about **55.3%**; the sample's 53.75% (43/80) is just below it. Longs win only
44.7% of the time, shorts 61.9% — the entire sample result is essentially this side split.

**Where losses concentrate mechanically:** 18 of 80 trades (12 L, 6 S) exit on the **entry
bar** (`bars=0`) — all 18 are stops, mean -1.175 (L) / -1.127 (S). Trades held 1–3 bars are
the profitable cohort (L +0.2589 n=22; S +0.4056 n=32, bootstrap [+0.0938, +0.7014]).
`bars` and exit reason are outcomes, so these are descriptions, not filters.

**MSS→FVG latency** (pre-entry, usable): L <=15 n=17 -0.0402; L 16–30 n=9 -0.6939
(insufficient); S <=15 n=22 +0.1074; S 16–30 n=12 +0.2265. No qualifying bucket has a CI
clear of zero.

## 10. Top 3 "worked" / "failed" conditions (n>=10)

Ranked over **exogenous / pre-entry** buckets only (side, hour, VWAP distance, FVG size,
cost/risk, day-of-week, month, MSS→FVG latency — 24 qualifying buckets). Exit reason and
bars-held are excluded because they *are* the outcome.

**Worked (highest mean R):**

| # | condition | n | WR% | mean R | boot 95% mean R |
|---|---|---:|---:|---:|---|
| 1 | Short, cost/risk Q1 (spread/risk <= 0.0527) | 12 | 75.0 | +0.4648 | [-0.0377, +0.9639] |
| 2 | Short, large FVG (>= 0.7729 ATR) | 15 | 73.3 | +0.4056 | [-0.1184, +0.8168] |
| 3 | Short, price beyond Q1 below VWAP (`d < -2.028` ATR) | 26 | 69.2 | +0.3041 | [-0.0805, +0.6257] |

**Failed (lowest mean R):**

| # | condition | n | WR% | mean R | boot 95% mean R |
|---|---|---:|---:|---:|---|
| 1 | Long, cost/risk Q4 (>= 0.1477) | 13 | 23.1 | -0.7390 | [-1.1791, -0.2771] |
| 2 | Long, small FVG (<= 0.4929 ATR) | 14 | 21.4 | -0.7231 | [-1.1495, -0.2716] |
| 3 | Long, 11:30–13:00 ET entry | 10 | 40.0 | -0.3339 | [-0.9354, +0.2770] |

Only the two long failure buckets have bootstrap CIs wholly below zero. **None** of the top
three "worked" buckets has a CI whose lower bound exceeds zero.

Train/holdout stability of the candidates:

| condition | train | holdout |
|---|---|---|
| Short, cost/risk Q1 | n=10, +0.5642 | n=2, -0.0325 |
| Short, large FVG | n=10, +0.5414 | n=5, +0.1341 |
| Short, below VWAP beyond Q1 | n=19, +0.3935 | n=7, +0.0613 |
| Short, 09:30–10:30 ET | n=9, +0.2814 | n=6, +0.2677 |
| Long, small FVG | n=11, -0.9832 | n=3, +0.2307 |
| Long, cost/risk Q4 | n=12, -0.7037 | n=1, -1.1633 |

Every candidate's holdout support is 1–7 trades. The one directionally stable pair is the
**opening-hour short** (n=9 / n=6, both ~+0.27 R), still far below any significance bar.

## 11. Statistical honesty — read before using any number above

- This is **exploratory** on **one** dataset and **one** cell of a grid that **already
  tested 48 cells**. `summary.json` verdict (`NO EDGE`, 0/48 promising, best holdout n=20
  with CI [-0.2918, +0.5219]) is unchanged by this document.
- The tables add **many** more comparisons: 2 side × 5 hour + 6 VWAP + 6 size + 8 cost +
  2 gap + 10 DOW + 15 month + 4 exit + 8 latency + 8 bars ≈ **74 buckets**, of which 24
  are exogenous and have n>=10. At α=0.05, that many tests will produce apparent winners
  by chance alone. Even the study's own Bonferroni threshold is 0.05/48 = 0.00104; these
  buckets have no correction at all.
- The cut points (Q1/Q2/Q3 of distance, tertiles of height, quartiles of cost) were computed
  **from these same 80 trades**, so every bucket is in-sample.
- A post-hoc conjunction illustrates the trap: short + large FVG + low cost/risk gives
  n=12, +0.6203 R, bootstrap [+0.1228, +0.9571] — but only **4** holdout trades; adding
  the below-VWAP condition gives n=9 (+0.7305 R), below the n>=10 bar. This is a hypothesis
  generator, nothing more.
- **Any subset identified here must be treated as a hypothesis requiring a fresh holdout
  on new data** (different dates, not a re-split of this parquet), with the filter thresholds
  frozen before the test. Bootstrap CIs for small n are optimistic because they resample a
  selected subset.

## 12. Bottom line

- **Which side works better:** **shorts**, on this sample. Full: short n=42, 61.9% WR,
  +0.1434 R vs long n=38, 44.7%, -0.2259 R; train gap +0.4999 R in favour of shorts. But
  the holdout gap reverses (short +0.0810, long +0.1701 on n=8) and neither side's bootstrap
  CI excludes zero — so "shorts are better" is a **full-sample/train observation, not a
  validated edge**.
- **Where most work happens:** in **short trades with favourable context** — first hour
  (09:30–10:30, n=15, +0.2759 R), price extended below VWAP (n=26, +0.3041 R), large FVGs
  (n=15, +0.4056 R), and cheap fills (cost/risk bottom quartile, n=12, +0.4648 R). All four
  are short-side; all four bootstrap CIs cross zero. The only directionally stable
  train→holdout pocket is short entries in the opening hour.
- **Where most losses concentrate:** **longs**, especially **small FVGs** (n=14, -0.7231 R)
  and **expensive fills / wide-spread-to-risk** (cost/risk Q4, n=13, -0.7390 R); these two
  are the only buckets with CIs entirely below zero. Mechanically, the 18 entry-bar stops
  (22.5% of trades) account for -20.9 R, and the 37 stops in total for -41.5 R vs +38.9 R
  from 43 targets — the rule loses because its win rate (53.75%) sits just under the
  ~55.4% breakeven, and longs pull it down.
- **Does any condition justify a v2 test?** Only as a **hypothesis**, not as a confirmed
  edge. The cleanest v2 filter would be: **shorts only; require FVG height >= ~0.77 ATR14;
  require spread/risk <= ~0.09 (bottom half); optionally ignore entries where price is not
  below VWAP**. On this data that combined filter yields n=12 (+0.6203 R, 83.3% wins) but
  just 4 holdout trades — it is almost certainly fitted to these 80 examples. A v2 must
  freeze those thresholds and test them once on a **NEW holdout** (fresh dates, ideally with
  at least 30 trades), with the same 1:1 cost model and the same no-edge null. Until then,
  keep the study verdict **NO EDGE**.
