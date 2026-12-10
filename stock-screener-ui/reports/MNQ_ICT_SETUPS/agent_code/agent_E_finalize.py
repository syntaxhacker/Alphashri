#!/usr/bin/env python
"""Agent E finalize: significance + prop eval for the key Asia-sweep configs."""
import json
import numpy as np
import pandas as pd
import importlib.util

spec = importlib.util.spec_from_file_location("ae", "/tmp/opencode/agent_E_asiasweep.py")
ae = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ae)

data = {k: ae.load_1m(v) for k, v in ae.FILES.items()}

KEY = {
    # reversal family (London killzone, Asia 20-02, same-bar reject, first, 2R)
    "REV_lon0205_reject_first": ae.Config("REV_lon0205_reject_first", asia_start=(20, 0), asia_end=(2, 0),
                                          killzone="london", trigger="reject", only_first=True,
                                          sweep_buf_pts=1.0, tp_mode="2R"),
    "REV_lon0208_reject_first": ae.Config("REV_lon0208_reject_first", asia_start=(20, 0), asia_end=(2, 0),
                                          killzone="london", london=(2, 0, 8, 0), trigger="reject",
                                          only_first=True, sweep_buf_pts=1.0, tp_mode="2R"),
    "REV_lon0205_buf2": ae.Config("REV_lon0205_buf2", asia_start=(20, 0), asia_end=(2, 0),
                                  killzone="london", trigger="reject", only_first=True,
                                  sweep_buf_pts=2.0, tp_mode="2R"),
    # continuation family (opposite thesis)
    "CONT_0006_ny_first": ae.Config("CONT_0006_ny_first", asia_start=(0, 0), asia_end=(6, 0),
                                    killzone="ny", trigger="continuation", sl_mode="pct",
                                    sl_pct=0.0025, only_first=True),
    "CONT_0006_ny_pct40": ae.Config("CONT_0006_ny_pct40", asia_start=(0, 0), asia_end=(6, 0),
                                    killzone="ny", trigger="continuation", sl_mode="pct",
                                    sl_pct=0.0040),
}


def tstat(r):
    r = np.asarray(r, float)
    if len(r) < 2:
        return 0.0
    return float(r.mean() / (r.std(ddof=1) / np.sqrt(len(r))))


def boot_ci(r, n=5000, seed=0):
    rng = np.random.default_rng(seed)
    r = np.asarray(r, float)
    if len(r) < 5:
        return (None, None)
    means = rng.choice(r, size=(n, len(r)), replace=True).mean(axis=1)
    return (float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5)))


report = {}
for name, cfg in KEY.items():
    per = {}
    for label, df in data.items():
        tr = ae.backtest(df, cfg)
        m = ae.metrics(tr)
        t = tstat(tr["R"]) if not tr.empty else 0.0
        lo, hi = boot_ci(tr["R"]) if not tr.empty else (None, None)
        props = {f"{r}": ae.prop_eval(tr, r) for r in ae.RISK_LEVELS}
        per[label] = dict(metrics=m, tstat=round(t, 2), ci95=[None if lo is None else round(lo, 4),
                                                              None if hi is None else round(hi, 4)],
                          prop=props)
    report[name] = per
    print(f"\n### {name}")
    for label in data:
        p = per[label]; m = p["metrics"]
        print(f"  [{label}] n={m['n']} tr/d={m['trades_per_day']} win%={m['win_pct']} "
              f"avgR={m['avgR']:+.4f} PF={m['pf']} R/mo={m['R_per_month']:+.2f} "
              f"t={p['tstat']} CI95={p['ci95']}")
        for r, pr in p["prop"].items():
            print(f"      risk={r}: PASS {pr['pass_rate']}% DD {pr['fail_dd_rate']}% "
                  f"TO {pr['timeout_rate']}% med={pr['median_days']}")

# verdict
def both_positive(nm):
    a = report[nm]["in_sample_2025_2026"]["metrics"]; b = report[nm]["oos_2022_2024"]["metrics"]
    return a["avgR"] > 0 and b["avgR"] > 0 and a["pf"] > 1 and b["pf"] > 1

rev_pos = [nm for nm in KEY if nm.startswith("REV") and both_positive(nm)]
cont_pos = [nm for nm in KEY if nm.startswith("CONT") and both_positive(nm)]
# significance: max t-stat across both periods for best reversal
rev_t = max(abs(report[nm][l]["tstat"]) for nm in rev_pos for l in data) if rev_pos else 0
print("\nreversal both-positive configs:", rev_pos, " max |t|:", rev_t)
print("continuation both-positive configs:", cont_pos)

out = dict(
    concept="Asia range sweep",
    agent="E",
    verdict="failed" if rev_t < 2.0 else "works",
    reason=("Reversal edge is positive in both periods only in a narrow London/same-bar-reject/"
            "first-sweep family, but avgR ~ +0.02..+0.07R with |t|<2 (indistinguishable from noise) "
            "and prop pass ~20% median 34+ days. Not a tradeable prop edge. The only more consistent "
            "signal is CONTINUATION (breakout follow-through), the inverse thesis."),
    best={"name": "REV_lon0205_reject_first",
          "params": {"asia_window_et": "20:00-02:00", "killzone": "London 02:00-05:00",
                     "sweep_buf_pts": 1.0, "trigger": "same-bar reject (sweep level, close back inside)",
                     "stop": "beyond sweep extreme +2pts", "target": "2R", "only_first_sweep": True}},
    cost_R=ae.COST_R,
    key_configs=report,
)
with open("/tmp/opencode/agent_E_result.json", "w") as f:
    json.dump(out, f, indent=2, default=str)
print("\nWrote /tmp/opencode/agent_E_result.json  verdict=", out["verdict"])
