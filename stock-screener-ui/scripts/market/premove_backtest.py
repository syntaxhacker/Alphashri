#!/usr/bin/env python3
"""Replay the historical pre-move ("setup arming") score over recorded sessions.

Read-only: derives canonical arming events with the **current** backend scoring
(``api.reports_api.nifty_arming`` — positives only, ``armed >= 6``, T4 spell
trigger with 2m-delta hysteresis + 10-minute cooldown, exactly as
:func:`arming_events`), labels up-rallies
score-independently, and prints precision / coverage / cover-squeeze split.
It also derives the downside mirror events (:func:`arming_events_down`) and
labels down-cascades (peak→trough fall >= 40 pts / 5m, clustered <= 15m) the
same way. No DB writes and no files written; output is stdout only.

Points here are the full-day ``chain10s.summarise_snapshots`` derivation,
which is non-causal over snapshots (reference strike from the newest
snapshot, strike set intersected over all snapshots, median-of-3 peeking at
*i+1*). This is therefore an EOD/full-list replay, not a causal prefix
replay: appending a snapshot can change earlier points and events, so
intraday partial-day derivations can differ from the numbers below.

The rally ground truth matches the quant audit: a rally is a trough→peak rise of
at least 40 points within 5 minutes, peaks clustered when less than 15 minutes
apart. Mechanism is ``cover`` when CE OI falls by >= 0.5M from onset to onset+3m.
A down-cascade is the mirror image: peak→trough fall of at least 40 points
within 5 minutes, troughs clustered when less than 15 minutes apart.

Usage::

    .venv/bin/python scripts/market/premove_backtest.py
    .venv/bin/python scripts/market/premove_backtest.py --json
"""

from __future__ import annotations

import bisect
import json
import os
import statistics
import sys

BASE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, BASE)

from api.reports_api import nifty_arming as A  # noqa: E402
from api.reports_api.nifty import read_tape  # noqa: E402

CHAIN_DIR = os.path.join(BASE, "experiments", "data", "nifty_chain10s")
TAPE_DIR = os.path.join(BASE, "experiments", "data", "nifty_tape")

RALLY_MIN_PTS = 40            # trough→peak rise that counts as a rally
RALLY_WINDOW_MS = 300_000     # trough and peak within 5 minutes
RALLY_CLUSTER_MS = 900_000    # merge peak candidates < 15 minutes apart
PRE_LEAD_MS = 900_000         # precision: rally onset within 15 min AFTER an event
COINCIDENT_MS = 120_000       # rally onset up to 2 min BEFORE an event counts as post
RALLY_PRE_MS = 600_000        # rally pre-catch: event within 10 min before onset
COVER_DCE_MS = 180_000        # mechanism read: onset → onset + 3 minutes
COVER_DCE_THRESHOLD = -500_000


def session_dates() -> list[str]:
    """Recorded sessions that have both a chain10s file and a tape file."""
    out: list[str] = []
    for name in sorted(os.listdir(CHAIN_DIR)):
        if not name.endswith(".jsonl") or "gaps" in name:
            continue
        date = name[:-6]
        if os.path.exists(os.path.join(TAPE_DIR, f"{date}.jsonl")):
            out.append(date)
    return out


