# Pattern-based options trading — plan and backtest

**Status: research only.** No live trades, no orders. Every number below is reproducible from
`reports/PATTERN_OPTIONS/pattern_options_backtest.py` and `pattern_options_analysis.py`.

**Scope honoured:** every detector runs on the **NIFTY spot** series. The option premium is only
ever the execution vehicle — no detector, no indicator, no stop/target is computed on a CE/PE
series. Signal at spot bar *t*, fill at the next 1-min premium (*t+1*), the same convention as
`scripts/wall_replay/hist_spot.py`.

---

## 0. Headline

| | n | win % | net (₹, 1 lot) | PF | max DD |
|---|---|---|---|---|---|
| **Patterns 15m → ATM options** (base) | 178 | 41.6 | **−23,606** | **0.82** | −44,218 |
| **Patterns 5m → ATM options** (base) | 498 | 38.4 | **−125,206** | **0.68** | −131,576 |
| Index baseline — buy ATM CE 09:35→15:00 daily | 159 | 39.0 | −44,073 | 0.85 | −69,544 |
| Wall-fade book, same 162 sessions (`hist/fade_final_trades.json`) | 24 | 45.8 | +17,757 | 3.06 | −3,769 |
| Wall-fade book, documented tuned variant (`lessons.md`) | 19 | — | +28,575 | 4.72 | −2,332 |

The pattern book is **worse than the index baseline and far worse than the wall book**. The detectors
do not extract a directional edge from the NIFTY spot at 5m or 15m, and the option expression converts
that non-edge into a loss roughly equal to theta plus costs.

The only positive results are the EOD-hold family (best: pattern-native exit, PF 1.36, +₹55,207) —
and both positive cells are the **same five sessions**: top 5 P&L days = 113 % of the net, and
excluding them the book is **−₹7,172, PF 0.95**. That is a regime bet on a handful of March 2026 /
January 2026 trend days, not a pattern edge.

---

## 1. Pattern inventory and the exact call path

### 1.1 Detectors

Source of truth: `chart_patterns/detectors/common.py`
- `PATTERN_CATALOG` (`common.py:61`) — 19 registered patterns.
- `PATTERN_MIN_BARS` (`common.py:109`) — per-detector minimum bars; the engine skips a detector
  below its threshold (it provably returns `[]` there).

| pattern_id | name | family | direction | min bars | intraday-realistic? |
|---|---|---|---|---|---|
| `falling_wedge` | Falling Wedge | reversal | bullish | 30 | yes (windows 90/150/200) |
| `rising_wedge` | Rising Wedge | reversal | bearish | 30 | yes |
| `double_bottom` | Double Bottom | reversal | bullish | 30 | yes |
| `triple_bottom` | Triple Bottom | reversal | bullish | 40 | yes |
| `head_shoulders` | Head & Shoulders | reversal | bearish | 40 | yes |
| `inverse_head_shoulders` | Inverse H&S | reversal | bullish | 40 | yes |
| `rounding_bottom` | Rounding Bottom | reversal | bullish | 40 | yes (never fired) |
| `diamond_bottom` | Diamond Bottom | reversal | bullish | 40 | yes (never fired) |
| `ascending_channel` | Ascending Channel | continuation | bullish | 30 | yes |
| `descending_channel` | Descending Channel | continuation | bearish | 30 | yes |
| `bull_flag` | Bull Flag | continuation | bullish | 11 | yes (never fired) |
| `bear_flag` | Bear Flag | continuation | bearish | 11 | yes (never fired) |
| `pennant` | Pennant | continuation | bullish | 20 | yes (1 hit) |
| `rectangle` | Rectangle | continuation | neutral | 40 | skipped (neutral) |
| `ascending_triangle` | Ascending Triangle | continuation | bullish | 30 | never fired |
| `descending_triangle` | Descending Triangle | continuation | bearish | 30 | never fired |
| `cup_handle` | Cup & Handle | curve_cup | bullish | 60 | fired, loses |
| `curve_bearish` | Curve (Bearish) | curve_cup | bearish | 40 | fired, loses |
| `consolidation` | Consolidation | continuation | neutral | 20 | skipped (neutral) |

