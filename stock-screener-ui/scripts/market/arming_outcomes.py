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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=pathlib.Path, default=OUT_DIR)
    args = parser.parse_args()

    arming_files = sorted(p for p in ARMING_DIR.glob("*.jsonl")
                          if ".gaps." not in p.name)

    events: list[dict] = []
    series_by_date: dict[str, tuple[list[float], list[float], str]] = {}
    exclusions: dict[int, Counter] = {h: Counter() for h in HORIZONS_MIN}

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
            events.append({
                "date": date,
                "epoch": epoch,
                "hour": f"{when.hour:02d}",
                "side": side,
                "score": score_bucket(raw.get("score")),
                "ignition": bool(raw.get("ignition")),
                "reasons": list(raw.get("reasons") or []),
                "outcomes": outcomes,
            })

    labels = sorted({r for e in events for r in e["reasons"]})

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
    print(f"\nWrote {write_path}")


if __name__ == "__main__":
    main()
