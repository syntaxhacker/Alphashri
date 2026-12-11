#!/usr/bin/env python
"""Agent AB — grid search for SMT (NQ/ES divergence) configs + attribution.

Prints, for each variant, both-regime metrics for the REAL ES pairing and a
matched NQ-only control (es_mode='none'), plus a shuffled-ES placebo.  The
quantity we care about is the ADDED information of the ES divergence:
    d_avgR = avgR(real) - avgR(none)
positive in BOTH regimes <=> the divergence genuinely helps.
"""
from __future__ import annotations
import json
import sys

import numpy as np

import agent_AB_smt as A


def metrics(cfg):
    res = A.run_variant(cfg)
    a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
    return a, b


def one(tag, over, do_controls=True):
    cfg = dict(A.BASE); cfg.update(over)
    a, b = metrics(cfg)
    row = dict(tag=tag, cfg=over, IS=a, OOS=b)
    if do_controls:
        cn = dict(cfg); cn["es_mode"] = "none"
        an, bn = metrics(cn)
        cs = dict(cfg); cs["es_mode"] = "shuffle"
        as_, bs = metrics(cs)
        row["ctrl_none"] = dict(IS=an, OOS=bn)
        row["ctrl_shuffle"] = dict(IS=as_, OOS=bs)
        row["d_avgR_IS"] = round(a["avgR"] - an["avgR"], 3)
        row["d_avgR_OOS"] = round(b["avgR"] - bn["avgR"], 3)
    return row


def show(r):
    a, b = r["IS"], r["OOS"]
    s = (f"{r['tag']:22s} IS n={a['n']:4d} win={a['win_pct']:4.1f} avgR={a['avgR']:+.3f} "
         f"PF={a['PF']:.2f} Rm={a['R_per_month']:+.2f} t={a['tstat']:+.2f} | "
         f"OOS n={b['n']:4d} win={b['win_pct']:4.1f} avgR={b['avgR']:+.3f} PF={b['PF']:.2f} "
         f"Rm={b['R_per_month']:+.2f} t={b['tstat']:+.2f}")
    if "d_avgR_IS" in r:
        s += f" || dR[{r['d_avgR_IS']:+.3f},{r['d_avgR_OOS']:+.3f}]"
    return s


ROUND_A = [
    ("A_mkt_none", dict()),
    ("A_mkt_cb", dict(confirm="close_back")),
    ("A_mkt_disp", dict(confirm="disp")),
    ("A_mkt_mss", dict(confirm="mss")),
    ("A_fvg_none", dict(entry="fvg")),
    ("A_fvg_cb", dict(entry="fvg", confirm="close_back")),
    ("A_fvg_disp", dict(entry="fvg", confirm="disp")),
    ("A_ce_none", dict(entry="ce")),
    ("A_ce_cb", dict(entry="ce", confirm="close_back")),
    ("A_ce_disp", dict(entry="ce", confirm="disp")),
    ("A_ce_rr15", dict(entry="ce", rr=1.5)),
    ("A_ce_rr25", dict(entry="ce", rr=2.5)),
    ("A_ce_rr3", dict(entry="ce", rr=3.0)),
    ("A_ce_pool", dict(entry="ce", target="pool")),
    ("A_ce_atr", dict(entry="ce", sl_mode="atr", atr_mult=1.5)),
    ("A_ce_rth", dict(entry="ce", session="rth")),
    ("A_ce_am2", dict(entry="ce", session="am2")),
    ("A_ce_all", dict(entry="ce", session="all")),
]

ROUND_B = [
    ("B_ce_k3", dict(entry="ce", k=3)),
    ("B_ce_k8", dict(entry="ce", k=8)),
    ("B_ce_k10", dict(entry="ce", k=10)),
    ("B_ce_pen25", dict(entry="ce", pen_atr=0.25)),
    ("B_ce_pen50", dict(entry="ce", pen_atr=0.5)),
    ("B_ce_div25", dict(entry="ce", smt_mode="sweep", div_buf=0.0)),
    ("B_ce_pd", dict(entry="ce", liq_src="pd")),
    ("B_ce_both", dict(entry="ce", liq_src="both")),
    ("B_ce_corr2", dict(entry="ce", corr_min=0.2)),
    ("B_ce_corr4", dict(entry="ce", corr_min=0.4)),
    ("B_ce_nd", dict(entry="ce", one_per_day=False)),
    ("B_swing_ce", dict(smt_mode="swing", entry="ce")),
    ("B_swing_ce_div", dict(smt_mode="swing", entry="ce", div_buf=1.0)),
    ("B_swing_ce_prox10", dict(smt_mode="swing", entry="ce", swing_prox=10)),
]

ROUND_C = [
    ("C_ce_long", dict(entry="ce", direction="long")),
    ("C_ce_short", dict(entry="ce", direction="short")),
    ("C_ce_inv", dict(entry="ce")),  # handled by sign check externally
    ("C_ce_hold60", dict(entry="ce", max_hold=60)),
    ("C_ce_hold480", dict(entry="ce", max_hold=480)),
    ("C_ce_cost05", dict(entry="ce", cost_pts=0.5)),
    ("C_ce_cost2", dict(entry="ce", cost_pts=2.0)),
    ("C_ce_depth50", dict(entry="fvg", fvg_depth=0.5)),
]


def main():
    which = sys.argv[1] if len(sys.argv) > 1 else "A"
    variants = {"A": ROUND_A, "B": ROUND_B, "C": ROUND_C}[which]
    rows = []
    for tag, over in variants:
        r = one(tag, over)
        rows.append(r)
        print(show(r), flush=True)
    with open(f"/tmp/opencode/agent_AB_grid{which}.json", "w") as f:
        json.dump(rows, f, indent=2, default=str)
    print(f"\nWrote /tmp/opencode/agent_AB_grid{which}.json")


if __name__ == "__main__":
    main()
