#!/usr/bin/env python3
"""Do Index Report setup-arming alerts predict the next 5/15/30 minutes?

Offline outcome study over the recorded arming events in
``experiments/data/nifty_arming/<date>.jsonl``. For each event the
directional follow-through at horizon *h* is
``sign(side) * (spot(t+h) - event.spot)``, where ``spot(t+h)`` is the
last recorded spot at or before ``t+h`` in that date's
``nifty_chain10s`` series (tape fallback when a date has no chain10s).
A horizon is unavailable — and the event excluded from that horizon's
stats — when the recorded series ends before ``t+h``, when ``t+h``
precedes the series start, or when the last spot at/before ``t+h`` is
stale (>60 s for chain10s, >120 s for the 1-min tape) because it sits
after a recorder gap.

Grouped stats (n, mean, median, directional hit %) are reported
overall and by ignition, score bucket (6 / 7 / 8+), side, hour bucket
(IST), and marginally by each component label in ``reasons``
(containing vs not — components overlap within an event, so these are
marginal associations, not causal effects). A counterfactual gate
comparison at 15 m approximates the live escalation logic: no gate,
ignition-only, score>=7-only, ignition AND score>=7. Flip-margin and
wall-context gates need wall history and are not replicated.

Path, velocity, pairing and counterfactual-subset additions (all
additive; the sections above are unchanged):

* **Path (15 m)**: over the recorded points in ``(t, t+15m]`` the
  directional MFE (max favourable move) and MAE (signed minimum
  directional move; negative = adverse) plus the first-touch race
  between ``+10`` favourable and ``-10`` adverse directional pts.
  ``reversed_first_pct_of_decided`` conditions on either barrier being
  touched inside the window; the ``_of_path`` variant conditions on
  path availability. A path is excluded when the window is not fully
  observed (series ends early), the endpoint spot is stale, no point
  falls in the window, or any inter-point gap inside the window
  (including the point straddling ``t``) exceeds the source max lag.
* **Velocity at arm**: directional 3 m spot velocity from the series,
  ``sign * (spot(t) - spot(t-180s))`` with both endpoints within max
  lag, bucketed ``<5`` (flat-fuel) / ``5-10`` / ``>=10`` (already
  ignited). Cross-checked against the recorded ``ignition`` flag.
* **Opposite-arm pairing**: an event is paired when an opposite-side
  event exists on the same date within 15 m before and/or after. The
  "before" subgroup is the only live-usable variant; "after"/"any"
  use future information and are diagnostics only.
* **Counterfactual subsets (a)-(i)** at 15 m: up-only, up with
  ``calls covered`` / ``puts unwound`` (either, and with ``volume
  expanding``), flat-fuel variants, a down-side mirror panel (h), and
  the live loud profile approximation (ignition AND score>=7, up).

Read-only except for its own summary at
``reports/arming-outcomes/summary.json``.

Run:
    .venv/bin/python scripts/market/arming_outcomes.py
"""
from __future__ import annotations

import argparse
import bisect
import datetime as dt
import json
import pathlib
import statistics
from collections import Counter, defaultdict

ROOT = pathlib.Path(__file__).resolve().parents[2]
ARMING_DIR = ROOT / "experiments" / "data" / "nifty_arming"
CHAIN_DIR = ROOT / "experiments" / "data" / "nifty_chain10s"
TAPE_DIR = ROOT / "experiments" / "data" / "nifty_tape"
OUT_DIR = ROOT / "reports" / "arming-outcomes"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30), "IST")

HORIZONS_MIN = (5, 15, 30)
SCORE_BUCKETS = ("6", "7", "8+")
HOUR_BUCKETS = ("09", "10", "11", "12", "13", "14", "15")
SMALL_N = 30  # groups below this are flagged with '*'
MAX_LAG_S = {"chain10s": 60.0, "tape": 120.0}
PATH_HORIZON_MIN = 15
FIRST_TOUCH_BARRIER_PTS = 10.0
VELOCITY_LOOKBACK_S = 180.0
PAIRING_WINDOW_S = 900.0
VELOCITY_BUCKETS = ("lt5_flat_fuel", "5_to_lt10", "ge10_ignited")


