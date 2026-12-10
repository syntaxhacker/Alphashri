import itertools, json
import numpy as np
import agent_AD_mss as A

BASE = dict(A.DEFAULT)


def evaluate(over):
    cfg = dict(BASE); cfg.update(over)
    r = A.pair(cfg)
    mi, mo = r["in"], r["oos"]
    return cfg, mi, mo


def show(rows, title, top=40):
    print(f"\n==== {title} ====")
    good = []
    for cfg, mi, mo in rows:
        if mi["n"] < 15 or mo["n"] < 15:
            continue
        bp = mi["avgR"] > 0 and mo["avgR"] > 0
        if bp:
            good.append((min(mi["Rm"], mo["Rm"]), cfg, mi, mo))
    good.sort(key=lambda x: -x[0])
    print(f"both-positive: {len(good)}")
    for s, cfg, mi, mo in good[:top]:
        tag = {k: cfg[k] for k in ("tf", "L", "require_disp", "require_fvg",
                                   "entry_lvl", "sl_basis", "tpR", "label_filter",
                                   "session", "break_type", "tp_mode")}
        print(f"minRm={s:7.2f} | IN {A.fmt(mi)} | OOS {A.fmt(mo)} | {tag}")


if __name__ == "__main__":
    rows = []
    # 1) TF x L x entry x sl x tp (all labels, close, fvg required, disp>=0)
    for tf in ("5m", "15m"):
        for L in (5, 8, 12):
            for entry in ("prox", "mid", "distal"):
                for slb in ("fvg", "origin", "min"):
                    for tp in (1.5, 2.0, 3.0):
                        rows.append(evaluate(dict(tf=tf, L=L, entry_lvl=entry,
                                                  sl_basis=slb, tpR=tp)))
    show(rows, "core grid (all labels)", top=40)
