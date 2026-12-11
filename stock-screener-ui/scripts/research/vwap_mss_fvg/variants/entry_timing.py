#!/usr/bin/env python
"""W01 — pre-registered comparison of three ENTRY TIMING rules on the v1 cell.

Frozen cell (the v1 best-by-train cell, nothing changed except fill timing):
``sl5_htf15_strict_edge_vwapon`` — swing 5, HTF 15m, strict FVG, VWAP on,
1:1 R:R, full fill-bar spread as round-turn cost. Data, event primitives and
the 70/30 date split are exactly those of ``study.py`` (cut 2026-07-14).

Pre-registered selection rule (fixed before any result was read): report the
variant with the highest holdout mean R; ties resolve A, then B, then C. The
gate is applied to that variant only. Three variants were tried, so any
positive result is selection-biased and cannot be promoted on this sample.

A = edge          v1 resting limit at the FVG near edge on a later touching bar
B = next_open     market entry at the open of the bar after FVG formation
C = close_confirm entry at the close of the first bar closing beyond the edge

Fill honesty is inherited from ``strategy.simulate``: stop before target,
gap-through stops at the open, no profit exit on the entry bar, one position
at a time, EOD close, no overnight. Same-bar target hits are disclosed, never
taken.
"""
from __future__ import annotations

import json
import os
import sys
from typing import Any

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from .. import strategy as S  # noqa: E402
from ..study import _fvg_zones, _htf_mss  # noqa: E402
from ..v2 import CUT_DATE  # noqa: E402

CELL: dict[str, Any] = {
    "swing_length": 5,
    "htf_min": 15,
    "strict_fvg": True,
    "fill_mode": "edge",
    "vwap_filter": "on",
}
TIMINGS = ("A", "B", "C")
LABELS = {
    "A": "edge",
    "B": "next_open",
    "C": "close_confirm",
}
MIN_N = 30
ALPHA = 0.05
MAX_SAME_BAR_SHARE = 0.05
N_BOOT = 5000
N_PERM = 2000
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W01_entry_timing.json"


def near_edge(zone: dict[str, Any]) -> float:
    """The edge a price must reach to confirm an FVG in the MSS direction."""
    return float(zone["top"] if zone["dir"] == "bull" else zone["bottom"])


def next_open_fill(zone_idx: int, o: np.ndarray) -> dict[str, Any] | None:
    """Market entry at the open of the first bar after the FVG formed."""
    j = int(zone_idx) + 1
    if j >= len(o):
        return None
    return {"fill": float(o[j]), "idx": j}


def close_confirm_fill(
    zone: dict[str, Any], side: int, c: np.ndarray, j: int
) -> dict[str, Any] | None:
    """First later bar whose close is beyond the near edge in the MSS direction."""
    j = int(j)
    if j <= int(zone["idx"]) or j >= len(c):
        return None
    edge = near_edge(zone)
    reached = float(c[j]) >= edge if side > 0 else float(c[j]) <= edge
    if not reached:
        return None
    return {"fill": float(c[j]), "idx": j}


def same_bar_target_reached(
    side: int, h: np.ndarray, l: np.ndarray, target: float, j: int
) -> bool:
    """Would the entry bar have touched the target (which we refuse to take)?"""
    return bool(float(h[j]) >= target) if side > 0 else bool(float(l[j]) <= target)


def gate(n: int, ci_low: float, p: float, share: float) -> str:
    """Pre-registered, fail-closed gate; never relaxed to fit an outcome."""
    if int(n) < MIN_N:
        return "INSUFFICIENT"
    if (np.isfinite(ci_low) and ci_low > 0 and np.isfinite(p) and p < ALPHA
            and np.isfinite(share) and share <= MAX_SAME_BAR_SHARE):
        return "PASS"
    return "FAIL"