def parse_ts(raw: str) -> dt.datetime:
    return dt.datetime.fromisoformat(raw)


def load_spot_series(date: str) -> tuple[list[float], list[float], str] | None:
    """(epochs, spots, source) for one date; chain10s first, tape fallback."""
    for source, path in (("chain10s", CHAIN_DIR / f"{date}.jsonl"),
                         ("tape", TAPE_DIR / f"{date}.jsonl")):
        if not path.exists():
            continue
        points: dict[float, float] = {}
        for line in path.read_text().splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
                epoch = parse_ts(row["t"]).timestamp()
                spot = float(row["spot"])
            except (KeyError, TypeError, ValueError):
                continue
            if spot > 0:
                points[epoch] = spot
        if points:
            epochs = sorted(points)
            return epochs, [points[e] for e in epochs], source
    return None


def spot_at_or_before(epochs: list[float], spots: list[float],
                      target: float) -> tuple[float | None, str | None]:
    """Spot at/just-before ``target`` epoch, or an exclusion reason."""
    if not epochs or target > epochs[-1]:
        return None, "beyond_series_end"
    idx = bisect.bisect_right(epochs, target) - 1
    if idx < 0:
        return None, "before_series_start"
    return spots[idx], None


def stats(values: list[float]) -> dict:
    n = len(values)
    if n == 0:
        return {"n": 0, "mean": None, "median": None, "hit_pct": None}
    return {
        "n": n,
        "mean": round(statistics.fmean(values), 4),
        "median": round(statistics.median(values), 4),
        "hit_pct": round(100.0 * sum(1 for v in values if v > 0) / n, 2),
    }


def score_bucket(score) -> str:
    try:
        s = int(score)
    except (TypeError, ValueError):
        return "other"
    return "6" if s <= 6 else "7" if s == 7 else "8+"


def fmt(s: dict) -> str:
    flag = "*" if 0 < s["n"] < SMALL_N else " "
    if s["n"] == 0:
        return f"n=0    mean=  —     med=  —     hit=  —  {flag}"
    return (f"n={s['n']:<4d} mean={s['mean']:>8.2f} med={s['median']:>8.2f} "
            f"hit={s['hit_pct']:>6.2f}% {flag}")


def velocity_bucket(velocity: float | None) -> str | None:
    """Signed directional 3m velocity -> bucket key (None = unavailable)."""
    if velocity is None:
        return None
    if velocity < 5.0:
        return "lt5_flat_fuel"
    if velocity < 10.0:
        return "5_to_lt10"
    return "ge10_ignited"


def spot_with_lag(epochs: list[float], spots: list[float],
                  target: float) -> tuple[float | None, float | None, str | None]:
    """Spot at/just-before ``target`` plus its lag, or an exclusion reason."""
    if not epochs or target > epochs[-1]:
        return None, None, "beyond_series_end"
    idx = bisect.bisect_right(epochs, target) - 1
    if idx < 0:
        return None, None, "before_series_start"
    return spots[idx], target - epochs[idx], None


def directional_velocity_3m(epochs: list[float], spots: list[float], epoch: float,
                            sign: float, max_lag: float) -> float | None:
    """Directional 3m spot velocity at ``epoch``; None when either endpoint
    is missing or stale (>max_lag from its target)."""
    now_spot, now_lag, _ = spot_with_lag(epochs, spots, epoch)
    prev_spot, prev_lag, _ = spot_with_lag(epochs, spots, epoch - VELOCITY_LOOKBACK_S)
    if now_spot is None or prev_spot is None or now_lag > max_lag or prev_lag > max_lag:
        return None
    return sign * (now_spot - prev_spot)


def first_touch_class(moves: list[float],
                      barrier: float = FIRST_TOUCH_BARRIER_PTS) -> str:
    """First ±barrier directional touch: 'favourable', 'reversed', 'neither'."""
    for move in moves:
        if move >= barrier:
            return "favourable"
        if move <= -barrier:
            return "reversed"
    return "neither"