`chart_patterns/detectors/consolidation.py` is registered too but is not in the v1 CONTRACT catalogue
and is direction-neutral, so it is not tradeable as a directional signal.

**Window sizes actually used by the detectors** (`reversal.py:43-46`): `LOOKBACK = 150`,
`WEDGE_WINDOWS = (90, 150, 200)`, `MIN_SPAN = 15`, `MIN_R2 = 0.45`. The engine therefore needs
≥ 200 bars for a full wedge fit; I pass a **rolling 250-bar window** (`WINDOW_BARS`).

### 1.2 Output shape

`PatternHit` (`chart_patterns/detectors/common.py:23`):

```
pattern_id, pattern_name, family, direction, status, quality, confidence,
start_date, end_date, start_price, end_price,
breakout_level, target, stop, rr,
bars_ago, volume_confirmed, trendlines, notes, symbol, timeframe,
pivots, base_days, range_pct, range_pos
```

- `status` ∈ `confirmed | forming | failed | marginal` — computed at the **last bar of the frame**
  (`classify_status`, `common.py:445`).
- `confidence` 0–100 from `score_quality` (`common.py:501`): touches 40 + trendline R² 35 +
  volume 15 + base 10.
- `target` / `stop` from `compute_levels` (`common.py:405`): measured move (breakout ± pattern
  height) and the opposite extreme capped at `1.5 × ATR(14)`.
- `bars_ago = len(df) - 1 - end_pos` — bars since the pattern's *geometry* end, **not** since
  confirmation. Do not use it as a "signal age".

### 1.3 Exact call path (programmatic)

```python
from chart_patterns.engine import detect_patterns      # chart_patterns/engine.py:46
hits = detect_patterns(df, "15m", "NIFTY")             # df: DatetimeIndex OHLCV, ascending
for h in hits:
    h.pattern_id, h.direction, h.status, h.confidence
    h.breakout_level, h.target, h.stop, h.rr
```

- `detect_patterns` normalises the frame (`features.normalize_ohlcv`), applies every detector,
  dedupes overlapping same-family hits and sorts by confidence. It returns `[]` below
  `TimeframeSpec.min_bars` (60 for every intraday timeframe) and never raises from a detector.
- **Real candles, same signature:**
  ```python
  from chart_patterns.candles import fetch_for_timeframe   # chart_patterns/candles.py:413
  df = fetch_for_timeframe("NIFTY", "15m", lookback_bars=250)
  ```
  NIFTY instrument key is `NSE_INDEX|Nifty 50` (`chart_patterns/indices.py:6`).
- **HTTP:** `POST /api/chart-patterns/detect` body `{symbol, timeframe, lookback_bars}`
  (`api/chart_patterns.py:690`) → one hit per symbol/timeframe (the endpoint returns `_latest_record`
  only). Bulk: `POST /api/chart-patterns/scan` (`:742`), then `GET /api/chart-patterns/results`
  (`:1089`). Per-symbol read: `GET /api/chart-patterns/symbol/{symbol}?timeframe=` (`:1304`).
  Auth is required (`Depends(get_current_user)`).
- **Timeframes** (`chart_patterns/timeframes.py:41`): `1m,3m,5m,10m,15m,30m,1h,2h,3h,4h,1D,1W,1M`.
  `5m/15m` are native with `max_lookback_days = 90` and `min_bars = 60`.

---

## 2. Spot → option mapping and exit rules

### 2.1 Mapping

| spot signal | option leg | strike | fill |
|---|---|---|---|
| pattern `direction == "bullish"`, `status == "confirmed"`, close crosses `breakout_level` upward on **this** bar | **buy ATM CE** | `round(spot/50)*50` | next 1-min premium after the signal bar closes |
| pattern `direction == "bearish"`, same, crossing downward | **buy ATM PE** | `round(spot/50)*50` | same |

- The confirmation test is `prev_close <= breakout_level < close` (bearish mirrored). It must happen
  on the bar being evaluated, so `status` is fresh rather than "confirmed three bars ago".
