# Autoresearch: wall fade — hold much longer, trade less

## Objective
Maximise the **out-of-sample** net P&L of the wall-fade book on the USB archive
(162 complete-chain sessions, Apr 2025 → Mar 2026), while **holding longer and
taking fewer trades**. The current book (51 trades) exits on a 15% premium stop,
a 15% arm + 20% give-back trail, a partial at the opposite wall, and 15:00 EOD.

Hypothesis: the fade is a move to the opposite wall. The short exits cut it.
Holding to the opposite wall / EOD with a wider structural stop should raise
P&L per trade and cut the trade count.

## Metrics
- **Primary**: `test_net` (₹, higher is better) — net on the Nov 2025–Mar 2026 half.
- **Secondary**: `train_pf`, `test_pf`, `train_n`, `test_n`, `live_net`,
  `test_dd`, `trades_per_month`, `avg_per_trade`.

## How to Run
`./autoresearch.sh '<config-json>'` — prints `METRIC name=number` lines.
The loop runner is `scripts/wall_replay/autoresearch_loop.py` (6 workers).

## Files in Scope
- `scripts/wall_replay/hist_fade.py` — the fade engine (entries + exits).
- `scripts/wall_replay/autoresearch_loop.py` — config wave + JSONL logging.
- `scripts/wall_replay/parallel.py` — 6-worker runner.

## Off Limits
- `db/alphashri.db`, anything under `reports/**` that is not this folder.
- No live trading code, no API changes.

## Constraints
- **Train PF ≥ 1.3** and **test PF ≥ 1.3** (both halves must work).
- Prefer **fewer trades** and **longer holds**; a config that only wins by
  adding trades is rejected.
- No look-ahead: signal on bar t, fill on t+1.
- Costs always on (`options_paper/costs.py`, 65 lot).

## What's Been Tried
- Break side: dead in both halves (train −₹139, test −₹55,352).
- Fade only: train PF 1.31 / test 1.49.
- + wall OI rising: train 1.43 / test 2.77.
- + entry < 13:00, 20% give-back, ATM-at-wall: train 1.64 / test 2.28 (51 trades).
- Loosening proximity: fixed 20 pts → train PF 1.01; fixed 30 pts → 0.72. Rejected.
- Next-expiry chain: train PF 0.41. Rejected.
- **Now testing**: long holds, no partial, no trail, wider structural stops,
  one trade per day.