def path_15m(epochs: list[float], spots: list[float], epoch: float, sign: float,
             event_spot: float, max_lag: float) -> tuple[dict | None, str | None]:
    """15m path over points in (t, t+900s]; (path, None) or (None, reason)."""
    end = epoch + PATH_HORIZON_MIN * 60
    _spot, lag, reason = spot_with_lag(epochs, spots, end)
    if _spot is None:
        return None, reason
    if lag > max_lag:
        return None, "stale_endpoint"
    lo = bisect.bisect_right(epochs, epoch)
    hi = bisect.bisect_right(epochs, end)
    if hi <= lo:
        return None, "no_points_in_window"
    start = lo - 1 if lo > 0 else lo
    if any(epochs[i + 1] - epochs[i] > max_lag for i in range(start, hi - 1)):
        return None, "stale_gap_in_window"
    moves = [sign * (spots[i] - event_spot) for i in range(lo, hi)]
    mae_min = min(moves)
    return {
        "mfe_pts": max(moves),
        "mae_min_pts": mae_min,
        "mae_adverse_pts": -mae_min if mae_min < 0 else 0.0,
        "first_touch": first_touch_class(moves),
    }, None


def path_block(events: list[dict]) -> dict:
    """Aggregate 15m path stats over events with an available path."""
    paths = [e["path15"] for e in events if e.get("path15") is not None]
    fav = sum(1 for p in paths if p["first_touch"] == "favourable")
    rev = sum(1 for p in paths if p["first_touch"] == "reversed")
    decided = fav + rev
    return {
        "n_path": len(paths),
        "mfe_pts": stats([p["mfe_pts"] for p in paths]),
        "mae_min_pts": stats([p["mae_min_pts"] for p in paths]),
        "mae_adverse_mean_pts": (
            round(statistics.fmean(p["mae_adverse_pts"] for p in paths), 4)
            if paths else None),
        "favourable_first_n": fav,
        "reversed_first_n": rev,
        "neither_n": len(paths) - decided,
        "reversed_first_pct_of_decided": (
            round(100.0 * rev / decided, 2) if decided else None),
        "reversed_first_pct_of_path": (
            round(100.0 * rev / len(paths), 2) if paths else None),
    }


def fmt_path(block: dict) -> str:
    flag = "*" if 0 < block["n_path"] < SMALL_N else " "
    if block["n_path"] == 0:
        return f"npath=0 {flag}"
    return (f"npath={block['n_path']:<4d} MFE={block['mfe_pts']['mean']:>6.2f} "
            f"MAEmin={block['mae_min_pts']['mean']:>7.2f} "
            f"fav={block['favourable_first_n']} rev={block['reversed_first_n']} "
            f"neither={block['neither_n']} "
            f"rev%dec={block['reversed_first_pct_of_decided']:>6.2f} "
            f"rev%path={block['reversed_first_pct_of_path']:>6.2f} {flag}")


