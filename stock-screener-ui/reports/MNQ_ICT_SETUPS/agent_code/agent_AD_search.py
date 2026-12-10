import random, json
import numpy as np
import agent_AD_mss as A

random.seed(7)
SPACE = dict(
    tf=["5m", "15m", "30m"],
    L=[5, 8, 12, 16, 20],
    require_disp=[0.0, 0.3, 0.5, 0.8, 1.2],
    require_fvg=[True],
    entry_lvl=["prox", "mid", "distal"],
    sl_basis=["fvg", "origin", "min"],
    tpR=[1.25, 1.5, 2.0, 2.5, 3.0],
    label_filter=["all", "BOS", "CHoCH"],
    ctx=["none", "ema_with"],
    min_gap_atr=[0.0, 0.2, 0.35],
    session=["rth", "all"],
    break_type=["close", "both"],
    max_per_day=[1, 2, 5, 99],
)
keys = list(SPACE)

N = 1200
rows = []
for i in range(N):
    over = {k: random.choice(SPACE[k]) for k in keys}
    cfg = dict(A.DEFAULT); cfg.update(over)
    r = A.pair(cfg)
    mi, mo = r["in"], r["oos"]
    rows.append((cfg, mi, mo))

good = [(min(mi["Rm"], mo["Rm"]), cfg, mi, mo) for cfg, mi, mo in rows
        if mi["n"] >= 25 and mo["n"] >= 25 and mi["avgR"] > 0 and mo["avgR"] > 0]
good.sort(key=lambda x: -x[0])
print(f"searched {N}; both-positive (n>=25): {len(good)}")
print("\n==== top 30 both-positive by min(Rm) ====")
for s, cfg, mi, mo in good[:30]:
    tag = {k: cfg[k] for k in keys}
    print(f"minRm={s:6.2f} | IN {A.fmt(mi)} | OOS {A.fmt(mo)} | {tag}")

json.dump([dict(minRm=s, cfg={k: (v if not isinstance(v, (np.integer, np.floating)) else float(v))
                              for k, v in cfg.items() if k in keys}, IN=mi, OOS=mo)
           for s, cfg, mi, mo in good[:200]], open("agent_AD_search.json", "w"), default=str)