def matched_placebo_p(
    holdout_trades: list[dict[str, Any]],
    days: list[S.Day],
    n_perm: int = N_PERM,
    seed: int = S.SEED,
) -> float:
    """One-sided matched placebo: random in-session bars, matched count/risk/cost.

    Each observed holdout trade is replaced by a random bar from the *same*
    session, a random side and its own risk unit. The 1:1 exit and the bar's
    own spread cost are unchanged, so only timing/side information is removed.
    """
    if not holdout_trades:
        return float("nan")
    by_date = {day.date: day for day in days}
    allowed_by_date: dict[Any, np.ndarray] = {}
    spec: list[tuple[Any, float]] = []
    for tr in holdout_trades:
        day = by_date.get(tr["date"])
        if day is None or float(tr["risk"]) <= 0:
            return float("nan")
        if tr["date"] not in allowed_by_date:
            allowed_by_date[tr["date"]] = np.flatnonzero(
                (day.t >= S.RTH_OPEN) & (day.t < S.LAST_ENTRY)
            )
        if not len(allowed_by_date[tr["date"]]):
            return float("nan")
        spec.append((tr["date"], float(tr["risk"])))
    rng = np.random.default_rng(seed)
    observed = float(np.mean([float(tr["R"]) for tr in holdout_trades]))
    counts = 0
    for _ in range(int(n_perm)):
        sample = np.empty(len(spec), dtype=float)
        for k, (date, risk) in enumerate(spec):
            day = by_date[date]
            j = int(rng.choice(allowed_by_date[date]))
            side = int(rng.choice((-1, 1)))
            entry = float(day.o[j])
            stop = entry - side * risk
            tr = S.simulate(
                side, entry, stop, S.trade_levels(side, entry, stop),
                day.o, day.h, day.l, day.c, day.t, j, float(day.spread[j]),
            )
            sample[k] = float(tr["R"])
        if float(sample.mean()) >= observed - 1e-12:
            counts += 1
    return (1.0 + counts) / (1.0 + int(n_perm))


def collect_timing(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    fvg_by_day: dict[Any, list[dict[str, Any]]],
    timing: str,
) -> list[dict[str, Any]]:
    """v1 cell simulation with only the fill-timing rule swapped."""
    if timing not in TIMINGS:
        raise ValueError(f"unknown timing: {timing}")
    vwap_on = CELL["vwap_filter"] == "on"
    trades: list[dict[str, Any]] = []
    for day in days:
        zones = fvg_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
        busy_until = -1
        for event in events:
            mss_idx = int(event["idx"])
            if mss_idx <= busy_until or not S.entry_window_ok(mss_idx, mss_idx, day.t):
                continue
            side = int(event["dir"])
            zone = S.first_aligned_fvg(
                mss_idx, side, zones, spread=day.spread, atr=day.atr
            )
            if zone is None:
                continue
            if not S.entry_allowed(
                int(day.t[zone["idx"]]), float(day.c[zone["idx"]]),
                float(day.vwap[zone["idx"]]), side, vwap_on,
            ):
                continue
            stop = float(zone["bottom"] if side > 0 else zone["top"])
            for j in range(int(zone["idx"]) + 1, len(day.t)):
                if not S.entry_window_ok(mss_idx, j, day.t):
                    break
                if timing == "B" and j != int(zone["idx"]) + 1:
                    break
                if timing == "A":
                    hit = S.fvg_entry(zone, day.o, day.h, day.l, j, "edge")
                    if hit is None:
                        continue
                    fill, gap = float(hit["fill"]), bool(hit["gap"])
                elif timing == "B":
                    hit = next_open_fill(zone["idx"], day.o)
                    if hit is None:
                        continue
                    fill = float(hit["fill"])
                    gap = (fill < near_edge(zone)) if side > 0 else (fill > near_edge(zone))
                else:
                    hit = close_confirm_fill(zone, side, day.c, j)
                    if hit is None:
                        continue
                    fill = float(hit["fill"])
                    gap = (float(day.o[j]) < near_edge(zone)) if side > 0 else (
                        float(day.o[j]) > near_edge(zone)
                    )
                if (side > 0 and fill <= stop) or (side < 0 and fill >= stop):
                    break
                target = S.trade_levels(side, fill, stop)
                tr = S.simulate(
                    side, fill, stop, target,
                    day.o, day.h, day.l, day.c, day.t, j, float(day.spread[j]),
                )
                trades.append({
                    **tr,
                    "date": day.date,
                    "entry_t": int(day.t[j]),
                    "entry_idx": j,
                    "side": side,
                    "mss_htf_idx": event["htf_idx"],
                    "fvg_idx": zone["idx"],
                    "fill_gap": gap,
                    "same_bar_target": same_bar_target_reached(
                        side, day.h, day.l, target, j
                    ),
                })
                busy_until = j + tr["bars"]
                break
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return trades


def _share(trades: list[dict[str, Any]], key: str) -> float:
    return float(np.mean([bool(tr[key]) for tr in trades])) if trades else float("nan")


def _metrics(trades: list[dict[str, Any]]) -> dict[str, Any]:
    stats = S.metrics(trades)
    rs = [float(tr["R"]) for tr in trades]
    stats["ci_low"], stats["ci_high"] = S.bootstrap_ci(rs, n_resamples=N_BOOT)
    return stats


