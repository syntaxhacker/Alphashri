#!/usr/bin/env python
"""Agent X sharp diagnostics: structure-break on/off + matched-risk placebo."""
import importlib.util, json
import numpy as np
spec = importlib.util.spec_from_file_location("X", "/tmp/opencode/agent_X_orderblock.py")
X = importlib.util.module_from_spec(spec); spec.loader.exec_module(X)

base = dict(tf="5m", sess="rth", zone="full", entry_frac=0.5, tpR=2.0,
            cost_points=1.0, max_per_day=3)

print("=== structure-break requirement ON vs OFF (OB 50% entry) ===")
diag = {}
for bm in ("close", "high", "none"):
    c = X.cfg(**{**base, "break_mode": bm})
    mi = X.evaluate(X.FILES["in"], "5m", c)
    mo = X.evaluate(X.FILES["oos"], "5m", c)
    diag[f"break_{bm}"] = dict(in_n=mi["n"], in_avgR=mi["avgR"], in_PF=mi["PF"],
                               oos_n=mo["n"], oos_avgR=mo["avgR"], oos_PF=mo["PF"])
    print(f"break={bm:6} IN n={mi['n']:>4} R={mi['avgR']:+.3f} PF={mi['PF']:.2f} | "
          f"OOS n={mo['n']:>4} R={mo['avgR']:+.3f} PF={mo['PF']:.2f}")

print("\n=== matched-risk placebo (median real risk) ===")
c = X.cfg(**base)
for tf in ("5m", "15m"):
    F = X.features(X.FILES["in"], tf); days = X.day_list(X.FILES["in"], tf)
    tr, _ = X.run(X.FILES["in"], tf, c)
    medrisk = float(np.median([t["risk"] for t in tr]))
    pl = X.placebo(F, days, c, n_draws=300, seed=11, n_real=len(tr), risk_pts=medrisk)
    arr = np.array([p["avgR"] for p in pl])
    arrp = np.array([p["PF"] for p in pl])
    m = X.metrics(tr, len(days))
    print(f"{tf} real n={m['n']} avgR={m['avgR']:+.3f} PF={m['PF']:.2f} (med risk {medrisk:.1f}pt) | "
          f"placebo avgR {arr.mean():+.3f}±{arr.std():.3f} p95={np.percentile(arr,95):+.3f} "
          f"PF {arrp.mean():.2f} frac>0={100*(arr>0).mean():.0f}%")
    diag[f"placebo_mr_{tf}"] = dict(real_avgR=m["avgR"], real_n=m["n"], med_risk=round(medrisk,2),
                                    pl_mean=round(float(arr.mean()),4), pl_sd=round(float(arr.std()),4),
                                    pl_p95=round(float(np.percentile(arr,95)),4),
                                    pl_frac_pos=round(100*float((arr>0).mean()),1),
                                    pl_PF=round(float(arrp.mean()),2))
json.dump(diag, open("/tmp/opencode/agent_X_diag.json", "w"), indent=1)
print("saved agent_X_diag.json")
