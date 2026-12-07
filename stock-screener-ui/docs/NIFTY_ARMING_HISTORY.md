# NIFTY arming history (backend-only)

Historical **pre-move arming** events for the Index Report, derived from the
recorded 10-second chain and the 1-minute tape after a session ends. This is a
read-only research record: it is **not** wired into live notifications,
WebSockets, or the UI. Live scoring remains the frontend's job.

## Why

The browser computes the setup-arming score from the newest 90 chain snapshots
(live) or the day's full chain summary (EOD). Nothing persisted the resulting
events, so "when did the setup arm yesterday?" could only be answered by
re-opening the replay and watching it. This module re-derives the same score in
Python and stores the trigger points per session.

## Files

| Path | Role |
|---|---|
| `api/reports_api/nifty_arming.py` | Port of the frontend score + event filter + JSONL read/write |
| `scripts/backfill_nifty_arming.py` | One-off/idempotent backfill over recorded dates |
| `api/reports_api/nifty.py` | `GET /api/reports/nifty/arming` (auth) |
| `tests/api/test_nifty_arming.py` | Golden score parity + event/API tests |
| `experiments/data/nifty_arming/{date}.jsonl` | One JSONL line per event |

## Parity contract

The Python port keeps identical thresholds, formulas, component keys and
reasons:

| Frontend source | Python |
|---|---|
| `niftyPreMove.ts` `scorePreMove` | `score_pre_move` (0-11, armed ≥6, watch ≥3) |
| `niftyFlowRead.ts` `OiPoint` / `readFlow` / `indexAgo` / `rollingRead` / `premiumResidual` | `read_flow` / `index_ago` / `rolling_read` / `premium_residual` (noise 100,000) |
| `niftyPressure.ts` `buildPressure` | `build_pressure` (20-row window, ref strike = median spot rounded to 50, last3/last ratios) |
| `niftyPreMove.test.ts` golden cases | `tests/api/test_nifty_arming.py::TestScorePreMoveGolden` / `TestScoreCallCover` |
| `niftyReportStore.effectsReplay.ts` trigger | `arming_events` |

Component keys: `put-writing`, `call-build`, `call-cover`, `put-unwind`,
`call-premium`, `gex`, `rvol`, `iv-rich`. Max 11 = the attainable positive
points (2+2+2+2+1+1+1). `iv-rich` is a **chase-risk badge only**: it is still
emitted (and shown in the tooltip/reasons) but its `−2` is **excluded from the
score**, so a rich-IV regime can never lower the arming score.

`put-unwind`: over the same 2-minute window as `call-cover`, `dPe <= -500_000`
(PE OI unwound by ≥0.5M) with both PE premiums present and
`pePremNow - pePremPrev <= -1` (put premium fell). Awards 2 points; bullish
de-risking context. Live scoring still runs in the UI; the backend history and
backfill mirror the same component.

## Score change (2026-12-07): penalty-free arming, armed ≥ 6

Historically the `iv-rich` `−2` subtracted from the score, which suppressed the
only early bullish +2s exactly when call writers were covering (the mechanism
the 2026-10-28 move demonstrated). The IV/RV > 1.2 condition is also
near-permanent in the morning while RV warms up, so the penalty was biased
against early-session arming by construction.

Replay over **27 recorded sessions / 107 rallies** (rally = trough→peak ≥ 40 pts
within 5 min, clustered ≤ 15 min; canonical event rule = 2 consecutive armed +
10 min cooldown):

| Rule | events | /day | precision-pre | rally pre/post/miss | cover pre/post/miss |
|---|---|---|---|---|---|
| V0 (penalty in score, armed ≥ 5) | 250 | 9.3 | 12% | 18 / 33 / 56 | 5 / 5 / 13 |
| **V1@6 (penalty-free, armed ≥ 6)** | **290** | **10.7** | **18%** | **36 / 35 / 36** | **9 / 7 / 7** |

Penalty-free `≥ 5` catches more rallies (45/107) but fires ~448 events (16.6/day)
— rejected as too noisy. A cover-fuel component and GEX removal were evaluated
at event level and added ~nothing out-of-sample, so neither was adopted. This
module and the frontend both score positives-only with `PREMOVE_ARMED = 6`.

## Event rule

An event is emitted only when:

1. the score is `armed` for **two consecutive 10-second points**, and
2. at least **10 minutes** have passed since the previous event.

The armed streak resets on any non-armed point. After an emitted event the
streak keeps counting from 2 upward, so a new event requires a reset and a
fresh pair — this is the frontend's `armedStreak`/`PREMOVE_ALERT_COOLDOWN_MS`
behaviour, not a re-trigger on every armed poll. Points outside **09:15–15:30
IST** are ignored, and the tape prefix used for a point only contains rows
stamped at or before it.

Event shape:

```json
{
  "id": "arm:2026-11-03:09:23:10",
  "date": "2026-11-03",
  "t": "2026-11-03T09:23:10.786785+05:30",
  "score": 7,
  "max": 11,
  "reasons": ["puts sold", "calls bought", "calls bid"],
  "spot": 23589.6,
  "phase": "historical"
}
```

## Data sources

- Points: `chain10s.summarise_snapshots` over `experiments/data/nifty_chain10s/{date}.jsonl`
  (same common-strike set / median-of-3 aggregation the browser's EOD summary uses).
- GEX rows: `nifty.read_tape(date)`.
- IV/RV: the day's `experiments/data/nifty_reports/{date}.json` `regime` block.

## Backfill

Today's file is also written automatically after the cash close by the order-flow
autostart task (`api/orderflow/auto_start.py`), so a manual run is no longer
needed for today. The script below remains the path for historical/backfill
repair and dry-run validation.

```bash
.venv/bin/python scripts/backfill_nifty_arming.py --dry-run   # compute + validate only
.venv/bin/python scripts/backfill_nifty_arming.py             # write every eligible date
.venv/bin/python scripts/backfill_nifty_arming.py --date 2026-11-03
```

- Scans `nifty_chain10s/*.jsonl`, skipping `*.gaps.jsonl`, and requires a matching
  `nifty_tape/{date}.jsonl` and `nifty_reports/{date}.json`.
- One file per date, written atomically via temp file + `os.replace`, so reruns are
  idempotent and other dates are never touched. A date with no events writes an
  empty file (the session was computed).
- Every run validates: 09:15–15:30 IST only, unique ids, score 0..11, chronological order.

## API

`GET /api/reports/nifty/arming?date=YYYY-MM-DD&limit=200` (bearer auth)

- `200 {"date", "count", "events"}`; `count` is the total stored for the day and
  `events` is the newest `limit`.
- Missing file → `{"date", "count": 0, "events": []}`.
- Corrupt JSONL lines are skipped; the endpoint never returns 500.

## Out of scope

No live/stream/WebSocket path and no frontend changes. Adding the route changes
the OpenAPI surface, so `openapi.yaml` must be regenerated by the owning
integration step (`scripts/export_openapi.py`) — this module does not hand-edit it.