- One position at a time, no averaging, no re-entry into the same `(pattern_id, breakout_level)`
  after a stop, flat by **15:00** (the archive's option liquidity after 15:00 is thin and NSE moved
  the close into a Closing Auction Session in Aug 2026 — see `trading/utils.py`).
- Lot = **65**; costs from `options_paper/costs.py:70` `option_round_trip_cost(entry, exit, 65)`.

### 2.2 Exit rules tested

Base ("same rules as the existing spot book" in `reports/WALL_REPLAY/SPOT_STRATEGIES.md`):

| rule | value |
|---|---|
| hard stop | premium −20 % |
| target | premium +40 % |
| trail | after 30 bars and +15 % favourable: give back 20 % of peak |
| time | none in base; variants add a 60-min time stop and a flat-in-30-min stop (the wall book's adopted rule) |
| EOD | 15:00 |
| pattern-native variant | exit on the pattern's own **spot** `target` / `stop` (`exit_mode="spot_levels"`) |

### 2.3 The option arithmetic that sets the bar

Measured on the same 159 sessions (ATM CE/PE at 09:35, held 30/60/120 min):

| quantity | value |
|---|---|
| mean ATM CE premium | ₹114.6 |
| mean ATM PE premium | ₹102.3 |
| mean ATM straddle | ₹216.8 |
| ATM CE delta (regression on spot, +30/60/120 min) | **0.52** |
| ATM PE delta | **−0.48** |
| ATM CE change after 60 min when spot moved ≤ ±10 pts (n=26) | **−6.6 % (median)** |
| round-trip cost, 1 lot @ ₹115 premium | **≈ ₹85 = 1.1 % of premium** |

So a buyer must capture roughly **17 spot points per hour just to break even** (6.6 % theta +
1.1 % costs ≈ 8.9 premium points ≈ 17 spot points at 0.52 delta). The average 15m pattern signalled
**−1.2 spot points over the next 15 minutes**. That is the whole result in one line.

---

## 3. Backtest

Data: `experiments/data/nifty_hist/*.jsonl`, gated by `chain_complete()` from
`scripts/wall_replay/hist_batch.py:37` (50-pt front chain within ±300 of spot) →
**162 sessions, 2025-04-01 → 2026-03-24**. Train = 2025-04-01…2025-10-31 (70 sessions),
test = 2025-11-01…2026-03-24 (92 sessions).

### 3.1 Index baseline

| baseline | n | win % | net | PF | DD | spot capture |
|---|---|---|---|---|---|---|
| NIFTY spot buy & hold, 162 sessions | — | — | −520 pts (−2.2 %) | — | — | 23,432 → 22,912 |
| Σ intraday open→close (all 162 sessions) | 162 | — | **−826 pts** | — | — | −5.1 pts/day |
| Buy ATM CE 09:35 → 15:00, every session | 159 | 39.0 | −44,073 | 0.85 | −69,544 | −2.62 pts/trade |
| Buy ATM PE 09:35 → 15:00, 40 % stop, every session | 162 | 34.6 | +8,000 | 1.03 | −44,611 | — |

The year was flat-to-down intraday. A long-only ATM option book starts ~₹44 k behind.

### 3.2 Pattern book — base config, both timeframes

| timeframe | signals | n | win % | net | PF | DD | train PF | test PF | test net | cost |
|---|---|---|---|---|---|---|---|---|---|---|
| **15m** | 178 (99 sessions) | 178 | 41.6 | **−23,606** | **0.82** | −44,218 | 1.09 | **0.72** | −26,841 | 15,164 |
| **5m** | 500 (155 sessions) | 498 | 38.4 | **−125,206** | **0.68** | −131,576 | 0.62 | **0.72** | −74,557 | 42,797 |

At 5m the gross result is −82,409 and costs are 42,797 — costs are **34 %** of the loss, so the
signal itself is directionally wrong. At 15m gross is −8,442 against 15,164 of costs: the raw signal
is mildly negative and the charges roughly triple the loss.

### 3.3 Per pattern (base config)

| pattern | 15m n | 15m net | 15m PF | 15m spot pts | 5m n | 5m net | 5m PF | 5m spot pts |
|---|---|---|---|---|---|---|---|---|
| `falling_wedge` | 14 | +16,073 | 5.14 | +35.7 | 38 | −37,167 | 0.24 | −25.2 |
| `double_bottom` | 13 | +3,817 | 1.68 | +11.3 | 29 | −1,212 | 0.95 | +2.6 |
| `cup_handle` | 9 | +1,118 | 1.20 | +3.7 | 31 | −8,469 | 0.65 | −6.6 |
| `head_shoulders` | 6 | +231 | 1.06 | +3.2 | 23 | −7,334 | 0.47 | −4.7 |
| `rising_wedge` | 19 | +83 | 1.01 | +0.8 | 64 | −11,160 | 0.69 | −1.4 |
| `curve_bearish` | 20 | −10,300 | 0.50 | −20.6 | 35 | −17,751 | 0.41 | −10.3 |
| `ascending_channel` | 31 | −10,498 | 0.58 | −8.7 | 101 | −28,177 | 0.63 | −5.4 |
| `descending_channel` | 35 | −11,754 | 0.58 | −5.9 | 103 | −10,991 | 0.85 | −1.8 |
| `triple_bottom` | 28 | −18,903 | 0.37 | −16.4 | 69 | −438 | 0.99 | +0.6 |
| `inverse_head_shoulders` | 2 | +3,098 | — | +58.8 | 4 | −1,277 | 0.59 | −3.8 |
| `pennant` / `rectangle` | 1 / 1 | — | — | — | 1 | −1,231 | — | −8.1 |

**`falling_wedge` is the clearest illustration of noise, not edge:** +₹16,073 / PF 5.14 on 15m,
−₹37,167 / PF 0.24 on 5m. Same detector, same instrument, same period, opposite sign.

Six directional patterns never produced a confirmed signal on either timeframe over 162 sessions:
`bull_flag`, `bear_flag`, `ascending_triangle`, `descending_triangle`, `diamond_bottom`,
`rounding_bottom`. (`rectangle` and `consolidation` are direction-neutral by catalogue and are
excluded from a directional book by construction.)

### 3.4 Forward spot move (direction-adjusted points) — the edge test without the option

| timeframe | n | +15m | +30m | +60m | to 15:00 |
|---|---|---|---|---|---|
| 15m | 178 | −1.23 | +1.87 | +4.45 | **+9.29** |
| 5m | 500 | +0.11 | −2.72 | −3.83 | **−0.67** |

Random-entry control (200 draws, same session count, random direction): 15m mean **+1.26 pts**,
p10 −9.06, p90 +12.33. The 15m pattern's +9.29 is inside that band; the 5m −0.67 is
indistinguishable from zero.

### 3.5 Exit sweep (15m, all patterns)

| config | n | PF | net | DD | train PF | test PF |
|---|---|---|---|---|---|---|
| base 20/40, hold 30, give 20 % | 178 | 0.82 | −23,606 | −44,218 | 1.09 | 0.72 |
| trail 20 %, no target | 178 | 0.86 | −19,244 | −49,046 | 1.10 | 0.76 |
| flat-in-30-min stop (exit if not in profit at 30 bars) | 178 | 0.84 | −14,789 | −38,292 | 0.97 | 0.78 |
| tight 12/30 | 178 | 0.75 | −26,926 | −37,786 | 0.68 | 0.78 |
| wide 35/70 | 178 | 1.05 | +6,076 | −31,871 | 1.35 | 0.92 |
| time stop 60 min | 178 | 0.89 | −11,273 | −33,144 | 0.91 | 0.89 |
| hold to EOD, no stop | 178 | 1.20 | +36,887 | −50,792 | 1.18 | 1.21 |
| **pattern-native**: exit on the pattern's own spot `target`/`stop`, else 15:00 | 178 | **1.36** | **+55,207** | −42,934 | 1.52 | 1.30 |

Coin-flip control on `wide 35/70`: pattern PF 1.05; random-direction median 0.85, p90 1.10,
p99 1.33 — **35 of 200 random draws beat the pattern**. Not significant.

At 5m every config loses (PF 0.68–0.81) and 148 of 200 random draws beat the best one — the
pattern book is **worse than random**, which is what a late breakout entry on a mean-reverting
series looks like.

### 3.6 The two positive cells, and why neither survives

**Cell A — pattern-native exit.** Every signal, exit on the pattern's own spot `target`/`stop`, else
15:00. This is the best-looking result in the whole study: PF **1.36**, net **+₹55,207**,
DD −₹42,934, train 1.52 / test 1.30, +10.1 spot points per trade. It is also the same five days:

| | n | net | PF |
|---|---|---|---|
| all | 178 | +55,207 | 1.36 |
| **ex-top-5 P&L days** | 167 | **−7,172** | **0.95** |

Top 5 days = **113 % of the net** (2026-01-09 +15,500; 2026-01-20 +12,826; 2026-03-19 +12,046;
2026-03-13 +11,382; 2026-03-16 +10,625). Only 20 of 178 trades hit the spot target and 48 hit the
spot stop — **110 exited at 15:00**, i.e. this is the EOD-hold family in disguise.

**Cell B — one trade per day, hold to 15:00, 40 % premium stop**
(the first confirmed pattern after 09:30):

| | n | win % | net | PF | DD |
|---|---|---|---|---|---|
| all directions | 99 | 37.4 | +48,623 | 1.49 | −17,450 |
| train | 38 | 36.8 | +13,586 | 1.45 | −7,775 |
| test | 61 | 37.7 | +35,037 | 1.50 | −17,450 |
| **ex-top-5 P&L days** | 94 | — | **−6,235** | **0.94** | — |
| bearish only | 58 | — | +34,870 | 1.69 | −14,971 |

- Top 5 days (2026-03-19 +14,497; 2026-03-13 +11,382; 2026-03-16 +10,625; 2026-03-05 +9,378;
  2026-01-09 +8,975) = **113 % of the net**. March 2026 alone = +33,228 = 68 %.
- The same trade taken with a fixed clock instead of a pattern is the control: **buy ATM PE 09:35,
  hold to 15:00, 40 % stop, every session → n=162, PF 1.03, +₹8,000, DD −₹44,611.** So the
  direction is not the pattern's contribution; the only thing the pattern adds is *which days to be
  short*, and it adds that by luck, not by geometry.
- The test half had a −10.0 pts/day intraday drift (train +1.3). This is precisely the failure mode
  `SPOT_STRATEGIES.md` already documented for ORB/VWAP/momentum: a regime bet that pays in the
  trending half.

Both cells are the *same* five sessions seen through two different exit rules. That is the signature
of a handful of large trend days, not of a repeating geometric edge: a real edge shows up as a broad
shift in the win/loss distribution, not as >100 % of the P&L in five days.

### 3.7 Comparison to the wall-fade book (same instrument, same sessions)

| book | n | win % | net | PF | DD | net/DD |
|---|---|---|---|---|---|---|
| Pattern 15m, best exit (`pattern-native`, ex-top-5 days) | 167 | — | −7,172 | 0.95 | — | — |
| Pattern 15m, best exit (`pattern-native`, as reported) | 178 | 39.9 | +55,207 | 1.36 | −42,934 | **1.3** |
| Pattern 15m, 1/day EOD (as reported) | 99 | 37.4 | +48,623 | 1.49 | −17,450 | **2.8** |
| Wall fade, reproducible file (`hist/fade_final_trades.json`) | 24 | 45.8 | +17,757 | 3.06 | −3,769 | **4.7** |
| Wall fade, documented tuned variant (`lessons.md` §"Chosen balance") | 19 | — | +28,575 | 4.72 | −2,332 | **12.2** |

The wall book earns its money on 19–24 trades with a −₹2.3 k to −₹3.8 k drawdown. The pattern book
needs 99–178 trades and a −₹17 k to −₹43 k drawdown to produce the same net, and the net disappears
when five days are removed. **On every axis the pattern book is worse.**

---

## 4. What works, what does not

### Works (honestly: nothing, as a standalone book)
- **The plumbing works.** `detect_patterns` is a clean, composable pure function; a rolling
  250-bar window over a continuous spot series reproduces live conditions with no look-ahead,
  and the detectors are fast enough (≈140 ms per call per symbol) for an intraday loop.
- **Detectors do fire on NIFTY spot** at 5m/15m: 500 and 178 confirmed signals over 162 sessions.
  Coverage is not the problem.
- **`falling_wedge` on 15m** is the only per-pattern cell with a large positive PF (5.14) *and* a
  positive spot capture (+35.7 pts) — but it is −37,167 / PF 0.24 on 5m over the same period, which
  is the definition of an unstable result.
- **The best exit is the pattern's own geometry, not a premium percentage.** Exiting on the
  pattern's spot `target`/`stop` (PF 1.36) beats every premium-% stop (0.75–1.20). That is the only
  place the detector's levels add information — but it is still five days of P&L (§3.6), and only
  20/178 trades actually reached the target.

### Does not work
1. **No directional edge.** Direction-adjusted forward move is −1.2 pts (+15m) at 15m and
   +0.1 pts at 5m. At 5m the entry is systematically late: −3.8 pts at +60m.
2. **Theta + costs are a ~17-spot-point-per-hour hurdle** and the signals deliver ~0.
3. **Costs are a large share of the loss.** 15,164 of the 15m net loss (64 %) and 42,797 of the
   5m loss (34 %) are charges. Any pattern book at 1–3 signals/day must clear ~₹85/trade before it
   can win.
4. **Wider stops "improve" PF only by holding losers longer** — `wide 35/70` turns the book positive
   in-sample (+₹6,076) but is 1.35 train / 0.92 test; `hold to EOD` is stable (1.18/1.21) only with
   a −₹50,792 drawdown on a 1-lot book.
5. **Every train/test-stable positive is an EOD-hold artifact** of a falling intraday tape (§3.6).
6. **Six of the eighteen directional patterns never fire** on intraday index data, and two more
   (`rectangle`, `consolidation`) are neutral by design — the catalogue is a stock daily-chart
   catalogue, not an index intraday one.

### Two data facts that bound this study (and any future one on this archive)
1. **The archive's `spot` is synthetic.** `scripts/wall_replay/hist_convert.py` (docstring, lines
   1–20) reconstructs spot from put-call parity: `F = median(K + C − P)` over the 5 cheapest
   straddles, `S = F·e^(−r·T/365)`, "level noise is ~±20 pts". Measured against real `^NSEI`
   daily bars over the 235 overlapping sessions:

   | | median abs error | p90 | p99 | max |
   |---|---|---|---|---|
   | close | **10.6 pts** | 39.7 | 78.4 | 131.8 |
   | high | 11.2 pts | 44.2 | 164.8 | 476.5 |
   | low | 14.5 pts | 54.6 | 142.1 | 189.4 |

   A pattern engine trades the *geometry*: a neckline, a wedge boundary, a 5-point breakout.
   10–40 points of level noise is the same order as the pattern itself, so part of the noise in
   every result above is price noise, not market noise. This is a reason to distrust **every
   individual per-pattern number here** — the aggregate conclusions survive it (a −1.2 pt forward
   capture is zero within a ±10 pt measurement error, and theta/costs do not depend on the price
   series), but a PF 5.14 on 14 trades does not. Re-run on real spots (Upstox V3
   `NSE_INDEX|Nifty 50` 1-min) before drawing any conclusion about a *specific* pattern.
