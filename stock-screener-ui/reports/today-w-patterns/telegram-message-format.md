# Telegram message format — W/M advisory alerts (v3)

Styled, scannable hierarchy in Telegram legacy Markdown. No emoji slop, no Greek-letter wall,
no tables, no code block.

Owner: `reports/today-w-patterns/live_nifty_sensex.py:format_signal_alert` (only this function).
Transport: `trading.telegram_notifier.send_alert(text, cooldown_key=...)` — legacy Markdown
(`*bold*`, `_italic_`, `` `code` ``), non-blocking `ThreadPoolExecutor`, redaction, rate-limit + cooldown.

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

## Verification (30 Dec 2026)

- `CI_MODE=1 .venv/bin/python -m pytest -m "unit and not slow" tests/test_live_nifty_sensex_telegram.py -q`
  → **9 passed** (9 cases; dedupe, safety, `WEAK`/`FAILED` no-alert and send-exception resilience
  retained; v3 assertions pin `*`, `────────────────────`, `_Advisory · no orders_`, Markdown safety,
  and absence of Δ/IV/OI/S/R clutter).
- One synthetic `[FORMAT PREVIEW v3]` sample (230 chars) sent via
  `trading.telegram_notifier.send_alert` → `✅ Telegram sent`; no credentials printed.
- `.venv/bin/python scripts/market/reports_index.py` + `--check`: 167 linked / 167 discovered HTML
  pages, 259 hrefs verified.
