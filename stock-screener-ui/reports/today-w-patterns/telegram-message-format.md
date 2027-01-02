# Telegram message format — W/M advisory alerts (v3)

Styled, scannable hierarchy in Telegram legacy Markdown. No emoji slop, no Greek-letter wall,
no tables, no code block.

Owner: `reports/today-w-patterns/live_nifty_sensex.py:format_signal_alert` (only this function).
Transport: `trading.telegram_notifier.send_alert(text, cooldown_key=...)` — legacy Markdown
(`*bold*`, `_italic_`, `` `code` ``), non-blocking `ThreadPoolExecutor`, redaction, rate-limit + cooldown.
Chart transport: `trading.telegram_notifier.send_chart_photo(photo_path, caption, cooldown_key=None, chat_id=None)` —
same pool, credentials, rate-limit, cooldown and redaction; POSTs `sendPhoto` with the PNG file and
Markdown `caption` (≤1024 chars, v3 captions are ≤400). Never logs token, chat id or URL.

## Exact template

```text
*{W|M} · {SYMBOL} {TF} · {GRADE}*  `{QUALITY_TIER} {SCORE}`
{DAY MON YYYY} · {H:MM AM/PM} IST

*{CE|PE} {STRIKE}* × {LOT}
ENTRY *{FILL}*   STOP {STOP}   TGT {TARGET}
REAL ₹{ASK} / ₹{BID}
────────────────────
_Advisory · no orders_
```

- Header pill `` `{QUALITY_TIER} {SCORE}` `` is appended only when a quality score exists on the signal.
- IST date-time comes from `t_breakout`, formatted human-readable with explicit `IST`; no feed-source clutter.
- `ENTRY` is bold; `STOP` and `TGT` (the full-size 1:2 target) are plain on one line with 3-space gaps.
- Premium line: `REAL ₹{ask} / ₹{bid}` when `premium.entry` has real ask/bid; otherwise
  `REAL PREMIUM UNAVAILABLE`. Proxy P&L is never appended to the real-premium line.
- Thin divider `────────────────────` (20 box-drawing chars) + italic `_Advisory · no orders_` footer.
- Cap: **≤400 characters**; plain single-line Markdown-safe fallback only if exceeded.
- No Δ/IV/OI/S/R/expiry in the alert; those stay in the dashboard/report.
- `cooldown_key` and the `send_alert` call in `main()` are unchanged.

## Worked example

```text
*W · NIFTY 1m · PLATINUM*  `A+ 92`
30 Dec 2026 · 3:10 PM IST

*CE 25000* × 65
ENTRY *25047.30*   STOP 25037.10   TGT 25067.70
REAL ₹145.20 / ₹144.35
────────────────────
_Advisory · no orders_
```

## Qualifying predicate (31 Dec 2026 geometry audit)

Fresh-signal/Telegram alert filter (all conditions must hold, causal at breakout):

```python
r.grade in ('EDGE', 'PLATINUM', 'GOLD', 'APEX')
and (_num(getattr(r, 'depth_atr', None)) or 0.0) >= 1.0
```

`STANDARD`, `WEAK`, `FAILED` and any depth < 1.0×ATR14 are suppressed (never alerted, never
added to `seen` by the alert loop).

Proof for discarding `STANDARD` (worst meaningful grade):
- 31 Dec India book (`signals.json`, 40 signals, Δ0.70 proxy): `STANDARD` n=20, WR 20.0%,
  −88.52 pts, −₹2,090.1, PF 0.62 vs `PLATINUM` n=9, PF 1.64.
- 10-month NQ 1h: `STANDARD` n=97, PF 0.59 (−$48,470.5) vs `PLATINUM` PF 2.88.

Proof for the `depth_atr >= 1.0` floor (11-symbol audit, 31 Dec 2026, 13:00–14:00 IST, Upstox 1m):
- `local_wm` quality grader emitted 0 records on all 11 symbols; `STANDARD`/`WEAK` noise clustered
  at 1.2–2.0×ATR.
