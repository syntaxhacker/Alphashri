#!/usr/bin/env python3
"""Conditional fuel test (PRE-REGISTERED, single test): does OI/fuel add value
only as a filter on a price trigger?

Context: standalone OI/fuel features had no directional pre-move edge in
``scripts/market/premove_edge_research.py`` (16,128 samples, ~260 features,
holdout + episode tested; arming reversed-first ~52%). New hypothesis,
registered here before any run of this script and tested ONCE with no
threshold tuning afterwards:

    Fuel features may add value ONLY conditional on a price trigger
    (price decides first, data confirms): among trigger events,
    fuel-aligned triggers should win the directional race materially more
    often than trigger-alone as a whole.

PRIMARY VERDICT (the only pass/fail test; per-type tables are descriptive):
pooled over all trigger types and both sides, on >=15m-episode-deduped
triggers, separately in DISCOVERY and HOLDOUT (chronological 70/30 split by
date): PASS iff fuel-aligned deduped n >= 30 AND trigger-alone deduped
n >= 30 in BOTH splits AND aligned race15 win% - trigger-alone race15 win%
>= 10 points in BOTH splits. Otherwise the verdict is plain NO.

Triggers (causal, sampled only at trigger events, session 09:15-15:30 IST),
detected on the trigger spot series (``nifty_ticks`` when a ticks file exists
that day, else chain10s spot, tape spot last fallback; last point per epoch
wins; session-filtered before detection):

* T1 wall cross: spot crosses the call wall upward (previous spot <= wall at
  the current index, current spot > wall) for UP; crosses the put wall
  downward (previous spot >= wall, current < wall) for DOWN. Walls come from
  the tape prefix at/before the index (last tape row <= t, age <= 180s;
  scalar ``call_wall``/``put_wall`` when finite, else the top
  ``walls.calls``/``walls.puts`` entry -- the premove tape-prefix rule).
  The crossing step must be <= 60s (no cross inferred over a recorder gap).
* T2 range break (first touch): current spot exceeds the maximum spot of the
  prior-30m window ``[t-1800s, t)`` while the previous spot was <= that prior
  high (UP), mirrored for DOWN against the prior-30m low. Requires >= 1740s
  of prior span inside the window. Repeated new highs in a continuing trend
  re-fire on later indices; they collapse in the 15m episode dedupe.
* T3 impulse-after-flat (edge-fired): directional ``vel180 >= 15`` UP
  (``<= -15`` DOWN), where ``vel180`` is spot minus spot >= 180s earlier
  (lookback span must be 180-240s), AND ``vel180`` sampled 10m earlier
  (last index <= t-600s, span 600-660s) has ``|vel180| < 5``. Fires only on
  the false->true transition of the condition (one event per impulse run).

Fuel state at trigger time ``t`` (causal given the derived points; 120s
deltas from ``api.reports_api.nifty_arming.points_for_date`` -- see caveat):
the last point at/before ``t`` (age <= 60s) vs the point >= 120s earlier
(span 120-180s). ``dCE120``/``dPE120`` are total CE/PE OI changes,
``dCePrem120``/``dPePrem120`` the ATM premium changes, ``dNet120 = dPE-dCE``.
Premium legs use the ``premove_edge_research.flow_flags`` sign logic.

* ``aligned_up``: any of [calls covered: dCE120 <= -500k & dCePrem120 >= 1;
  puts unwound: dPE120 <= -500k & dPePrem120 <= -1; dNet120 >= +500k].
* ``anti_up``: any of [calls sold: dCE120 >= +500k & dCePrem120 < 0;
  puts bought: dPE120 >= +500k & dPePrem120 > 0] AND no aligned_up flag.
* ``aligned_down`` (mirror): any of [calls unwound: dCE120 <= -500k &
  dCePrem120 < 0; puts bought: dPE120 >= +500k & dPePrem120 > 0;
  dNet120 <= -500k].
* ``anti_down`` (mirror): any of [calls bought: dCE120 >= +500k &
  dCePrem120 > 0; puts sold: dPE120 >= +500k & dPePrem120 < 0] AND no
  aligned_down flag.
Aligned takes precedence over anti when both kinds of leg are present.
``neutral`` = neither, with OI deltas available. ``unavailable`` = OI delta
or the 120s lookback unavailable (reported separately; included in
trigger-alone, never in aligned/anti/neutral).

Armed-score state (secondary, descriptive only): ``score_pre_move`` /
``score_pre_move_down`` on the points+tape prefix is computed only at
deduped-episode triggers, chronological, capped at ``ARMED_SCORE_CAP``
episodes; episodes beyond the cap (or with no usable point) record
``armed_state=None`` and are counted.

Outcomes (directional; sign = +1 UP / -1 DOWN) are measured on the chain10s
spot series always (tape fallback only when no chain file exists), spot0 =
last chain spot at/before ``t``: race15 = spot touches +30 before -15 within
15m (DOWN mirrored: -30 raw before +15 raw), signed endpoint returns at
5/15/30m (directional), directional MFE15 = max signed move and MAE15 =
signed minimum move over 15m (negative = adverse). A trigger whose 15m
forward window is stale (>60s gap in window / stale endpoint / beyond series
end, premove conventions) is excluded from all outcome stats and counted by
reason; ret30 can separately be unavailable on a kept sample.

Episodes: greedy >=15m-apart dedupe per (date, trigger type, side); raw kept
n and deduped n are both reported. Splits: DISCOVERY/HOLDOUT = chronological
70/30 by chain date (floor(0.7*n) dates discovery).

Caveat: ``points_for_date`` summarises the whole day via
``chain10s.summarise_snapshots`` (newest-snapshot reference strike and a
per-strike median-of-3 peeking at i+1), so it is mildly non-causal; fuel
features are rolling <= t given those points, triggers/labels use raw
recorded spot series, and a live implementation would need a causal
summariser to reproduce fuel states exactly.

Read-only except its own summary at ``reports/trigger-filter/summary.json``
(``reports/`` is gitignored; see ``summary["gitignore"]``).

Run:
    .venv/bin/python scripts/market/trigger_filter_research.py
"""
from __future__ import annotations

