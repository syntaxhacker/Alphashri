#!/usr/bin/env python
"""Finalize Agent B ORB result: run top configs, finer risk grid, write curated JSON."""
import warnings, json
warnings.filterwarnings("ignore")
import numpy as np
import agent_B_orb5m as ab

# finer risk grid (fast clean rerun)
RISKS = [0.0025, 0.005, 0.0075, 0.01]
ab.RISK_LEVELS = RISKS

TOP = [
    ab.Config("BEST_OR3_align_pct35", or_bars=3, align_bar=True, buf_frac=0.05,
              stop_basis="pct", stop_pct=0.0035, max_trades=3, entry_cutoff=(14, 30)),
    ab.Config("OR3_align_orbody", or_bars=3, align_bar=True, trend_ref="or_body", buf_frac=0.05,
              stop_basis="pct", stop_pct=0.0025, max_trades=3, entry_cutoff=(14, 30)),
    ab.Config("OR3_align", or_bars=3, align_bar=True, buf_frac=0.05,
              stop_basis="pct", stop_pct=0.0025, max_trades=3, entry_cutoff=(14, 30)),
]

data = {k: ab.load_rth_1m(v) for k, v in ab.FILES.items()}
prev = {k: ab.build_prev_close_map(d) for k, d in data.items()}

out = dict(
    agent="B", idea="5-minute Opening Range Breakout (ORB), fixed 2R target",
    data=dict(in_sample_2025_2026=ab.FILES["in_sample_2025_2026"],
              oos_2022_2024=ab.FILES["oos_2022_2024"]),
    prop_params=dict(target=ab.PROP_TARGET, trailing_dd=ab.PROP_DD,
                     daily_breaker=ab.PROP_DAILY_BREAKER, account=ab.PROP_ACCOUNT,
                     max_days=ab.PROP_MAX_DAYS, risk_levels=RISKS),
    sim_conventions=dict(
        tz="America/New_York", rth="09:30-16:00", resample="5min",
        signal="5m close beyond OR level (+buffer frac of OR range)",
        entry="next 5m bar open", stop_before_target=True,
        stop_basis="pct of entry price (per-trade R); target=2R",
        force_exit="15:55 ET", conservative=True,
    ),
    configs={},
)

for cfg in TOP:
    res = {}
    for label, df in data.items():
        tr = ab.backtest(df, cfg, prev[label])
        m = ab.metrics(tr, cfg)
        res[label] = dict(
            metrics=m,
            prop={f"{r}": ab.prop_eval(tr, r) for r in RISKS},
        )
    out["configs"][cfg.name] = dict(config={k: v for k, v in cfg.__dict__.items()}, per_file=res)

best = "BEST_OR3_align_pct35"
out["best"] = best
out["summary"] = "Positive edge in BOTH periods. Best robust: " + best

with open("/tmp/opencode/agent_B_result.json", "w") as f:
    json.dump(out, f, indent=2, default=str)

# print
print("=" * 100)
for name in out["configs"]:
    print(f"\n### {name}")
    for label in data:
        m = out["configs"][name]["per_file"][label]["metrics"]
        print(f"  [{label}] n={m['n']} tr/d={m['trades_per_day']} win%={m['win_pct']} "
              f"avgR={m['avgR']:+.3f} PF={m['pf']} R/mo={m['R_per_month']:+.1f} "
              f"stop%={m['stop_rate']} tgt%={m['target_rate']} eod%={m['eod_rate']}")
        for r, p in out["configs"][name]["per_file"][label]["prop"].items():
            print(f"      r={r}: PASS {p['pass_rate']}%  DD {p['fail_dd_rate']}%  "
                  f"TO {p['timeout_rate']}%  med_days={p['median_days']}")
print("\nSaved /tmp/opencode/agent_B_result.json")