2. **The archive cannot price a multi-day hold.** Days-to-expiry at session start: median **4**
   (distribution: 0 d ×35, 1 d ×31, 2 d ×6, 3 d ×7, 4 d ×29, 5 d ×26, 6 d ×27, 7 d ×1). Only the
   front weekly chain is present, so a daily/4h pattern whose natural hold is 3–10 days cannot be
   expressed here without crossing expiry. The detectors were designed for `1D` stock charts; that
   use case is **untested and untestable on this dataset**.

### Method traps hit (documented so the next run does not repeat them)
- **Same-bar look-ahead.** Using a 15m signal bar's *open* minute as the measurement base folds the
  breakout bar itself into the forward return and manufactured PF 2.10 / +₹84,915 on a book whose
  real PF is 0.82. Any evaluation must start at the bar's **close** (`bar_ts + (tf−1) min`) and fill
  at the *next* minute.
- **`held >= cfg.get("time_stop", 0)`** with `time_stop` absent evaluates `held >= 0` → every trade
  exits on the next bar. The first 5m/15m runs were invalid for this reason; only the runs in this
  report (which require `cfg["time_stop"]` to be truthy) are real.
- `bars_ago` is bars since the pattern's geometry end, not since confirmation — do not filter on it
  as a signal age.

---