def subset_row(events: list[dict], subset_id: str, gate: str, definition: str,
               pred) -> dict:
    """One counterfactual-subset row at 15m (endpoint + path metrics)."""
    kept = [e for e in events if pred(e)]
    vals15 = [e["outcomes"][15] for e in kept if e["outcomes"][15] is not None]
    s15 = stats(vals15)
    block = path_block(kept)
    return {
        "id": subset_id,
        "gate": gate,
        "definition": definition,
        "retained_total": len(kept),
        "retained_share_pct": (
            round(100.0 * len(kept) / len(events), 2) if events else None),
        "n_15m": s15["n"],
        "mean_15m": s15["mean"],
        "median_15m": s15["median"],
        "sd_15m": round(statistics.stdev(vals15), 4) if len(vals15) > 1 else None,
        "hit_pct_15m": s15["hit_pct"],
        "path_15m": block,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=pathlib.Path, default=OUT_DIR)
    args = parser.parse_args()

    arming_files = sorted(p for p in ARMING_DIR.glob("*.jsonl")
                          if ".gaps." not in p.name)

    events: list[dict] = []
    series_by_date: dict[str, tuple[list[float], list[float], str]] = {}
    exclusions: dict[int, Counter] = {h: Counter() for h in HORIZONS_MIN}
    path_exclusions: Counter = Counter()

    for path in arming_files:
        date = path.stem
        series = load_spot_series(date)
        if series is None:
            raise SystemExit(f"no spot series for arming date {date}")
        epochs, spots, source = series
        series_by_date[date] = series
        max_lag = MAX_LAG_S[source]
        for line in path.read_text().splitlines():
            line = line.strip()
            if not line:
                continue
            raw = json.loads(line)
            when = parse_ts(raw["t"]).astimezone(IST)
            epoch = when.timestamp()
            side = raw.get("side") or "up"  # legacy events omit side = up
            sign = -1.0 if side == "down" else 1.0
            event_spot = float(raw["spot"])
            outcomes: dict[int, float | None] = {}
            for h in HORIZONS_MIN:
                target = epoch + h * 60
                fwd_spot, reason = spot_at_or_before(epochs, spots, target)
                if fwd_spot is not None:
                    lag = target - epochs[bisect.bisect_right(epochs, target) - 1]
                    if lag > max_lag:
                        fwd_spot, reason = None, "stale_gap"
                if fwd_spot is None:
                    outcomes[h] = None
                    exclusions[h][reason] += 1
                else:
                    outcomes[h] = sign * (fwd_spot - event_spot)
            velocity = directional_velocity_3m(epochs, spots, epoch, sign, max_lag)
            path, path_reason = path_15m(epochs, spots, epoch, sign,
                                         event_spot, max_lag)
            if path is None:
                path_exclusions[path_reason] += 1
            events.append({
                "date": date,
                "epoch": epoch,
                "hour": f"{when.hour:02d}",
                "side": side,
                "sign": sign,
                "score": score_bucket(raw.get("score")),
                "ignition": bool(raw.get("ignition")),
                "reasons": list(raw.get("reasons") or []),
                "outcomes": outcomes,
                "velocity_3m": velocity,
                "velocity_bucket": velocity_bucket(velocity),
                "path15": path,
            })

    labels = sorted({r for e in events for r in e["reasons"]})

    # Opposite-arm pairing (same date, opposite sign, within ±15m).
    by_date: dict[str, list[int]] = defaultdict(list)
    for idx, e in enumerate(events):
        by_date[e["date"]].append(idx)
    unordered_pairs = 0
    for idxs in by_date.values():
        for i, a in enumerate(idxs):
            events[a]["opposite_before_15m"] = False
            events[a]["opposite_after_15m"] = False
        for i, a in enumerate(idxs):
            for b in idxs[i + 1:]:
                if events[a]["sign"] == events[b]["sign"]:
                    continue
                delta = events[b]["epoch"] - events[a]["epoch"]
                if abs(delta) > PAIRING_WINDOW_S:
                    continue
                unordered_pairs += 1
                earlier, later = (a, b) if delta >= 0 else (b, a)
                events[later]["opposite_before_15m"] = True
                events[earlier]["opposite_after_15m"] = True
    for e in events:
        e["paired_15m"] = e["opposite_before_15m"] or e["opposite_after_15m"]

    def grouped(h: int) -> dict:
        def vals(pred) -> list[float]:
            return [e["outcomes"][h] for e in events
                    if e["outcomes"][h] is not None and pred(e)]

        return {
            "overall": stats(vals(lambda e: True)),
            "by_ignition": {
                "true": stats(vals(lambda e: e["ignition"])),
                "false": stats(vals(lambda e: not e["ignition"])),
            },
            "by_score": {b: stats(vals(lambda e, b=b: e["score"] == b))
                         for b in SCORE_BUCKETS},
            "by_side": {s: stats(vals(lambda e, s=s: e["side"] == s))
                        for s in ("up", "down")},
            "by_hour": {hb: stats(vals(lambda e, hb=hb: e["hour"] == hb))
                        for hb in HOUR_BUCKETS},
            "by_component": {
                lab: {
                    "with": stats(vals(lambda e, lab=lab: lab in e["reasons"])),
                    "without": stats(vals(lambda e, lab=lab: lab not in e["reasons"])),
                }
                for lab in labels
            },
        }

    by_horizon = {h: grouped(h) for h in HORIZONS_MIN}

    gates = [
        ("no gate (all events)", lambda e: True),
        ("ignition only", lambda e: e["ignition"]),
        ("score>=7 only", lambda e: e["score"] in ("7", "8+")),
        ("ignition AND score>=7", lambda e: e["ignition"] and e["score"] in ("7", "8+")),
    ]
    gate_rows = []
    for name, pred in gates:
        kept = [e for e in events if pred(e)]
        vals15 = [e["outcomes"][15] for e in kept if e["outcomes"][15] is not None]
        s15 = stats(vals15)
        gate_rows.append({
            "gate": name,
            "retained_total": len(kept),
            "retained_share_pct": round(100.0 * len(kept) / len(events), 2) if events else None,
            "n_15m": s15["n"],
            "mean_15m": s15["mean"],
            "median_15m": s15["median"],
            "hit_pct_15m": s15["hit_pct"],
        })

    def horizon_stats(pred) -> dict:
        return {
            str(h): stats([e["outcomes"][h] for e in events
                           if e["outcomes"][h] is not None and pred(e)])
            for h in HORIZONS_MIN
        }

    def group_block(pred) -> dict:
        subset = [e for e in events if pred(e)]
        return {
            "n_events": len(subset),
            "horizons_min": horizon_stats(pred),
            "path_15m": path_block(subset),
        }

    # Velocity-at-arm buckets (directional 3m velocity).
    velocity_labels = {
        "lt5_flat_fuel": "velocity < 5 pts (flat-fuel)",
        "5_to_lt10": "velocity 5-10 pts",
        "ge10_ignited": "velocity >= 10 pts (already ignited)",
    }
    velocity_section = {
        "definition": "sign*(spot(t)-spot(t-180s)) from the recorded series; "
                      "None when either endpoint is missing or stale.",
        "n_available": sum(1 for e in events if e["velocity_3m"] is not None),
        "n_unavailable": sum(1 for e in events if e["velocity_3m"] is None),
        "ignition_crosscheck": {
            f"velocity_ge10={ge}_ignition={ig}": n
            for (ge, ig), n in sorted(Counter(
                (e["velocity_3m"] is not None and e["velocity_3m"] >= 10.0,
                 e["ignition"]) for e in events
                if e["velocity_3m"] is not None).items())
        },
        "buckets": {},
    }
    for bucket in VELOCITY_BUCKETS:
        members = [e for e in events if e["velocity_bucket"] == bucket]
        velocity_section["buckets"][bucket] = {
            "label": velocity_labels[bucket],
            "n_events": len(members),
            "n_negative_velocity": sum(
                1 for e in members if e["velocity_3m"] < 0),
            "velocity_pts": stats([e["velocity_3m"] for e in members]),
            "horizons_min": horizon_stats(
                lambda e, b=bucket: e["velocity_bucket"] == b),
            "by_side_15m": {
                s: stats([e["outcomes"][15] for e in members
                          if e["side"] == s and e["outcomes"][15] is not None])
                for s in ("up", "down")
            },
            "path_15m": path_block(members),
        }

    # Opposite-arm pairing groups.
    pairing_section = {
        "window_min": 15,
        "paired_events": sum(1 for e in events if e["paired_15m"]),
        "unpaired_events": sum(1 for e in events if not e["paired_15m"]),
        "unordered_opposite_pairs": unordered_pairs,
        "has_opposite_before_events": sum(
            1 for e in events if e["opposite_before_15m"]),
        "has_opposite_after_events": sum(
            1 for e in events if e["opposite_after_15m"]),
        "groups": {
            "paired_any": group_block(lambda e: e["paired_15m"]),
            "unpaired_any": group_block(lambda e: not e["paired_15m"]),
            "has_opposite_before_15m": group_block(
                lambda e: e["opposite_before_15m"]),
            "no_opposite_before_15m": group_block(
                lambda e: not e["opposite_before_15m"]),
            "has_opposite_after_15m": group_block(
                lambda e: e["opposite_after_15m"]),
        },
    }

    # Counterfactual subsets at 15m (a)-(i), incl. path metrics.
    def has(e, lab):
        return lab in e["reasons"]

    def is_flat(e):
        return e["velocity_3m"] is not None and e["velocity_3m"] < 5.0

    def up_fuel(e):
        return has(e, "calls covered") or has(e, "puts unwound")

    subset_specs = [
        ("a", "up-only", "side == up",
         lambda e: e["side"] == "up"),
        ("b", "up AND calls covered",
         "side == up AND 'calls covered' in reasons",
         lambda e: e["side"] == "up" and has(e, "calls covered")),
        ("c", "up AND puts unwound",
         "side == up AND 'puts unwound' in reasons",
         lambda e: e["side"] == "up" and has(e, "puts unwound")),
        ("d", "up AND (calls covered OR puts unwound)",
         "side == up AND ('calls covered' OR 'puts unwound')",
         lambda e: e["side"] == "up" and up_fuel(e)),
        ("e", "up AND (d) AND volume expanding",
         "(d) AND 'volume expanding' in reasons",
         lambda e: e["side"] == "up" and up_fuel(e)
         and has(e, "volume expanding")),
        ("f", "flat-fuel up-only",
         "side == up AND velocity_3m < 5 (available)",
         lambda e: e["side"] == "up" and is_flat(e)),
        ("g", "flat-fuel AND (d)",
         "velocity_3m < 5 AND (d) [includes up]",
         lambda e: e["side"] == "up" and is_flat(e) and up_fuel(e)),
        ("h", "down AND calls unwound (mirror attempt)",
         "side == down AND 'calls unwound' in reasons "
         "(down mirror of the (d) unwind leg; no 'puts covered' label exists)",
         lambda e: e["side"] == "down" and has(e, "calls unwound")),
        ("h2", "down AND volume expanding",
         "side == down AND 'volume expanding' in reasons",
         lambda e: e["side"] == "down" and has(e, "volume expanding")),
        ("h3", "down AND velocity 5-10",
         "side == down AND 5 <= velocity_3m < 10",
         lambda e: e["side"] == "down" and e["velocity_3m"] is not None
         and 5.0 <= e["velocity_3m"] < 10.0),
        ("h4", "down flat-fuel AND calls unwound",
         "side == down AND velocity_3m < 5 AND 'calls unwound'",
         lambda e: e["side"] == "down" and is_flat(e)
         and has(e, "calls unwound")),
        ("i", "ignition AND score>=7 AND up-only (live loud approx)",
         "ignition AND score bucket in (7, 8+) AND side == up; "
         "flip-margin/wall gates not replicated",
         lambda e: e["side"] == "up" and e["ignition"]
         and e["score"] in ("7", "8+")),
    ]
    subset_rows = [subset_row(events, sid, gate, definition, pred)
                   for sid, gate, definition, pred in subset_specs]

    path_section = {
        "horizon_min": PATH_HORIZON_MIN,
        "barrier_pts": FIRST_TOUCH_BARRIER_PTS,
        "n_path_available": sum(1 for e in events if e["path15"] is not None),
        "exclusions_by_reason": dict(path_exclusions),
        "overall": path_block(events),
        "by_side": {s: path_block([e for e in events if e["side"] == s])
                    for s in ("up", "down")},
    }

    summary = {
        "corpus": {
            "days": len(arming_files),
            "dates": [p.stem for p in arming_files],
            "events": len(events),
            "spot_sources": {d: series_by_date[d][2] for d in sorted(series_by_date)},
            "exclusions_by_horizon": {
                str(h): {
                    "n_available": by_horizon[h]["overall"]["n"],
                    "n_excluded": sum(exclusions[h].values()),
                    "by_reason": dict(exclusions[h]),
                }
                for h in HORIZONS_MIN
            },
            "reasons_per_event_mean": round(
                statistics.fmean(len(e["reasons"]) for e in events), 3) if events else None,
            "component_event_counts": dict(sorted(
                Counter(r for e in events for r in e["reasons"]).items())),
        },
        "horizons_min": {str(h): by_horizon[h] for h in HORIZONS_MIN},
        "counterfactual_gates_15m": gate_rows,
        "path_15m_detail": path_section,
        "velocity_3m_buckets": velocity_section,
        "opposite_arm_pairing_15m": pairing_section,
        "counterfactual_subsets_15m": subset_rows,
        "notes": [
            "Forward spot = last recorded spot at/before t+h (bisect on epoch).",
            "Directional follow-through = sign(side)*(spot(t+h)-event.spot); hit = >0.",
            "Unavailable when the recorded series ends before t+h, t+h precedes the "
            "series start, or the at/before spot is stale after a recorder gap "
            "(>60s chain10s / >120s tape).",
            "Component stats are marginal (with vs without): events carry several "
            "labels at once, so components overlap and are not causal effects.",
            "Score bucket 6 includes any score <=6; scores above 8 fall in 8+.",
            "Groups with n < 30 are flagged '*' in stdout and are small-n.",
            "Live flip-margin / wall-context escalation gates are not replicated "
            "(need wall history); the four gates here approximate them.",
            "Path metrics use recorded points in (t, t+15m]; MFE = max directional "
            "move, MAE_min = signed minimum directional move (negative = adverse), "
            "mae_adverse = max(0, -MAE_min) per event, averaged.",
            "First-touch race is +10 favourable vs -10 adverse directional pts; "
            "reversed_first_pct_of_decided conditions on either barrier touched, "
            "_of_path on any path being available. Path exclusions are counted in "
            "path_15m_detail.exclusions_by_reason.",
            "Velocity buckets use the recorded series (both endpoints within max "
            "lag); velocity unavailable events are in no bucket and fail flat-fuel "
            "predicates. Bucket lt5 includes negative directional velocities "
            "(counted in n_negative_velocity).",
            "Pairing 'before' is live-usable (opposite arm already fired); "
            "'after'/'any' look ahead and are diagnostics only.",
            "Subsets (a)-(i) are evaluated on the same corpus that suggested them "
            "(no holdout); events cluster within days, so effective n is below "
            "the event count. Down rows h-h4 are mirror attempts: no down subset "
            "is pre-registered as predictive.",
        ],
    }

    write_path = args.out_dir / "summary.json"
    write_path.parent.mkdir(parents=True, exist_ok=True)
    write_path.write_text(json.dumps(summary, indent=2) + "\n")

    print(f"Arming outcomes — corpus: {len(arming_files)} days, {len(events)} events")
    print(f"Spot sources: {Counter(s[2] for s in series_by_date.values())}")
    for h in HORIZONS_MIN:
        ex = exclusions[h]
        print(f"  +{h}m: available={by_horizon[h]['overall']['n']} "
              f"excluded={sum(ex.values())} {dict(ex)}")
    print(f"Mean reasons/event: {summary['corpus']['reasons_per_event_mean']}")
    print(f"('*' = small-n group, n < {SMALL_N})\n")

    for h in HORIZONS_MIN:
        g = by_horizon[h]
        print(f"=== +{h} min ===")
        print(f"  overall          {fmt(g['overall'])}")
        for name, key in (("ignition=true", ("by_ignition", "true")),
                          ("ignition=false", ("by_ignition", "false"))):
            print(f"  {name:<16} {fmt(g[key[0]][key[1]])}")
        for b in SCORE_BUCKETS:
            print(f"  score {b:<10} {fmt(g['by_score'][b])}")
        for s in ("up", "down"):
            print(f"  side={s:<11} {fmt(g['by_side'][s])}")
        for hb in HOUR_BUCKETS:
            print(f"  hour {hb:<11} {fmt(g['by_hour'][hb])}")
        print()

    print("=== Components (marginal, with vs without) ===")
    for h in HORIZONS_MIN:
        print(f"-- +{h} min --")
        for lab in labels:
            c = by_horizon[h]["by_component"][lab]
            print(f"  {lab:<22} WITH    {fmt(c['with'])}")
            print(f"  {'':<22} WITHOUT {fmt(c['without'])}")
        print()

    print("=== Counterfactual gates (15m) ===")
    print(f"  {'gate':<24} {'kept':>5} {'share%':>7} {'n15':>5} {'mean15':>9} {'hit%':>7}")
    for r in gate_rows:
        print(f"  {r['gate']:<24} {r['retained_total']:>5} "
              f"{r['retained_share_pct']:>7.2f} {r['n_15m']:>5} "
              f"{r['mean_15m']:>9.2f} {r['hit_pct_15m']:>6.2f}%")

    print("\n=== Path metrics (15m): MFE / MAE / ±10pts first-touch race ===")
    print(f"  overall          {fmt_path(path_section['overall'])}")
    for s in ("up", "down"):
        print(f"  side={s:<11} {fmt_path(path_section['by_side'][s])}")
    print(f"  path exclusions: {dict(path_exclusions)}")

    print("\n=== Velocity-at-arm buckets (directional 3m velocity) ===")
    print(f"  available={velocity_section['n_available']} "
          f"unavailable={velocity_section['n_unavailable']} "
          f"ignition crosscheck={velocity_section['ignition_crosscheck']}")
    for bucket in VELOCITY_BUCKETS:
        b = velocity_section["buckets"][bucket]
        print(f"  {b['label']:<38} n_events={b['n_events']:<4d} "
              f"neg_vel={b['n_negative_velocity']}")
        for h in HORIZONS_MIN:
            print(f"    +{h:<8}min {fmt(b['horizons_min'][str(h)])}")
        print(f"    path15         {fmt_path(b['path_15m'])}")
        for s in ("up", "down"):
            print(f"    side={s:<6}15m {fmt(b['by_side_15m'][s])}")

    print("\n=== Opposite-arm pairing (±15m, same date) ===")
    print(f"  paired_events={pairing_section['paired_events']} "
          f"unpaired_events={pairing_section['unpaired_events']} "
          f"unordered_pairs={pairing_section['unordered_opposite_pairs']} "
          f"has_before={pairing_section['has_opposite_before_events']} "
          f"has_after={pairing_section['has_opposite_after_events']}")
    for gname, g in pairing_section["groups"].items():
        print(f"  {gname:<24} n_events={g['n_events']:<4d}")
        for h in HORIZONS_MIN:
            print(f"    +{h:<8}min {fmt(g['horizons_min'][str(h)])}")
        print(f"    path15         {fmt_path(g['path_15m'])}")

    print("\n=== Counterfactual subsets (15m endpoint + path) ===")
    print(f"  {'id/gate':<46} {'kept':>5} {'share%':>7} {'n15':>4} "
          f"{'mean15':>8} {'med15':>8} {'hit%':>7} {'rev%dec':>8} {'rev%path':>9} "
          f"{'MFE':>7} {'MAEmin':>8}")
    for r in subset_rows:
        pb = r["path_15m"]
        label = f"({r['id']}) {r['gate']}"
        print(f"  {label:<46} {r['retained_total']:>5} "
              f"{r['retained_share_pct']:>7.2f} {r['n_15m']:>4} "
              f"{r['mean_15m']:>8.2f} {r['median_15m']:>8.2f} "
              f"{r['hit_pct_15m']:>6.2f}% "
              f"{pb['reversed_first_pct_of_decided'] if pb['reversed_first_pct_of_decided'] is not None else float('nan'):>8.2f} "
              f"{pb['reversed_first_pct_of_path'] if pb['reversed_first_pct_of_path'] is not None else float('nan'):>9.2f} "
              f"{pb['mfe_pts']['mean'] if pb['mfe_pts']['mean'] is not None else float('nan'):>7.2f} "
              f"{pb['mae_min_pts']['mean'] if pb['mae_min_pts']['mean'] is not None else float('nan'):>8.2f}")
    print(f"\nWrote {write_path}")


if __name__ == "__main__":
    main()
