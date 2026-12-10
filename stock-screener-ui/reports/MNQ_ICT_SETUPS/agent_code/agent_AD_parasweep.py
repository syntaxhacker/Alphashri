import itertools, json
import numpy as np
import agent_AD_mss as A

A_CFG = dict(A.DEFAULT, tf="5m", L=12, require_disp=0.8, entry_lvl="mid", sl_basis="fvg",
             tpR=1.5, label_filter="all", ctx="ema_with", min_gap_atr=0.35,
             session="rth", break_type="close", max_per_day=99)
B_CFG = dict(A.DEFAULT, tf="15m", L=5, require_disp=0.3, entry_lvl="prox", sl_basis="origin",
             tpR=1.5, label_filter="all", ctx="none", min_gap_atr=0.2,
             session="rth", break_type="both", max_per_day=1)

SWEEP = dict(
    L=[6, 8, 12, 16, 20],
    require_disp=[0.0, 0.5, 0.8, 1.0, 1.5],
    min_gap_atr=[0.0, 0.2, 0.35, 0.5],
    tpR=[1.0, 1.25, 1.5, 2.0, 2.5],
    entry_lvl=["prox", "mid", "distal"],
    sl_basis=["fvg", "origin", "min"],
    ctx=["none", "ema_with"],
    label_filter=["all", "BOS", "CHoCH"],
    break_type=["close", "both"],
    max_per_day=[1, 2, 5, 99],
)


def perturb(base, dims=None):
    dims = dims or list(SWEEP)
    keys = list(base)
    out = [("base", dict(base))]
    for d in dims:
        for v in SWEEP[d]:
            if v == base[d]:
                continue
            c = dict(base); c[d] = v
            out.append((f"{d}={v}", c))
    return out


def count(base, dims=None, label=""):
    rows = []
    for tag, c in perturb(base, dims):
        mi, _, _ = A.run(A.FILES["in"], c)
        mo, _, _ = A.run(A.FILES["oos"], c)
        rows.append((tag, mi["avgR"], mo["avgR"], mi["PF"], mo["PF"]))
    pos = sum(1 for r in rows if r[1] > 0 and r[2] > 0)
    print(f"\n=== {label}: positive-in-BOTH {pos}/{len(rows)} ===")
    for tag, ai, ao, pi, po in rows:
        flag = "OK" if (ai > 0 and ao > 0) else "  "
        print(f"  {flag} {tag:>18} IN {ai:+.4f}/{pi:.2f}  OOS {ao:+.4f}/{po:.2f}")
    return rows, pos, len(rows)


if __name__ == "__main__":
    r_a, p_a, n_a = count(A_CFG, label="A 5m mid/fvg/disp0.8")
    r_b, p_b, n_b = count(B_CFG, label="B 15m prox/origin/both")
    json.dump({"A": {"pos": p_a, "n": n_a, "rows": r_a},
               "B": {"pos": p_b, "n": n_b, "rows": r_b}},
              open("agent_AD_parasweep.json", "w"))