def find_rallies(pts: list[dict], ms: list[float]) -> list[dict]:
    """Score-independent up-rallies: trough→peak >= 40 pts / 5m, clustered <= 15m."""
    spot = [p.get("spot") or 0 for p in pts]
    cands: list[tuple[int, int]] = []
    for j in range(len(pts)):
        if spot[j] <= 0:
            continue
        lo = bisect.bisect_left(ms, ms[j] - RALLY_WINDOW_MS)
        trough_i = min(range(lo, j + 1), key=lambda i: spot[i])
        if spot[j] - spot[trough_i] >= RALLY_MIN_PTS:
            cands.append((j, trough_i))
    rallies: list[dict] = []
    for j, ti in cands:
        if rallies and ms[j] - rallies[-1]["peak_ms"] <= RALLY_CLUSTER_MS:
            ev = rallies[-1]
            if spot[j] > ev["peak_spot"]:
                ev["peak_spot"], ev["peak_ms"] = spot[j], ms[j]
        else:
            rallies.append({"onset_ms": ms[ti], "onset_idx": ti,
                            "peak_ms": ms[j], "peak_spot": spot[j]})
    for ev in rallies:
        ev["trough_spot"] = spot[ev["onset_idx"]]
        j3 = bisect.bisect_right(ms, ev["onset_ms"] + COVER_DCE_MS) - 1
        dce3 = pts[j3]["ce"] - pts[ev["onset_idx"]]["ce"]
        ev["mech"] = ("cover" if dce3 <= COVER_DCE_THRESHOLD
                      else "build" if dce3 >= 500_000 else "flatCE")
    return rallies


def find_cascades(pts: list[dict], ms: list[float]) -> list[dict]:
    """Score-independent down-cascades: peak→trough >= 40 pts / 5m, clustered <= 15m.

    ``peak_ms`` carries the (updated) trough time so the shared ``evaluate``
    post-window ends at the cascade extreme, mirroring the rally side.
    """
    spot = [p.get("spot") or 0 for p in pts]
    cands: list[tuple[int, int]] = []
    for j in range(len(pts)):
        if spot[j] <= 0:
            continue
        lo = bisect.bisect_left(ms, ms[j] - RALLY_WINDOW_MS)
        peak_i = max(range(lo, j + 1), key=lambda i: spot[i])
        if spot[peak_i] - spot[j] >= RALLY_MIN_PTS:
            cands.append((j, peak_i))
    cascades: list[dict] = []
    for j, pi in cands:
        if cascades and ms[j] - cascades[-1]["extreme_ms"] <= RALLY_CLUSTER_MS:
            ev = cascades[-1]
            if spot[j] < ev["extreme_spot"]:
                ev["extreme_spot"], ev["extreme_ms"] = spot[j], ms[j]
                ev["peak_ms"] = ms[j]
        else:
            cascades.append({"onset_ms": ms[pi], "onset_idx": pi,
                             "peak_ms": ms[j], "extreme_ms": ms[j],
                             "extreme_spot": spot[j], "mech": "down"})
    return cascades


def evaluate(dates: list[str], events_by_date: dict, rallies_by_date: dict) -> dict:
    events = [(d, tms, spot) for d in dates for (d, tms, spot) in events_by_date.get(d, [])]
    rallies = [r for d in dates for r in rallies_by_date.get(d, [])]

    pre_hit = post = false = 0
    leads: list[float] = []
    for d, tms, _spot in events:
        day = rallies_by_date.get(d, [])
        nxt = [r for r in day if tms < r["onset_ms"] <= tms + PRE_LEAD_MS]
        coinc = [r for r in day if tms - COINCIDENT_MS <= r["onset_ms"] <= tms]
        if nxt:
            pre_hit += 1
            leads.append((min(r["onset_ms"] for r in nxt) - tms) / 1000.0)
        elif coinc:
            post += 1
        else:
            false += 1

    by_date: dict = {}
    for d, tms, spot in events:
        by_date.setdefault(d, []).append((tms, spot))
    caught_pre = caught_post = missed = 0
    cover_pre = cover_post = cover_missed = 0
    for r in rallies:
        cs = by_date.get(r["date"], [])
        hit_pre = [c for c in cs if r["onset_ms"] - RALLY_PRE_MS <= c[0] < r["onset_ms"]]
        hit_post = [c for c in cs if r["onset_ms"] <= c[0] <= r["peak_ms"]]
        if hit_pre:
            caught_pre += 1
        elif hit_post:
            caught_post += 1
        else:
            missed += 1
        if r["mech"] == "cover":
            if hit_pre:
                cover_pre += 1
            elif hit_post:
                cover_post += 1
            else:
                cover_missed += 1

    n = len(events)
    return {
        "sessions": len(dates),
        "events": n,
        "events_per_day": round(n / len(dates), 2) if dates else 0.0,
        "precision_pre": pre_hit / n if n else 0.0,
        "pre_hit": pre_hit,
        "false": false,
        "median_lead_s": round(statistics.median(leads), 1) if leads else None,
        "rallies": len(rallies),
        "rally_pre": caught_pre,
        "rally_post": caught_post,
        "rally_missed": missed,
        "cover_pre": cover_pre,
        "cover_post": cover_post,
        "cover_missed": cover_missed,
        "cover_total": cover_pre + cover_post + cover_missed,
    }