import argparse
import bisect
import datetime as dt
import json
import pathlib
import statistics
import sys
import time
from collections import Counter, deque

ROOT = pathlib.Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

DATA_ROOT = ROOT / "experiments" / "data"
CHAIN_DIR = DATA_ROOT / "nifty_chain10s"
TAPE_DIR = DATA_ROOT / "nifty_tape"
TICKS_DIR = DATA_ROOT / "nifty_ticks"
OUT_DIR = ROOT / "reports" / "trigger-filter"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30), "IST")

SESSION_START_MIN = 9 * 60 + 15
SESSION_END_MIN = 15 * 60 + 30
GAP_MAX_S = 60.0
WALL_MAX_AGE_S = 180.0
OI_DELTA_S = 120.0
VEL_HORIZON_S = 180.0
VEL_SHIFT_S = 600.0
IMPULSE_MIN_PTS = 15.0
FLAT_MAX_PTS = 5.0
RANGE_WINDOW_S = 1800.0
RACE_WIN_PTS = 30.0
RACE_LOSE_PTS = 15.0
RACE_HORIZON_S = 900.0
ENDPOINT_HORIZONS_S = (300.0, 900.0, 1800.0)
EPISODE_SEP_S = 900.0
ARMED_SCORE_CAP = 5000
OI_THRESHOLD = 500_000.0
TRIGGER_TYPES = ("T1", "T2", "T3")
SIDES = ("up", "down")
SPLITS = ("discovery", "holdout")
FUEL_GROUPS = ("aligned", "anti", "neutral", "unavailable")


# ---------------------------------------------------------------------------
# small pure helpers (unit-tested in tests/test_trigger_filter_research.py)
# ---------------------------------------------------------------------------

def parse_epoch(raw) -> float | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return dt.datetime.fromisoformat(raw).timestamp()
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def finite(value) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    return v if v == v and abs(v) != float("inf") else None


def in_session(epoch: float) -> bool:
    when = dt.datetime.fromtimestamp(epoch, tz=IST)
    minutes = when.hour * 60 + when.minute
    return SESSION_START_MIN <= minutes <= SESSION_END_MIN


def split_dates(dates: list[str], frac: float = 0.7) -> tuple[list[str], list[str]]:
    """(discovery, holdout) = first floor(frac*n) dates, rest holdout."""
    ordered = sorted(dates)
    if len(ordered) < 2:
        return ordered, []
    cut = max(1, min(len(ordered) - 1, int(len(ordered) * frac)))
    return ordered[:cut], ordered[cut:]


def index_ago_bisect(epochs: list[float], i: int, sec: float) -> int:
    """Last index with epoch <= epochs[i] - sec (0 when none)."""
    target = epochs[i] - sec
    j = bisect.bisect_right(epochs, target) - 1
    return max(0, j)


def lookback_ok(span_s, horizon_s: float, max_extra_s: float = GAP_MAX_S) -> bool:
    span = finite(span_s)
    if span is None:
        return False
    return horizon_s - 1e-9 <= span <= horizon_s + max_extra_s


def velocity_array(epochs, spots, horizon_s: float = VEL_HORIZON_S):
    """vel[i] = spots[i] - spots[j] for j = last index >=horizon_s before i.

    None when that lookback span is not really ~horizon_s (series start or a
    recorder hole stretches it).
    """
    out: list[float | None] = []
    for i in range(len(epochs)):
        j = index_ago_bisect(epochs, i, horizon_s)
        if j < i and lookback_ok(epochs[i] - epochs[j], horizon_s):
            out.append(float(spots[i]) - float(spots[j]))
        else:
            out.append(None)
    return out


def detect_wall_crosses(epochs, spots, call_walls, put_walls,
                        max_gap_s: float = GAP_MAX_S) -> list[dict]:
    """T1 wall crosses. Walls are aligned to the spot arrays (None = unknown).

    UP: spots[i-1] <= call_wall[i] < spots[i]; DOWN: spots[i-1] >=
    put_wall[i] > spots[i]. Steps > max_gap_s never fire.
    """
    events: list[dict] = []
    for i in range(1, len(epochs)):
        if epochs[i] - epochs[i - 1] > max_gap_s:
            continue
        prev, now = float(spots[i - 1]), float(spots[i])
        cw = finite(call_walls[i]) if i < len(call_walls) else None
        if cw is not None and prev <= cw < now:
            events.append({"trigger": "T1", "side": "up", "index": i,
                           "epoch": float(epochs[i]), "spot": now, "wall": cw})
        pw = finite(put_walls[i]) if i < len(put_walls) else None
        if pw is not None and prev >= pw > now:
            events.append({"trigger": "T1", "side": "down", "index": i,
                           "epoch": float(epochs[i]), "spot": now, "wall": pw})
    return events


