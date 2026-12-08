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
| `niftyPreMove.ts` `scorePreMoveDown` | `score_pre_move_down` (0-11 shape, fuel mirror, no penalty) |
| `niftyFlowRead.ts` `OiPoint` / `readFlow` / `indexAgo` / `rollingRead` / `premiumResidual` | `read_flow` / `index_ago` / `rolling_read` / `premium_residual` (noise 100,000) |
| `niftyPressure.ts` `buildPressure` | `build_pressure` (20-row window, ref strike = median spot rounded to 50, last3/last ratios) |
| `niftyPreMove.test.ts` golden cases | `tests/api/test_nifty_arming.py::TestScorePreMoveGolden` / `TestScoreCallCover` |
| `niftyReportStore.effectsReplay.ts` trigger | `arming_events` / `arming_events_down` |

Component keys: `put-writing`, `call-build`, `call-cover`, `put-unwind`,
`call-premium`, `gex`, `rvol`, `iv-rich`. Max 11 = the attainable positive
points (2+2+2+2+1+1+1). `iv-rich` is a **chase-risk badge only**: it is still
emitted (and shown in the tooltip/reasons) but its `−2` is **excluded from the
score**, so a rich-IV regime can never lower the arming score.

Downside-mirror keys: `put-buying`, `calls-sold`, `calls-unwound`, `puts-bid`,
`gex`, `rvol` (see "Downside mirror" below). The mirror has **no** `iv-rich`
badge and no penalty component — positives only, like the upside score.

`put-unwind`: over the same 2-minute window as `call-cover`, `dPe <= -500_000`
(PE OI unwound by ≥0.5M) with both PE premiums present and
`pePremNow - pePremPrev <= -1` (put premium fell). Awards 2 points; bullish
de-risking context. Live scoring still runs in the UI; the backend history and
backfill mirror the same component. Since the T4 trigger fix (below),
`call-cover`, `put-unwind` and the downside `calls-unwound` are **hysteresis**
components: they enter on the conditions above and stay active until the 2m OI
delta recovers above −250k, instead of flickering off the moment the delta
backs off −500k.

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

## Trigger fix T4 (2026-12-07): hysteresis + spell trigger + ignition flag

