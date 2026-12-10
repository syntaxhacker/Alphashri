#!/usr/bin/env python3
"""Can MANAGEMENT turn a losing long-premium trade into a winning one?

Bhavcopy is end-of-day, but it publishes each option's daily HIGH and LOW, so a
stop or a target can be tested against the real intraday extremes of the very
contract being held - the closest the EOD data gets to an intraday answer.

Rules (all conservative):
  * a long marks its worst at (CE_low + PE_low) and its best at (CE_high + PE_high)
    on each holding day; a short is the mirror image;
  * if the stop level is touched the position exits at the stop;
  * ONLY if the stop is not touched is the target checked, so a day that touches
    both is always booked as the stop;
  * if neither is touched the position is held to the real settlement level;
  * exit fills pay the same 0.35% + 0.15% a side as entry.

If management helps, it should show up as a higher mean AND a smaller worst case.
Reports reports/OPTIONS_REAL_5Y/out/manage.csv and prints the table.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from opteng import Panel, leg_fee  # noqa: E402
from run_real import REGIMES, cycles  # noqa: E402

OUT = Path(__file__).resolve().parent / "out"

# (structure, stop_pct_of_entry_value, target_pct_of_entry_value)
#  None = hold to settlement.  pct is a fraction of the premium paid/received.
GRID = [
    ("buy_straddle", "none", None, None),
    ("buy_straddle", "stop50_tgt100", 0.50, 1.00),
    ("buy_straddle", "stop50_tgt50", 0.50, 0.50),
    ("buy_straddle", "stop35_tgt70", 0.35, 0.70),
    ("buy_strangle_1s", "none", None, None),
    ("buy_strangle_1s", "stop50_tgt100", 0.50, 1.00),
    ("buy_strangle_1s", "stop50_tgt200", 0.50, 2.00),
    ("buy_strangle_1s", "stop50_tgt500", 0.50, 5.00),
    ("sell_strangle_1s", "none", None, None),
    ("sell_strangle_1s", "stop200_tgt50", 2.00, 0.50),
    ("sell_strangle_1s", "stop100_tgt50", 1.00, 0.50),
    ("sell_straddle", "none", None, None),
    ("sell_straddle", "stop200_tgt50", 2.00, 0.50),
    ("sell_straddle", "stop100_tgt50", 1.00, 0.50),
]


def byexp(P: Panel, e) -> pd.DataFrame:
    """All quotes of one expiry, indexed by date (cached, one pass per expiry)."""
    c = getattr(P, "_byexp", None)
    if c is None:
        c = P._byexp = {}
    if e not in c:
        c[e] = P.O.xs(e, level="expiry").reset_index()
    return c[e]


def leg_series(P: Panel, d, e, opt, strike) -> pd.DataFrame:
    """Daily (high, low, close) of one option from d up to (not incl.) expiry."""
    g = byexp(P, e)
    g = g[(g.opt == opt) & (g.strike == strike) & (g.date >= d) & (g.date < e)]
    return g[["date", "high", "low", "close"]].sort_values("date")


def simulate(P: Panel, d, e, legs, stop_pct, target_pct) -> float | None:
    """Realised premium points, with optional stop/target on the combined mark."""
    built = P.build(d, e, legs)
    if built is None:
        return None
    debit = sum(l.sign * l.entry for l in built)          # >0 paid, <0 received
    if abs(debit) < 1e-9:
        return None
    # per-leg real paths
    paths = [leg_series(P, d, e, l.opt, l.strike) for l in built]
    if any(not len(p) for p in paths):
        return None
    idx = paths[0]["date"]
    for p in paths[1:]:
        idx = idx[idx.isin(p["date"])]
    stop = target = None
    if stop_pct is not None:
        # debit>0 = net premium paid (long); debit<0 = net credit (short).
        # stop: long's mark falls to debit*(1-stop); short's mark rises to debit*(1+stop)
        stop = debit * (1 - stop_pct) if debit > 0 else debit * (1 + stop_pct)
    if target_pct is not None:
        target = debit * (1 + target_pct) if debit > 0 else debit * (1 - target_pct)

    entry_gross = sum(abs(l.entry) for l in built)
    imp = P.half + P.slip
    # The entry is at the CLOSE of day d, so the holding path starts the NEXT
    # session; checking day d would use intraday extremes that pre-date the fill.
    for dd in idx[idx > d]:
        hi = lo = clo = 0.0
        for l, p in zip(built, paths):
            r = p[p.date == dd]
            if not len(r):
                return None
            hi += l.sign * float(r.high.iloc[0])
            lo += l.sign * float(r.low.iloc[0])
            clo += l.sign * float(r.close.iloc[0])
        worst = min(hi, lo)          # sign-adjusted adverse mark -> conservative stop
        exitv, why = None, ""
        if stop is not None and worst <= stop:
            exitv, why = stop, "stop"
        elif target is not None and clo >= target:
            # the TARGET is only credited on a CLOSE mark: summing two legs'
            # intrabar highs would assume both extremes happen at one instant,
            # which a two-leg position cannot capture
            exitv, why = clo, "target"
        if exitv is None:
            continue
        ratio = abs(exitv) / max(abs(debit), 1e-9)
        exit_gross = entry_gross * ratio
        pts = exitv - debit
        pts -= imp * exit_gross
        pts -= sum(leg_fee(abs(l.entry) * ratio, P.lot,
                           "BUY" if l.sign < 0 else "SELL") for l in built) / P.lot
        pts -= sum(leg_fee(l.entry, P.lot,
                           "SELL" if l.sign < 0 else "BUY") for l in built) / P.lot
        return float(pts)
    return P.settle_pnl(e, built)


def main() -> None:
    P = Panel()
    C = cycles(P)
    C["regime"] = C["date"].map(
        lambda d: next((n for n, a, b in REGIMES if pd.Timestamp(a) <= d <= pd.Timestamp(b)), "?"))
    rows = []
    for _, r in C.iterrows():
        st = P.structures(r["date"], r["expiry"])
        for nm, tag, sp, tp in GRID:
            legs = st.get(nm)
            if not legs:
                continue
            v = simulate(P, r["date"], r["expiry"], legs, sp, tp)
            if v is None or not np.isfinite(v):
                continue
            rows.append({"structure": nm, "mgmt": tag, "regime": r["regime"],
                         "target": r["target"], "pnl": v})
    T = pd.DataFrame(rows)
    T.to_csv(OUT / "manage.csv", index=False)

    print("=== managed vs unmanaged, premium points per contract, net of costs ===")
    print(f"{'structure':17s} {'management':16s} {'n':>4s} {'mean':>8s} {'win':>6s} "
          f"{'worst':>8s}  {'by regime'}")
    for nm, tag, _, _ in GRID:
        g = T[(T.structure == nm) & (T.mgmt == tag)]
        if not len(g):
            continue
        reg = " / ".join(f"{g[g.regime==x].pnl.mean():+.0f}" for x, _, _ in REGIMES)
        print(f"{nm:17s} {tag:16s} {len(g):4d} {g.pnl.mean():+8.1f} "
              f"{100*(g.pnl>0).mean():5.1f}% {g.pnl.min():8.0f}  {reg}")


if __name__ == "__main__":
    sys.exit(main())