## 5. The exact next test

In priority order. Each is a single change against the harness in
`reports/PATTERN_OPTIONS/pattern_options_backtest.py`.

1. **Replace the synthetic spot with real spot before judging any pattern.** Pull
   `NSE_INDEX|Nifty 50` 1-min from Upstox V3 (`chart_patterns/candles.py:413`
   `fetch_for_timeframe("NIFTY", "5m", lookback_bars=...)`, or the
   `market_data.fetch_candles` transport) for Apr 2025 – Mar 2026 and re-run
   `--tf 5m --signals-out signals_5m_real.json`. Join on timestamp to the existing chain for the
   option leg. **Decision gate:** if the median close error drops below ~2 pts and `falling_wedge`
   stays PF > 2 on 5m *and* 15m, the pattern has something; if the results move by more than the
   reconstruction noise, the current numbers are uninformative rather than negative.
2. **Test the timeframe the detectors were written for.** Resample real spot to `1D` over ≥ 3 years
   (the archive only has 162 daily bars) and test daily patterns → **monthly-expiry ATM option**
   (not the front weekly). This needs a monthly-chain history the repo does not have; it is a data
   acquisition task, not a code task.
3. **If a pattern is kept, require confluence with the wall book.** The only proven edge here is
   wall-based (`reports/WALL_REPLAY/`). Test: take a pattern signal **only when it points at/through
   the nearest call wall (bullish) or put wall (bearish) with OI moving ≥ 100 k** — the wall book's
   own break trigger. Confluence books are where the edge plausibly lives; standalone geometry is
   not.