def detect_range_breaks(epochs, spots, window_s: float = RANGE_WINDOW_S,
                        gap_max_s: float = GAP_MAX_S) -> list[dict]:
    """T2 first-touch breaks of the prior-30m range (rolling, O(n)).

    UP: spots[i] > prior high and spots[i-1] <= prior high, prior range over
    indices j < i with epochs[j] >= epochs[i] - window_s. DOWN mirrored.
    Requires prior span >= window_s - gap_max_s.
    """
    events: list[dict] = []
    max_dq: deque[int] = deque()
    min_dq: deque[int] = deque()
    lo = 0
    for i, epoch in enumerate(epochs):
        while lo < i and epochs[lo] < epoch - window_s:
            lo += 1
        while max_dq and max_dq[0] < lo:
            max_dq.popleft()
        while min_dq and min_dq[0] < lo:
            min_dq.popleft()
        if lo < i and max_dq and min_dq \
                and epoch - epochs[lo] >= window_s - gap_max_s and i >= 1:
            prior_high = float(spots[max_dq[0]])
            prior_low = float(spots[min_dq[0]])
            prev, now = float(spots[i - 1]), float(spots[i])
            if now > prior_high and prev <= prior_high:
                events.append({"trigger": "T2", "side": "up", "index": i,
                               "epoch": float(epoch), "spot": now,
                               "prior_high": prior_high, "prior_low": prior_low})
            elif now < prior_low and prev >= prior_low:
                events.append({"trigger": "T2", "side": "down", "index": i,
                               "epoch": float(epoch), "spot": now,
                               "prior_high": prior_high, "prior_low": prior_low})
        while max_dq and spots[max_dq[-1]] <= spots[i]:
            max_dq.pop()
        max_dq.append(i)
        while min_dq and spots[min_dq[-1]] >= spots[i]:
            min_dq.pop()
        min_dq.append(i)
    return events


def detect_impulse_after_flat(epochs, spots,
                              vel_horizon_s: float = VEL_HORIZON_S,
                              shift_s: float = VEL_SHIFT_S,
                              impulse_min: float = IMPULSE_MIN_PTS,
                              flat_max: float = FLAT_MAX_PTS) -> list[dict]:
    """T3 impulse-after-flat, edge-fired (false->true transition only).

    Condition UP: vel180[i] >= impulse_min and |vel180[j]| < flat_max for
    j = last index <= t_i - shift_s with a valid ~shift_s lookback span.
    DOWN mirrored. Fires once per continuous run of the condition.
    """
    vels = velocity_array(epochs, spots, vel_horizon_s)
    events: list[dict] = []
    prev_up = prev_down = False
    for i, epoch in enumerate(epochs):
        cond_up = cond_down = False
        vel_shifted = None
        v = vels[i]
        if v is not None:
            j = index_ago_bisect(epochs, i, shift_s)
            if lookback_ok(epoch - epochs[j], shift_s) \
                    and vels[j] is not None and abs(vels[j]) < flat_max:
                vel_shifted = vels[j]
                cond_up = v >= impulse_min
                cond_down = v <= -impulse_min
        if cond_up and not prev_up:
            events.append({"trigger": "T3", "side": "up", "index": i,
                           "epoch": float(epoch), "spot": float(spots[i]),
                           "vel180": v, "vel180_shifted": vel_shifted})
        if cond_down and not prev_down:
            events.append({"trigger": "T3", "side": "down", "index": i,
                           "epoch": float(epoch), "spot": float(spots[i]),
                           "vel180": v, "vel180_shifted": vel_shifted})
        prev_up, prev_down = cond_up, cond_down
    return events


def _flow_legs(side: str, d_ce, d_pe, d_ce_prem, d_pe_prem):
    """(aligned_components, anti_components) name lists for one side.

    Premium legs follow premove flow_flags sign logic; a None premium delta
    makes only its premium legs False (the dNet leg needs OI deltas only).
    """
    dce, dpe = finite(d_ce), finite(d_pe)
    ce_p, pe_p = finite(d_ce_prem), finite(d_pe_prem)
    thr = OI_THRESHOLD
    aligned: list[str] = []
    anti: list[str] = []
    if side == "up":
        if dce is not None and dce <= -thr and ce_p is not None and ce_p >= 1:
            aligned.append("calls_covered")
        if dpe is not None and dpe <= -thr and pe_p is not None and pe_p <= -1:
            aligned.append("puts_unwound")
        if dce is not None and dpe is not None and (dpe - dce) >= thr:
            aligned.append("dnet_ge_500k")
        if dce is not None and dce >= thr and ce_p is not None and ce_p < 0:
            anti.append("calls_sold")
        if dpe is not None and dpe >= thr and pe_p is not None and pe_p > 0:
            anti.append("puts_bought")
    else:
        if dce is not None and dce <= -thr and ce_p is not None and ce_p < 0:
            aligned.append("calls_unwound")
        if dpe is not None and dpe >= thr and pe_p is not None and pe_p > 0:
            aligned.append("puts_bought")
        if dce is not None and dpe is not None and (dpe - dce) <= -thr:
            aligned.append("dnet_le_m500k")
        if dce is not None and dce >= thr and ce_p is not None and ce_p > 0:
            anti.append("calls_bought")
        if dpe is not None and dpe >= thr and pe_p is not None and pe_p < 0:
            anti.append("puts_sold")
    return aligned, anti


