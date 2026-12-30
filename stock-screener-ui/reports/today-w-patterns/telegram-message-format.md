# Telegram message format — W/M advisory alerts

Owner: `reports/today-w-patterns/live_nifty_sensex.py:format_signal_alert` (only this function).
Transport: `trading.telegram_notifier.send_alert(text, cooldown_key=...)` — Telegram **legacy Markdown**
(`*bold*`, `_italic_`, `` `code` ``, ```` ```pre``` ````), non-blocking `ThreadPoolExecutor`,
redaction, rate-limit + cooldown. Advisory only: **no orders**.

## Exact template

```text
{KIND} SIGNAL · {SYMBOL} {TF} · {GRADE}[ ({QUALITY_TIER} {SCORE}/100)]
{HUMAN_IST_BREAKOUT} · {FEED_SOURCE} · ADVISORY, NO ORDERS

{OPT_TYPE} {STRIKE} × {LOT} · {MONEYNESS} · exp {EXPIRY}
ENTRY {ENTRY}   STOP {STOP}   0.5R {PARTIAL}   1.5R {RUNNER}
REAL ASK/BID ₹{ASK}/{BID} · Δ {DELTA} · IV {IV} · OI {OI_LAKHS}L · {HUMAN_IST_QUOTE}
S/R {NEAREST_CAUSAL_SR}
PROXY {PROXY_RUPEES} (Δ0.70 index-pt, costs deducted) | REAL PREMIUM P&L at exit
```

- `S/R` line is omitted when no causal FVG / pivot / PDH-PDL fields exist on the signal.
- Real order-book line is replaced by `REAL PREMIUM UNAVAILABLE` when `s['premium']['entry']`
  has no positive `ask` + `bid`.
- Single blank line separates the 2-line header from the dense body; the body is monospace-aligned
  by fixed 3-space gaps on the levels line and fixed 2-decimal prices.
- Hard cap: **≤900 characters** (measured on `text`, before the notifier's `🖥️ [LOCAL]` origin tag).

## Worked example

```text
W SIGNAL · NIFTY 1m · PLATINUM (A+ 92/100)
30 Dec 2026, 3:10 PM IST · upstox (live) · ADVISORY, NO ORDERS

CE 25000 × 65 · 1-step ITM · exp 05 Jan 2027
ENTRY 25047.30   STOP 25037.10   0.5R 25057.50   1.5R 25077.90
REAL ASK/BID ₹145.20/144.35 · Δ 0.62 · IV 11.8 · OI 2.1L · 30 Dec 2026, 3:11 PM IST
S/R BULL FVG 25044.00-25051.00 · P 25281.87 · PDH 25428.95
PROXY ₹+919 (Δ0.70 index-pt, costs deducted) | REAL PREMIUM P&L at exit
```

All timestamps are human-readable IST (`%d %b %Y, %I:%M %p IST`, via `hdt`/`strict.IST`),
including the option-book quote timestamp. Expiry dates are formatted `%d %b %Y` when the
source supplies `YYYY-MM-DD`; no date is ever invented.

## Field rules

| Line | Source | Rule |
|---|---|---|
| Header | `kind`, `symbol`, `tf`, `grade`, optional `quality_tier`/`quality_grade`/`tier` and `quality_score`/`score` | `W SIGNAL` or `M SIGNAL`; structural grade is `s['grade']` (e.g. `PLATINUM`); quality tier/score appended in parentheses **only if present** on the signal (`(A+ 92/100)`). |
| Second line | `t_breakout`, `source` | Human-readable IST breakout date-time + feed label + literal `ADVISORY, NO ORDERS`. |
| Contract | `option.type`, `option.strike`, `option.lot`, `option.moneyness`, `premium.entry.expiry` | `CE/PE strike × lot`; `ITM (1 step)` → `1-step ITM`; expiry from `s['premium']['entry']['expiry']` when available, else `n/a` — never invent an expiry. |
| Levels | `spot`, `stop`, `partial`, `runner` | Actual next-bar-open fill from `apply_fill_levels`; 2 decimals, 3-space aligned columns. |
| Real order book | `premium.entry` (`ask`, `bid`, `delta`, `iv`, `oi`, `ts_ist`) | `REAL ASK/BID ₹ask/bid` plus `Δ`, `IV`, `OI` in lakhs (`oi / 1e5`, one decimal) and IST quote time. Missing individual Greek/OI fields print `n/a`; missing `ask`/`bid` prints `REAL PREMIUM UNAVAILABLE`. |
| S/R (optional) | `fvg`, `pivot`/`sr.P`, `pdh`, `pdl`, `sr_levels` | Nearest causal `BULL`/`BEAR FVG lo-hi`, `P`, `PDH/PDL` (or `PDH`, `PDL`) only when explicitly present on the signal; otherwise omit the line entirely. No fabricated levels. |
| Footer | `live_pnl_rs` (LIVE) or `realized_pnl_rs` (CLOSED) | `PROXY ₹{+n} (Δ0.70 index-pt, costs deducted) \| REAL PREMIUM P&L at exit`; prints `n/a` instead of a number when no proxy P&L has been computed yet (alerts fire before the proxy is calculated). |

## Markdown safety

- Telegram sends with `parse_mode="Markdown"` (legacy). Every dynamic value is escaped with a
  backslash for `_ * [ ] \``; symbol strings never contain underscores in this monitor
  (`NIFTY`, `SENSEX`), and any dynamic underscore is escaped rather than italicising the rest.
- Static template characters (`·`, `₹`, `Δ`, `×`) are not Markdown control characters.
- Regression tests assert that no unescaped `_ * [ ] \`` survives anywhere in the rendered message,
  including when those characters are injected into `symbol`, `source`, `quality_tier`, and
  `premium.entry.ts_ist`.

## Proxy vs real honesty

- `Δ0.70` is an **index-point-to-premium proxy** used only for the labelled `PROXY ₹...` figure,
  with trading costs deducted. It is never printed on the `REAL ASK/BID` line.
- `REAL ASK/BID` comes strictly from the sampled Upstox `/v2/option/chain` entry leg
  (`_premium_leg(q, 'ask')`). If that snapshot is absent, the line reads
  `REAL PREMIUM UNAVAILABLE`; no proxy number is ever substituted for a real quote.
- Real premium P&L is computed at exit (`update_real_premium`: entry ask vs exit bid minus
  `backtest.costs.calculate_trading_costs`); the footer always states that real P&L is at exit.

## Length / fallback

If the multi-line block exceeds 900 characters, a **single-line, Markdown-safe plain fallback**
is returned: header + second line + contract + levels + real order-book line + footer joined by
` · ` (no newlines, no S/R line), truncated to 900 characters with any dangling escape backslash
removed.

## Verification (30 Dec 2026)

- `CI_MODE=1 .venv/bin/python -m pytest -m "unit and not slow" tests/test_live_nifty_sensex_telegram.py -q`
  → **9 passed** (9 cases; safety, dedupe, `WEAK`/`FAILED` no-alert, send-exception resilience and
  loop dedupe checks retained; added full-template, dynamic Markdown-safety and single-line fallback cases).
- One synthetic `[FORMAT PREVIEW]` sample sent through `trading.telegram_notifier.send_alert`
  → `✅ Telegram sent` (451 chars, `bot_token_set=True`, `chat_id_set=True`, `enabled=True`;
  no real trade claim, no credentials printed).
- `.venv/bin/python scripts/market/reports_index.py` + `--check` → 167 linked / 167 discovered
  HTML pages, 259 hrefs verified.
