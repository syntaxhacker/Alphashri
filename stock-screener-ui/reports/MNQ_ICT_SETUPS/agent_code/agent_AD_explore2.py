import itertools
from collections import defaultdict
import numpy as np
import agent_AD_mss as A

BASE = dict(A.DEFAULT)


def evaluate(over):
    cfg = dict(BASE); cfg.update(over)
    r = A.pair(cfg)
    return cfg, r["in"], r["oos"]


def agg(rows, dim):
    """mean IS/OOS avgR grouped by cfg[dim] (only configs with both n>=15)."""
    g = defaultdict(list)
    for cfg, mi, mo in rows:
        if mi["n"] < 15 or mo["n"] < 15:
            continue
        g[cfg[dim]].append((mi["avgR"], mo["avgR"], mi["n"], mo["n"]))
    print(f"\n--- attribution by {dim} (mean avgR over grid) ---")
    for k, v in sorted(g.items(), key=lambda x: str(x[0])):
        a = np.array(v)
        print(f"  {str(k):>10}: IN {a[:,0].mean():+.4f}  OOS {a[:,1].mean():+.4f}  "
              f"n+ {int((a[:,0]>0).sum())}/{int((a[:,1]>0).sum())} of {len(v)}")


if __name__ == "__main__":
    rows = []
    grid = dict(
        L=[8, 12],
        require_disp=[0.0, 0.5, 1.0],
        label_filter=["all", "BOS", "CHoCH"],
        ctx=["none", "ema_with"],
        entry_lvl=["prox", "mid"],
        sl_basis=["fvg", "min"],
        tpR=[1.5, 2.0],
        min_gap_atr=[0.0, 0.3],
    )
    keys = list(grid)
    for vals in itertools.product(*[grid[k] for k in keys]):
        over = dict(zip(keys, vals))
        over["tf"] = "15m"
        rows.append(evaluate(over))
    print("configs evaluated:", len(rows), "both n>=15")
    # best both-positive
    good = [(min(mi["Rm"], mo["Rm"]), cfg, mi, mo) for cfg, mi, mo in rows
            if mi["n"] >= 20 and mo["n"] >= 20 and mi["avgR"] > 0 and mo["avgR"] > 0]
    good.sort(key=lambda x: -x[0])
    print("\n==== top both-positive by min(Rm) ====")
    for s, cfg, mi, mo in good[:25]:
        tag = {k: cfg[k] for k in ("tf", "L", "require_disp", "label_filter", "ctx",
                                   "entry_lvl", "sl_basis", "tpR", "min_gap_atr")}
        print(f"minRm={s:6.2f} | IN {A.fmt(mi)} | OOS {A.fmt(mo)} | {tag}")
    for dim in keys:
        agg(rows, dim)