def run_all(log=print) -> dict[str, Any]:
    """Run all three variants once each on the original v1 train/holdout split."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != CUT_DATE:
        raise AssertionError(f"split drift: derived {cut}, expected {CUT_DATE}")
    htf = _htf_mss(df)
    fvg = _fvg_zones(df)
    mss = htf[(CELL["swing_length"], CELL["htf_min"])]
    zones = fvg[CELL["strict_fvg"]]
    log(f"cell=sl5_htf15_strict_edge_vwapon cut={cut} sessions={len(days)}")

    results: dict[str, Any] = {}
    for timing in TIMINGS:
        trades = collect_timing(days, mss, zones, timing)
        tr = [t for t in trades if t["date"] < cut]
        ho = [t for t in trades if t["date"] >= cut]
        train, hold = _metrics(tr), _metrics(ho)
        results[timing] = {
            "timing": LABELS[timing],
            "train": train,
            "holdout": hold,
            "holdout_trades": ho,
            "placebo_p": matched_placebo_p(ho, [d for d in days if d.date >= cut]),
            "same_bar_target_share": _share(trades, "same_bar_target"),
            "gap_stop_share": float(
                np.mean([tr["exit"] == "stop_gap" for tr in trades])
            ) if trades else float("nan"),
        }
        log(
            f"{timing} {LABELS[timing]}: train n={train['n']} mean={train['mean_R']} "
            f"| holdout n={hold['n']} mean={hold['mean_R']} "
            f"CIlo={hold['ci_low']} p={results[timing]['placebo_p']:.4f}"
        )
    return {
        "cell": S.cell_id(CELL),
        "cut": str(cut),
        "sessions": len(days),
        "variants": results,
    }


def _round(value: Any, nd: int = 6) -> float:
    v = float(value)
    return float(round(v, nd)) if np.isfinite(v) else v


def build_artifact(run: dict[str, Any]) -> dict[str, Any]:
    """Select by pre-declared rule and emit the exact W01 JSON schema."""
    variants = run["variants"]
    winner = max(
        TIMINGS,
        key=lambda k: (_round(variants[k]["holdout"]["mean_R"], 9), -TIMINGS.index(k)),
    )
    w = variants[winner]
    hold, train = w["holdout"], w["train"]
    verdict = gate(
        int(hold["n"]), float(hold["ci_low"]), float(w["placebo_p"]),
        float(w["same_bar_target_share"]),
    )
    table = "; ".join(
        f"{k}:{LABELS[k]} train n={variants[k]['train']['n']} "
        f"mean={_round(variants[k]['train']['mean_R'], 4)} "
        f"WR={_round(variants[k]['train']['win_rate'], 4)} "
        f"holdout n={variants[k]['holdout']['n']} "
        f"mean={_round(variants[k]['holdout']['mean_R'], 4)} "
        f"WR={_round(variants[k]['holdout']['win_rate'], 4)} "
        f"CIlo={_round(variants[k]['holdout']['ci_low'], 4)} "
        f"p={_round(variants[k]['placebo_p'], 4)} "
        f"samebar={_round(variants[k]['same_bar_target_share'], 4)} "
        f"gapstop={_round(variants[k]['gap_stop_share'], 4)}"
        for k in TIMINGS
    )
    note = (
        f"3 variants tried (A edge, B next_open, C close_confirm), each run once on "
        f"the frozen v1 cell {run['cell']} with the v1 70/30 split (cut {run['cut']}); "
        f"reported numbers are for the pre-declared best-holdout-mean variant {winner}. "
        f"Selection among 3 variants biases any positive result; this is NOT a fresh "
        f"holdout and gates (d) second instrument and (f) cost sweep are not tested here. "
        f"All variants: {table}. bootstrap={N_BOOT} resamples seed={S.SEED}; "
        f"matched placebo={N_PERM} permutations, same-session random bars, matched "
        f"count/risk/fill-bar spread, one-sided p. Gate: n>=30, CIlo>0, p<0.05, "
        f"same-bar target share<=0.05. Verdict {verdict}: "
        f"{'insufficient support' if verdict == 'INSUFFICIENT' else 'support gate evaluated'}."
    )
    return {
        "id": "W01",
        "topic": "entry_timing",
        "variant": "A|B|C",
        "gate_result": verdict,
        "numbers": {
            "train_n": int(train["n"]),
            "train_wr": _round(train["win_rate"]),
            "train_mean_R": _round(train["mean_R"]),
            "holdout_n": int(hold["n"]),
            "holdout_wr": _round(hold["win_rate"]),
            "holdout_mean_R": _round(hold["mean_R"]),
            "holdout_ci_low": _round(hold["ci_low"]),
            "placebo_p": _round(w["placebo_p"]),
            "same_bar_target_share": _round(w["same_bar_target_share"]),
            "gap_stop_share": _round(w["gap_stop_share"]),
        },
        "artifact": ITEM,
        "note": note,
    }


def main() -> int:
    run = run_all()
    artifact = build_artifact(run)
    path = os.path.join(ROOT, ITEM)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(artifact, fh, indent=2)
        fh.write("\n")
    print(f"wrote {ITEM}: {artifact['gate_result']} {artifact['numbers']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
