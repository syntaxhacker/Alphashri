# Telegram message format — W/M advisory alerts (v2)

Five short lines. No code block, no tables, no emoji, no clutter.
Owner: `reports/today-w-patterns/live_nifty_sensex.py:format_signal_alert` (only this function).
Transport: `trading.telegram_notifier.send_alert(text, cooldown_key=...)` — Telegram legacy Markdown,
non-blocking `ThreadPoolExecutor`, redaction, rate-limit + cooldown. Advisory only: **no orders**.

## Exact template

```text
{SYMBOL} {TF} {W|M} · {GRADE}[ · {QUALITY_TIER} {SCORE}]
{HUMAN_IST_DATE_TIME}
{CE|PE} {STRIKE} × {LOT} · ENTRY {FILL}
STOP {STOP} · TARGET {RUNNER}
REAL ₹{ASK}/{BID} · ADVISORY, NO ORDERS
```

- Line 1: symbol, timeframe, `W`/`M`, structural grade; quality tier/score appended only when
  present on the signal (e.g. `PLATINUM · A+ 92`).
- Line 2: human-readable IST date-time from `t_breakout` (`30 Dec 2026, 3:10 PM IST`).
- Line 3: option type, strike, lot, and the actual next-bar-open `ENTRY` fill.
- Line 4: `STOP` and `TARGET` (`runner`, the 1.5R level).
- Line 5: `REAL ₹{ask}/{bid}` from `premium.entry` when both `ask` and `bid` are present,
  else `REAL PREMIUM UNAVAILABLE`; always followed by `· ADVISORY, NO ORDERS`.
- Hard cap: **≤300 characters**, 5 lines; plain single-line Markdown-safe fallback only if exceeded.

## Example

```text
NIFTY 1m W · PLATINUM · A+ 92
30 Dec 2026, 3:10 PM IST
CE 25000 × 65 · ENTRY 25047.30
STOP 25037.10 · TARGET 25077.90
REAL ₹145.20/144.35 · ADVISORY, NO ORDERS
```

## Rules

- Markdown-safe: every dynamic value escapes `_ * [ ] \`` with a backslash (legacy `parse_mode="Markdown"`).
  Symbol strings never contain underscores (`NIFTY`, `SENSEX`); injected characters are escaped.
- Dropped from the alert (kept in the dashboard/report): source label, expiry, moneyness, 0.5R,
  Δ/IV/OI, quote timestamp, S/FVG/pivot/PDH-PDL, PROXY P&L. No proxy number is ever presented as real.
- `cooldown_key` and the `send_alert` call in `main()` are unchanged.

## Verification (30 Dec 2026)

- `CI_MODE=1 .venv/bin/python -m pytest -m "unit and not slow" tests/test_live_nifty_sensex_telegram.py -q`
  → **9 passed** (9 cases; dedupe, safety, `WEAK`/`FAILED` no-alert and exception resilience intact;
  format assertions pinned to v2 and assert no `PROXY`, `S/R`, `IV`, `OI` clutter).
- One synthetic `[FORMAT PREVIEW v2]` sample (181 chars) sent via `trading.telegram_notifier.send_alert`
  → `✅ Telegram sent`; no credentials printed.
- `.venv/bin/python scripts/market/reports_index.py` + `--check`: 167 linked / 167 discovered HTML
  pages, 259 hrefs verified.