4. **Add a per-day cap and a per-direction cap to the harness before any further sweep.** Without
   them a single day contributes up to **5 correlated entries** (2026-01-08: 5 bearish trades;
   2026-01-09: 3 PE trades totalling +₹19,137), which is how the +₹48 k cell was built.
5. **Do not spend more compute on 5m.** It is worse than random (148/200 random draws beat it) and
   the noise in the reconstructed spot is largest at that scale.

---

## 6. Reproduce

```bash
cd stock-screener-ui
source .venv/bin/activate

# detect on spot + execute on the ATM option (≈6 min for 5m on 8 cores, ≈4 min for 15m)
python reports/PATTERN_OPTIONS/pattern_options_backtest.py --tf 15m --workers 7 \
    --json pt_15m.json --signals-out signals_15m.json
python reports/PATTERN_OPTIONS/pattern_options_backtest.py --tf 5m  --workers 7 \
    --json pt_5m.json  --signals-out signals_5m.json

# forward-return, exit sweep, coin-flip control
python reports/PATTERN_OPTIONS/pattern_options_analysis.py 15m
python reports/PATTERN_OPTIONS/pattern_options_analysis.py 5m
```

Artifacts in this folder: `pattern_options_backtest.py`, `pattern_options_analysis.py`,
`pt_15m.json`, `pt_5m.json`, `signals_15m.json`, `signals_5m.json`, `_log_15m.txt`, `_log_5m.txt`.

**Verdict: do not trade this. The pattern book loses to the index baseline and loses badly to the
wall-fade book. Re-run on real spot (test 1) before treating the result as final, and do not promote
any cell of the exit sweep without surviving the ex-top-5-day and per-day-cap checks.**
