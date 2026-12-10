#!/usr/bin/env python
"""Agent X attribution grid — OB geometry vs displacement bar vs FVG vs placebo."""
import importlib.util, json
import numpy as np
spec = importlib.util.spec_from_file_location("X", "/tmp/opencode/agent_X_orderblock.py")
X = importlib.util.module_from_spec(spec); spec.loader.exec_module(X)


def ev(tf, cfg, disp_only=False):
    mi = X.evaluate(X.FILES["in"], tf, cfg, use_disp_only=disp_only)
    mo = X.evaluate(X.FILES["oos"], tf, cfg, use_disp_only=disp_only)
    return mi, mo


print("=== ATTRIBUTION (5m, rth, tpR2, cost1, ef=0.5 unless noted) ===")
variants = {
    "A OB50(CE)":        dict(geometry="ob", zone="ce", entry_frac=0.5),
    "A' OB full ef0.5":  dict(geometry="ob", zone="full", entry_frac=0.5),
    "B DISP50":          dict(geometry="disp", zone="full", entry_frac=0.5),
    "B' DISP ce":        dict(geometry="disp", zone="ce", entry_frac=0.5),
    "C DISP market":     dict(geometry="disp_market"),
    "E OB50 +FVG":       dict(geometry="ob", zone="ce", entry_frac=0.5, require_fvg=True),
    "F DISP50 +FVG":     dict(geometry="disp", zone="ce", entry_frac=0.5, require_fvg=True),
    "G OB proximal":     dict(geometry="ob", zone="full", entry_frac=0.0),
    "H OB body50":       dict(geometry="ob", zone="body", entry_frac=0.5),
    "I OB50 liq-tgt":    dict(geometry="ob", zone="ce", entry_frac=0.5, target="liq"),
    "J OB50 +disp1.0":   dict(geometry="ob", zone="ce", entry_frac=0.5, disp_min_atr=1.0),
}
base = dict(tf="5m", sess="rth", tpR=2.0, cost_points=1.0, max_per_day=2)
out = {}
for name, ov in variants.items():
    c = X.cfg(**{**base, **ov})
    mi, mo = ev("5m", c)
    out[name] = dict(IN=dict(n=mi["n"], avgR=mi["avgR"], PF=mi["PF"], t=mi["t"], win=mi["win"]),
                     OOS=dict(n=mo["n"], avgR=mo["avgR"], PF=mo["PF"], t=mo["t"], win=mo["win"]))
    print(f"{name:18} IN n={mi['n']:>4} R={mi['avgR']:+.3f} PF={mi['PF']:.2f} t={mi['t']:+.2f} | "
          f"OOS n={mo['n']:>4} R={mo['avgR']:+.3f} PF={mo['PF']:.2f} t={mo['t']:+.2f}")

print("\n=== DISP-ONLY control (no OB candle required), disp>=1.0 ATR ===")
for tf in ("5m", "15m"):
    for ov in (dict(geometry="disp", zone="ce", entry_frac=0.5),
               dict(geometry="disp_market")):
        c = X.cfg(**{**base, "tf": tf, **ov, "disp_min_atr": 1.0})
        mi, mo = ev(tf, c, disp_only=True)
        print(f"{tf} {str(ov)[:34]:36} IN n={mi['n']:>5} R={mi['avgR']:+.3f} PF={mi['PF']:.2f} | "
              f"OOS n={mo['n']:>5} R={mo['avgR']:+.3f} PF={mo['PF']:.2f}")
        out[f"disp_only_{tf}_{ov.get('geometry')}"] = dict(
            IN=dict(n=mi["n"], avgR=mi["avgR"], PF=mi["PF"]),
            OOS=dict(n=mo["n"], avgR=mo["avgR"], PF=mo["PF"]))

print("\n=== PLACEBO (random market entries, matched freq/session) ===")
for tf, tag in (("5m", "A_ob5m"), ("15m", "ob15m")):
    c = X.cfg(**{**base, "tf": tf, "geometry": "ob", "zone": "ce", "entry_frac": 0.5})
    F = X.features(X.FILES["in"], tf); dd = X.day_list(X.FILES["in"], tf)
    tr, _ = X.run(X.FILES["in"], tf, c)
    pl = X.placebo(F, dd, c, n_draws=300, seed=7, n_real=len(tr))
    arr = np.array([p["avgR"] for p in pl]); arrp = np.array([p["PF"] for p in pl])
    real = X.metrics(tr, len(dd))
    print(f"{tf} real n={real['n']} avgR={real['avgR']:+.3f} PF={real['PF']:.2f} | "
          f"placebo avgR mean={arr.mean():+.3f} sd={arr.std():.3f} "
          f"p95={np.percentile(arr,95):+.3f} frac>0={100*(arr>0).mean():.0f}% "
          f"PFmean={arrp.mean():.2f}")
    out[f"placebo_{tf}"] = dict(real_n=real["n"], real_avgR=real["avgR"], real_PF=real["PF"],
                                pl_avgR_mean=round(float(arr.mean()),4),
                                pl_avgR_sd=round(float(arr.std()),4),
                                pl_p95=round(float(np.percentile(arr,95)),4),
                                pl_frac_pos=round(100*float((arr>0).mean()),1),
                                pl_PF_mean=round(float(arrp.mean()),2))

json.dump(out, open("/tmp/opencode/agent_X_attrib.json", "w"), indent=1)
print("\nsaved agent_X_attrib.json")