Forensic on 2026-12-07 found two mechanical misses in the old
`streak == 2` + cooldown trigger: (1) the 2m-delta components flickered around
−500k, resetting armed spells every few seconds; (2) a spell whose 2nd armed
point landed inside the 10-minute cooldown was discarded entirely (the
14:45 rally's spell was the motivating case). T4 fixes both, in the frontend
score and the Python port identically:

- **Hysteresis** on `call-cover` (up), `put-unwind` (up) and `calls-unwound`
  (down): enter when the 2m OI delta ≤ −500k with the component's premium
  condition (CE premium ≥ +1 / PE premium ≤ −1 / CE premium ≤ −1
  respectively); exit when the delta recovers **> −250k**. Implemented as a
  backward scan from the scored point (first decisive enter/exit wins) so the
  stateless per-point score matches the forward state machine. All other
  components keep their instantaneous conditions.
- **Spell trigger** (replaces exact `streak == 2`): armed points form spells;
  gaps of ≤3 below-threshold points merge into one spell. A spell fires
  **once**, at its first point with ≥2 armed points in the spell **and**
  ≥600 s since the last event. A spell that qualifies inside the cooldown
  therefore still fires at the first point at/after expiry while armed. The
  live TS effect mirrors this on polls (poll-cadence approximation: each poll
  stands in for one 10 s point, dip tolerance 3 polls, per-side state).
- **Ignition flag** (display escalation only): every event carries
  `"ignition": bool` — spot velocity over the prior 3 minutes at the event
  point (up ≥ +10 pts, down ≤ −10 pts). The panel shows an `IGNITION` badge
  next to the `UP`/`DOWN` tag on flagged rows. Nothing filters or suppresses
  on ignition: gating on it **failed validation** (ignition-gated variants
  held out at or below fuel-only precision — see the downside section), so it
  is deliberately not a gate.

Replay (`scripts/market/premove_backtest.py`, current derivation; rally =
trough→peak ≥40 pts within 5 min, clustered ≤15 min):

| Rule | events | /day | precision-pre | rally pre/post/miss |
|---|---|---|---|---|
| Pre-T4 canonical (V1@6 snapshot) | 290 | 10.7 | 18% | 36 / 35 / 36 of 107 |
| **T4 (hysteresis + spell)** | **344** | **12.74** | **17%** | **42 / 34 / 33 of 109** |

(27 sessions; the evaluator's T4 counterfactual read 346 events at the same
17% precision and 42/34/33 coverage — the −2 drift is the production
09:15–15:30 session filter plus the still-recording final session growing
between the two runs. Test-split (final third) precision is 15%, unchanged
from current.) Downside mirror under T4: **191 events (7.07/day), precision
17%, cascade pre/post/miss 22/24/46 of 92** — vs the pre-T4 canonical
169 / 17% / 19/27/46 (more pre-catches, same misses, same precision).

**T5 (windowed-density trigger) was evaluated and rejected:** fire when
armed points in a trailing 5-minute window reach K (K=6/12/20). Every K
landed below T0 on both precision and coverage (K=6, the least-bad: 268
events, 15% precision, 28/30/51 of 109; final-third split 8% precision), so
the spell trigger above stands. The ignition-as-gate variants were likewise
rejected (next section) — ignition ships as a flag only.

## Downside mirror (2026-12-07)

`scorePreMoveDown` / `score_pre_move_down` is the exact downside mirror of the
upside fuel score, validated in Phase-1 evaluation (27 sessions, canonical
event rule) before implementation. Same `PreMoveScore` shape (max 11, armed
≥6, watch ≥3, positives-only scoring), components:

| Key | Pts | Rule (2-minute window unless stated) |
|---|---|---|
| `put-buying` | 2 | rolling read `puts bought` ≥8 of the last 30 samples (same 1m rolling read + sample convention as `put-writing`) |
| `calls-sold` | 2 | CE OI Δ2m ≥ +500k **and** CE premium fell over 2m (both premiums present) |
| `calls-unwound` | 2 | CE OI Δ2m ≤ −500k **and** CE premium fell ≥1 over 2m (mirror of `put-unwind`); **hysteresis** since T4: stays active until Δ2m > −250k |
| `puts-bid` | 1 | PE premium residual > 0.01 over 2m (`premiumResidual(..., "pe")`) |
| `gex` | 1 | net GEX negative flip (last <0 with any >0 in the last 6 tape rows) **or** fall ≥10 vs 6 rows ago |
| `rvol` | 1 | `max(pressure.lastRatio, pressure.last3Ratio) ≥ 1.8` (shared with upside) |

Reasons are the positive component labels (`puts bought`, `calls sold`,
`calls unwound`, `puts bid`, `GEX flipped negative`/`GEX falling`,
`volume expanding`). Fewer than 8 points → quiet 0, same guard as upside.
Anchor: the 2026-12-07 12:18:30 point (put-buying 12/30, calls-sold CE +0.55M
with premium down, puts-bid +9.4%, GEX −34.2 was −1.3, rvol 3.3×) scores
**7 → armed-down** in both implementations.

**Ignition gating was evaluated and rejected.** Phase-1 also tested an
ignition gate on top of the fuel mirror (velocity / wall-break / futures-volume
confirmation after a fuel event, causal variants). Every variant held out at
or below fuel-only precision, so **no ignition gating is implemented** — this
lane ships the honest fuel-only mirror, labelled as such downstream. Held-out
precision is modest (12% on the final-third split vs 17% over all sessions);
treat down-arming as positioning fuel, not a trigger.

Replay (`scripts/market/premove_backtest.py`, downside section; cascade =
peak→trough ≥40 pts within 5 min, clustered ≤15 min, score-independent), under
the T4 trigger (calls-unwound hysteresis + spell trigger):

| Sessions | Events | /day | precision-pre | cascade pre/post/miss | median lead |
|---|---|---|---|---|---|
| 27 | 191 | 7.07 | 17% | 22 / 24 / 46 of 92 | 429.0 s |

Pre-T4 canonical snapshot (Phase-1): 169 events / 6.26 per day / 17% /
19/27/46 of 92, median lead 426 s. T4 adds 22 events (the hysteresis leg —
downside has no other hysteresis component) at the same precision: cascades
caught pre-onset rise 19 → 22, misses unchanged at 46.

Events from both sides share the per-date JSONL with a `side` field (`"up"` /
`"down"`), merged sorted by `(t, side)` (down first at equal timestamps,
alphabetical). Down ids carry a `:down` suffix (`arm:2026-12-07:12:18:30:down`)
so an up and a down event at the same second never collide; up ids are
unchanged from before. Each side derives its spell state and cooldown
independently. Legacy files without `side` still read and validate (missing
side = `"up"`); `validate_events` rejects any other side value. The EOD
writer (`api/orderflow/auto_start.py`) now writes the combined derivation —
an up-only overwrite there would have truncated intraday downside events.
⚠️ `scripts/backfill_nifty_arming.py` still derives upside only: do not run
it over a day with persisted down events until it is updated.

## Event rule (T4 spell trigger)

Armed points form **spells**: a gap of up to **3 below-threshold points**
merges into the surrounding spell; a 4th consecutive below-threshold point
splits it. An event is emitted **once per spell**, at the first point where:

1. the spell has at least **2 armed points**, and
2. at least **10 minutes** have passed since the previous event
   (the first event of a session has no cooldown constraint).

A spell that reaches its 2nd armed point inside the cooldown is **not**
discarded: if it is still armed when the cooldown expires, it fires at the
first such point. After firing, the spell cannot fire again however long it
lasts; a new event needs a split (4-point dip) and a fresh spell. The live
frontend effect mirrors this on its polls (≤3 below-armed polls tolerated,
per-side spell state in closure). Points outside **09:15–15:30 IST** are
ignored, and the tape prefix used for a point only contains rows stamped at
or before it. That prefix property covers the tape/score inputs *given* the
points; it does not make the overall derivation prefix-stable. The points
themselves come from `chain10s.summarise_snapshots` over the whole snapshot
list (newest-snapshot reference strike, all-snapshot strike intersection,
median-of-3 peeking at *i+1*), so appending a snapshot can change earlier
points — intraday event files can churn and a partial day's file is **not**
guaranteed to be a prefix of the final full-day file.

Every event also carries **`ignition`** (bool): spot velocity over the prior
3 minutes at the event point (up ≥ +10 pts, down ≤ −10 pts). It is a display
escalation flag only — the panel badges flagged rows `IGNITION` — and is
never used to filter or suppress events (the ignition-gate variants failed
validation; see above).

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
  "phase": "historical",
  "side": "up",
  "ignition": true
}
```

## Data sources

- Points: `chain10s.summarise_snapshots` over `experiments/data/nifty_chain10s/{date}.jsonl`
  (same common-strike set / median-of-3 aggregation the browser's EOD summary uses).
- GEX rows: `nifty.read_tape(date)`.
- IV/RV: the day's `experiments/data/nifty_reports/{date}.json` `regime` block.

## Backfill

Today's file is also written automatically by the order-flow autostart task
(`api/orderflow/auto_start.py`, combined up+down derivation): intraday whenever
the chain file changes during the session (subject to the non-causal churn
described in the event rule above), then again after the cash close, so a
manual run is no longer needed for today. The script below remains the path
for historical/backfill repair and dry-run validation — note it still derives
upside events only (see the downside-mirror ⚠️ above).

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

No live/stream/WebSocket path. The downside mirror's live panel wiring is a
follow-up lane (the TS/Python scores and persistence here are its backend);
ignition gating is deliberately not implemented (negative result above).
Adding the route changes
the OpenAPI surface, so `openapi.yaml` must be regenerated by the owning
integration step (`scripts/export_openapi.py`) — this module does not hand-edit it.