def main() -> int:
    events_by_date: dict = {}
    rallies_by_date: dict = {}
    down_events_by_date: dict = {}
    cascades_by_date: dict = {}
    covered: list[str] = []
    for d in session_dates():
        pts_all = A.points_for_date(d)
        pts = [p for p in pts_all
               if isinstance(p.get("spot"), (int, float)) and p["spot"] > 0]
        tape = read_tape(d)
        if not pts or not tape:
            continue
        regime = A.read_regime(d)
        ms = [A._parse_ms(p["t"]) for p in pts]
        events = []
        for ev in A.arming_events(pts, tape, regime):
            tms = A._parse_ms(ev["t"])
            if tms is not None:
                events.append((d, tms, ev.get("spot")))
        events_by_date[d] = events
        down_events = []
        for ev in A.arming_events_down(pts, tape, regime):
            tms = A._parse_ms(ev["t"])
            if tms is not None:
                down_events.append((d, tms, ev.get("spot")))
        down_events_by_date[d] = down_events
        rallies = find_rallies(pts, ms)
        for r in rallies:
            r["date"] = d
        rallies_by_date[d] = rallies
        cascades = find_cascades(pts, ms)
        for r in cascades:
            r["date"] = d
        cascades_by_date[d] = cascades
        covered.append(d)
        print(f"{d}: points={len(pts)} rallies={len(rallies)} events={len(events)} "
              f"down_events={len(down_events)} cascades={len(cascades)}", flush=True)

    result = evaluate(covered, events_by_date, rallies_by_date)
    down_result = evaluate(covered, down_events_by_date, cascades_by_date)
    if "--json" in sys.argv:
        print(json.dumps({**result, "downside": down_result}, indent=2))
        return 0

    print()
    print(f"=== penalty-free arming (armed >= {A.PREMOVE_ARMED}, max {A.PREMOVE_MAX}) ===")
    print(f"sessions={result['sessions']} events={result['events']} "
          f"events/day={result['events_per_day']}")
    print(f"precision-pre={result['precision_pre']:.0%} pre_hit={result['pre_hit']} "
          f"false={result['false']} median_lead={result['median_lead_s']}s")
    print(f"rally coverage pre/post/miss = {result['rally_pre']}/{result['rally_post']}/"
          f"{result['rally_missed']} of {result['rallies']}")
    print(f"cover-mechanism pre/post/miss = {result['cover_pre']}/{result['cover_post']}/"
          f"{result['cover_missed']} of {result['cover_total']}")
    print()
    print(f"=== downside mirror (fuel only, armed >= {A.PREMOVE_ARMED}, max {A.PREMOVE_MAX}) ===")
    print(f"sessions={down_result['sessions']} events={down_result['events']} "
          f"events/day={down_result['events_per_day']}")
    print(f"precision-pre={down_result['precision_pre']:.0%} pre_hit={down_result['pre_hit']} "
          f"false={down_result['false']} median_lead={down_result['median_lead_s']}s")
    print(f"cascade coverage pre/post/miss = {down_result['rally_pre']}/{down_result['rally_post']}/"
          f"{down_result['rally_missed']} of {down_result['rallies']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
