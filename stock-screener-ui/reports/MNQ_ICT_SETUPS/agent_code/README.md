# Agent code archive — MNQ / NQ ICT research fleet

This folder is the **permanent archive** of every concept the research fleet
implemented and validated. It was copied out of the volatile `/tmp/opencode`
directory (a reboot would have wiped it).

**Do not delete.** Each script is a working, strict-engine implementation of a
distinct ICT/SMC concept on NQ — reusable and referenceable.

## Contents
| file(s) | what |
|---|---|
| `agent_<ID>_*.py` | the self-contained engine + grid for concept `<ID>` |
| `agent_<ID>_result.json` | that concept's results (verdict, IS/OOS metrics, attribution, prop eval) |
| `<id>_*.py` / `<id>_*.json` / `<id>_*.log` | per-agent helper scripts, search grids, run logs |
| `MUSE_LOG.md` | **the master ledger** — one row per concept: verdict + numbers |
| `INDEX.md` | auto-generated id → concept → verdict → result-file table |

## The fleet (ids)
`A–Z` single-letter concepts, then `AB AC AD AE AF AG AH AJ AK AM AP AR AS`.
See `../STRATEGY_VERSIONS.md` for the ranked summary and `INDEX.md` here.

## Engine contract (every script honours it)
- No look-ahead (signal only from bars up to the signal bar's close).
- Conservative fills (stop checked before target; limit fills at OPEN if gapped through).
- One position at a time; realistic cost in points.
- **Both-regime gate**: a concept only "works" if net avgR > 0 in **both** the
  2025-26 in-sample and the 2022-24 out-of-regime set.
- Causal attribution (toggle components at signal time, not post-hoc).
- MFF $50k prop evaluation (target +$3k, $2k EOD-trailing DD, $1k daily).

## Data (NOT archived — refetch)
The multi-MB price pickles were not copied. Refetch with `dukascopy-python`
(installed in the repo `.venv`):

```
/tmp/opencode/duka_nq_1m.pkl           NQ 1m  2025-01-01 .. 2026-10-15   (IS)
/tmp/opencode/duka_nq_2022_2024.pkl    NQ 1m  2022-01-02 .. 2024-07-01   (OOS / out-of-regime)
/tmp/opencode/duka_nq_2024H2.pkl       NQ 1m  2024-06-30 .. 2024-12-31   (TRUE HOLDOUT)
/tmp/opencode/duka_ES_1m.pkl           ES 1m  2025-01 .. 2026-10
/tmp/opencode/duka_ES_2022_2024.pkl    ES 1m  2022-01 .. 2024-07
/tmp/opencode/duka_XAU_1m.pkl          Gold 1m 2025-01 .. 2026-10
```
Columns: `open, high, low, close, volume`; index = UTC DatetimeIndex.
Convert to `America/New_York` for sessions (RTH 09:30–16:00 ET).

## Headline outcome
The unified answer: the edge is **not** any ICT label — it is a **deep (~79%)
retrace back to the origin of a displacement, with a trailing exit**
(see `agent_AK_ce_family.py`). Sweeps, SMT, equal-highs, AMD, order-block-vs-FVG
and time-of-day were all shown to be **cosmetic**; entry depth + trailing exit
carry the edge.
