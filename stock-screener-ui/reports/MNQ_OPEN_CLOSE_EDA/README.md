# MNQ hourly-candle minutes EDA — first/last minutes of every hour

Primary question (§H, all hourly candles): inside **every 1-hour candle** —
the entire market from evening open to next-day close, divided into sessions
(evening 18:00–24:00, overnight 00:00–07:00, Europe + US premarket
07:00–09:30, US day session 09:30–16:00, after-hours tail 16:00–17:00; RTH
is one session of the five) — do the **first few minutes** and **last few
minutes** of the hour produce outsized points movement and volume vs that
hour's own middle minutes (15–44)? And does the edge-move direction align
with the bigger picture (rest of the hour) direction?

Boundary cases (session open/close): the 9:30 ET open and 16:00 ET close
are extreme boundary cases of the same pattern, noted inside §H and in one
Verdict bullet — the report no longer has separate session-edge sections. Hour 9 (partial 09:30–09:59, its available "MID" straddles
the open) is excluded from every hourly headline; pooling it into the
baseline biases the pooled first-5 range ratio down by 8.9% (see Hour 9
below).

- Report: `MNQ_open_close_EDA.html` (self-contained, inline SVG, no JS/external assets)
- Data: Dukascopy 1-minute bid bars, `usatechidxusd` (Nasdaq-100 CFD proxy for CME MNQ —
  Dukascopy does not list the CME contract; its "volume" is tick activity, not CME contracts)
- Sample: 247 complete weekdays, 2025-12-15 → 2026-12-11, session 09:30–16:00 ET (390 min/day)
- All-hours primary analysis (§H): the same 1-min download on the same 247 ET dates,
  bucketed by ET clock hour (00–23). Cells are (ET calendar date × ET hour)
  with per-hour denominators printed — 18:00–23:00 ET rests on 197 Mon–Thu
  evenings in this keep-date universe (Fridays end 16:14 ET; Sunday-evening
  reopen bars fall on Sunday ET dates outside the 247), 17:00 ET has no bars
  (daily break), and 16:00 ET exists only at :00–:14.

## Headline findings — all hourly candles (§H, primary) — hot onsets every hour, quiet/fading endings

Every comparison is against **the hour's middle (minutes 15–44, called MID)**.
Full = ET hours 10–15; core = ET hours 11–14 on its own (leaves out the 10:00
post-open hour and the 15:00 close hour).

- **By minute within the hour (averaged over all bars):** minute 0 points =
  1.39× the middle (full) / 1.35× (core) — 39% / 35% higher. First 5 minutes:
  points 1.16× / 1.15×, volume only 1.06× / 1.05×. Last 5 minutes are
  **below** the middle: 0.96× full (each day against itself: median 0.95×),
  0.91× core (median 0.89×); core minute 59 is the quietest minute at 0.83×
  averaged over all bars (median 0.80×). There are also little bumps every
  5 minutes (~1.11× points vs the minutes between them), which the minute-0
  figure partly inherits.
- **Each day against itself:** full (240 days — all six hours have ≥58
  bars) first-5 points median 1.16× [95% CI 1.14–1.18], last-5 0.95×
  [0.94–0.97]; core (247 days) first-5 1.15× [1.12–1.16], last-5 0.89×
  [0.87–0.91]. Typical-hour medians (CIs clustered by day) agree: first-5
  points 1.15× in both, last-5 points 0.91× (full) / 0.87× (core).
- **Each ET hour (averaged over all bars):** first-5 points are 1.11–1.21×
  the middle in **every** hour 10–15. Last 5 minutes are below 1.0× in hours
  10–14 and spike only at 15:00 (1.39×; minute 59 = 1.98×) — that is
  knock-on from the 16:00 close inside the 15:00 hour, not a normal
  hour-end effect. The middle itself gets quieter through the day
  (25.6 points/min at 10:00 ET → 13.3 at 14:00).
- **Overnight:** first-5 points beat the middle in every overnight hour with
  enough bars to judge, except 08:00 (its middle contains the 8:30 ET
  data-release minute). 18:00 is the reopen after the daily break (first 5:
  1.93×). 17 ET has no bars at all and 16 ET has only :00–:14. So hot
  starts / quiet ends are a property of the clock hour in this feed, not
  only of the cash session.
