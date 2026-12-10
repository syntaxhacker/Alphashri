import json, sys
import numpy as np
import agent_AD_mss as A
import agent_AD_final as F

CAND = {
    "A_5m_mid_fvg_disp08": dict(tf="5m", L=12, require_disp=0.8, entry_lvl="mid",
                                sl_basis="fvg", tpR=1.5, label_filter="all",
                                ctx="ema_with", min_gap_atr=0.35, session="rth",
                                break_type="close", max_per_day=99),
    "B_15m_prox_origin_both_max1": dict(tf="15m", L=5, require_disp=0.3, entry_lvl="prox",
                                        sl_basis="origin", tpR=1.5, label_filter="all",
                                        ctx="none", min_gap_atr=0.2, session="rth",
                                        break_type="both", max_per_day=1),
    "C_15m_CHoCH_distal_min": dict(tf="15m", L=12, require_disp=0.3, entry_lvl="distal",
                                   sl_basis="min", tpR=2.5, label_filter="CHoCH",
                                   ctx="none", min_gap_atr=0.0, session="rth",
                                   break_type="close", max_per_day=5),
}


def analyse(name, over):
    cfg = dict(A.DEFAULT); cfg.update(over)
    print("\n" + "=" * 80)
    print("CANDIDATE", name, json.dumps(over))
    mi = F.run_pair(cfg, A.FILES["in"], with_prop=True)
    mo = F.run_pair(cfg, A.FILES["oos"], with_prop=True)
    print("IS :", F.stats(mi))
    print("OOS:", F.stats(mo))
    print("prop IS :", mi["prop"])
    print("prop OOS:", mo["prop"])
    print("pooled t:",
          round(A.tstat([t["R"] for t in mi["_trades"] + mo["_trades"]]), 2))
    att = F.attribution(cfg)
    print("ATTRIBUTION:")
    for k, v in att.items():
        print(f"  {k:>18} | IN {v['IN']['n']:>4} {v['IN']['avgR']:+.4f}/PF{v['IN']['PF']:.2f} "
              f"| OOS {v['OOS']['n']:>4} {v['OOS']['avgR']:+.4f}/PF{v['OOS']['PF']:.2f} both={v['both']}")
    f = A.feat(A.FILES["in"], cfg["tf"])
    svb = F.structure_vs_bare(cfg, A.FILES["in"], body=cfg["require_disp"])
    svb_o = F.structure_vs_bare(cfg, A.FILES["oos"], body=cfg["require_disp"])
    print("STRUCT vs BARE (same displacement threshold, matched mechanics):")
    for tag, r in (("IN", svb), ("OOS", svb_o)):
        print(f"  {tag}: with_struct n={r['with_structure']['n']} avgR={r['with_structure']['avgR']:+.4f} "
              f"PF={r['with_structure']['PF']} t={r['with_structure']['t']} | "
              f"bare n={r['bare_no_structure']['n']} avgR={r['bare_no_structure']['avgR']:+.4f} "
              f"PF={r['bare_no_structure']['PF']} t={r['bare_no_structure']['t']}")
    risks_i = np.array([t["risk"] for t in mi["_trades"]])
    risks_o = np.array([t["risk"] for t in mo["_trades"]])
    print("PLACEBO IS :", F.placebo(cfg, A.FILES["in"], mi["n"], risks_i, seeds=150))
    print("PLACEBO OOS:", F.placebo(cfg, A.FILES["oos"], mo["n"], risks_o, seeds=150))
    return cfg


if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    for name, over in CAND.items():
        if which in ("all", name):
            analyse(name, over)
