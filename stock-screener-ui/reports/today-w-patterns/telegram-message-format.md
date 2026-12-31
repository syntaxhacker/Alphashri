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
ENTRY *{FILL}*   STOP {STOP}   TGT {RUNNER}
REAL ₹{ASK} / ₹{BID}  ·  proxy ₹{REALIZED_PNL_RS}
────────────────────
_Advisory · no orders_
```

- Header pill `` `{QUALITY_TIER} {SCORE}` `` is appended only when a quality score exists on the signal.
- IST date-time comes from `t_breakout`, formatted human-readable with explicit `IST`; no feed-source clutter.
- `ENTRY` is bold; `STOP` and `TGT` (`runner`, 1.5R) are plain on one line with 3-space gaps.
- Premium line: `REAL ₹{ask} / ₹{bid}` when `premium.entry` has real ask/bid; otherwise
  `REAL PREMIUM UNAVAILABLE`. The `  ·  proxy ₹...` suffix appears **only** when real premium
  **and** `realized_pnl_rs` both exist — the distinction is explicit without an essay.
- Thin divider `────────────────────` (20 box-drawing chars) + italic `_Advisory · no orders_` footer.
- Cap: **≤400 characters**; plain single-line Markdown-safe fallback only if exceeded.
- No Δ/IV/OI/S/R/expiry in the alert; those stay in the dashboard/report.
- `cooldown_key` and the `send_alert` call in `main()` are unchanged.

## Worked example

```text
*W · NIFTY 1m · PLATINUM*  `A+ 92`
30 Dec 2026 · 3:10 PM IST

*CE 25000* × 65
ENTRY *25047.30*   STOP 25037.10   TGT 25077.90
REAL ₹145.20 / ₹144.35  ·  proxy ₹+919
────────────────────
_Advisory · no orders_
```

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
  (≤ `decision_idx`, plus ≤6 bars of marked forward context when available), yellow W/M polyline
  `L → B1 → P → B2 → R` (geometry from `quality`/`structural`, else derived causally from bars
  ≤ `decision_idx`), `B1`/`P · NECK`/`B2` labels, dashed neckline and `ENTRY`/`STOP`/`TGT`/`0.5R`
  level lines from `outcomes` in a collision-free right margin, and human-readable **IST on every
  x-axis tick and in the chart title for all symbols (US and India)**, with ET as a secondary
  reference in the subtitle (no raw ISO in user-facing text).
- Badge: `FORMING` (amber) when the structure is visible but breakout is not confirmed; `CONFIRMED`
  (green) when the close is through the neckline (`quality.conf_close` / `decision_idx` close).
- Path: `/workspaces/test-rag/.agent-artifacts/w-m-research/telegram_charts/{symbol}_{tf}_{kind}_{timestamp}.png`
  (or `out_dir`). Caption is passed unchanged to `send_chart_photo` with
  `cooldown_key=f"wm_chart_{symbol}_{tf}_{kind}_{decision_ts}"`.
- `live_nifty_sensex.py` sends the `draw_signal_chart` PNG with the unchanged v3
  `format_signal_alert(s)` caption via `send_chart_photo` (cooldown `wm_live_chart_...`) and falls
  back to `send_alert` (cooldown `wm_live_...`, v3 text unchanged) if the photo dispatch fails.
- Credentials empty → safe `False` no-op, no network and no PNG send; exceptions log only
  `type(exc).__name__`, never secrets. Advisory only, no orders.

## Verification (30–31 Dec 2026)

- `CI_MODE=1 .venv/bin/python -m pytest -m "unit and not slow" tests/test_telegram_chart.py tests/test_live_nifty_sensex_telegram.py -q`
  → **21 passed** (12 chart/photo cases — incl. US/India IST ticks + title — and 9 v3 monitor cases; dedupe, safety, `WEAK`/`FAILED`
  no-alert and send-exception resilience retained; v3 assertions pin `*`, `────────────────────`,
  `_Advisory · no orders_`, Markdown safety, and absence of Δ/IV/OI/S/R clutter).
- `tests/test_telegram_notifier.py` → **50 passed** (no regression in `send_alert`).
- One synthetic `[FORMAT PREVIEW v3]` sample (230 chars) sent via
  `trading.telegram_notifier.send_alert` → `✅ Telegram sent`; no credentials printed.
- One real MNQ 15m W chart from cached candles
  (`/workspaces/test-rag/.agent-artifacts/w-m-research/telegram_charts/MNQ_F_15m_W_PREVIEW.png`,
  FORMING badge, causal L→B1→P→B2→R polyline and legible labels read back) sent via
  `send_chart_photo` with `[CHART PREVIEW]` caption → `✅ Telegram photo sent`.
- `.venv/bin/python scripts/market/reports_index.py` + `--check`: 167 linked / 167 discovered HTML
  pages, 259 hrefs verified.