def classify_fuel(side: str, d_ce120, d_pe120, d_ce_prem120, d_pe_prem120) -> dict:
    """Fuel state for a trigger side given 120s OI/premium deltas.

    Aligned takes precedence over anti. OI deltas missing -> "unavailable"
    (premium legs alone never classify). See module docstring for leg
    definitions.
    """
    if finite(d_ce120) is None or finite(d_pe120) is None:
        return {"state": "unavailable", "aligned_components": [],
                "anti_components": []}
    aligned, anti = _flow_legs(side, d_ce120, d_pe120, d_ce_prem120, d_pe_prem120)
    if aligned:
        state = "aligned"
    elif anti:
        state = "anti"
    else:
        state = "neutral"
    return {"state": state, "aligned_components": aligned,
            "anti_components": anti}


def race15_result(directional_moves) -> str:
    """'win' if +30 touches before -15, 'lose' if -15 first, else 'neither'."""
    for move in directional_moves or []:
        m = finite(move)
        if m is None:
            continue
        if m >= RACE_WIN_PTS:
            return "win"
        if m <= -RACE_LOSE_PTS:
            return "lose"
    return "neither"


def directional_outcomes(raw_moves, sign: float) -> dict:
    """Race result + directional MFE/MAE (signed min) over raw spot moves."""
    moves = [float(sign) * float(m) for m in (raw_moves or [])]
    if not moves:
        return {"race_result": "neither", "race_win": False,
                "mfe15_dir": None, "mae15_dir_signed": None}
    mae = min(moves)
    result = race15_result(moves)
    return {"race_result": result, "race_win": result == "win",
            "mfe15_dir": max(moves), "mae15_dir_signed": mae}


def dedupe_episodes(samples, min_sep_s: float = EPISODE_SEP_S) -> list[dict]:
    """Greedy >=min_sep_s-apart episodes per (date, trigger, side).

    Input is assumed chronological; the first trigger of each episode wins.
    """
    selected: list[dict] = []
    last_by_key: dict[tuple, float] = {}
    for s in samples:
        key = (str(s.get("date") or ""), str(s.get("trigger") or ""),
               str(s.get("side") or ""))
        epoch = finite(s.get("epoch"))
        if epoch is None:
            continue
        last = last_by_key.get(key)
        if last is None or epoch - last >= min_sep_s:
            selected.append(s)
            last_by_key[key] = epoch
    return selected


def value_stats(values) -> dict:
    vals = [v for v in values if finite(v) is not None]
    if not vals:
        return {"n": 0, "mean": None, "median": None}
    return {"n": len(vals), "mean": round(statistics.fmean(vals), 4),
            "median": round(statistics.median(vals), 4)}


def group_stats(samples) -> dict:
    """Outcome stats for an already-filtered sample group (directional)."""
    group = list(samples)
    wins = sum(1 for s in group if s.get("race_win"))
    decided = sum(1 for s in group
                  if s.get("race_result") in ("win", "lose"))
    n = len(group)
    mae_adverse = [max(0.0, -float(s["mae15_dir_signed"]))
                   for s in group if finite(s.get("mae15_dir_signed")) is not None]
    return {
        "n": n,
        "race_wins": wins,
        "race_win_pct": round(100.0 * wins / n, 2) if n else None,
        "race_decided_n": decided,
        "race_win_pct_of_decided": (
            round(100.0 * wins / decided, 2) if decided else None),
        "ret5_dir": value_stats([s.get("ret5") for s in group]),
        "ret15_dir": value_stats([s.get("ret15") for s in group]),
        "ret30_dir": value_stats([s.get("ret30") for s in group]),
        "mfe15_dir": value_stats([s.get("mfe15_dir") for s in group]),
        "mae15_dir_signed": value_stats(
            [s.get("mae15_dir_signed") for s in group]),
        "mae15_adverse_mean": (
            round(statistics.fmean(mae_adverse), 4) if mae_adverse else None),
    }


def wall_strikes_from_tape_row(row) -> tuple[float | None, float | None]:
    """(call_wall, put_wall): scalar fields first, else top walls entry."""
    if not isinstance(row, dict):
        return None, None

    def pick(scalar_key, walls_key):
        v = finite(row.get(scalar_key))
        if v is not None:
            return v
        walls = row.get("walls") if isinstance(row.get("walls"), dict) else {}
        lst = walls.get(walls_key) or []
        if lst and isinstance(lst[0], dict):
            return finite(lst[0].get("strike"))
        return None

    return pick("call_wall", "calls"), pick("put_wall", "puts")


def gitignore_status() -> dict:
    """Whether reports/trigger-filter/ is ignored, from .gitignore text."""
    gi = ROOT / ".gitignore"
    lines: list[str] = []
    try:
        lines = [ln.strip() for ln in gi.read_text().splitlines()]
    except OSError:
        pass
    ignored = any(ln in ("reports/", "reports/**", "/reports/", "/reports/**")
                  for ln in lines)
    return {
        "path": "reports/trigger-filter/summary.json",
        "ignored_by_reports_rule": ignored,
        "gitignore_file": ".gitignore",
        "note": "reports/ in stock-screener-ui/.gitignore ignores this output; "
                "it is a generated local artifact, not a tracked deliverable.",
    }


# ---------------------------------------------------------------------------
# recorded-data loading (main only; api imports are lazy so tests stay light)
# ---------------------------------------------------------------------------

def _load_spot_file(path: pathlib.Path):
    """(epochs, spots) deduped last-per-epoch from a t/spot JSONL file."""
    points: dict[float, float] = {}
    if not path.exists():
        return [], []
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
                epoch = parse_epoch(row.get("t")) if isinstance(row, dict) else None
                spot = finite(row.get("spot")) if isinstance(row, dict) else None
            except (TypeError, ValueError):
                continue
            if epoch is not None and spot is not None and spot > 0:
                points[float(epoch)] = float(spot)
    epochs = sorted(points)
    return epochs, [points[e] for e in epochs]


