#!/usr/bin/env python
"""Agent AW probe: reproduce ORIGINAL numbers for each sleeve (validation only)."""
import sys, json, time
sys.path.insert(0, "/tmp/opencode")
import numpy as np
import agent_J_fvg as J, agent_X_orderblock as X, agent_G_pdsweep as G
import agent_AK_ce_family as AK, agent_M_htffvg as M, agent_K_ifvg as K

FILES = {"IS": "/tmp/opencode/duka_nq_1m.pkl",
         "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",
         "HOLDOUT": "/tmp/opencode/duka_nq_2024H2.pkl"}


def rep(R):
    R = np.asarray(R, float)
    if len(R) == 0:
        return "n=0"
    pf = R[R > 0].sum() / (-R[R <= 0].sum()) if (R <= 0).any() else 99.0
    t = R.mean() / (R.std(ddof=1) / np.sqrt(len(R))) if len(R) > 2 else 0.0
    return "n=%d avgR=%.4f PF=%.3f t=%.2f" % (len(R), R.mean(), pf, t)


def main():
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    if which in ("all", "X"):
        XCH = X.cfg(tf="5m", sw=3, ob_body_atr=0.2, break_mode="close", liq_look=240,
                    disp_min_atr=0.0, require_fvg=False, geometry="ob", zone="full",
                    entry_frac=0.5, sl_buf=1.0, sl_buf_atr=0.0, target="fixed", tpR=2.0,
                    sess="rth", max_wait=40, max_hold=60, max_per_day=3, sides="both",
                    cost_points=1.0)
        for tag, p in FILES.items():
            t0 = time.time(); tr, nd = X.run(p, XCH["tf"], XCH)
            print("X", tag, rep([x["R"] for x in tr]), "%.0fs" % (time.time() - t0), flush=True)
    if which in ("all", "G"):
        gc = json.load(open("/tmp/opencode/agent_G_result.json"))["config"]
        for tag, p in FILES.items():
            t0 = time.time(); m = G.run(p, gc, tag)
            print("G", tag, rep([x["R"] for x in m["_trades"]]), "%.0fs" % (time.time() - t0), flush=True)
    if which in ("all", "AK"):
        for mode in ("trail1R", "fixed"):
            c = dict(AK.BEST); c["target"] = mode; c["tpR"] = 2.0
            AK.resolve_waits(c, c["tf"])
            for tag, p in FILES.items():
                t0 = time.time()
                F, setups = AK.get_setups(p, c["tf"], c)
                tr = AK.simulate(setups, F, c)
                print("AK", mode, tag, rep([x["R"] for x in tr]), "%.0fs" % (time.time() - t0), flush=True)
    if which in ("all", "K"):
        kc = dict(json.load(open("/tmp/opencode/agent_K_result.json"))["chosen_config"])
        kc = K.Config(**{k: v for k, v in kc.items() if k != "cost_R"})
        for tag, p in FILES.items():
            t0 = time.time()
            df = K.load_1m(p)
            tf = K.resample_tf(df, kc.tf)
            fvgs = {k: K.detect_fvgs(tf, k) for k in ("bull", "bear")}
            cand = K.generate(df, tf, kc, fvgs)
            tr = K.run(df, cand, kc)
            R = (tr["rawR"] - 1.0 / tr["rdist"]).values  # 1pt cost
            print("K", tag, rep(R), "%.0fs" % (time.time() - t0), flush=True)
    if which in ("all", "M"):
        mc = json.load(open("/tmp/opencode/agent_M_result.json"))["best_config"]
        for tag, p in FILES.items():
            t0 = time.time()
            d1 = M.get_1m(p)
            tr = M.simulate(d1, mc)
            print("M", tag, rep(tr["R"].values), "%.0fs" % (time.time() - t0), flush=True)


if __name__ == "__main__":
    main()
