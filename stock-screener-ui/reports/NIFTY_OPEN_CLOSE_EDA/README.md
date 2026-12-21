# NIFTY hourly-candle minutes EDA — first/last minutes of every hour

Primary question (§H, all hourly candles): inside **every 1-hour candle** of
the NSE session — buckets aligned to the 09:15 open (09:15, 10:15, 11:15,
12:15, 13:15, 14:15 IST full 60-minute buckets; the 15:15–15:30 partial is
excluded from every headline, like MNQ hour 9) — do the **first few minutes**
and **last few minutes** of the hour produce outsized points movement vs that
bucket's own middle minutes (15–44)? And does the edge-move direction align
with the rest-of-hour direction?

Boundary cases (session open/close): the 09:15 open sits inside the first
bucket (its first minutes ARE the open — sensitivity quantified below) and
the 15:30 close sits inside the 14:15 bucket's last minutes (close knock-on
check). The 15:15 partial (15 min) has no full middle and is reported
separately.

- Report: `NIFTY_open_close_EDA.html` (self-contained, inline SVG, no JS/external assets)
- Data: Upstox V3 1-minute candles, **NIFTY index** (headline, points-only —
  index candles carry zero volume on every bar, verified; no volume ratio is
  fabricated for the index). A labelled supplement uses the live futures
  contract `NIFTY FUT 29 DEC 26` (true volume, 23 sessions, single contract,
  no roll/stitch).
- Sample: 731 complete sessions, 2024-01-01 → 2026-12-17, session 09:15–15:30
  IST (≈375 bars/session; sessions with <360 in-session bars are dropped by the
  ≥360-bar rule: 2025-10-21 muhurat 60 bars and 2026-12-18 in-progress 141 bars).
- Why index, not stitched futures (evidence): Upstox futures 1-minute history
  for past expiries is not obtainable through the sanctioned routes — the
  public instruments master and `/v2/instruments/search` expose only live
  expiries, past contract keys are not discoverable in the repo, and the
  local instruments table holds no NSE_FO NIFTY rows. yfinance `NIFTY=F`
  returns no data in this environment. The headline therefore uses the deep,
  clean index 1-minute series; futures stitching (roll on expiry, raw) is
  documented as N/A with the supplement being a single unrolled contract.

## Headline findings — all hourly buckets (§H, primary)

Every comparison is against **the bucket's middle (minutes 15–44, called MID)**.
FULL = all six buckets; CORE = 10:15/11:15/12:15/13:15 buckets (excludes the
09:15 open bucket and the 14:15 close bucket).

- **The all-bucket hot start is mostly the 09:15 open bucket.** Pooled over
  all bars, minute 0 = 1.97× MID (full) / 1.09× (core); pooled first 5 minutes =
  1.31× (full) / 1.05× (core). Per day against itself (per-day median):
  first-5 points median 1.31× full [1.29–1.32] but only 1.04× core;
  first-1 median 1.90× full / 1.06× core.
  The 09:15 bucket alone runs first-5 = 2.30× its own middle (minute 0 =
  5.13×), the open itself.
- **Endings are quiet in range, slightly fading in direction.** Last-5
  points: 0.93× full / 0.97× core per-day medians (pooled core minute 59: 0.97×).
  Hour-so-far → last 5 agrees 49.0% full / 49.3% core — no continuation edge,
  the same fading sign as MNQ's endings. First 5 → rest is a coin flip
  (49.5% full / 49.2% core); first 1 → rest is slightly above (51.2% / 51.9%).
- **Concentration (points travelled = sum of 1-min high–low):** top-2 buckets
  (09:15 + 14:15) carry 40.6% of all points travelled; the 09:15 bucket alone
  carries 24.0%. Inside the 09:15 bucket the first 5 minutes carry 17.2% of
  its points travelled (uniform benchmark 8.3%); in core buckets first-5
  shares are 8.2–9.4% (≈ uniform) and last-5 shares 7.6–8.5%.
- **Boundary sensitivity:** pooling first-5/MID over all six buckets gives
  1.311×; excluding the 09:15 bucket gives 1.028× — excluding the open bucket
  cuts the pooled ratio by 21.6% (the direction of MNQ's hour-9 bias). CORE is
  the clean read. The 14:15 bucket's last 5 run 0.92× its middle (minute 59:
  0.90×), at the low end of the 0.92–1.02× in the other buckets — no close
  knock-on. The 15:15 partial runs 7.6 points/min = 0.80× the 14:15 middle
  level (reported separately, excluded from headlines).
- **Range travelled is not net travel:** first-5 net move beats the average
  middle 5-minute block in only 50.0% of full candles (46.4% core); last-5 in
  38.9% / 41.5%. The hot start is mostly back-and-forth range.
- **Futures volume supplement (23 sessions, `NIFTY FUT 29 DEC 26`):** pooled
  first-5 volume = 2.19× its middle, dominated by the 09:15 bucket (33.0% of
  futures volume). Small-sample cross-check only — it cannot support the
  731-day concentration claims.

Descriptive statistics only — not a trading test (no costs, slippage, or
out-of-sample test).

## Files

- `NIFTY_open_close_EDA.html` — the report (visual system adapted from
  `reports/MNQ_OPEN_CLOSE_EDA/`: black bg, `#13161C` panels, `#FFB020` amber
  primary, mono kickers; charts as static inline SVG, no JS)
- `data/manifest.json` — source, provenance decision, window, session
  definition, stitching note, bar/session counts (no secrets)
- `data/minute_1m.pkl` — session-pinned IST 1-minute index bars with derived
  fields (pickle because this venv has no parquet engine and PyPI is
  unreachable; `prepare_nifty_bar_data.py` writes parquet when available)
- `data/futures_1m.pkl` — live-contract futures supplement bars (same format note)
- `data/bars_1h.pkl` — canonical hourly candles (09:15-aligned buckets)
- `data/minute_of_hour_profile.csv` — §H averages by minute within the hour (full/core, 60 rows)
- `data/hourly_candle_stats.csv` / `data/concentration_shares.csv` — per-bucket
  MID level, first-5/last-5/minute-0/minute-59 ratios, points-travelled shares
- `data/within_hour_per_day_paired.csv` — each-day-against-itself ratios vs MID (full/core)
- `data/within_hour_forest.csv` — equal-weight hourly-candle daily ratios behind the §H chart
- `data/per_candle_cluster_stats.csv` — per-bucket median/average/share-above-middle with day-clustered 95% CIs (seed 7)
- `data/htf_within_probabilities.csv` — within-hour same-direction tests (incl. the labelled overlapping row)
- `data/within_hour_tertiles.csv` — within-hour same-direction chances by move-size thirds
- `data/abs_block_moves.csv` — absolute net block moves in points (first-5 / middle blocks / last-5)
- `data/boundary_cases.csv` — open/close/partial boundary figures (incl. the exclude-09:15 sensitivity)
- `data/futures_volume_supplement.csv` — pooled futures volume per window (23 sessions)

## Reproduce

```bash
# 1) fetch + cache (token read in-process from the analytics-token file; never printed or written out)
.venv/bin/python scripts/market/prepare_nifty_bar_data.py

# 2) rebuild this report
.venv/bin/python scripts/market/build_nifty_open_close_eda.py

# 3) refresh the reports index
.venv/bin/python scripts/market/reports_index.py
.venv/bin/python scripts/market/reports_index.py --check
```

Step 2 rewrites `NIFTY_open_close_EDA.html` and the `data/*.csv` files listed
above from the cached minute bars.
