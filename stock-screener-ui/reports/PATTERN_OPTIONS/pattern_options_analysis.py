#!/usr/bin/env python3
"""Diagnostics on the pattern signals: does a spot pattern predict spot at all?

1. Forward spot move at 15/30/60 min and EOD, direction-adjusted.
2. Exit-config sweep on the ATM option.
3. Coin-flip control: same signals, direction randomised, same execution.

Reads the signal dump written by ``pattern_options_backtest.py --signals-out``.
"""

from __future__ import annotations

import json
import random
import sys
from collections import defaultdict
from datetime import datetime, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts" / "wall_replay"))
OUT = ROOT / "reports" / "PATTERN_OPTIONS"

import pattern_options_backtest as B  # noqa: E402
import pandas as pd  # noqa: E402


def fwd_returns(sigs: list[dict]) -> dict:
    """Direction-adjusted spot move (points) at fixed horizons."""
    out = defaultdict(lambda: defaultdict(list))
    for s in sigs:
        rs = B.rows_1m(s["date"])
        tf_dt = datetime.fromisoformat(s["bar_ts"])
        step = int(s.get("tf_min", 5))
        # base = the CLOSE of the signal bar (its last 1-min minute), never the
        # open — using the open folds the breakout bar itself into the edge.
        last_min = tf_dt.replace(second=0, microsecond=0) + pd.Timedelta(minutes=step - 1)
        k0 = next((k for k, r in enumerate(rs) if datetime.fromisoformat(r["t"]) >= last_min), None)
        if k0 is None:
            continue
        sign = 1 if s["direction"] == "bullish" else -1
        base = float(rs[k0]["spot"])
        for name, mins in (("15m", 15), ("30m", 30), ("60m", 60), ("eod", 10**6)):
            j = k0 + mins if mins < 10**6 else len(rs) - 1
            if j >= len(rs):
                j = len(rs) - 1
            out[s["pattern_id"]][name].append((float(rs[j]["spot"]) - base) * sign)
            out["ALL"][name].append((float(rs[j]["spot"]) - base) * sign)
    return out


def summarise(fwd) -> str:
    lines = []
    hdr = f"{'pattern':24s} {'n':>4s} " + " ".join(f"{h:>8s}" for h in ("15m", "30m", "60m", "eod"))
    lines.append(hdr)
    for k in sorted(fwd, key=lambda x: -(sum(fwd[x]['eod']) / max(1, len(fwd[x]['eod'])))):
        v = fwd[k]
        n = len(v["eod"])
        cells = " ".join(f"{sum(v[h]) / max(1, len(v[h])):+8.2f}" for h in ("15m", "30m", "60m", "eod"))
        lines.append(f"{k:24s} {n:4d} {cells}")
    return "\n".join(lines)


def sweep(sigs, cfgs, label):
    print(f"\n=== exit sweep ({label}) ===")
    print(f"{'config':38s} {'ALL n':>5s} {'PF':>5s} {'net':>8s} {'DD':>8s} | {'TR PF':>5s} {'TE PF':>5s} {'TE net':>8s}")
    res = {}
    for name, cfg in cfgs:
        cfg = {**cfg, "tf_min": int(label.split(",")[-1].strip().replace("m", ""))}
        tr = [t for s in sigs if (t := B.execute(s, cfg))]
        a, b = B.split(tr)
        sa, sb, st = B.stats(tr), B.stats(b), B.stats(a)
        res[name] = (sa, st, sb, tr)
        print(f"{name:38s} {sa['n']:5d} {sa['pf']:5.2f} {sa['net']:+8.0f} {sa['dd']:+8.0f} | "
              f"{st['pf']:5.2f} {sb['pf']:5.2f} {sb['net']:+8.0f}")
    return res


def coin_flip(sigs, cfg, draws=200, seed=7):
    rng = random.Random(seed)
    pfs, nets = [], []
    for _ in range(draws):
        flipped = [{**s, "direction": ("bearish" if s["direction"] == "bullish" else "bullish")
                    if rng.random() < 0.5 else s["direction"]} for s in sigs]
        tr = [t for s in flipped if (t := B.execute(s, cfg))]
        pfs.append(B.stats(tr)["pf"])
        nets.append(B.stats(tr)["net"])
    return pfs, nets


def main():
    tf = sys.argv[1] if len(sys.argv) > 1 else "15m"
    path = OUT / f"signals_{tf}.json"
    sigs = json.loads(path.read_text())
    for s in sigs:
        s["tf_min"] = int(tf.replace("m", ""))
    print(f"{tf}: {len(sigs)} signals, {len({s['date'] for s in sigs})} sessions")

    print("\n=== forward spot move, direction-adjusted (points) ===")
    fwd = fwd_returns(sigs)
    print(summarise(fwd))

    CFGS = [
        ("base stop20/tgt40/hold30/give20", {"stop": 0.20, "target": 0.40, "hold": 30, "give": 0.2}),
        ("trail stop20 no target", {"stop": 0.20, "target": 0, "hold": 30, "give": 0.2}),
        ("tight stop12 tgt30", {"stop": 0.12, "target": 0.30, "hold": 20, "give": 0.25}),
        ("wide stop35 tgt70", {"stop": 0.35, "target": 0.70, "hold": 30, "give": 0.2}),
        ("hold to EOD no stop", {"stop": 0.99, "target": 0, "hold": 999, "give": 1.0}),
        ("time stop 60m", {"stop": 0.20, "target": 0, "hold": 30, "give": 0.2, "time_stop": 60}),
    ]
    res = sweep(sigs, CFGS, f"all patterns, {tf}")

    # best-by-train-pf config, coin-flip control
    best = max(res, key=lambda k: res[k][1]["pf"])
    cfg = {**dict(CFGS)[best], "tf_min": int(tf.replace("m", ""))}
    base = res[best][0]
    pfs, nets = coin_flip(sigs, cfg)
    pfs.sort()
    print(f"\ncoin-flip control on '{best}': pattern PF={base['pf']:.2f}, net={base['net']:+.0f}")
    print(f"  random-direction PF  median={pfs[len(pfs)//2]:.2f}  p90={pfs[int(len(pfs)*.9)]:.2f}  "
          f"p99={pfs[int(len(pfs)*.99)]:.2f}  max={pfs[-1]:.2f}")
    better = sum(1 for p in pfs if p >= base["pf"])
    print(f"  random draws with PF >= pattern: {better}/{len(pfs)}")


if __name__ == "__main__":
    main()
