# Real order-book premium logging — live W/M monitor

**Status: live from the next monitor start (30 Dec 2026, 4:27 PM IST).** Advisory only: no orders, no DB writes.

## Contract

- **Data path (GET-only, reuse of the proven probe):** `config.UPSTOX_ANALYTICS_TOKEN` from gitignored `.env`
  → `GET https://api.upstox.com/v2/option/contract` for the nearest real listed expiry ≥ today
  (cached 300 s per symbol; never invented) → `GET /v2/option/chain` for the mapped ITM CE/PE strike.
  Adapted from `/workspaces/test-rag/.agent-artifacts/w-m-research/option_premium_probe.py`
  (17 HTTP 200 samples, 2:47–3:35 PM IST; expiries NIFTY `2027-01-05`, SENSEX `2026-12-31`).
  No token or `chat_id` is printed or logged; `_upstox_get` uses `requests.get` with an 8 s timeout
  and never echoes headers/URLs in warnings.
- **Cache:** one chain fetch per symbol per 60 s poll (`chain_cache` in `main`), shared by discovery
  (entry) and LIVE/CLOSED exit sampling.
- **New signal discovery only** (inside the `seen` guard, after `apply_fill_levels`):
  `s['premium'] = {'entry': {fill, fill_side='ask', ltp, bid, ask, delta, iv, oi, volume,
  expiry, instrument_key, ts_ist, source}, 'exit': None, 'real_net_rs': None}`.
  Long entry uses the real **ask** (conservative order-book fill); LTP and bid are retained.
- **LIVE and CLOSED sampling:** every poll samples the same chain quote with the real **bid** as
  long-exit fill and computes
  `real_net_rs = (exit_bid - entry_ask) * lot - calculate_trading_costs(entry_ask, exit_bid, lot)['total_costs']`
  (single source: `backtest/costs.py`). This is mark-to-market while LIVE and final real net on the
  CLOSED poll; no Δ0.70 delta assumption is used in `real_net_rs`.
- **Unavailable quote:** if either leg is missing or non-positive, `real_net_rs = None` (and `exit`/`entry`
  is `None` when missing) and the HTML card shows `real premium unavailable`. Never substitute the
  Δ0.70 index-point proxy as "real".
- **Backward compatibility:** `realized_pnl_rs` / `live_pnl_rs` (Δ0.70 index-point proxy) stay intact
  and are now explicitly labelled `Δ0.70 proxy` in the HTML card, alongside
  `REAL PREMIUM · real bid/ask ₹.../₹... · ... real net ₹...` when available.
- **No backfill:** premiums are logged only for signals discovered after this code starts. Historical
  intraday option candles are unavailable (`/v2/intraday-candle` 404, `/v3/historical-candle` empty),
  so today's 41 already-saved signals keep no `premium` field and show `real premium unavailable`.
- **Exception safety:** chain/premium failures are caught; `logger.warning` emits only
  `type(exc).__name__` (no exception text, headers or token), and the monitor loop continues.

## Verification (30 Dec 2026)

- `kill 455271` — old persistent monitor stopped; new one not started by this lane.
- `CI_MODE=1 .venv/bin/python -m pytest tests/test_live_nifty_sensex_telegram.py tests/test_live_nifty_sensex_premium.py -q`
  — **14 passed, 0 failed** (6 Telegram + 8 real-premium: ask/bid round-trip with real
  `calculate_trading_costs`, missing entry/exit quote → `real_net_rs=None` with no proxy fallback,
  one chain fetch per symbol per poll, HTML real `bid/ask ₹` + explicit `Δ0.70 proxy` label,
  legacy 41-signal no-backfill, chain exception logs only exception type, real chain payload parsing).
- `CI_MODE=1 .venv/bin/python reports/today-w-patterns/live_nifty_sensex.py --once` —
  `signals= 41`, `seen= 42`, `realized_pnl_rs` sum `₹+4,063.1`, `seen+signals` SHA-256 unchanged
  (`b4faaf72e24b4868`), 0 signals with `premium` (no retroactive backfill), 41 cards labelled
  `real premium unavailable` and `Δ0.70 proxy`, no crash with empty Telegram credentials.
- Read-only real-chain smoke check (`fetch_chain_quotes` + `_premium_leg`):
  - NIFTY mapped `CE 25150` (expiry `2027-01-05`): `ask ₹143.05`, `bid ₹142.10`, `delta 0.4685`,
    `iv 12.46`, `oi 2,644,785`, `30 Dec 2026, 4:27 PM IST`, source `upstox /v2/option/chain`.
  - SENSEX mapped `PE 81800` (expiry `2026-12-31`): `ask ₹290.10`, `bid ₹288.95`, `delta -0.5515`,
    `iv 14.52`, `oi 589,980`, `30 Dec 2026, 4:27 PM IST`, source `upstox /v2/option/chain`.
- `scripts/market/reports_index.py` + `--check` — index current.
