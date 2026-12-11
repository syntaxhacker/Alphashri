import json, sys
import numpy as np
import agent_AD_mss as A
import agent_AD_final as F

REF = dict(A.DEFAULT, tf="15m", L=12, require_disp=0.5, label_filter="all",
           ctx="ema_with", entry_lvl="prox", sl_basis="min", tpR=1.5,
           min_gap_atr=0.0)

if __name__ == "__main__":
    cfg = REF
    if len(sys.argv) > 1 and sys.argv[1] == "search_best":
        snap = json.load(open("agent_AD_search.json"))
        cfg = dict(A.DEFAULT)
        cfg.update(snap[0]["cfg"])
        print("best from search:", snap[0]["cfg"], "minRm", snap[0]["minRm"])
    mi = F.run_pair(cfg, A.FILES["in"], with_prop=True)
    mo = F.run_pair(cfg, A.FILES["oos"], with_prop=True)
    print("BASE IS :", F.stats(mi))
    print("BASE OOS:", F.stats(mo))
    print("prop IS :", mi["prop"])
    print("prop OOS:", mo["prop"])

    print("\n=== ATTRIBUTION ===")
    att = F.attribution(cfg)
    for k, v in att.items():
        print(f"{k:>18} | IN {v['IN']['n']:>4} avgR {v['IN']['avgR']:+.4f} PF {v['IN']['PF']:.2f} "
              f"| OOS {v['OOS']['n']:>4} avgR {v['OOS']['avgR']:+.4f} PF {v['OOS']['PF']:.2f} | both={v['both']}")

    print("\n=== MATCHED-FREQUENCY CONTROL (bare candle+FVG) ===")
    f = A.feat(A.FILES["in"], cfg["tf"])
    mc = F.matched_control(f, cfg, mi["n"], A.FILES["in"])
    print("control:", mc)

    print("\n=== RANDOM PLACEBO ===")
    risks = np.array([t["risk"] for t in mi["_trades"]])
    pl_i = F.placebo(cfg, A.FILES["in"], mi["n"], risks, seeds=150)
    risks_o = np.array([t["risk"] for t in mo["_trades"]])
    pl_o = F.placebo(cfg, A.FILES["oos"], mo["n"], risks_o, seeds=150)
    print("placebo IS :", pl_i)
    print("placebo OOS:", pl_o)

    print("\n=== ROBUSTNESS ===")
    rb = F.robustness(cfg)
    print(json.dumps(rb, indent=1, default=str))
