#!/usr/bin/env python3
"""Precompute the real ATM implied-vol surface from bhavcopy premiums (parallel).

For every (date, expiry) with a tradeable ATM straddle, invert a Black-76
implied vol from the REAL straddle price at the real parity forward. Produces

  experiments/data/nse_bhavcopy/atm_iv.parquet   date, expiry, dte, iv, straddle
  experiments/data/nse_bhavcopy/iv5.parquet      daily ATM IV at the ~5-DTE expiry

The iv5 series is what an "is IV high or low" filter must condition on, so it is
built strictly point-in-time (one value per trading day, no look-ahead).

Parallelism: the panel is loaded once and forked into LOAD_WORKERS children.
"""
from __future__ import annotations

import math
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

D = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/experiments/data/nse_bhavcopy")

_O = None
_SPOT = None
_GROUPS = None


def _load() -> None:
    global _O, _SPOT, _GROUPS
    O = pd.read_parquet(D / "nifty_opt_eod.parquet")
    O["opt"] = O["opt"].astype(str)
    _O = O
    _SPOT = pd.read_parquet(D / "spot.parquet")["spot"]
    O = O[O.close > 0]
    _GROUPS = {e: g for e, g in O.groupby("expiry", sort=True)}


def work(e) -> list[dict]:
    g = _GROUPS.get(e)
    if g is None or not len(g):
        return []
    sp = _SPOT
    out = []
    for d, day in g.groupby("date", sort=True):
        piv = day.pivot_table(index="strike", columns="opt", values="close",
                              aggfunc="last")
        if not {"CE", "PE"} <= set(piv.columns):
            continue
        piv = piv.dropna()
        if len(piv) < 3:
            continue
        p = float(sp.get(d, np.nan))
        if not np.isfinite(p):
            continue
        k = piv.index[int(np.abs(np.asarray(piv.index, dtype=float) - p).argmin())]
        f = float(k + piv.loc[k, "CE"] - piv.loc[k, "PE"])
        if not (f > 0):
            continue
        ce, pe = float(piv.loc[k, "CE"]), float(piv.loc[k, "PE"])
        t = (e - d).days / 365.0
        if t <= 0:
            continue
        iv = (ce + pe) / (0.7979 * f * math.sqrt(t))
        # keep only sane vols and a real forward (>10% of spot)
        if not (0.03 < iv < 3.0) or abs(f - p) / p > 0.10:
            continue
        out.append({"date": d, "expiry": e, "dte": (e - d).days,
                    "iv": iv, "straddle": ce + pe, "fwd": f})
    return out


def main() -> None:
    _load()
    expiries = list(_GROUPS.keys())
    print(f"expiries {len(expiries)}  panel {len(_O):,} rows", flush=True)
    n = int(os.environ.get("LOAD_WORKERS", "8"))
    rows = []
    with ProcessPoolExecutor(max_workers=n) as ex:
        for i, r in enumerate(ex.map(work, expiries, chunksize=4), 1):
            rows.extend(r)
            if i % 50 == 0:
                print(f"  {i}/{len(expiries)}  rows={len(rows):,}", flush=True)
    A = pd.DataFrame(rows).sort_values(["date", "expiry"]).reset_index(drop=True)
    A.to_parquet(D / "atm_iv.parquet", index=False)
    print(f"atm_iv {len(A):,} rows  {A.date.min().date()} -> {A.date.max().date()}  "
          f"mean iv {A.iv.mean()*100:.2f}%")

    # daily IV at the expiry whose DTE is closest to 5
    A2 = A.copy()
    A2["dd"] = (A2.dte - 5).abs()
    iv5 = A2.sort_values(["date", "dd"]).groupby("date").first()["iv"].rename("iv5")
    iv5 = iv5.sort_index()
    iv5.to_frame().to_parquet(D / "iv5.parquet")
    print(f"iv5 {len(iv5)} days  mean {iv5.mean()*100:.2f}%  "
          f"p10 {iv5.quantile(.1)*100:.1f}%  p90 {iv5.quantile(.9)*100:.1f}%")


if __name__ == "__main__":
    sys.exit(main())