def load_trigger_series(date: str):
    """(epochs, spots, source): ticks first, else chain10s spot, else tape."""
    for source, path in (("ticks", TICKS_DIR / f"{date}.jsonl"),
                         ("chain10s", CHAIN_DIR / f"{date}.jsonl"),
                         ("tape", TAPE_DIR / f"{date}.jsonl")):
        epochs, spots = _load_spot_file(path)
        if epochs:
            return epochs, spots, source
    return [], [], "none"


def load_outcome_series(date: str):
    """(epochs, spots, source): chain10s spot first, tape fallback."""
    for source, path in (("chain10s", CHAIN_DIR / f"{date}.jsonl"),
                         ("tape", TAPE_DIR / f"{date}.jsonl")):
        epochs, spots = _load_spot_file(path)
        if epochs:
            return epochs, spots, source
    return [], [], "none"


def _bad_gap_prefix(epochs) -> list[int]:
    """bad_prefix[m] counts >GAP_MAX_S gaps with gap index < m (premove rule)."""
    out = [0]
    for gi in range(len(epochs) - 1):
        out.append(out[-1] + (1 if epochs[gi + 1] - epochs[gi] > GAP_MAX_S else 0))
    out.append(out[-1])
    return out


def _tables_for(samples, episodes, splits_present) -> dict:
    """{split: {cohort: {group: stats}}} for raw kept and deduped cohorts."""
    tables: dict = {}
    for split in splits_present:
        tables[split] = {}
        for cohort_name, cohort in (("raw", samples), ("deduped", episodes)):
            members = [s for s in cohort if s.get("split") == split]
            groups = {"trigger_alone": members}
            for fuel in FUEL_GROUPS:
                groups[fuel] = [s for s in members if s.get("fuel_state") == fuel]
            tables[split][cohort_name] = {
                name: group_stats(members_group)
                for name, members_group in groups.items()
            }
    return tables


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=pathlib.Path, default=OUT_DIR)
    parser.add_argument("--max-dates", type=int, default=None,
                        help="smoke-test cap on the number of dates")
    args = parser.parse_args()

    t_start = time.perf_counter()
    from api.reports_api.nifty_arming import (  # lazy: pulls fastapi via chain10s
        build_pressure, load_tape, points_for_date, read_regime,
        safe_num, score_pre_move, score_pre_move_down,
    )

    dates_all = sorted(p.stem for p in CHAIN_DIR.glob("*.jsonl")
                       if ".gaps." not in p.name)
    if args.max_dates:
        dates_all = dates_all[: args.max_dates]
    disc_dates, hold_dates = split_dates(dates_all)
    split_of = {d: "discovery" for d in disc_dates}
    split_of.update({d: "holdout" for d in hold_dates})

    samples: list[dict] = []
    raw_counter: Counter = Counter()
    exclusions: Counter = Counter()
    fuel_unavailable_reasons: Counter = Counter()
    source_by_date: dict[str, dict] = {}
    day_contexts: dict[str, dict] = {}

    for date in dates_all:
        points = points_for_date(date)
        if not points:
            exclusions["no_points_for_date"] += 1
            continue
        points = [p for p in points if isinstance(p, dict)
                  and parse_epoch(p.get("t")) is not None]
        points.sort(key=lambda p: str(p.get("t")))
        point_epochs_all = [float(parse_epoch(p["t"])) for p in points]
        keep = [i for i, e in enumerate(point_epochs_all) if in_session(e)]
        points = [points[i] for i in keep]
        point_epochs = [point_epochs_all[i] for i in keep]
        if not points:
            exclusions["no_session_points"] += 1
            continue

        # Tape (canonical reader, direct-file fallback if it returns empty).
        tape_rows = load_tape(date)
        if not tape_rows:
            tape_path = TAPE_DIR / f"{date}.jsonl"
            if tape_path.exists():
                tape_rows = []
                with open(tape_path) as fh:
                    for line in fh:
                        line = line.strip()
                        if line:
                            try:
                                tape_rows.append(json.loads(line))
                            except ValueError:
                                continue
        tape_rows = [r for r in tape_rows if isinstance(r, dict)
                     and parse_epoch(r.get("t")) is not None]
        tape_rows.sort(key=lambda r: str(r.get("t")))
        tape_epochs = [float(parse_epoch(r.get("t"))) for r in tape_rows]
        tape_cw, tape_pw = [], []
        for row in tape_rows:
            cw, pw = wall_strikes_from_tape_row(row)
            tape_cw.append(cw)
            tape_pw.append(pw)

        trig_epochs_all, trig_spots_all, trig_source = load_trigger_series(date)
        out_epochs, out_spots, out_source = load_outcome_series(date)
        source_by_date[date] = {"trigger": trig_source, "outcome": out_source}
        if not trig_epochs_all or not out_epochs:
            exclusions["no_spot_series"] += 1
            continue
        keep_t = [i for i, e in enumerate(trig_epochs_all) if in_session(e)]
        trig_epochs = [trig_epochs_all[i] for i in keep_t]
        trig_spots = [trig_spots_all[i] for i in keep_t]
        if not trig_epochs:
            exclusions["no_session_trigger_points"] += 1
            continue

        # Walls aligned to the trigger series (last tape row <= t, fresh).
        aligned_cw: list[float | None] = []
        aligned_pw: list[float | None] = []
        for epoch in trig_epochs:
            k = bisect.bisect_right(tape_epochs, epoch) - 1
            if k < 0 or epoch - tape_epochs[k] > WALL_MAX_AGE_S:
                aligned_cw.append(None)
                aligned_pw.append(None)
            else:
                aligned_cw.append(tape_cw[k])
                aligned_pw.append(tape_pw[k])

        bad_prefix = _bad_gap_prefix(out_epochs)
        day_contexts[date] = {
            "points": points, "point_epochs": point_epochs,
            "tape_rows": tape_rows, "tape_epochs": tape_epochs,
            "pressure_cache": {},
        }

        def fuel_at(epoch: float, side: str) -> dict:
            p = bisect.bisect_right(point_epochs, epoch) - 1
            if p < 0:
                fuel_unavailable_reasons["no_point_before_trigger"] += 1
                return {"state": "unavailable", "aligned_components": [],
                        "anti_components": [], "d_ce120": None, "d_pe120": None,
                        "d_ce_prem120": None, "d_pe_prem120": None}
            if epoch - point_epochs[p] > GAP_MAX_S:
                fuel_unavailable_reasons["stale_point_at_trigger"] += 1
                return {"state": "unavailable", "aligned_components": [],
                        "anti_components": [], "d_ce120": None, "d_pe120": None,
                        "d_ce_prem120": None, "d_pe_prem120": None}
            j = index_ago_bisect(point_epochs, p, OI_DELTA_S)
            if not lookback_ok(point_epochs[p] - point_epochs[j], OI_DELTA_S):
                fuel_unavailable_reasons["lookback120_unavailable"] += 1
                return {"state": "unavailable", "aligned_components": [],
                        "anti_components": [], "d_ce120": None, "d_pe120": None,
                        "d_ce_prem120": None, "d_pe_prem120": None}
            d_ce = safe_num(points[p].get("ce")) - safe_num(points[j].get("ce"))
            d_pe = safe_num(points[p].get("pe")) - safe_num(points[j].get("pe"))
            ce_now, ce_prev = finite(points[p].get("cePrem")), finite(points[j].get("cePrem"))
            pe_now, pe_prev = finite(points[p].get("pePrem")), finite(points[j].get("pePrem"))
            d_ce_prem = ce_now - ce_prev if ce_now is not None and ce_prev is not None else None
            d_pe_prem = pe_now - pe_prev if pe_now is not None and pe_prev is not None else None
            cls = classify_fuel(side, d_ce, d_pe, d_ce_prem, d_pe_prem)
            return {**cls, "d_ce120": d_ce, "d_pe120": d_pe,
                    "d_ce_prem120": d_ce_prem, "d_pe_prem120": d_pe_prem}

        events: list[dict] = []
        events += detect_wall_crosses(trig_epochs, trig_spots, aligned_cw, aligned_pw)
        events += detect_range_breaks(trig_epochs, trig_spots)
        events += detect_impulse_after_flat(trig_epochs, trig_spots)
        events.sort(key=lambda e: (e["epoch"], e["trigger"], e["side"]))

        regime = read_regime(date)
        day_contexts[date]["regime"] = regime

        for ev in events:
            trigger, side = ev["trigger"], ev["side"]
            sign = 1.0 if side == "up" else -1.0
            epoch = float(ev["epoch"])
            raw_counter[(split_of[date], trigger, side)] += 1

            # --- forward window on the outcome series -------------------------
            spot0_idx = bisect.bisect_right(out_epochs, epoch) - 1
            if spot0_idx < 0:
                exclusions[f"{trigger}|{side}|before_series_start"] += 1
                continue
            if epoch - out_epochs[spot0_idx] > GAP_MAX_S:
                exclusions[f"{trigger}|{side}|stale_spot_at_t"] += 1
                continue
            end15 = epoch + RACE_HORIZON_S
            if end15 > out_epochs[-1]:
                exclusions[f"{trigger}|{side}|beyond_series_end_15m"] += 1
                continue
            lo = bisect.bisect_right(out_epochs, epoch)
            hi = bisect.bisect_right(out_epochs, end15)
            if hi <= lo:
                exclusions[f"{trigger}|{side}|no_points_in_15m_window"] += 1
                continue
            if end15 - out_epochs[hi - 1] > GAP_MAX_S:
                exclusions[f"{trigger}|{side}|stale_endpoint_15m"] += 1
                continue
            gap_start = lo - 1 if lo > 0 else lo
            bad = bad_prefix[hi - 1] - bad_prefix[gap_start] \
                if hi - 1 > gap_start else 0
            if bad > 0:
                exclusions[f"{trigger}|{side}|stale_gap_in_15m_window"] += 1
                continue
            spot0 = out_spots[spot0_idx]
            raw_moves = [out_spots[k] - spot0 for k in range(lo, hi)]
            outcome = directional_outcomes(raw_moves, sign)

            def endpoint(horizon_s: float):
                target = epoch + horizon_s
                if target > out_epochs[-1]:
                    return None
                hidx = bisect.bisect_right(out_epochs, target)
                if hidx <= lo or target - out_epochs[hidx - 1] > GAP_MAX_S:
                    return None
                g0 = lo - 1 if lo > 0 else lo
                bad_h = bad_prefix[hidx - 1] - bad_prefix[g0] \
                    if hidx - 1 > g0 else 0
                if bad_h > 0:
                    return None
                return sign * (out_spots[hidx - 1] - spot0)

            fuel = fuel_at(epoch, side)
            samples.append({
                "date": date,
                "split": split_of[date],
                "epoch": epoch,
                "trigger": trigger,
                "side": side,
                "sign": sign,
                "trigger_spot": float(ev["spot"]),
                "trigger_source": trig_source,
                "spot0": spot0,
                "wall": ev.get("wall"),
                "prior_high": ev.get("prior_high"),
                "prior_low": ev.get("prior_low"),
                "vel180": ev.get("vel180"),
                "vel180_shifted": ev.get("vel180_shifted"),
                "fuel_state": fuel["state"],
                "fuel_aligned_components": fuel["aligned_components"],
                "fuel_anti_components": fuel["anti_components"],
                "d_ce120": fuel["d_ce120"],
                "d_pe120": fuel["d_pe120"],
                "d_ce_prem120": fuel["d_ce_prem120"],
                "d_pe_prem120": fuel["d_pe_prem120"],
                "race_result": outcome["race_result"],
                "race_win": outcome["race_win"],
                "ret5": endpoint(300.0),
                "ret15": endpoint(900.0),
                "ret30": endpoint(1800.0),
                "mfe15_dir": outcome["mfe15_dir"],
                "mae15_dir_signed": outcome["mae15_dir_signed"],
                "armed_score": None,
                "armed_state": None,
            })

    samples.sort(key=lambda s: (s["date"], s["epoch"], s["trigger"], s["side"]))
    episodes = dedupe_episodes(samples)

    # --- armed-score state at deduped episodes only (secondary, capped) -----
    armed_computed = armed_skipped_cap = armed_unavailable = 0
    episodes_sorted = sorted(episodes,
                             key=lambda s: (s["date"], s["epoch"],
                                            s["trigger"], s["side"]))
    for ep in episodes_sorted:
        if armed_computed >= ARMED_SCORE_CAP:
            armed_skipped_cap += 1
            continue
        ctx = day_contexts.get(ep["date"])
        if ctx is None:
            armed_unavailable += 1
            continue
        p = bisect.bisect_right(ctx["point_epochs"], ep["epoch"]) - 1
        if p < 0 or ep["epoch"] - ctx["point_epochs"][p] > GAP_MAX_S:
            armed_unavailable += 1
            continue
        count = bisect.bisect_right(ctx["tape_epochs"], ep["epoch"])
        cache = ctx["pressure_cache"]
        if count not in cache:
            cache[count] = build_pressure(ctx["tape_rows"][:count]) \
                if count > 0 else None
        score_fn = score_pre_move if ep["side"] == "up" else score_pre_move_down
        res = score_fn(ctx["points"][: p + 1], ctx["tape_rows"][:count],
                       cache[count],
                       ctx.get("regime") if ep["side"] == "up" else None)
        ep["armed_score"] = res.get("score")
        ep["armed_state"] = res.get("state")
        armed_computed += 1

    splits_present = [s for s, ds in (("discovery", disc_dates),
                                      ("holdout", hold_dates)) if ds]

    pooled_tables = _tables_for(samples, episodes, splits_present)
    by_trigger_tables = {
        t: _tables_for([s for s in samples if s["trigger"] == t],
                       [e for e in episodes if e["trigger"] == t],
                       splits_present)
        for t in TRIGGER_TYPES
    }
    by_trigger_side_tables = {}
    for t in TRIGGER_TYPES:
        by_trigger_side_tables[t] = {}
        for side in SIDES:
            by_trigger_side_tables[t][side] = _tables_for(
                [s for s in samples
                 if s["trigger"] == t and s["side"] == side],
                [e for e in episodes
                 if e["trigger"] == t and e["side"] == side],
                splits_present)

    # --- PRIMARY VERDICT (pre-registered; see docstring) ---------------------
    verdict_splits: dict = {}
    verdict_pass = True
    for split in SPLITS:
        table = pooled_tables.get(split, {}).get("deduped", {})
        alone = table.get("trigger_alone", {})
        aligned = table.get("aligned", {})
        alone_pct, aligned_pct = alone.get("race_win_pct"), aligned.get("race_win_pct")
        lift = (round(aligned_pct - alone_pct, 2)
                if alone_pct is not None and aligned_pct is not None else None)
        split_pass = bool(
            (aligned.get("n") or 0) >= 30 and (alone.get("n") or 0) >= 30
            and lift is not None and lift >= 10.0)
        verdict_splits[split] = {
            "trigger_alone_deduped_n": alone.get("n", 0),
            "trigger_alone_race_win_pct": alone_pct,
            "aligned_deduped_n": aligned.get("n", 0),
            "aligned_race_win_pct": aligned_pct,
            "lift_pts": lift,
            "pass": split_pass,
        }
        verdict_pass = verdict_pass and split_pass
    if not disc_dates or not hold_dates:
        verdict_pass = False

    kept_counter: Counter = Counter(
        (s["split"], s["trigger"], s["side"]) for s in samples)
    episode_counter: Counter = Counter(
        (s["split"], s["trigger"], s["side"]) for s in episodes)

    def count_block(counter: Counter) -> dict:
        block: dict = {}
        for split in SPLITS:
            block[split] = {}
            for t in TRIGGER_TYPES:
                block[split][t] = {
                    side: int(counter.get((split, t, side), 0)) for side in SIDES
                }
        return block

    armed_section: dict = {}
    for split in splits_present:
        armed_section[split] = {}
        for state in ("armed", "watch", "quiet", None):
            members = [e for e in episodes if e["split"] == split
                       and e.get("armed_state") == state]
            armed_section[split][str(state)] = group_stats(members)

    exclusions_flat: Counter = Counter()
    for key, n in exclusions.items():
        parts = key.split("|")
        exclusions_flat[parts[-1]] += n

    summary = {
        "hypothesis": (
            "Fuel features add value only conditional on a price trigger: "
            "fuel-aligned trigger episodes win race15 (+30 before -15 in 15m, "
            "directional) by >=10 points over trigger-alone in BOTH the "
            "chronological discovery and holdout splits, with deduped "
            "aligned and trigger-alone n >= 30 in both splits. Tested once; "
            "thresholds pre-registered in trigger_filter_research.py docstring "
            "before the run."),
        "verdict": {
            "pass": verdict_pass,
            "statement": (
                "YES -- fuel-aligned conditional on trigger lifts race win% "
                ">=10pts over trigger-alone in both splits with deduped "
                "n>=30 (see splits)." if verdict_pass else
                "no -- pre-registered criteria not met in both splits "
                "(see splits for lifts and deduped n)."),
            "criteria": "deduped aligned n>=30 and trigger-alone n>=30 and "
                        "aligned_win% - alone_win% >= 10pts, in both splits "
                        "(pooled triggers/sides, episode-deduped).",
            "splits": verdict_splits,
        },
        "corpus": {
            "dates": dates_all,
            "n_dates": len(dates_all),
            "discovery_dates": disc_dates,
            "holdout_dates": hold_dates,
            "split_rule": "chronological 70/30 by chain date (floor(0.7*n))",
            "trigger_source_by_date": source_by_date,
            "outcome_series": "chain10s spot (tape fallback); triggers on "
                              "nifty_ticks when present else chain10s spot",
            "kept_samples_raw": len(samples),
            "episodes_deduped": len(episodes),
        },
        "counts": {
            "raw_triggers_detected": count_block(raw_counter),
            "kept_after_forward_exclusions_raw": count_block(kept_counter),
            "deduped_episodes": count_block(episode_counter),
            "fuel_state_raw": dict(Counter(s["fuel_state"] for s in samples)),
            "fuel_state_deduped": dict(
                Counter(s["fuel_state"] for s in episodes)),
            "fuel_unavailable_reasons": dict(fuel_unavailable_reasons),
            "ret30_unavailable_raw": sum(
                1 for s in samples if s.get("ret30") is None),
        },
        "exclusions": {
            "by_reason": dict(sorted(exclusions_flat.items())),
            "by_trigger_side_reason": dict(sorted(exclusions.items())),
            "note": "forward-window (chain outcome series) exclusions; "
                    "pre-trigger failures (no points/series) are counted "
                    "under no_points_for_date/no_session_points/no_spot_series "
                    "in by_reason via their date-level keys when present.",
        },
        "outcomes_pooled": pooled_tables,
        "outcomes_by_trigger": by_trigger_tables,
        "outcomes_by_trigger_side": by_trigger_side_tables,
        "armed_score_secondary": {
            "definition": "score_pre_move/score_pre_move_down on the "
                          "points+tape prefix at deduped-episode triggers "
                          "only (chronological, capped); descriptive, not "
                          "part of the verdict.",
            "cap": ARMED_SCORE_CAP,
            "computed_n": armed_computed,
            "skipped_cap_n": armed_skipped_cap,
            "unavailable_point_n": armed_unavailable,
            "by_split_state": armed_section,
        },
        "race_definition": "+30 directional before -15 directional within "
                           "15m on the chain outcome series (points in "
                           "(t, t+900s]); win% denominator = all kept "
                           "samples in the group; win%_of_decided also given.",
        "notes": [
            "Triggers are causal on the recorded spot series; fuel uses "
            "points_for_date 120s deltas (whole-day summarise caveat in "
            "docstring) and the tape-prefix wall for T1.",
            "T2 re-fires on repeated new 30m highs in a trend (raw n "
            "inflated on ticks days); episodes dedupe >=15m per "
            "date+type+side before the headline tables.",
            "Aligned takes precedence over anti when both leg sets fire.",
            "Outcome exclusions (stale forward spot) are counted in "
            "exclusions; kept samples always have a valid 15m race window, "
            "ret30 may still be unavailable.",
            "Per-type and per-side tables are descriptive secondary cuts; "
            "the single pre-registered pass/fail is the pooled verdict.",
        ],
        "gitignore": gitignore_status(),
        "runtime_sec": round(time.perf_counter() - t_start, 2),
    }

    write_path = args.out_dir / "summary.json"
    write_path.parent.mkdir(parents=True, exist_ok=True)
    write_path.write_text(json.dumps(summary, indent=2) + "\n")

    print(f"Trigger-filter research -- {len(dates_all)} dates, "
          f"{len(samples)} kept raw triggers, {len(episodes)} deduped episodes")
    print(f"Trigger sources: {Counter(v['trigger'] for v in source_by_date.values())}, "
          f"outcome sources: {Counter(v['outcome'] for v in source_by_date.values())}")
    print(f"Exclusions (forward): {dict(sorted(exclusions_flat.items()))}")
    for split in SPLITS:
        v = verdict_splits[split]
        print(f"  {split:<10} alone n={v['trigger_alone_deduped_n']:<5} "
              f"win%={v['trigger_alone_race_win_pct']}  "
              f"aligned n={v['aligned_deduped_n']:<5} "
              f"win%={v['aligned_race_win_pct']}  lift={v['lift_pts']}pts "
              f"pass={v['pass']}")
    print(f"VERDICT: {'YES' if verdict_pass else 'no'}")
    print(f"Armed score: computed={armed_computed} cap_skipped={armed_skipped_cap} "
          f"unavailable={armed_unavailable}")
    print(f"Runtime {summary['runtime_sec']}s; wrote {write_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