- Genuine `PLATINUM`/`GOLD` breakouts all had depth ≥ 1.0×ATR: NIFTY 13:20 W PLATINUM 1.61,
  BHARTIARTL 13:40 W PLATINUM 1.78, SBIN 13:13 W PLATINUM 1.00, AXISBANK 13:21 W GOLD 1.07,
  SENSEX 13:54 W GOLD 1.27, INFY 13:24 M GOLD 1.68.

Detector, fills, costs, premium logging, HTML/dashboard and `seen` persistence are unchanged.

## Markdown safety

Every dynamic value escapes `_ * [ ] \`` with a backslash. Tests enforce exact counts of intended
unescaped static markers (6 `*`, 2 `_`, 2 `` ` `` when the pill is present, 0 `[`/`]`), so injected
Markdown in dynamic fields cannot break formatting; the fallback has zero unescaped markers.

## Chart image + caption contract

- Helper: `reports/today-w-patterns/telegram_chart.py:send_for_row(row, frame, caption, out_dir=None) -> bool`
  (exact interface used by `quick_check.py`). `row` carries `symbol`, `tf`, `universe`, `zone`, `kind`,
  `time`, `decision_idx`, `decision_ts`, `quality`, `structural`, `outcomes`, `gates`, `rejection`;
  `frame` is an OHLC DataFrame with a tz-aware DatetimeIndex.
- Image: dark Dhan-like candles (`#0b0e14` bg, `#2c313b` grid, green/red bodies) with causal bars
  through `decision_idx` plus marked forward context. Compact formations and the non-compact
  100-bar lookback include 40 extra bars of context per side where history permits. Every x-axis
  tick and the chart title use human-readable **IST for all symbols (US and India)**, with ET as a
  secondary reference in the subtitle (no raw ISO in user-facing text).
- Compact W/M geometry: within the last 100 causal bars, pick the most recent pair of local swing
  highs (`M`) or lows (`W`) spanning ≤24 bars with `|B1 − B2| ≤ 0.30 × depth` and a genuine
  opposite local pivot `P` (neck) between them; `L` is a local lead-in ≤8 bars before `B1`, `R` is
  the decision/breakout bar. Only compact shapes get the yellow `L → B1 → P → B2 → R` polyline and
  `L`/`B1`/`P · NECK`/`B2`/`R` labels, offset away from each other and kept left of the reserved
  right-hand level column. Only `outcomes['100%@1.0R (1:2)']` supplies the three current
  `ENTRY`/`STOP`/`TGT` labels; legacy-only and unrecognised outcome keys are not rendered.
- If no compact pair passes, **never draw a stretched sloping W/M line**: badge reads
  `SWING STRUCTURE (non-compact)` and only subtle dotted `SH`/`SL` swing-reference levels plus
  canonical 1:2 `outcomes` levels are shown.
- Badge: `FORMING` (amber) when the compact structure is visible but breakout is not confirmed;
  `CONFIRMED` (green) when the close is through the compact neckline (`quality.conf_close` /
  `decision_idx` close). Optional `row['badge_override']` (e.g. `'PRE-FORMING'` for the WS
  watch alert) replaces the badge text with amber `#f59e0b` styling; empty/`None` `outcomes`
  renders cleanly with only the compact shape + neckline and IST ticks/title.
- Path: `/workspaces/test-rag/.agent-artifacts/w-m-research/telegram_charts/{symbol}_{tf}_{kind}_{timestamp}.png`
  (or `out_dir`). Caption is passed unchanged to `send_chart_photo` with
  `cooldown_key=f"wm_chart_{symbol}_{tf}_{kind}_{decision_ts}"`.
- `live_nifty_sensex.py` sends the `draw_signal_chart` PNG with the unchanged v3
  `format_signal_alert(s)` caption via `send_chart_photo` (cooldown `wm_live_chart_...`) and falls
  back to `send_alert` (cooldown `wm_live_...`, v3 text unchanged) if the photo dispatch fails.
- Credentials empty → safe `False` no-op, no network and no PNG send; exceptions log only
  `type(exc).__name__`, never secrets. Advisory only, no orders.

## Verification (30–31 Dec 2026)

- `CI_MODE=1 .venv/bin/python -m pytest -m "unit and not slow" tests/test_live_nifty_sensex_telegram.py tests/test_telegram_chart.py -q`
  → **28 passed** (11 v3 monitor cases + 17 chart/photo cases — incl. US/India IST ticks + title,
  compact-pivot rejection, label bboxes and `PRE-FORMING` override with empty `outcomes`; dedupe,
  safety, `STANDARD`/`WEAK`/`FAILED` and `depth_atr < 1.0` no-alert plus send-exception resilience
  retained; dedicated cases assert `PLATINUM`/`GOLD`/`EDGE`/`APEX` alert while `STANDARD` never
  does, and that `depth_atr >= 1.0` fires while 0.8/0.9 is suppressed; v3 assertions pin
  `*`, `────────────────────`, `_Advisory · no orders_`, Markdown safety, and absence of
  Δ/IV/OI/S/R clutter).
  Compact-geometry regression (`tests/test_telegram_chart.py`) → **17 passed**, incl. rejection of
  8-day/370-pt and 250-pt stretched pairs, non-compact fallback badge, bbox checks proving pivot
  labels do not overlap each other, the level column, or the left edge, and `badge_override='PRE-FORMING'`
  with empty/`None` `outcomes`.
- `tests/test_telegram_notifier.py` → **50 passed** (no regression in `send_alert`).
- One synthetic `[FORMAT PREVIEW v3]` sample (230 chars) sent via
  `trading.telegram_notifier.send_alert` → `✅ Telegram sent`; no credentials printed.
- One real MNQ 15m W chart from cached candles
  (`/workspaces/test-rag/.agent-artifacts/w-m-research/telegram_charts/MNQ_F_15m_W_PREVIEW.png`,
  FORMING badge, causal L→B1→P→B2→R polyline and legible labels read back) sent via
  `send_chart_photo` with `[CHART PREVIEW]` caption → `✅ Telegram photo sent`.
- Compact-geometry read-back on live frames (both PNGs regenerated in place and visually checked):
  - `MNQ_F_30m_M_20261231_0500.png`: before `B1 28250 (23 Dec) → B2 27880 (31 Dec)` (370 pts,
    8-day sloping line); after `L 27630.50 → B1 27866.00 → P 27763.75 → B2 27884.00 → R 27777.00`
    (10-bar span, 15% similarity, `FORMING`).
  - `NIFTY_5m_M_20261231_0650.png`: before `B1 25340 (29 Dec) → B2 25090 (31 Dec)` (250 pts,
    2-day sloping line); after `L 25058.60 → B1 25095.25 → P 25066.30 → B2 25101.45 → R 25064.30`
    (3-bar span, 18% similarity, `CONFIRMED`).
  - One real `[CHART PREVIEW COMPACT IST]` photo sent via `send_chart_photo` →
    `✅ Telegram photo sent`.
  - One real `[PRE-FORMING CHART PREVIEW]` PNG from live MNQ 5m candles
    (`/workspaces/test-rag/.agent-artifacts/w-m-research/telegram_charts/MNQ_F_5m_PRE_FORMING_PREVIEW.png`,
    amber `PRE-FORMING` badge, compact W `L 27818.25 → B1 27765.75 → P 27801.50 → B2 27767.00 → R 27741.00`,
    empty `outcomes`, IST ticks/title read back) sent via `send_chart_photo` →
    `✅ Telegram photo sent`.
- `.venv/bin/python scripts/market/reports_index.py` + `--check`: 167 linked / 167 discovered HTML
  pages, 259 hrefs verified.