- **By session (full Globex day):** evening first-5 points 1.32× the middle
  (minute 0: 1.67×, reopen-led), overnight 1.24× (minute 0: 1.48×),
  premarket 1.09× (minute 0: 1.39×), US day session 1.16× (minute 0: 1.39×);
  last 5 minutes stay below the middle in every session (0.86×–0.96×
  points). The after-hours tail (16:00–17:00) has no middle to compare
  with: Dukascopy bars end 16:14 and 17:00 ET has no bars.
- **Hour 9 is excluded from every headline:** hour 9 is only 09:30–09:59
  (partial), and its available “middle” (minutes 30–44) straddles the open
  spike. Adding those minutes biases the first-5 points ratio by −8.9%
  (1.055× vs the clean 1.158×). It is reported separately in §H (open first
  5, 09:30–09:34 = 43.7 points/min vs 31.8 at 09:45–09:59).
- **Direction inside the hour:** first 1 / first 5 minutes → rest of the
  hour goes the same way 49–50% of the time (coin flip; flat across
  small/mid/large move thirds). Hour so far → last 5 minutes agrees only
  45–47% (→ last 1 minute similar), with every 95% CI fully below 50% —
  last minutes fade what came before. First 5 minutes vs the full hour
  (60.6% full) overlaps, so it is arithmetic, not prediction.
- **Range travelled is not net travel:** the first 5 minutes' net move
  (points, sign ignored) beats the average middle 5-minute block in only
  ~52% of hours (52.5% full / 51.6% core), and the last 5 minutes in
  ~39–42% — the hot start is mostly back-and-forth range, not travel in
  one direction.

## Boundary cases (session open/close — short note only)

The 9:30 open is the extreme version of the hot-start pattern: first minute
57.9 points vs 14.8 at lunch (~3.9×), first 5 min 2.75× the day's middle
(10:30–15:00) points/min on 99.6% of days. The close spikes only in its last
10 min: 1.51× the 15:00–15:40 quiet stretch (higher on 91.9% of days), but
~1.0× the broad middle. Hourly boundary spikes are in §H above (15:59 close
1.98×, 18:00 reopen 1.93×, hour-9 partial excluded). Earlier session charts
(share-of-day, session HTF, move-size thirds) were removed from the report;
their tables remain in `data/` (see Files).

## Timing — ET first, IST alongside for summer and winter clocks

ET (`America/New_York`) is the clock everything is grouped by; IST (India time,
`Asia/Kolkata`, UTC+5:30, no daylight saving) is shown alongside, ET first, e.g.
`09:30 ET · 19:00 IST (summer)`. Add 9h 30m to ET in summer clocks (EDT, UTC−4)
and 10h 30m in winter clocks (EST, UTC−5) to get IST. In 2026
(`America/New_York`) clocks spring forward Sun 8 Mar at 02:00 local (jump to
03:00) and fall back Sun 1 Nov at 02:00 local (back to 01:00 winter time) —
changeover days, not whole days in one setting. Charts averaging summer +
winter never get a single IST label; the ET axis stays and IST appears in
callouts/tables per setting.

| ET time | IST in summer clocks (EDT, add 9h 30m) | IST in winter clocks (EST, add 10h 30m) |
|---|---|---|
| 09:30 ET open | 19:00 IST (ET date) | 20:00 IST (ET date) |
| 10:00 ET clock-hour start | 19:30 IST (ET date) | 20:30 IST (ET date) |
| 12:00 ET | 21:30 IST (ET date) | 22:30 IST (ET date) |
| 15:00 ET | 00:30 IST next day | 01:30 IST next day |
| 16:00 ET close | 01:30 IST next day | 02:30 IST next day |

ET clock hours (starting on the ET hour) start at IST **:30** in summer and
winter alike; hours starting at the 9:30 open start at IST **:00**. IST
midnight falls mid-session (00:00 IST = 14:30 ET in summer / 13:30 ET in
winter on the ET date), so label bars by ET date first, IST date-time second.

## Summer/winter clocks — always group by ET clock, never a fixed UTC offset

