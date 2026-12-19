# NIFTY hourly moves — when do the big moves happen?

A session-aligned timing study of NIFTY index 1-minute bars: where hourly and
15-minute moves concentrate during the 09:15–15:30 IST trading day. It is a
descriptive study of points/range, not a trading edge test.

- Report: `NIFTY_hourly_moves.html` (self-contained, inline CSS + SVG, no JS/external assets)
- Source: Upstox V3 historical NIFTY index 1-minute candles (points-only; index volume = 0)
- Window: 2024-01-01 03:45:00+00:00 → 2026-12-17 09:59:00+00:00 · 731 complete sessions
  (2024-01-01 → 2026-12-17); 0 partial sessions dropped
- Sample: 274,121 one-minute bars · 4,386 full 60-minute buckets
  (731 sessions × 6 buckets aligned to 09:15) · 25 × 15-minute slots/day

## Headline findings

- **The opening 15 minutes are the hottest single window:** 09:15–09:30
  averages **94.3 pts** high-low range
  (2.4× the average of the other
  24 quarter-hour windows) and carries **8.4%** of the
  day's one-minute points travelled versus a uniform 4.0%.
- **The opening hour is the dominant move bucket:** 09:15–10:15 averages
  **134.7 pts** range (56.4 bp), carries
  **23.5%** of the day's points travelled, and is the largest-range
  hour on **63%** of sessions. The next-largest hour is the
  close hour (14:15–15:15) at 83.8 pts / 16.1% share.
- **Midday is the quiet stretch:** 10:15–14:15 buckets average only
  72.6–84.7 pts;
  the quietest 15-minute slot is 11:45 (34.1 pts).
- **Big hours are opening hours:** an hour with range ≥152 pts (top decile)
  is **28.5%** likely in the opening bucket vs
  4.9–8.1% elsewhere; 200+ point hours are
  **11.6%** vs 1.9–2.9%. The opening bucket is
  3.8× more likely to clear the top-quintile threshold (119.5 pts).
- **Opening-hour tempo predicts range, not direction:** opening-hour range vs
  full-day range correlation is Pearson r=0.70 / Spearman ρ=0.68;
  the busiest opening-hour quartile averages 338 pts day range with
  **54%** of days ≥300 pts vs
  153 pts / 3% in the quietest.
  Up-rate stays near 50% across all buckets and Opening-hour direction matched the rest-of-day direction 379/730 times (51.9%, 95% CI 48.3–55.5%) — no directional edge.
- **Extremes are U-shaped:** 29.3% / 25.2% of day highs/lows occur in the
  first 15 minutes; 18.2% / 16.8% occur in the final 30 minutes
  (15:00–15:30). Midday rarely sets the session extreme.
- **Monthly stability:** the opening hour is 1.4–2.3× the
  average of the other five full hours in every month of the sample.

## Files

- `NIFTY_hourly_moves.html` — the report (incl. inline SVG charts and full tables)
- `data/hourly_bucket_stats.csv` — six full hourly buckets (+15m partial context)
- `data/quarter_hour_profile.csv` — 25 × 15-minute clock slots
- `data/big_move_thresholds.csv` — big-range / big-body thresholds and concentration
- `data/opening_hour_quartiles.csv` — opening-range quartiles vs day range
- `data/day_extremes_15m.csv` — day-high/day-low timing windows
- `data/big_day_breakdown.csv` — hourly range/share by day-size quartile
- `data/monthly_stability.csv` — month-by-month opening-hour ratio
- `data/daily_sessions.csv` — per-session summary
- `data/summary.json` — machine-readable headline statistics
- `data/hourly_buckets_raw.csv` — derived full hourly observations

## Reproduce

```bash
# Uses the cached NIFTY index 1m bars already written by prepare_nifty_bar_data.py
.venv/bin/python scripts/market/build_nifty_hourly_moves.py
.venv/bin/python scripts/market/reports_index.py
.venv/bin/python scripts/market/reports_index.py --check
```

## Caveats

Points-only index study (no exchange volume; NIFTY index volume is zero in
this feed). Special weekend sessions (2024-01-20, 2025-02-01, 2026-02-01) are included in the
full sample; the weekday table uses regular weekdays only. Buckets align to the
09:15 open, not clock hours; the 15:15–15:30 partial is excluded from hourly
headlines. Descriptive statistics on one sample window — no trading strategy,
costs, slippage or out-of-sample claim. `09:15` means the first 15-minute slot
09:15–09:30; the last slot 15:15–15:30 is a full 15-minute close window.
