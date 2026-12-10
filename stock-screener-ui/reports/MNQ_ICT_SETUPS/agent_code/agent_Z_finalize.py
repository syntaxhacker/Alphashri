import importlib.util, json, time, sys
import numpy as np
import pandas as pd

spec = importlib.util.spec_from_file_location("z", "/tmp/opencode/agent_Z_amd.py")
z = importlib.util.module_from_spec(spec); spec.loader.exec_module(z)
D = {k: z.Data(v) for k, v in z.FILES.items()}

def san(m):
    return {k: (float(v) if isinstance(v, (np.floating, np.integer)) else v) for k, v in m.items()}

def sim(key, cfg, cost=1.0):
    return z.add_cost_col(z.simulate(D[key], cfg), cost)

def stats(key, cfg, cost=1.0):
    return san(z.metrics(sim(key, cfg, cost), cost))

def both(cfg, cost=1.0):
    return {"IS": stats("IS_2025_2026", cfg, cost), "OOS": stats("OOS_2022_2024", cfg, cost)}

def halves(tr):
    tr = tr.sort_values("entry_time").reset_index(drop=True)
    mid = tr["entry_time"].iloc[len(tr) // 2]
    out = {}
    for nm, sub in [("H1", tr[tr["entry_time"] < mid]), ("H2", tr[tr["entry_time"] >= mid])]:
        out[nm] = san(z.metrics(sub, 1.0)) if len(sub) else None
    return out

def years(tr):
    tr = tr.copy()
    tr["yr"] = pd.to_datetime(tr["entry_time"]).dt.tz_convert(z.TZ).dt.year
    return {int(y): san(z.metrics(g, 1.0)) for y, g in tr.groupby("yr")}

# ---------------- BEST CONFIG (chosen from stage-1/2 landscape) ----------------
BEST_KW = dict(range_type="asia", kz="rth_open", entry="mss_fvg", target="opp",
               bias="align", direction="reversal",
               buf_atr=0.10, buf_pts=3.0, max_rev_min=30, sl_pad=4.0)
BEST = z.cfg("BEST", **BEST_KW)
COST = 1.0

def main():
    o = {"concept": "ICT Power of 3 / AMD (Accumulation -> Manipulation -> Distribution)",
         "variant_count": None,
         "best_config": {k: BEST[k] for k in BEST if k != "name"}}

    o["cost_sensitivity"] = {
        f"cost_{c}": both(BEST, c) for c in [0.5, 1.0, 2.0]}
    o["IS"] = stats("IS_2025_2026", BEST)
    o["OOS"] = stats("OOS_2022_2024", BEST)
    o["IS_halves"] = halves(sim("IS_2025_2026", BEST))
    o["OOS_halves"] = halves(sim("OOS_2022_2024", BEST))
    o["IS_years"] = years(sim("IS_2025_2026", BEST))
    o["OOS_years"] = years(sim("OOS_2022_2024", BEST))

    # ---- attribution: toggle AMD components ----
    att = {}
    toggles = {
        "full_AMD": {},
        "no_range__pdhl_level": dict(level_src="pdhl"),
        "no_range__recent_swing": dict(level_src="swing"),
        "no_sweep_buffer": dict(buf_atr=0.0, buf_pts=0.0),
        "bigger_sweep_buffer": dict(buf_pts=4.0, buf_atr=0.25),
        "no_reversal_time_limit": dict(max_rev_min=600),
        "tight_reversal_15m": dict(max_rev_min=15),
        "wick_range_not_body": dict(range_by="wick"),
        "no_daily_bias": dict(bias="none"),
        "inverse_daily_bias": dict(bias="inverse"),
        "continuation_not_reversal": dict(direction="continuation"),
        "entry_close_inside_naive": dict(entry="close_inside"),
        "entry_mss_market": dict(entry="mss"),
        "entry_box_retest": dict(entry="box"),
        "target_2R": dict(target="2R"),
        "target_4R": dict(target="4R"),
        "target_4sigma": dict(target="4sig"),
    }
    for nm, kw in toggles.items():
        c = z.cfg(nm, **{**BEST_KW, **kw})
        att[nm] = both(c)
    o["attribution"] = att

    # ---- robustness: one-at-a-time perturbations ----
    rob = {}
    perturb = {
        "buf_atr": [0.0, 0.05, 0.25, 0.5],
        "buf_pts": [0.0, 2.0, 4.0, 8.0],
        "max_rev_min": [15, 30, 60, 180, 600],
        "sl_pad": [0.5, 2.0, 4.0],
        "rev_inside": [2.0, 5.0],
        "disp_atr": [0.15, 0.30],
        "min_range_pts": [20.0, 50.0, 100.0],
        "max_range_pts": [300.0, 600.0],
        "target": ["2R", "3R", "4R", "2sig"],
        "entry": ["close_inside", "mss", "box"],
        "kz": ["london", "rth_all"],
        "range_type": ["premkt"],
        "max_hold": [60, 120],
    }
    for p, vals in perturb.items():
        for v in vals:
            c = z.cfg(f"{p}={v}", **{**BEST_KW, p: v})
            b = both(c)
            rob[f"{p}={v}"] = {
                "IS_avgR": b["IS"]["avgR"], "OOS_avgR": b["OOS"]["avgR"],
                "IS_PF": b["IS"]["PF"], "OOS_PF": b["OOS"]["PF"],
                "IS_n": b["IS"]["n"], "OOS_n": b["OOS"]["n"],
                "both_pos": bool(b["IS"]["avgR"] > 0 and b["OOS"]["avgR"] > 0),
            }
    o["robustness_oat"] = rob
    pos = sum(1 for v in rob.values() if v["both_pos"])
    o["robustness_positive_in_both"] = f"{pos}/{len(rob)}"

    # ---- prop eval ----
    tr_is = sim("IS_2025_2026", BEST)
    tr_oos = sim("OOS_2022_2024", BEST)
    o["prop"] = {}
    for risk in z.RISK_LEVELS:
        o["prop"][f"{risk*100:.2f}%"] = {
            "IS": z.prop_eval(tr_is, risk), "OOS": z.prop_eval(tr_oos, risk)}

    json.dump(o, open("/tmp/opencode/agent_Z_result.json", "w"), indent=1, default=str)
    print("WROTE result.json")
    print("IS ", o["IS"])
    print("OOS", o["OOS"])
    print("rob both-pos", o["robustness_positive_in_both"])
    for nm, v in o["attribution"].items():
        print("  ATT %-34s IS aR%+.3f PF%.2f t%+.2f | OOS aR%+.3f PF%.2f t%+.2f" % (
            nm, v["IS"]["avgR"], v["IS"]["PF"], v["IS"]["tstat"],
            v["OOS"]["avgR"], v["OOS"]["PF"], v["OOS"]["tstat"]))

if __name__ == "__main__":
    main()
