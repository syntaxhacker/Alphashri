import sys
sys.path.insert(0, "/tmp/opencode")
import agent_Y_breaker as Y
for key, path in Y.FILES.items():
    Y.DATA[key] = Y.DS(key, path)

def ev(cfg):
    line = f"{cfg.name:26s} "
    ok = True
    for key in Y.FILES:
        ds = Y.DATA[key]
        tr = Y.run(ds, cfg, Y.gen_trades(ds, cfg))
        m = Y.metrics(tr)
        line += (f"| {key} n={m['n']:4d} win={m['win_pct']:4.1f}% avgR={m['avgR']:+.4f} "
                 f"PF={m['pf']:.2f} t={m['t_stat']:+.2f} hold={m['med_hold_min']:.0f}m ")
        ok = ok and m["avgR"] > 0
    print(line + ("PASS" if ok else "FAIL"), flush=True)

B = dict(tf=5, require_mss=False, entry_lvl="ce", entrybar_target=False, tp_mode="struct")
ev(Y.Config(**{**Y.base(**B), "name": "strict_struct_ce"}))
ev(Y.Config(**{**Y.base(**B), "name": "strict_struct_prox", "entry_lvl": "prox"}))
ev(Y.Config(**{**Y.base(**B), "name": "strict_struct_nozone", "use_zone": False}))
ev(Y.Config(**{**Y.base(**B), "name": "strict_struct_nofail", "require_fail": False}))
N = dict(tf=5, require_mss=False, entry_lvl="ce")
ev(Y.Config(**{**Y.base(**N), "name": "naive_2R_ce"}))
ev(Y.Config(**{**Y.base(**N), "name": "naive_2R_nozone", "use_zone": False}))
ev(Y.Config(**{**Y.base(**N), "name": "naive_2R_nofail", "require_fail": False}))
ev(Y.Config(**{**Y.base(**N), "name": "naive_2R_nofail_nozone", "require_fail": False, "use_zone": False}))