- **Grouping clock:** raw UTC timestamps (milliseconds) are converted
  timezone-aware to `America/New_York` (zoneinfo); ET date/hour/minute drive
  every profile. The 09:30/16:00 anchors and each HH:00 hour stay fixed in
  ET wall-clock terms all year. **Never group by a fixed UTC offset:** if we
  had used a fixed UTC offset instead (−4h on winter days), the 9:30-open
  first-5 points median collapses from 2.89× to 0.79× (reversed — the
  shifted “middle” now contains the true open); a fixed −5h offset on
  summer days dilutes it from 2.70× to 1.78× and puts the close window in
  the no-bars break.
- **Summer/winter split:** setting per ET date from the zoneinfo UTC offset
  at noon ET — **summer (EDT) 164 days / winter (EST) 83 days**. Headline
  medians hold in both: first 5 minutes of each hour, points — summer
  1.15× / winter 1.17× the middle (last 5 below the middle in both);
  9:30-open first 5 — summer 2.70× / winter 2.89×. Averages in ET wall-clock
  terms compare across settings; averages in IST clock terms do not.
- **Changeover days:** the 2026 changeovers fall on Sundays (8 Mar spring,
  1 Nov fall) inside the weekend closure, outside the 247-day set. The
  first weekdays after each changeover (Mon 9 Mar, Mon 2 Nov) are kept
  under the normal completeness rules — no daylight-saving exclusion
  (9 Mar is flagged only by the generic incomplete-session count,
  387 bars).

## Files

- `MNQ_open_close_EDA.html` — the report (visual system adapted from
  `reports/sensex_2026-12-09/recorder-replay.html`: black bg, `#13161C` panels,
  `#FFB020` amber primary, mono kickers; charts as static inline SVG)
- `build_mnq_open_close_eda.py` — generator (recomputes all stats and charts from the raw CSV)
- `data/bucket_profile_5m.csv` — mean vol/range per 5-min bucket
- `data/minute_profile_1m.csv` — mean vol/range per minute-from-open
- `data/daily_with_moves.csv` — per-day window aggregates and signed moves
- `data/share_vs_uniform.csv`, `data/htf_probabilities.csv`, `data/conditional_tertiles.csv` — earlier session summary tables (kept in `data/`, no longer charted in the report)
- `data/minute_of_hour_profile.csv` — §H averages by minute within the hour (full 10–15 and core 11–14, 60 rows)
- `data/hourly_candle_stats.csv` — per-ET-hour averages for all 24 ET hours (middle level, first-5/last-5/minute-0/minute-59 ratios, bar/date counts, status flags)
- `data/within_hour_per_day_paired.csv` — each-day-against-itself ratios vs the middle (full 240d / core 247d, first/last windows × tick volume/points)
- `data/within_hour_forest.csv` — equal-weight hourly-candle daily ratios behind the §H chart
- `data/per_candle_cluster_stats.csv` — per-hour median/average/share-above-middle with day-clustered 95% CIs (seed 7)
- `data/htf_within_probabilities.csv` — within-hour same-direction tests (incl. the labelled overlapping row)
- `data/within_hour_tertiles.csv` — within-hour same-direction chances by move-size thirds (small/mid/large)
- `data/dst_split_within.csv` — summer/winter split (within-hour, open/close, fixed-UTC-offset check)
- `data/abs_block_moves.csv` — absolute net block moves in points (first-5 / middle blocks / last-5)
- `data/hour9_partial.csv` — hour-9 partial-hour segment averages and the if-included bias figure
- `data/session_divided_within_hour.csv` — per-session pooled ratios (evening/overnight/premarket/RTH/after-hours: minute-0, first-5, last-5, minute-59 vs the middle, for points and tick volume, with bar/candle counts)

## Reproduce

```bash
# 1) raw Dukascopy 1-min download (adjust RAW path in the builder if needed)
npx dukascopy-node -i usatechidxusd -from 2025-12-14 -to 2026-12-14 -t m1 -f csv -v

# 2) rebuild this report (reads the raw CSV; data/daily_with_moves.csv and
#    data/bucket_profile_5m.csv copies are preferred when present)
.venv/bin/python reports/MNQ_OPEN_CLOSE_EDA/build_mnq_open_close_eda.py
```

Step 2 rewrites `MNQ_open_close_EDA.html` (existing §§A–G numbers unchanged)
and the `data/*.csv` files listed above, including the §H outputs
(`minute_of_hour_profile.csv`, `hourly_candle_stats.csv`, and companions).

Descriptive statistics only — not a trading test (no costs, slippage, or out-of-sample test).
